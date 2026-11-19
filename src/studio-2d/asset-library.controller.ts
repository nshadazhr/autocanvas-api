import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Request,
	Res,
	StreamableFile,
	UploadedFile,
	UseGuards,
	UseInterceptors
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { keepFile, NO_STORE } from '../storage/file-cache.js';
import { AssetLibraryService, type Library, type UploadedAssetFile } from './asset-library.service.js';
import { CreateFolderDto, UpdateAssetDto, UpdateFolderDto, UploadPictureDto } from './dto/asset-library.dto.js';
import { Studio2dEnabledGuard } from './studio-2d-enabled.guard.js';

type Req = { user: { id: number } };

/** Hard transport cap; the configured limit comes from the `studio-2d` runtime settings. */
export const ASSET_TRANSPORT_LIMIT_BYTES = 20 * 1024 * 1024;

export const pictureUpload = () =>
	FileInterceptor('file', { limits: { fileSize: ASSET_TRANSPORT_LIMIT_BYTES, files: 1, fields: 8, parts: 9 } });

const LIBRARY: Library = { ownerId: null, space: 'STUDIO_2D' };
const mine = (req: Req): Library => ({ ownerId: req.user.id, space: 'STUDIO_2D' });

/**
 * The 2D Studio asset library for signed-in users: the admin Library (read-only, published files) and
 * the user's own My Assets (folders and uploads, private to them, used in all their projects).
 */
@Controller('studio-2d')
@UseGuards(AuthGuard, Studio2dEnabledGuard)
export class AssetLibraryController {
	constructor(private readonly assets: AssetLibraryService) {}

	@Get('library')
	@Header('Cache-Control', 'private, no-cache')
	library() {
		return this.assets.tree(LIBRARY, 'browse');
	}

	// The URL carries the folder's `coverVersion`, and a new cover gets a new version, so the browser may
	// keep each version; errors are never kept (see keepFile).
	@Get('library/folders/:id/cover')
	@Header('Cache-Control', NO_STORE)
	async libraryCover(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.assets.openFolderCover(LIBRARY, id);

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}

	@Get('my-assets')
	@Header('Cache-Control', 'private, no-store')
	myAssets(@Request() req: Req) {
		return this.assets.tree(mine(req), 'owner');
	}

	@Post('my-assets')
	@Header('Cache-Control', 'private, no-store')
	@UseInterceptors(pictureUpload())
	upload(@Request() req: Req, @Body() dto: UploadPictureDto, @UploadedFile() file?: UploadedAssetFile) {
		return this.assets.uploadPicture(mine(req), req.user.id, dto, file);
	}

	@Patch('my-assets/:id')
	@Header('Cache-Control', 'private, no-store')
	update(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAssetDto) {
		return this.assets.updateAsset(mine(req), id, dto);
	}

	@Delete('my-assets/:id')
	@Header('Cache-Control', 'private, no-store')
	remove(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.assets.removeOwn(mine(req), id);
	}

	@Post('my-folders')
	@Header('Cache-Control', 'private, no-store')
	createFolder(@Request() req: Req, @Body() dto: CreateFolderDto) {
		return this.assets.createFolder(mine(req), dto);
	}

	@Patch('my-folders/:id')
	@Header('Cache-Control', 'private, no-store')
	updateFolder(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFolderDto) {
		return this.assets.updateFolder(mine(req), id, dto);
	}

	@Delete('my-folders/:id')
	@Header('Cache-Control', 'private, no-store')
	deleteFolder(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.assets.deleteFolder(mine(req), id);
	}

	// A file never changes, so the browser may keep it; errors are never kept (see keepFile).
	@Get('assets/:id/file')
	@Header('Cache-Control', NO_STORE)
	async file(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.assets.openFile(id, { userId: req.user.id });

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}
}
