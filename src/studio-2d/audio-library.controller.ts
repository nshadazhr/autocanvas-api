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
import { AudioLibraryEnabledGuard } from './audio-library-enabled.guard.js';
import { CreateFolderDto, UpdateAssetDto, UpdateFolderDto, UploadAudioDto } from './dto/asset-library.dto.js';

type Req = { user: { id: number } };

/** Hard transport cap; the configured limit comes from the `audio-library` runtime settings. */
export const AUDIO_TRANSPORT_LIMIT_BYTES = 50 * 1024 * 1024;

export const audioUpload = () =>
	FileInterceptor('file', { limits: { fileSize: AUDIO_TRANSPORT_LIMIT_BYTES, files: 1, fields: 8, parts: 9 } });

const LIBRARY: Library = { ownerId: null, space: 'AUDIO' };
const mine = (req: Req): Library => ({ ownerId: req.user.id, space: 'AUDIO' });

/**
 * The shared Audio area for signed-in users of either studio: the admin audio Library (read-only,
 * published files) and the user's own audio (folders and uploads, private to them).
 */
@Controller('audio-library')
@UseGuards(AuthGuard, AudioLibraryEnabledGuard)
export class AudioLibraryController {
	constructor(private readonly assets: AssetLibraryService) {}

	@Get('library')
	@Header('Cache-Control', 'private, no-cache')
	library() {
		return this.assets.tree(LIBRARY, 'browse');
	}

	// The URL carries the folder's `coverVersion`, so the browser may keep each version (see keepFile).
	@Get('library/folders/:id/cover')
	@Header('Cache-Control', NO_STORE)
	async libraryCover(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.assets.openFolderCover(LIBRARY, id);

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}

	@Get('my-audio')
	@Header('Cache-Control', 'private, no-store')
	myAudio(@Request() req: Req) {
		return this.assets.tree(mine(req), 'owner');
	}

	@Post('my-audio')
	@Header('Cache-Control', 'private, no-store')
	@UseInterceptors(audioUpload())
	upload(@Request() req: Req, @Body() dto: UploadAudioDto, @UploadedFile() file?: UploadedAssetFile) {
		return this.assets.uploadAudio(mine(req), req.user.id, dto, file);
	}

	@Patch('my-audio/:id')
	@Header('Cache-Control', 'private, no-store')
	update(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAssetDto) {
		return this.assets.updateAsset(mine(req), id, dto);
	}

	@Delete('my-audio/:id')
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
	@Get('files/:id')
	@Header('Cache-Control', NO_STORE)
	async file(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.assets.openFile(id, { userId: req.user.id }, 'AUDIO');

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}
}
