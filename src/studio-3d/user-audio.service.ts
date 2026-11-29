import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type UserAudioSource } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
	audioName,
	audioType,
	importedName,
	readLimited,
	STORY_AUDIO_TYPES,
	studioLimits,
	tooLarge,
	type UploadedAudioFile
} from './audio-files.js';
import type { ImportAudioDto } from './dto/project.dto.js';

/** A removed file that no timeline uses any more is deleted after this long, so undo can still bring it back. */
export const REMOVED_GRACE_MS = 24 * 60 * 60 * 1000;

const ITEM_FIELDS = {
	id: true,
	name: true,
	contentType: true,
	size: true,
	sourceType: true,
	createdAt: true
} as const;

/** Prisma's client or the client inside a transaction. */
type Db = Pick<PrismaService, '$queryRaw'>;

export interface AudioUsage {
	projectId: string;
	projectName: string;
	scenes: { id: string; name: string }[];
}

/**
 * The user's audio library, shared by all of their 3D Studio projects. Removing a file that a timeline
 * still uses only hides it from the library; the file keeps playing there and is deleted once no
 * timeline has used it for a day.
 */
@Injectable()
export class UserAudioService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly settings: AppSettingsService,
		private readonly storage: StorageService
	) {}

	private async limits() {
		return studioLimits((await this.settings.section('studio-3d')).values);
	}

	async list(userId: number) {
		await this.purgeRemoved(userId);

		return this.prisma.userAudio.findMany({
			where: { userId, deletedAt: null },
			orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
			select: ITEM_FIELDS
		});
	}

	/** Removed files still kept because a timeline uses them, with where they are used. */
	async listRemoved(userId: number) {
		await this.purgeRemoved(userId);

		const removed = await this.prisma.userAudio.findMany({
			where: { userId, deletedAt: { not: null } },
			orderBy: [{ deletedAt: 'desc' }, { id: 'asc' }],
			select: { ...ITEM_FIELDS, deletedAt: true }
		});

		return Promise.all(
			removed.map(async audio => ({ ...audio, usage: await this.usageOf(this.prisma, userId, audio.id) }))
		);
	}

	async upload(userId: number, file: UploadedAudioFile | undefined) {
		if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Choose an MP3 or WAV file.' });

		return this.store(userId, file.buffer, audioName(file.originalname), 'UPLOAD', null);
	}

	/**
	 * Copies audio made in Audio Studio into the library. A copy, not a reference: the story's files can
	 * be removed with its history, and the library must keep sounding the same. Importing the same
	 * recording again returns the existing file (bringing it back if it was removed).
	 */
	async importAudio(userId: number, dto: ImportAudioDto) {
		const sourceType: UserAudioSource = dto.source === 'scene' ? 'SCENE_AUDIO' : 'STORY_AUDIO';
		const existing = await this.restoreImported(userId, sourceType, dto.id);

		if (existing) return existing;

		const source = await this.findStudioAudio(userId, dto);

		if (!source)
			throw new NotFoundException({
				code: 'AUDIO_SOURCE_NOT_FOUND',
				message: 'That Audio Studio audio was not found.'
			});

		const limits = await this.limits();
		const file = await this.storage.getFile(source.filePath);

		if (file.size > limits.maxAudioBytes) {
			file.stream.destroy();
			throw tooLarge(limits.maxAudioBytes);
		}

		const buffer = await readLimited(file.stream, limits.maxAudioBytes);

		try {
			return await this.store(userId, buffer, source.name, sourceType, dto.id);
		} catch (error) {
			// The same recording was imported at the same moment by another request: use that copy.
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
				const winner = await this.restoreImported(userId, sourceType, dto.id);

				if (winner) return winner;
			}

			throw error;
		}
	}

	private async restoreImported(userId: number, sourceType: UserAudioSource, sourceId: number) {
		const where = { userId_sourceType_sourceId: { userId, sourceType, sourceId } };
		const existing = await this.prisma.userAudio.findUnique({ where, select: { deletedAt: true } });

		if (!existing) return null;

		return this.prisma.userAudio.update({ where, data: { deletedAt: null }, select: ITEM_FIELDS });
	}

	/** Only the user's own finished recordings: one scene's line, or a whole-story file. */
	private async findStudioAudio(userId: number, dto: ImportAudioDto) {
		if (dto.source === 'scene') {
			const audio = await this.prisma.sceneAudio.findFirst({
				where: { id: dto.id, scene: { story: { userId } } },
				select: {
					filePath: true,
					scene: {
						select: {
							sceneOrder: true,
							speakerName: true,
							character: { select: { name: true } },
							story: { select: { title: true } }
						}
					}
				}
			});

			return audio
				? {
						filePath: audio.filePath,
						name: importedName(
							audio.scene.story.title,
							audio.scene.sceneOrder,
							audio.scene.character?.name ?? audio.scene.speakerName
						)
					}
				: null;
		}

		const asset = await this.prisma.audioAsset.findFirst({
			where: { id: dto.id, story: { userId }, type: { in: [...STORY_AUDIO_TYPES] } },
			select: { filePath: true, story: { select: { title: true } } }
		});

		return asset ? { filePath: asset.filePath, name: importedName(asset.story.title) } : null;
	}

	/** Checks and saves audio bytes as a library file; uploads and imports share every rule. */
	private async store(
		userId: number,
		buffer: Buffer,
		name: string,
		sourceType: UserAudioSource,
		sourceId: number | null
	) {
		const limits = await this.limits();

		if (buffer.length > limits.maxAudioBytes) throw tooLarge(limits.maxAudioBytes);

		const type = audioType(buffer);

		if (!type)
			throw new BadRequestException({
				code: 'UNSUPPORTED_AUDIO',
				message: 'Only MP3 and WAV files are supported.'
			});

		// Removed files still used by a timeline take space too, so they count.
		if ((await this.prisma.userAudio.count({ where: { userId } })) >= limits.maxAudioFiles)
			throw new ConflictException({
				code: 'AUDIO_LIMIT',
				message: `Your audio library can hold up to ${limits.maxAudioFiles} files, including removed files still used in a video. Delete some to add more.`
			});

		const id = randomUUID();
		const location = await this.storage.upload({
			key: `user-audio/user-${userId}/${id}.${type.extension}`,
			buffer,
			contentType: type.contentType
		});

		try {
			return await this.prisma.$transaction(async tx => {
				await this.storage.confirmUpload(tx, location);

				return tx.userAudio.create({
					data: {
						id,
						userId,
						name,
						location,
						contentType: type.contentType,
						size: buffer.length,
						sourceType,
						sourceId
					},
					select: ITEM_FIELDS
				});
			});
		} catch (error) {
			await this.storage.delete(location).catch(() => undefined);
			throw error;
		}
	}

	/** The file's bytes. Removed files still open, because timelines that use them keep playing. */
	async open(userId: number, id: string) {
		const audio = await this.prisma.userAudio.findFirst({ where: { id, userId } });

		if (!audio) throw notFound();

		return { file: await this.storage.getFile(audio.location), contentType: audio.contentType };
	}

	async usage(userId: number, id: string) {
		if (!(await this.prisma.userAudio.findFirst({ where: { id, userId }, select: { id: true } }))) throw notFound();

		return this.usageOf(this.prisma, userId, id);
	}

	/** Every project and scene of the user whose audio track uses the file. */
	private async usageOf(db: Db, userId: number, audioId: string): Promise<AudioUsage[]> {
		const rows = await db.$queryRaw<
			{ projectId: string; projectName: string; sceneId: string; sceneName: string }[]
		>`
			SELECT p."id" AS "projectId", p."name" AS "projectName", s->>'id' AS "sceneId", s->>'name' AS "sceneName"
			FROM "Studio3dProject" p
			CROSS JOIN LATERAL jsonb_array_elements(
				CASE WHEN jsonb_typeof(p."document"->'scenes') = 'array' THEN p."document"->'scenes' ELSE '[]'::jsonb END
			) AS s
			WHERE p."userId" = ${userId}
				AND jsonb_typeof(s->'audio') = 'array'
				AND EXISTS (SELECT 1 FROM jsonb_array_elements(s->'audio') a WHERE a->>'audioId' = ${audioId})
			ORDER BY p."updatedAt" DESC, p."id"`;
		const projects = new Map<string, AudioUsage>();

		for (const row of rows) {
			const project = projects.get(row.projectId) ?? {
				projectId: row.projectId,
				projectName: row.projectName,
				scenes: []
			};

			project.scenes.push({ id: row.sceneId, name: row.sceneName });
			projects.set(row.projectId, project);
		}

		return [...projects.values()];
	}

	/**
	 * Removes a file from the library. Used by a timeline: hidden, kept and still playing there.
	 * Unused: deleted now. The row lock makes a concurrent project save either finish first (and count
	 * as a use) or fail because the file is gone.
	 */
	async remove(userId: number, id: string) {
		const result = await this.prisma.$transaction(async tx => {
			const locked = await tx.$queryRaw<{ location: string }[]>`
				SELECT "location" FROM "UserAudio" WHERE "id" = ${id} AND "userId" = ${userId} FOR UPDATE`;

			if (!locked.length) throw notFound();

			const usage = await this.usageOf(tx, userId, id);

			if (usage.length) {
				await tx.userAudio.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });

				return { kept: true, usage, location: null };
			}

			await tx.userAudio.delete({ where: { id } });

			return { kept: false, usage, location: locked[0].location };
		});

		// A failed file deletion leaves an object behind, never a row pointing at nothing.
		if (result.location) await this.storage.delete(result.location).catch(() => undefined);

		return { removed: true, kept: result.kept, usage: result.usage };
	}

	/** Brings a removed file back into the library. */
	async restore(userId: number, id: string) {
		const audio = await this.prisma.userAudio.findFirst({ where: { id, userId }, select: { id: true } });

		if (!audio) throw notFound();

		return this.prisma.userAudio.update({ where: { id }, data: { deletedAt: null }, select: ITEM_FIELDS });
	}

	/** Deletes removed files that no timeline has used for at least the grace period. */
	async purgeRemoved(userId: number, now = Date.now()) {
		const candidates = await this.prisma.userAudio.findMany({
			where: { userId, deletedAt: { lt: new Date(now - REMOVED_GRACE_MS) } },
			select: { id: true }
		});

		for (const { id } of candidates) {
			const location = await this.prisma.$transaction(async tx => {
				const locked = await tx.$queryRaw<{ location: string }[]>`
					SELECT "location" FROM "UserAudio"
					WHERE "id" = ${id} AND "userId" = ${userId} AND "deletedAt" IS NOT NULL FOR UPDATE`;

				if (!locked.length || (await this.usageOf(tx, userId, id)).length) return null;

				await tx.userAudio.delete({ where: { id } });

				return locked[0].location;
			});

			if (location) await this.storage.delete(location).catch(() => undefined);
		}
	}

	/**
	 * Inside a project save: every audio id must be the user's own file (removed ones included, since
	 * their clips stay). The shared lock keeps the files from being deleted until the save commits.
	 */
	async lockForSave(tx: Db, userId: number, audioIds: string[]) {
		if (!audioIds.length) return;

		const found = await tx.$queryRaw<{ id: string }[]>`
			SELECT "id" FROM "UserAudio" WHERE "userId" = ${userId} AND "id" IN (${Prisma.join(audioIds)}) FOR SHARE`;

		if (found.length !== audioIds.length)
			throw new BadRequestException({
				code: 'INVALID_DOCUMENT',
				message: 'document: an audio block uses audio that is not in your library',
				path: 'document.scenes.audio'
			});
	}
}

function notFound() {
	return new NotFoundException({ code: 'AUDIO_NOT_FOUND', message: 'Audio not found.' });
}
