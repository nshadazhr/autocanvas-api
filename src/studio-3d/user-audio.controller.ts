import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	Param,
	ParseUUIDPipe,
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
import { Studio3dEnabledGuard } from './studio-3d-enabled.guard.js';
import type { UploadedAudioFile } from './audio-files.js';
import { ImportAudioDto } from './dto/project.dto.js';
import { UserAudioService } from './user-audio.service.js';

/** Hard transport cap; the per-file limit comes from the `studio-3d` runtime settings. */
const TRANSPORT_LIMIT_BYTES = 64 * 1024 * 1024;

type Req = { user: { id: number } };

/** The signed-in user's audio library, shared by all of their 3D Studio projects. */
@Controller('user-audio')
@UseGuards(AuthGuard, Studio3dEnabledGuard)
export class UserAudioController {
	constructor(private readonly library: UserAudioService) {}

	@Get()
	@Header('Cache-Control', 'private, no-store')
	list(@Request() req: Req) {
		return this.library.list(req.user.id);
	}

	@Get('removed')
	@Header('Cache-Control', 'private, no-store')
	listRemoved(@Request() req: Req) {
		return this.library.listRemoved(req.user.id);
	}

	@Post()
	@Header('Cache-Control', 'private, no-store')
	@UseInterceptors(
		FileInterceptor('file', { limits: { fileSize: TRANSPORT_LIMIT_BYTES, files: 1, fields: 2, parts: 3 } })
	)
	upload(@Request() req: Req, @UploadedFile() file: UploadedAudioFile | undefined) {
		return this.library.upload(req.user.id, file);
	}

	@Post('import')
	@Header('Cache-Control', 'private, no-store')
	importAudio(@Request() req: Req, @Body() dto: ImportAudioDto) {
		return this.library.importAudio(req.user.id, dto);
	}

	// A stored file never changes, so the browser may keep it; errors are never kept (see keepFile).
	@Get(':id')
	@Header('Cache-Control', NO_STORE)
	async open(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.library.open(req.user.id, id);

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}

	@Get(':id/usage')
	@Header('Cache-Control', 'private, no-store')
	usage(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.library.usage(req.user.id, id);
	}

	@Post(':id/restore')
	@Header('Cache-Control', 'private, no-store')
	restore(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.library.restore(req.user.id, id);
	}

	@Delete(':id')
	@Header('Cache-Control', 'private, no-store')
	remove(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.library.remove(req.user.id, id);
	}
}
