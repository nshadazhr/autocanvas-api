import { createHash } from 'node:crypto';
import {
	BadRequestException,
	ConflictException,
	Injectable,
	NotFoundException,
	PayloadTooLargeException
} from '@nestjs/common';
import { Prisma, type Asset, type AssetFolder, type AssetSpace } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import { audioName, audioType, tooLarge } from '../studio-3d/audio-files.js';
import type {
	CreateFolderDto,
	UpdateAssetDto,
	UpdateFolderDto,
	UploadAudioDto,
	UploadPictureDto
} from './dto/asset-library.dto.js';
import { PictureError, readPictureInfo } from './picture-info.js';
import { studioLimits } from './project-document.js';

export interface UploadedAssetFile {
	buffer: Buffer;
	originalname: string;
	mimetype: string;
	size: number;
}

/**
 * Whose files these are: the admin Library (`ownerId` null) or one user's My Assets, inside one area
 * (2D, 3D or audio). Every query below is limited to one library, so a user never reaches another
 * user's folders or files.
 */
export interface Library {
	ownerId: number | null;
	space: AssetSpace;
}

/** How a library is shown: to the Super Admin, to its owner, or to users browsing the admin Library. */
export type LibraryView = 'admin' | 'owner' | 'browse';

/** Who opens a file: the Super Admin (any file) or a signed-in user. */
export type FileAccess = { admin: true } | { userId: number };

/** Library folders can nest this deep; the user limit is a runtime setting. */
export const LIBRARY_FOLDER_DEPTH = 10;

const MAX_TAGS = 10;
const TREE_LIMIT = 5000;

const notFound = () => new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'File not found.' });
const folderNotFound = () => new NotFoundException({ code: 'FOLDER_NOT_FOUND', message: 'Folder not found.' });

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

function nameTaken(error: unknown) {
	if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
		return new ConflictException({
			code: 'FOLDER_NAME_TAKEN',
			message: 'A folder with this name already exists here.'
		});

	return error;
}

const ownerFilter = (library: Library) => ({ ownerId: library.ownerId, space: library.space });

/**
 * Reads the `audio-library` runtime section (shared by both studios), falling back per field to the
 * defaults. The user fields replace the 2D ones for the Audio area.
 */
export function audioLibraryLimits(values: Record<string, unknown>) {
	const pick = (key: string, fallback: number) => {
		const value = values[key];

		return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
	};

	return {
		maxAudioBytes: pick('maxAudioFileMb', 20) * 1024 * 1024,
		maxUserFolderDepth: Math.min(10, pick('maxUserFolderDepth', 2)),
		maxUserFolders: pick('maxUserFolders', 100),
		maxUserAssets: pick('maxUserFiles', 200),
		maxUserStorageBytes: pick('maxUserStorageMb', 500) * 1024 * 1024
	};
}

type Limits = ReturnType<typeof studioLimits> & { maxAudioBytes: number };

const wrongArea = () =>
	new BadRequestException({ code: 'WRONG_AREA', message: 'This kind of file cannot be stored here.' });

/** Longest audio length the uploader's browser may report, in milliseconds (6 hours). */
const MAX_DURATION_MS = 6 * 60 * 60 * 1000;

/**
 * The asset library: folders and uploaded files of the admin Library and of each user's My Assets. Both
 * use the same tables and the same code; only who may change what differs. Pictures go into the 2D
 * area and audio into the Audio area (shared by both studios); video comes with the feature that uses it.
 */
@Injectable()
export class AssetLibraryService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly storage: StorageService,
		private readonly settings: AppSettingsService
	) {}

	/**
	 * Limits for one area. Picture limits (also used for folder covers) come from `studio-2d`; the Audio
	 * area takes its upload size and per-user limits from `audio-library`.
	 */
	private async limits(space: AssetSpace = 'STUDIO_2D'): Promise<Limits> {
		const studio = studioLimits((await this.settings.section('studio-2d')).values);

		if (space !== 'AUDIO') return { ...studio, maxAudioBytes: 0 };

		return { ...studio, ...audioLibraryLimits((await this.settings.section('audio-library')).values) };
	}

	/** `coverVersion` changes with every new cover, so clients can cache a cover by folder and version. */
	toFolderDto(folder: AssetFolder) {
		return {
			id: folder.id,
			parentId: folder.parentId,
			name: folder.name,
			sortOrder: folder.sortOrder,
			coverVersion: folder.coverLocation && folder.coverUpdatedAt ? folder.coverUpdatedAt.getTime() : null
		};
	}

	/** A file as users see it. Storage locations are never exposed. */
	toAssetDto(asset: Asset) {
		return {
			id: asset.id,
			kind: asset.kind,
			imageRole: asset.imageRole,
			name: asset.name,
			tags: asset.tags,
			folderId: asset.folderId,
			width: asset.width,
			height: asset.height,
			durationMs: asset.durationMs,
			fileSize: asset.fileSize
		};
	}

	toAdminAssetDto(asset: Asset) {
		return {
			...this.toAssetDto(asset),
			status: asset.status,
			contentType: asset.contentType,
			fileSha256: asset.fileSha256,
			originalName: asset.originalName,
			createdAt: asset.createdAt,
			updatedAt: asset.updatedAt,
			publishedAt: asset.publishedAt
		};
	}

	/**
	 * Every folder and file of a library. Users browsing the admin Library see published files only, and
	 * folders without a published file somewhere inside are left out. Owners see their files that are
	 * not deleted.
	 */
	async tree(library: Library, view: LibraryView) {
		const [folders, assets] = await Promise.all([
			this.prisma.assetFolder.findMany({
				where: ownerFilter(library),
				orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }]
			}),
			this.prisma.asset.findMany({
				where: {
					...ownerFilter(library),
					deletedAt: null,
					...(view === 'browse' ? { status: 'PUBLISHED' as const } : {})
				},
				orderBy: [{ name: 'asc' }, { id: 'asc' }],
				take: TREE_LIMIT
			})
		]);

		let shown = folders;

		if (view === 'browse') {
			const parents = new Map(folders.map(folder => [folder.id, folder.parentId]));
			const filled = new Set<string>();

			for (const asset of assets) {
				let id = asset.folderId;

				while (id && !filled.has(id)) {
					filled.add(id);
					id = parents.get(id) ?? null;
				}
			}

			shown = folders.filter(folder => filled.has(folder.id));
		}

		return {
			folders: shown.map(folder => this.toFolderDto(folder)),
			assets: assets.map(asset => (view === 'admin' ? this.toAdminAssetDto(asset) : this.toAssetDto(asset)))
		};
	}

	// ---------------------------------------------------------------- folders

	private async libraryFolders(library: Library) {
		return this.prisma.assetFolder.findMany({
			where: ownerFilter(library),
			select: { id: true, parentId: true }
		});
	}

	private async maxDepth(library: Library) {
		return library.ownerId === null ? LIBRARY_FOLDER_DEPTH : (await this.limits(library.space)).maxUserFolderDepth;
	}

	private async findFolder(library: Library, id: string) {
		const folder = await this.prisma.assetFolder.findFirst({ where: { id, ...ownerFilter(library) } });

		if (!folder) throw folderNotFound();

		return folder;
	}

	/** A folder id given by the client, checked to belong to this library; null is the top level. */
	private async folderIn(library: Library, id: string | null | undefined) {
		if (!id) return null;

		await this.findFolder(library, id);

		return id;
	}

	async createFolder(library: Library, dto: CreateFolderDto) {
		const name = dto.name.trim();

		if (!name) throw new BadRequestException({ code: 'NAME_REQUIRED', message: 'Name the folder.' });

		const folders = await this.libraryFolders(library);
		const parentId = await this.folderIn(library, dto.parentId);

		if (library.ownerId !== null) {
			const { maxUserFolders } = await this.limits(library.space);

			if (folders.length >= maxUserFolders)
				throw new ConflictException({
					code: 'FOLDER_LIMIT',
					message: `You can have at most ${maxUserFolders} folders.`,
					limit: maxUserFolders
				});
		}

		const depth = await this.maxDepth(library);

		if (depthOf(folders, parentId) + 1 > depth)
			throw new BadRequestException({
				code: 'FOLDER_TOO_DEEP',
				message: `Folders can be nested at most ${depth} levels deep.`,
				limit: depth
			});

		try {
			const folder = await this.prisma.assetFolder.create({
				data: { ...ownerFilter(library), parentId, name, sortOrder: siblings(folders, parentId) }
			});

			return this.toFolderDto(folder);
		} catch (error) {
			throw nameTaken(error);
		}
	}

	/** Rename a folder or move it (with everything inside) under another folder of the same library. */
	async updateFolder(library: Library, id: string, dto: UpdateFolderDto) {
		const folder = await this.findFolder(library, id);
		const data: Prisma.AssetFolderUpdateInput = {};

		if (dto.name !== undefined) {
			const name = dto.name.trim();

			if (!name) throw new BadRequestException({ code: 'NAME_REQUIRED', message: 'Name the folder.' });

			data.name = name;
		}

		if (dto.parentId !== undefined && dto.parentId !== folder.parentId) {
			const folders = await this.libraryFolders(library);
			const parentId = await this.folderIn(library, dto.parentId);

			// A folder cannot go inside itself or one of its own folders.
			for (let at = parentId; at; at = folders.find(row => row.id === at)?.parentId ?? null)
				if (at === id)
					throw new BadRequestException({
						code: 'FOLDER_CYCLE',
						message: 'A folder cannot be moved into itself or one of its folders.'
					});

			const depth = await this.maxDepth(library);

			if (depthOf(folders, parentId) + heightOf(folders, id) > depth)
				throw new BadRequestException({
					code: 'FOLDER_TOO_DEEP',
					message: `Folders can be nested at most ${depth} levels deep.`,
					limit: depth
				});

			data.parent = parentId ? { connect: { id: parentId } } : { disconnect: true };
			data.sortOrder = siblings(folders, parentId);
		}

		try {
			return this.toFolderDto(await this.prisma.assetFolder.update({ where: { id }, data }));
		} catch (error) {
			throw nameTaken(error);
		}
	}

	/** Only an empty folder can be deleted: no folders and no files inside (retired files count). */
	async deleteFolder(library: Library, id: string) {
		await this.findFolder(library, id);

		const [children, files] = await Promise.all([
			this.prisma.assetFolder.count({ where: { parentId: id } }),
			this.prisma.asset.count({ where: { folderId: id } })
		]);

		if (children > 0 || files > 0)
			throw new ConflictException({
				code: 'FOLDER_NOT_EMPTY',
				message: 'Move or delete what is inside the folder first.'
			});

		const removed = await this.prisma.assetFolder.delete({ where: { id } });

		if (removed.coverLocation) await this.storage.delete(removed.coverLocation).catch(() => undefined);

		return { deleted: true };
	}

	/** Sets or replaces a folder's cover picture (same checks as picture uploads); the old file is deleted. */
	async setFolderCover(library: Library, id: string, file?: UploadedAssetFile) {
		if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'A picture file is required.' });

		const folder = await this.findFolder(library, id);
		const info = this.checkPicture(file, await this.limits(library.space));
		const sha256 = createHash('sha256').update(file.buffer).digest('hex');
		const location = await this.storage.upload({
			key: `assets/${library.space.toLowerCase()}/folder-cover/${sha256.slice(0, 16)}-${Date.now().toString(36)}.${info.extension}`,
			buffer: file.buffer,
			contentType: info.contentType
		});
		let updated;

		try {
			updated = await this.prisma.$transaction(async tx => {
				await this.storage.confirmUpload(tx, location);

				return tx.assetFolder.update({
					where: { id },
					data: { coverLocation: location, coverContentType: info.contentType, coverUpdatedAt: new Date() }
				});
			});
		} catch (error) {
			await this.storage.delete(location).catch(() => undefined);
			throw error;
		}

		if (folder.coverLocation) await this.storage.delete(folder.coverLocation).catch(() => undefined);

		return this.toFolderDto(updated);
	}

	/** Removes a folder's cover picture; the folder then shows the default card. */
	async removeFolderCover(library: Library, id: string) {
		const folder = await this.findFolder(library, id);

		if (!folder.coverLocation) return this.toFolderDto(folder);

		const updated = await this.prisma.assetFolder.update({
			where: { id },
			data: { coverLocation: null, coverContentType: null, coverUpdatedAt: null }
		});

		await this.storage.delete(folder.coverLocation).catch(() => undefined);

		return this.toFolderDto(updated);
	}

	/** A folder's cover picture; 404 `COVER_NOT_FOUND` when the folder has none. */
	async openFolderCover(library: Library, id: string) {
		const folder = await this.findFolder(library, id);

		if (!folder.coverLocation)
			throw new NotFoundException({ code: 'COVER_NOT_FOUND', message: 'This folder has no cover.' });

		return {
			file: await this.storage.getFile(folder.coverLocation),
			contentType: folder.coverContentType ?? 'application/octet-stream'
		};
	}

	/** Checks a picture's size and format from its bytes and returns what was read. */
	private checkPicture(file: UploadedAssetFile, limits: Limits) {
		if (file.buffer.length > limits.maxPictureBytes)
			throw new PayloadTooLargeException({
				code: 'FILE_TOO_LARGE',
				message: `The picture exceeds the ${Math.round(limits.maxPictureBytes / (1024 * 1024))} MB limit.`
			});

		let info;

		try {
			info = readPictureInfo(file.buffer);
		} catch (error) {
			if (error instanceof PictureError)
				throw new BadRequestException({ code: error.code, message: error.message });
			throw error;
		}

		if (Math.max(info.width, info.height) > limits.maxPictureSide)
			throw new BadRequestException({
				code: 'PICTURE_TOO_BIG',
				message: `The picture's longest side must be at most ${limits.maxPictureSide} pixels.`,
				width: info.width,
				height: info.height
			});

		return info;
	}

	// ------------------------------------------------------------------ files

	/**
	 * Stores a picture in a library. Admin uploads start as drafts; a user's upload is usable at once and
	 * counts toward their file and storage limits.
	 */
	async uploadPicture(library: Library, actorId: number, dto: UploadPictureDto, file?: UploadedAssetFile) {
		if (library.space === 'AUDIO') throw wrongArea();
		if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'A picture file is required.' });
		if (!dto.name.trim()) throw new BadRequestException({ code: 'NAME_REQUIRED', message: 'Name the picture.' });

		const limits = await this.limits(library.space);
		const folderId = await this.folderIn(library, dto.folderId);
		const info = this.checkPicture(file, limits);

		await this.checkUserQuota(library, limits, file.buffer.length);

		return this.store(library, actorId, file, {
			folderId,
			folder: 'image',
			extension: info.extension,
			contentType: info.contentType,
			name: dto.name.trim(),
			tags: parseTags(dto.tags),
			fields: { kind: 'IMAGE', imageRole: dto.imageRole ?? 'PROP', width: info.width, height: info.height }
		});
	}

	/**
	 * Stores an MP3 or WAV file in the Audio area, recognised from its bytes. Without a name, the file
	 * name is used. `durationMs` is the length the uploader's browser measured; it is shown in lists only.
	 */
	async uploadAudio(library: Library, actorId: number, dto: UploadAudioDto, file?: UploadedAssetFile) {
		if (library.space !== 'AUDIO') throw wrongArea();
		if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Choose an MP3 or WAV file.' });

		const limits = await this.limits(library.space);
		const folderId = await this.folderIn(library, dto.folderId);

		if (file.buffer.length > limits.maxAudioBytes) throw tooLarge(limits.maxAudioBytes);

		const type = audioType(file.buffer);

		if (!type)
			throw new BadRequestException({
				code: 'UNSUPPORTED_AUDIO',
				message: 'Only MP3 and WAV files can be uploaded.'
			});

		await this.checkUserQuota(library, limits, file.buffer.length);

		const duration = dto.durationMs === undefined ? null : Math.min(MAX_DURATION_MS, dto.durationMs);

		return this.store(library, actorId, file, {
			folderId,
			folder: 'audio',
			extension: type.extension,
			contentType: type.contentType,
			name: dto.name?.trim() || audioName(file.originalname),
			tags: parseTags(dto.tags),
			fields: { kind: 'AUDIO', durationMs: duration }
		});
	}

	/** A user's files in one area count toward that area's file and storage limits; admin files do not. */
	private async checkUserQuota(library: Library, limits: Limits, bytes: number) {
		if (library.ownerId === null) return;

		const usage = await this.prisma.asset.aggregate({
			where: { ...ownerFilter(library), deletedAt: null },
			_count: { _all: true },
			_sum: { fileSize: true }
		});

		if (usage._count._all >= limits.maxUserAssets)
			throw new ConflictException({
				code: 'ASSET_LIMIT',
				message: `You can upload at most ${limits.maxUserAssets} files.`,
				limit: limits.maxUserAssets
			});

		if ((usage._sum.fileSize ?? 0) + bytes > limits.maxUserStorageBytes)
			throw new ConflictException({
				code: 'STORAGE_LIMIT',
				message: `Your files can use at most ${Math.round(limits.maxUserStorageBytes / (1024 * 1024))} MB.`,
				limit: limits.maxUserStorageBytes
			});
	}

	/**
	 * Saves a checked file and its row together. Admin uploads start as drafts; a user's upload is usable
	 * at once. The stored file is removed again if the row cannot be written.
	 */
	private async store(
		library: Library,
		actorId: number,
		file: UploadedAssetFile,
		item: {
			folderId: string | null;
			folder: string;
			extension: string;
			contentType: string;
			name: string;
			tags: string[];
			fields: Pick<Prisma.AssetUncheckedCreateInput, 'kind' | 'imageRole' | 'width' | 'height' | 'durationMs'>;
		}
	) {
		const sha256 = createHash('sha256').update(file.buffer).digest('hex');
		const location = await this.storage.upload({
			key: `assets/${library.space.toLowerCase()}/${item.folder}/${sha256.slice(0, 16)}-${Date.now().toString(36)}.${item.extension}`,
			buffer: file.buffer,
			contentType: item.contentType
		});
		const userFile = library.ownerId !== null;

		try {
			const asset = await this.prisma.$transaction(async tx => {
				await this.storage.confirmUpload(tx, location);

				return tx.asset.create({
					data: {
						...ownerFilter(library),
						...item.fields,
						folderId: item.folderId,
						name: item.name,
						tags: item.tags,
						status: userFile ? 'PUBLISHED' : 'DRAFT',
						publishedAt: userFile ? new Date() : null,
						fileLocation: location,
						fileSize: file.buffer.length,
						fileSha256: sha256,
						contentType: item.contentType,
						originalName: file.originalname.slice(0, 160),
						createdById: actorId
					}
				});
			});

			return userFile ? this.toAssetDto(asset) : this.toAdminAssetDto(asset);
		} catch (error) {
			await this.storage.delete(location).catch(() => undefined);
			throw error;
		}
	}

	private async findAsset(library: Library, id: string) {
		const asset = await this.prisma.asset.findFirst({ where: { id, ...ownerFilter(library), deletedAt: null } });

		if (!asset) throw notFound();

		return asset;
	}

	private view(library: Library, asset: Asset) {
		return library.ownerId === null ? this.toAdminAssetDto(asset) : this.toAssetDto(asset);
	}

	/** Rename a file, change its tags or picture role, or move it to another folder of the same library. */
	async updateAsset(library: Library, id: string, dto: UpdateAssetDto) {
		const asset = await this.findAsset(library, id);
		const data: Prisma.AssetUncheckedUpdateInput = {};

		if (dto.name !== undefined) {
			const name = dto.name.trim();

			if (!name) throw new BadRequestException({ code: 'NAME_REQUIRED', message: 'Name the file.' });

			data.name = name;
		}

		if (dto.tags !== undefined) data.tags = parseTags(dto.tags);

		if (dto.imageRole !== undefined && asset.kind === 'IMAGE') data.imageRole = dto.imageRole;

		if (dto.folderId !== undefined) data.folderId = await this.folderIn(library, dto.folderId);

		return this.view(library, await this.prisma.asset.update({ where: { id }, data }));
	}

	async publish(library: Library, id: string) {
		const asset = await this.findAsset(library, id);

		if (asset.status === 'PUBLISHED') return this.toAdminAssetDto(asset);

		return this.toAdminAssetDto(
			await this.prisma.asset.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date() } })
		);
	}

	/** A retired file leaves the Library but keeps working in projects that already use it. */
	async retire(library: Library, id: string) {
		const asset = await this.findAsset(library, id);

		if (asset.status !== 'PUBLISHED')
			throw new ConflictException({ code: 'NOT_PUBLISHED', message: 'Only a published file can be retired.' });

		return this.toAdminAssetDto(await this.prisma.asset.update({ where: { id }, data: { status: 'RETIRED' } }));
	}

	/** Only an admin draft can be deleted for good: users never saw it, so no project uses it. */
	async removeDraft(library: Library, id: string) {
		const asset = await this.findAsset(library, id);

		if (asset.status !== 'DRAFT')
			throw new ConflictException({
				code: 'NOT_DRAFT',
				message: 'Only a draft can be deleted; retire a published file instead.'
			});

		const deleted = await this.prisma.asset.deleteMany({ where: { id, status: 'DRAFT' } });

		if (deleted.count !== 1)
			throw new ConflictException({ code: 'NOT_DRAFT', message: 'The file changed state and was not deleted.' });

		await this.storage.delete(asset.fileLocation).catch(() => undefined);

		return { deleted: true };
	}

	/**
	 * A user deletes one of their files. It leaves My Assets and its folder at once, but the stored file
	 * stays, so projects that already use it keep working.
	 */
	async removeOwn(library: Library, id: string) {
		await this.findAsset(library, id);
		await this.prisma.asset.update({ where: { id }, data: { deletedAt: new Date(), folderId: null } });

		return { deleted: true };
	}

	/**
	 * Opens a file. The Super Admin opens any file; a user opens Library files that are not drafts and
	 * their own files (deleted ones too, for projects that still use them). With `space`, only files of
	 * that area are found, so each area's route serves its own files.
	 */
	async openFile(id: string, access: FileAccess, space?: AssetSpace) {
		const asset = await this.prisma.asset.findUnique({ where: { id } });

		if (!asset || (space && asset.space !== space)) throw notFound();

		if ('userId' in access) {
			const visible = asset.ownerId === null ? asset.status !== 'DRAFT' : asset.ownerId === access.userId;

			if (!visible) throw notFound();
		}

		return { file: await this.storage.getFile(asset.fileLocation), contentType: asset.contentType };
	}

	/**
	 * Ids from `ids` that a 2D project of `ownerId` may not use: anything but a 2D picture that is either
	 * a Library file other than a draft or one of the owner's own files (deleted ones included).
	 */
	async unusablePictureIds(ids: string[], ownerId: number) {
		return this.unusableIds(ids, ownerId, 'STUDIO_2D', 'IMAGE');
	}

	/** Like `unusablePictureIds`, for audio files of the shared Audio area. */
	async unusableAudioIds(ids: string[], ownerId: number) {
		return this.unusableIds(ids, ownerId, 'AUDIO', 'AUDIO');
	}

	private async unusableIds(ids: string[], ownerId: number, space: AssetSpace, kind: Asset['kind']) {
		if (ids.length === 0) return [];

		const usable = await this.prisma.asset.findMany({
			where: {
				id: { in: ids },
				space,
				kind,
				OR: [{ ownerId: null, status: { not: 'DRAFT' } }, { ownerId }]
			},
			select: { id: true }
		});
		const found = new Set(usable.map(row => row.id));

		return ids.filter(id => !found.has(id));
	}
}

type FolderLink = { id: string; parentId: string | null };

/** How many levels deep a folder is (a top-level folder is 1; the top level itself is 0). */
function depthOf(folders: FolderLink[], id: string | null) {
	let depth = 0;

	for (let at = id; at; at = folders.find(row => row.id === at)?.parentId ?? null) depth += 1;

	return depth;
}

/** How many levels a folder and its deepest folder take (a folder with nothing inside is 1). */
function heightOf(folders: FolderLink[], id: string): number {
	const children = folders.filter(row => row.parentId === id);

	return 1 + Math.max(0, ...children.map(child => heightOf(folders, child.id)));
}

/** Sort position for a new last folder under `parentId`. */
function siblings(folders: FolderLink[], parentId: string | null) {
	return folders.filter(row => row.parentId === parentId).length;
}
