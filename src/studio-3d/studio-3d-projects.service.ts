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
import { studioLimits } from './audio-files.js';
import type { CreateProjectDto, SaveProjectDto } from './dto/project.dto.js';
import { DocumentError, emptyDocument, validateProjectDocument } from './project-document.js';
import { UserAudioService } from './user-audio.service.js';

const LIST_FIELDS = {
	id: true,
	name: true,
	aspectRatio: true,
	revision: true,
	createdAt: true,
	updatedAt: true
} as const;

@Injectable()
export class Studio3dProjectsService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly settings: AppSettingsService,
		private readonly audio: UserAudioService
	) {}

	async limits() {
		return studioLimits((await this.settings.section('studio-3d')).values);
	}

	list(userId: number) {
		return this.prisma.studio3dProject.findMany({
			where: { userId },
			orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
			select: LIST_FIELDS
		});
	}

	async create(userId: number, dto: CreateProjectDto) {
		const limits = await this.limits();

		if ((await this.prisma.studio3dProject.count({ where: { userId } })) >= limits.maxProjectsPerUser)
			throw new ConflictException({
				code: 'PROJECT_LIMIT',
				message: `You can have up to ${limits.maxProjectsPerUser} 3D projects. Delete one to create another.`
			});

		return this.prisma.studio3dProject.create({
			data: {
				userId,
				name: dto.name.trim(),
				aspectRatio: dto.aspectRatio,
				document: emptyDocument() as unknown as Prisma.InputJsonValue
			}
		});
	}

	/** Ownership is part of every lookup; another user's project is reported as not found. */
	async get(userId: number, id: string) {
		const project = await this.prisma.studio3dProject.findFirst({ where: { id, userId } });

		if (!project) throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found.' });

		return project;
	}

	private async finishUpdate(userId: number, id: string, revision: number, count: number) {
		if (count === 1) {
			const saved = await this.prisma.studio3dProject.findFirst({
				where: { id, userId },
				select: LIST_FIELDS
			});

			if (saved) return saved;
		}

		const current = await this.prisma.studio3dProject.findFirst({
			where: { id, userId },
			select: { revision: true }
		});

		if (!current) throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found.' });

		throw new ConflictException({
			code: 'REVISION_CONFLICT',
			message: 'This project was changed somewhere else after you opened it. Reload it to continue.',
			currentRevision: current.revision,
			yourRevision: revision
		});
	}

	async save(userId: number, id: string, dto: SaveProjectDto) {
		const limits = await this.limits();

		if (Buffer.byteLength(JSON.stringify(dto.document), 'utf8') > limits.maxDocumentBytes)
			throw new PayloadTooLargeException({
				code: 'DOCUMENT_TOO_LARGE',
				message: 'This project is too large to save. Remove some objects or scenes.'
			});

		let document;

		try {
			document = validateProjectDocument(dto.document, {
				maxScenes: limits.maxScenesPerProject,
				maxObjectsPerScene: limits.maxObjectsPerScene
			});
		} catch (error) {
			if (error instanceof DocumentError)
				throw new BadRequestException({ code: 'INVALID_DOCUMENT', message: error.message, path: error.path });
			throw error;
		}

		const audioIds = [...new Set(document.scenes.flatMap(scene => scene.audio.map(clip => clip.audioId)))];

		// Checked and written together, so a file cannot be deleted from the library in between.
		const result = await this.prisma.$transaction(async tx => {
			await this.audio.lockForSave(tx, userId, audioIds);

			// Only a save that starts from the stored revision is applied; anything else is a conflict.
			return tx.studio3dProject.updateMany({
				where: { id, userId, revision: dto.revision },
				data: {
					document: document as unknown as Prisma.InputJsonValue,
					...(dto.name ? { name: dto.name.trim() } : {}),
					...(dto.aspectRatio ? { aspectRatio: dto.aspectRatio } : {}),
					revision: { increment: 1 }
				}
			});
		});

		return this.finishUpdate(userId, id, dto.revision, result.count);
	}

	async rename(userId: number, id: string, name: string) {
		const result = await this.prisma.studio3dProject.updateMany({
			where: { id, userId },
			data: { name: name.trim(), revision: { increment: 1 } }
		});

		if (result.count !== 1)
			throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found.' });

		return this.prisma.studio3dProject.findFirstOrThrow({ where: { id, userId }, select: LIST_FIELDS });
	}

	/** Deletes the project. Library audio belongs to the user and stays; removed files it alone used are cleaned up later. */
	async remove(userId: number, id: string) {
		const result = await this.prisma.studio3dProject.deleteMany({ where: { id, userId } });

		if (result.count !== 1)
			throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found.' });

		await this.audio.purgeRemoved(userId);

		return { deleted: true };
	}
}
