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
	Req,
	StreamableFile,
	UploadedFile,
	UseGuards,
	UseInterceptors
} from '@nestjs/common';
import { AdminAuthGuard } from '../auth/auth.guard.js';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { pictureUpload } from '../studio-2d/asset-library.controller.js';
import { AssetLibraryService, type Library, type UploadedAssetFile } from '../studio-2d/asset-library.service.js';
import { audioUpload } from '../studio-2d/audio-library.controller.js';
import {
	CreateFolderDto,
	UpdateAssetDto,
	UpdateFolderDto,
	UploadAudioDto
} from '../studio-2d/dto/asset-library.dto.js';

const LIBRARY: Library = { ownerId: null, space: 'AUDIO' };

/** Super Admin management of the shared audio Library: folders and audio files every user can browse. */
@Controller('admin/audio-library')
@UseGuards(AuthOriginGuard, AdminAuthGuard, SuperAdminGuard)
export class AdminAudioLibraryController {
	constructor(private readonly assets: AssetLibraryService) {}

	@Get('library')
	@Header('Cache-Control', 'private, no-store')
	library() {
		return this.assets.tree(LIBRARY, 'admin');
	}

	@Post('folders')
	@Header('Cache-Control', 'private, no-store')
	createFolder(@Body() dto: CreateFolderDto) {
		return this.assets.createFolder(LIBRARY, dto);
	}

	@Patch('folders/:id')
	@Header('Cache-Control', 'private, no-store')
	updateFolder(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFolderDto) {
		return this.assets.updateFolder(LIBRARY, id, dto);
	}

	@Delete('folders/:id')
	@Header('Cache-Control', 'private, no-store')
	deleteFolder(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.deleteFolder(LIBRARY, id);
	}

	// Folder covers are pictures, with the same checks as picture uploads.
	@Post('folders/:id/cover')
	@Header('Cache-Control', 'private, no-store')
	@UseInterceptors(pictureUpload())
	setCover(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: UploadedAssetFile) {
		return this.assets.setFolderCover(LIBRARY, id, file);
	}

	@Delete('folders/:id/cover')
	@Header('Cache-Control', 'private, no-store')
	removeCover(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.removeFolderCover(LIBRARY, id);
	}

	@Get('folders/:id/cover')
	@Header('Cache-Control', 'private, no-store')
	async cover(@Param('id', ParseUUIDPipe) id: string) {
		const { file, contentType } = await this.assets.openFolderCover(LIBRARY, id);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}

	@Post('assets')
	@Header('Cache-Control', 'private, no-store')
	@UseInterceptors(audioUpload())
	upload(
		@Req() req: { user: { id: number } },
		@Body() dto: UploadAudioDto,
		@UploadedFile() file?: UploadedAssetFile
	) {
		return this.assets.uploadAudio(LIBRARY, req.user.id, dto, file);
	}

	@Patch('assets/:id')
	@Header('Cache-Control', 'private, no-store')
	update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAssetDto) {
		return this.assets.updateAsset(LIBRARY, id, dto);
	}

	@Post('assets/:id/publish')
	@Header('Cache-Control', 'private, no-store')
	publish(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.publish(LIBRARY, id);
	}

	@Post('assets/:id/retire')
	@Header('Cache-Control', 'private, no-store')
	retire(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.retire(LIBRARY, id);
	}

	@Delete('assets/:id')
	@Header('Cache-Control', 'private, no-store')
	remove(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.removeDraft(LIBRARY, id);
	}

	@Get('assets/:id/file')
	@Header('Cache-Control', 'private, no-store')
	async file(@Param('id', ParseUUIDPipe) id: string) {
		const { file, contentType } = await this.assets.openFile(id, { admin: true }, 'AUDIO');

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}
}
