import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	Get,
	Header,
	Param,
	ParseUUIDPipe,
	Post,
	Query,
	Req,
	StreamableFile,
	UploadedFiles,
	UseGuards,
	UseInterceptors
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { AdminAuthGuard } from '../auth/auth.guard.js';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { Assets3dService, type UploadedAssetFile } from '../assets-3d/assets-3d.service.js';
import { ASSET_TYPES, CreateAssetDto } from '../assets-3d/dto/create-asset.dto.js';

/** Hard transport cap; the per-type limit comes from the `assets-3d` runtime settings. */
const TRANSPORT_LIMIT_BYTES = 64 * 1024 * 1024;
const STATUSES = ['DRAFT', 'PUBLISHED', 'RETIRED'];

@Controller('admin/assets-3d')
@UseGuards(AuthOriginGuard, AdminAuthGuard, SuperAdminGuard)
export class AdminAssets3dController {
	constructor(private readonly assets: Assets3dService) {}

	@Post()
	@Header('Cache-Control', 'private, no-store')
	@UseInterceptors(
		FileFieldsInterceptor(
			[
				{ name: 'file', maxCount: 1 },
				{ name: 'thumbnail', maxCount: 1 }
			],
			{ limits: { fileSize: TRANSPORT_LIMIT_BYTES, files: 2, fields: 10, parts: 12 } }
		)
	)
	create(
		@Req() req: { user: { id: number } },
		@Body() dto: CreateAssetDto,
		@UploadedFiles() files: { file?: UploadedAssetFile[]; thumbnail?: UploadedAssetFile[] }
	) {
		return this.assets.create(req.user.id, dto, files ?? {});
	}

	@Get()
	@Header('Cache-Control', 'private, no-store')
	list(@Query('type') type?: string, @Query('status') status?: string, @Query('page') rawPage = '1') {
		const page = Number(rawPage);

		if (
			(type !== undefined && !(ASSET_TYPES as readonly string[]).includes(type)) ||
			(status !== undefined && !STATUSES.includes(status)) ||
			!Number.isSafeInteger(page) ||
			page < 1 ||
			page > 10000
		)
			throw new BadRequestException('Invalid asset filter');

		return this.assets.listForAdmin({ type, status, page });
	}

	@Get(':id')
	@Header('Cache-Control', 'private, no-store')
	get(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.getForAdmin(id);
	}

	@Post(':id/publish')
	@Header('Cache-Control', 'private, no-store')
	publish(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.publish(id);
	}

	@Post(':id/retire')
	@Header('Cache-Control', 'private, no-store')
	retire(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.retire(id);
	}

	@Delete(':id')
	@Header('Cache-Control', 'private, no-store')
	remove(@Param('id', ParseUUIDPipe) id: string) {
		return this.assets.removeDraft(id);
	}

	@Get(':id/file')
	@Header('Cache-Control', 'private, no-store')
	async file(@Param('id', ParseUUIDPipe) id: string) {
		const { file, contentType } = await this.assets.openModel(id, true);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}

	@Get(':id/thumbnail')
	@Header('Cache-Control', 'private, no-store')
	async thumbnail(@Param('id', ParseUUIDPipe) id: string) {
		const { file, contentType } = await this.assets.openThumbnail(id, true);

		return new StreamableFile(file.stream, { type: contentType, length: file.size });
	}
}
