import { createHash } from 'node:crypto';
import {
	BadRequestException,
	ConflictException,
	Injectable,
	NotFoundException,
	PayloadTooLargeException
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { Asset3d, Asset3dStatus, Asset3dType } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import { evaluateAsset, limitsFromSettings, type AssetCheck } from './asset-spec.js';
import type { CreateAssetDto } from './dto/create-asset.dto.js';
import { GlbParseError, parseGlb, type GlbInfo } from './glb-parser.js';

export interface UploadedAssetFile {
	buffer: Buffer;
	originalname: string;
	mimetype: string;
	size: number;
}

export const GLB_CONTENT_TYPE = 'model/gltf-binary';
const THUMBNAIL_MAX_BYTES = 512 * 1024;
const MAX_TAGS = 10;
const LIST_PAGE_SIZE = 50;
const CATALOG_LIMIT = 2000;

interface StoredMetadata {
	info: Omit<GlbInfo, 'nodeNames' | 'boneNames'> & { boneCount: number };
	checks: AssetCheck[];
	originalName: string;
	thumbnail?: { contentType: string; size: number };
}

function slugify(name: string) {
	return name
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 60);
}

function thumbnailType(bytes: Buffer): { contentType: string; extension: string } | null {
	if (bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47) return { contentType: 'image/png', extension: 'png' };
	if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
		return { contentType: 'image/jpeg', extension: 'jpg' };
	if (
		bytes.length > 12 &&
		bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
		bytes.subarray(8, 12).toString('latin1') === 'WEBP'
	)
		return { contentType: 'image/webp', extension: 'webp' };

	return null;
}

function parseTags(value?: string) {
	const tags = [
		...new Set(
			(value ?? '')
				.split(',')
				.map(tag => tag.trim().toLowerCase())
				.filter(Boolean)
		)
	];

	if (tags.length > MAX_TAGS || tags.some(tag => tag.length > 30))
		throw new BadRequestException({
			code: 'INVALID_TAGS',
			message: `Use at most ${MAX_TAGS} tags of up to 30 characters.`
		});

	return tags;
}

@Injectable()
export class Assets3dService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly storage: StorageService,
		private readonly settings: AppSettingsService
	) {}

	private metadata(asset: Asset3d) {
		return asset.metadata as unknown as StoredMetadata;
	}

	private summary(asset: Asset3d) {
		const { info } = this.metadata(asset);

		return {
			triangleCount: info.triangleCount,
			height: info.height,
			clipNames: info.clipNames,
			morphTargetCount: info.morphTargetNames.length
		};
	}

	/** Public catalog entry. Storage locations are never exposed. */
	toCatalogDto(asset: Asset3d) {
		return {
			id: asset.id,
			type: asset.type,
			slug: asset.slug,
			version: asset.version,
			name: asset.name,
			category: asset.category,
			tags: asset.tags,
			placement: asset.placement,
			fileSize: asset.fileSize,
			hasThumbnail: Boolean(asset.thumbnailLocation),
			summary: this.summary(asset)
		};
	}

	toAdminDto(asset: Asset3d) {
		const metadata = this.metadata(asset);

		return {
			...this.toCatalogDto(asset),
			status: asset.status,
			fileSha256: asset.fileSha256,
			originalName: metadata.originalName,
			checks: metadata.checks,
			createdAt: asset.createdAt,
			updatedAt: asset.updatedAt,
			publishedAt: asset.publishedAt
		};
	}

	async limits() {
		return limitsFromSettings((await this.settings.section('assets-3d')).values);
	}

	async create(
		userId: number,
		dto: CreateAssetDto,
		files: { file?: UploadedAssetFile[]; thumbnail?: UploadedAssetFile[] }
	) {
		const model = files.file?.[0];

		if (!model) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'A .glb file is required.' });

		const type: Asset3dType = dto.type;
		const slug = dto.slug ?? slugify(dto.name);

		if (!/^[a-z0-9][a-z0-9_]{0,59}$/.test(slug))
			throw new BadRequestException({
				code: 'INVALID_SLUG',
				message: 'The name does not produce a usable identifier; set a slug.'
			});

		const limits = await this.limits();

		if (model.buffer.length > limits.maxFileBytes[type])
			throw new PayloadTooLargeException({
				code: 'FILE_TOO_LARGE',
				message: `The file exceeds the ${Math.round(limits.maxFileBytes[type] / (1024 * 1024))} MB limit for this asset type.`
			});

		let info: GlbInfo;

		try {
			info = parseGlb(model.buffer);
		} catch (error) {
			if (error instanceof GlbParseError)
				throw new BadRequestException({ code: error.code, message: error.message });
			throw error;
		}

		const checks = evaluateAsset(type, info, model.buffer.length, limits);

		if (checks.some(check => check.status === 'fail'))
			throw new BadRequestException({
				code: 'ASSET_INVALID',
				message: 'The model does not meet the asset specification.',
				checks
			});

		const tags = parseTags(dto.tags);
		const placement = type === 'PROP' ? (dto.placement ?? 'scene') : null;

		if (type !== 'PROP' && dto.placement)
			throw new BadRequestException({ code: 'INVALID_PLACEMENT', message: 'Placement applies to props only.' });

		const thumbnailFile = files.thumbnail?.[0];
		const thumbnail = thumbnailFile ? thumbnailType(thumbnailFile.buffer) : null;

		if (thumbnailFile && (!thumbnail || thumbnailFile.buffer.length > THUMBNAIL_MAX_BYTES))
			throw new BadRequestException({
				code: 'INVALID_THUMBNAIL',
				message: 'The thumbnail must be a PNG, JPEG or WebP image of at most 512 KB.'
			});

		const latest = await this.prisma.asset3d.aggregate({ where: { type, slug }, _max: { version: true } });
		const version = (latest._max.version ?? 0) + 1;
		const prefix = `3d-assets/${type.toLowerCase()}/${slug}/v${version}`;
		const uploaded: string[] = [];

		try {
			const fileLocation = await this.storage.upload({
				key: `${prefix}/${slug}.glb`,
				buffer: model.buffer,
				contentType: GLB_CONTENT_TYPE
			});

			uploaded.push(fileLocation);

			let thumbnailLocation: string | null = null;

			if (thumbnailFile && thumbnail) {
				thumbnailLocation = await this.storage.upload({
					key: `${prefix}/thumbnail.${thumbnail.extension}`,
					buffer: thumbnailFile.buffer,
					contentType: thumbnail.contentType
				});
				uploaded.push(thumbnailLocation);
			}

			const metadata: StoredMetadata = {
				info: {
					triangleCount: info.triangleCount,
					materialCount: info.materialCount,
					imageCount: info.imageCount,
					maxTextureSize: info.maxTextureSize,
					hasMesh: info.hasMesh,
					height: info.height,
					minY: info.minY,
					clipNames: info.clipNames,
					morphTargetNames: info.morphTargetNames,
					boneCount: info.boneNames.length
				},
				checks,
				originalName: model.originalname.slice(0, 160),
				...(thumbnail && thumbnailFile
					? { thumbnail: { contentType: thumbnail.contentType, size: thumbnailFile.buffer.length } }
					: {})
			};

			const asset = await this.prisma.$transaction(async tx => {
				for (const location of uploaded) await this.storage.confirmUpload(tx, location);

				return tx.asset3d.create({
					data: {
						type,
						slug,
						version,
						name: dto.name.trim(),
						category: dto.category?.trim() || null,
						tags,
						placement,
						fileLocation,
						fileSize: model.buffer.length,
						fileSha256: createHash('sha256').update(model.buffer).digest('hex'),
						thumbnailLocation,
						metadata: metadata as unknown as Prisma.InputJsonValue,
						createdById: userId
					}
				});
			});

			return this.toAdminDto(asset);
		} catch (error) {
			await Promise.all(uploaded.map(location => this.storage.delete(location).catch(() => undefined)));

			if ((error as { code?: string })?.code === 'P2002')
				throw new ConflictException({
					code: 'VERSION_CONFLICT',
					message: 'Another upload of this asset was saved first. Try again.'
				});

			throw error;
		}
	}

	async listForAdmin(filter: { type?: string; status?: string; page: number }) {
		const where: Prisma.Asset3dWhereInput = {};

		if (filter.type) where.type = filter.type as Asset3dType;
		if (filter.status) where.status = filter.status as Asset3dStatus;

		const [rows, total] = await Promise.all([
			this.prisma.asset3d.findMany({
				where,
				orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
				skip: (filter.page - 1) * LIST_PAGE_SIZE,
				take: LIST_PAGE_SIZE
			}),
			this.prisma.asset3d.count({ where })
		]);

		return { items: rows.map(row => this.toAdminDto(row)), total, page: filter.page, pageSize: LIST_PAGE_SIZE };
	}

	private async find(id: string) {
		const asset = await this.prisma.asset3d.findUnique({ where: { id } });

		if (!asset) throw new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'Asset not found.' });

		return asset;
	}

	async getForAdmin(id: string) {
		return this.toAdminDto(await this.find(id));
	}

	async publish(id: string) {
		const asset = await this.find(id);

		if (asset.status === 'PUBLISHED') return this.toAdminDto(asset);

		return this.toAdminDto(
			await this.prisma.asset3d.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date() } })
		);
	}

	/** A retired version leaves the catalog but stays downloadable for projects that already use it. */
	async retire(id: string) {
		const asset = await this.find(id);

		if (asset.status !== 'PUBLISHED')
			throw new ConflictException({ code: 'NOT_PUBLISHED', message: 'Only a published asset can be retired.' });

		return this.toAdminDto(await this.prisma.asset3d.update({ where: { id }, data: { status: 'RETIRED' } }));
	}

	async removeDraft(id: string) {
		const asset = await this.find(id);

		if (asset.status !== 'DRAFT')
			throw new ConflictException({
				code: 'NOT_DRAFT',
				message: 'Only a draft can be deleted; retire a published asset instead.'
			});

		const deleted = await this.prisma.asset3d.deleteMany({ where: { id, status: 'DRAFT' } });

		if (deleted.count !== 1)
			throw new ConflictException({ code: 'NOT_DRAFT', message: 'The asset changed state and was not deleted.' });

		for (const location of [asset.fileLocation, asset.thumbnailLocation]) {
			if (location) await this.storage.delete(location).catch(() => undefined);
		}

		return { deleted: true };
	}

	/** Latest published version of each asset, optionally for one type. */
	async catalog(type?: string) {
		const rows = await this.prisma.asset3d.findMany({
			where: { status: 'PUBLISHED', ...(type ? { type: type as Asset3dType } : {}) },
			orderBy: [{ version: 'desc' }, { id: 'asc' }],
			take: CATALOG_LIMIT
		});
		const latest = new Map<string, Asset3d>();

		for (const row of rows) {
			const key = `${row.type}:${row.slug}`;

			if (!latest.has(key)) latest.set(key, row);
		}

		return [...latest.values()].sort((a, b) => a.name.localeCompare(b.name)).map(row => this.toCatalogDto(row));
	}

	/** A specific version, for projects that reference it. Drafts are never visible to users. */
	async getForUser(id: string) {
		const asset = await this.find(id);

		if (asset.status === 'DRAFT')
			throw new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'Asset not found.' });

		return this.toCatalogDto(asset);
	}

	async openModel(id: string, admin: boolean) {
		const asset = await this.find(id);

		if (!admin && asset.status === 'DRAFT')
			throw new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'Asset not found.' });

		return { asset, file: await this.storage.getFile(asset.fileLocation), contentType: GLB_CONTENT_TYPE };
	}

	async openThumbnail(id: string, admin: boolean) {
		const asset = await this.find(id);

		if ((!admin && asset.status === 'DRAFT') || !asset.thumbnailLocation)
			throw new NotFoundException({ code: 'THUMBNAIL_NOT_FOUND', message: 'Thumbnail not found.' });

		return {
			asset,
			file: await this.storage.getFile(asset.thumbnailLocation),
			contentType: this.metadata(asset).thumbnail?.contentType ?? 'application/octet-stream'
		};
	}
}
