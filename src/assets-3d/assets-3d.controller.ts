import {
	BadRequestException,
	Controller,
	Get,
	Header,
	Param,
	ParseUUIDPipe,
	Query,
	Res,
	StreamableFile,
	UseGuards
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { keepFile, NO_STORE } from '../storage/file-cache.js';
import { Studio3dEnabledGuard } from '../studio-3d/studio-3d-enabled.guard.js';
import { Assets3dService } from './assets-3d.service.js';
import { ASSET_TYPES } from './dto/create-asset.dto.js';

/** Library reads for signed-in users. Drafts are never visible here. */
@Controller('assets-3d')
@UseGuards(AuthGuard, Studio3dEnabledGuard)
export class Assets3dController {
	constructor(private readonly assets: Assets3dService) {}

	@Get()
	@Header('Cache-Control', 'private, no-cache')
	catalog(@Query('type') type?: string) {
		if (type !== undefined && !(ASSET_TYPES as readonly string[]).includes(type))
			throw new BadRequestException('Invalid asset type');

		return this.assets.catalog(type);
	}

	@Get(':id')
	@Header('Cache-Control', 'private, no-cache')
	get(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.getForUser(id);
	}

	// A version's file never changes, so the browser may keep it; errors are never kept (see keepFile).
	@Get(':id/file')
	@Header('Cache-Control', NO_STORE)
	async file(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.assets.openModel(id, false);

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}

	@Get(':id/thumbnail')
	@Header('Cache-Control', NO_STORE)
	async thumbnail(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
		const { file, contentType } = await this.assets.openThumbnail(id, false);

		keepFile(res);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}
}
