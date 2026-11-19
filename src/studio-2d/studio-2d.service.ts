import {
	BadRequestException,
	ConflictException,
	Injectable,
	NotFoundException,
	PayloadTooLargeException
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import type { CreateProjectDto, SaveProjectDto } from './dto/project.dto.js';
import { AssetLibraryService } from './asset-library.service.js';
import {
	DocumentError,
	emptyDocument,
	audioAssetIds,
	pictureAssetIds,
	studioLimits,
	validateProjectDocument
} from './project-document.js';

const LIST_FIELDS = {
	id: true,
	name: true,
	aspectRatio: true,
	revision: true,
	createdAt: true,
	updatedAt: true
} as const;

const notFound = () => new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found.' });

@Injectable()
export class Studio2dService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly settings: AppSettingsService,
		private readonly assets: AssetLibraryService
	) {}

	async limits() {
		return studioLimits((await this.settings.section('studio-2d')).values);
	}

	list(userId: number) {
		return this.prisma.studio2dProject.findMany({
			where: { userId },
			orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
			select: LIST_FIELDS
		});
	}

	async create(userId: number, dto: CreateProjectDto) {
		const limits = await this.limits();

		if ((await this.prisma.studio2dProject.count({ where: { userId } })) >= limits.maxProjectsPerUser)
			throw new ConflictException({
				code: 'PROJECT_LIMIT',
				message: `You can have up to ${limits.maxProjectsPerUser} 2D projects. Delete one to create another.`
			});

		return this.prisma.studio2dProject.create({
			data: {
				userId,
				name: dto.name.trim(),
				aspectRatio: dto.aspectRatio,
				document: emptyDocument() as unknown as Prisma.InputJsonValue
			},
			select: { ...LIST_FIELDS, document: true }
		});
	}

	/** Ownership is part of every lookup; another user's project is reported as not found. */
	async get(userId: number, id: number) {
		const project = await this.prisma.studio2dProject.findFirst({
			where: { id, userId },
			select: { ...LIST_FIELDS, document: true }
		});

		if (!project) throw notFound();

		// The editor needs the scene length limit (how far a clip can stretch a scene) and the per-scene
		// counts, so it stops at the same numbers the server checks on save.
		const limits = await this.limits();

		return {
			...project,
			limits: {
				maxSceneSeconds: limits.maxSceneSeconds,
				maxObjectsPerScene: limits.maxObjectsPerScene,
				maxAudioClips: limits.maxAudioClips,
				maxCameraShots: limits.maxCameraShots
			}
		};
	}

	async save(userId: number, id: number, dto: SaveProjectDto) {
		const limits = await this.limits();

		if (Buffer.byteLength(JSON.stringify(dto.document), 'utf8') > limits.maxDocumentBytes)
			throw new PayloadTooLargeException({
				code: 'DOCUMENT_TOO_LARGE',
				message: 'This project is too large to save. Remove some scenes or objects.'
			});

		let document;

		try {
			document = validateProjectDocument(dto.document, {
				maxScenes: limits.maxScenesPerProject,
				maxSceneSeconds: limits.maxSceneSeconds,
				maxObjectsPerScene: limits.maxObjectsPerScene,
				maxCameraShots: limits.maxCameraShots,
				maxAudioClips: limits.maxAudioClips
			});
		} catch (error) {
			if (error instanceof DocumentError)
				throw new BadRequestException({ code: 'INVALID_DOCUMENT', message: error.message, path: error.path });
			throw error;
		}

		// A picture must come from the Library or the owner's My Assets: unknown ids, drafts and other
		// users' files are refused. Retired Library files and deleted own files stay usable, so projects
		// that already use them keep saving.
		const unusable = await this.assets.unusablePictureIds(pictureAssetIds(document), userId);

		if (unusable.length > 0)
			throw new BadRequestException({
				code: 'PICTURE_UNAVAILABLE',
				message: 'This project uses a picture that is not in the Library or your files.',
				assetIds: unusable
			});

		// Audio clips follow the same rule in the shared Audio area.
		const unusableAudio = await this.assets.unusableAudioIds(audioAssetIds(document), userId);

		if (unusableAudio.length > 0)
			throw new BadRequestException({
				code: 'AUDIO_UNAVAILABLE',
				message: 'This project uses audio that is not in the audio Library or your audio.',
				assetIds: unusableAudio
			});

		// Only a save that starts from the stored revision is applied; anything else is a conflict.
		const result = await this.prisma.studio2dProject.updateMany({
			where: { id, userId, revision: dto.revision },
			data: {
				document: document as unknown as Prisma.InputJsonValue,
				...(dto.name ? { name: dto.name.trim() } : {}),
				...(dto.aspectRatio ? { aspectRatio: dto.aspectRatio } : {}),
				revision: { increment: 1 }
			}
		});

		if (result.count === 1) {
			const saved = await this.prisma.studio2dProject.findFirst({ where: { id, userId }, select: LIST_FIELDS });

			if (saved) return saved;
		}

		const current = await this.prisma.studio2dProject.findFirst({
			where: { id, userId },
			select: { revision: true }
		});

		if (!current) throw notFound();

		throw new ConflictException({
			code: 'REVISION_CONFLICT',
			message: 'This project was changed somewhere else after you opened it. Reload it to continue.',
			currentRevision: current.revision,
			yourRevision: dto.revision
		});
	}

	/** Renaming moves the revision on, so an editor still open on the old name reloads before saving. */
	async rename(userId: number, id: number, name: string) {
		const result = await this.prisma.studio2dProject.updateMany({
			where: { id, userId },
			data: { name: name.trim(), revision: { increment: 1 } }
		});

		if (result.count !== 1) throw notFound();

		return this.prisma.studio2dProject.findFirstOrThrow({ where: { id, userId }, select: LIST_FIELDS });
	}

	async remove(userId: number, id: number) {
		const result = await this.prisma.studio2dProject.deleteMany({ where: { id, userId } });

		if (result.count !== 1) throw notFound();

		return { deleted: true };
	}
}
