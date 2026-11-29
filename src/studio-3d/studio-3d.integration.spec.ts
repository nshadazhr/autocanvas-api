import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { TokenService } from '../auth/services/token.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import { Readable } from 'node:stream';
import { Studio3dProjectsController } from './studio-3d-projects.controller.js';
import { Studio3dProjectsService } from './studio-3d-projects.service.js';
import { UserAudioController } from './user-audio.controller.js';
import { REMOVED_GRACE_MS, UserAudioService } from './user-audio.service.js';

const databaseUrl = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (databaseUrl) {
	const url = new URL(databaseUrl);
	if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.endsWith('_test'))
		throw new Error('Disposable local test database required');
}

describe.skipIf(!databaseUrl)('3D studio projects (PostgreSQL + HTTP)', () => {
	const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
	const jwt = new JwtService({ secret: 'studio3d-test-access', signOptions: { expiresIn: '15m' } });
	const tokens = new TokenService(jwt, prisma as never);
	const users: number[] = [];
	const oldSecret = process.env.JWT_REFRESH_SECRET;
	let app: INestApplication;
	let owner: { access_token: string };
	let stranger: { access_token: string };
	const auth = (token: { access_token: string }) => ({ Authorization: `Bearer ${token.access_token}` });
	const asset = '11111111-1111-4111-8111-111111111111';
	// Storage is faked in memory so the test never writes files; uploads and deletions are recorded.
	const stored = new Map<string, Buffer>();
	const deletedFiles: string[] = [];
	const storage = {
		upload: async ({ key, buffer }: { key: string; buffer: Buffer }) => {
			stored.set(`local://${key}`, buffer);

			return `local://${key}`;
		},
		confirmUpload: async () => undefined,
		getFile: async (location: string) => {
			const bytes = stored.get(location)!;

			return { stream: Readable.from(bytes), size: bytes.length, contentType: 'x' };
		},
		delete: async (location: string) => {
			deletedFiles.push(location);
			stored.delete(location);
		}
	};
	const voices: number[] = [];
	let studioOn = true;
	const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(32, 7)]);

	beforeAll(async () => {
		process.env.JWT_REFRESH_SECRET = 'studio3d-test-refresh';
		await prisma.$connect();

		const created = [];

		for (const name of ['owner', 'stranger']) {
			const account = await prisma.user.create({
				data: { email: `studio3d-${name}-${randomUUID()}@example.test`, name, email_verified_at: new Date() }
			});

			users.push(account.id);
			created.push(account);
		}

		owner = await tokens.generateTokens(created[0], 'user');
		stranger = await tokens.generateTokens(created[1], 'user');

		const moduleRef = await Test.createTestingModule({
			controllers: [Studio3dProjectsController, UserAudioController],
			providers: [
				Studio3dProjectsService,
				UserAudioService,
				AppSettingsService,
				AuthGuard,
				{ provide: TokenService, useValue: tokens },
				{ provide: PrismaService, useValue: prisma },
				{ provide: StorageService, useValue: storage },
				{ provide: ConfigService, useValue: { get: () => undefined } }
			]
		}).compile();

		app = moduleRef.createNestApplication();
		app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
		await app.init();

		// The studio switch lives in the shared web settings; tests set it here instead of in the database.
		const settings = app.get(AppSettingsService);
		const readSection = settings.section.bind(settings);

		settings.section = (async (name: string, locale?: string) =>
			name === 'web-settings'
				? { values: { enable3dStudio: studioOn }, defaults: {} }
				: readSection(name, locale)) as typeof settings.section;
	});

	afterAll(async () => {
		await app?.close();
		await prisma.studio3dProject.deleteMany({ where: { userId: { in: users } } });
		await prisma.audioStory.deleteMany({ where: { userId: { in: users } } });
		await prisma.voice.deleteMany({ where: { id: { in: voices } } });
		await prisma.authSession.deleteMany({ where: { userId: { in: users } } });
		await prisma.user.deleteMany({ where: { id: { in: users } } });
		await prisma.$disconnect();
		process.env.JWT_REFRESH_SECRET = oldSecret;
	});

	it('refuses every 3D Studio route while the studio is switched off', async () => {
		const server = app.getHttpServer();

		studioOn = false;

		try {
			for (const path of ['/studio-3d/projects', '/user-audio', '/user-audio/removed']) {
				const refused = await request(server).get(path).set(auth(owner)).expect(403);

				expect(refused.body).toMatchObject({ code: 'STUDIO_DISABLED' });
			}

			await request(server)
				.post('/studio-3d/projects')
				.set(auth(owner))
				.send({ name: 'Off', aspectRatio: '16:9' })
				.expect(403);
			// Signing in is still checked first.
			await request(server).get('/studio-3d/projects').expect(401);
		} finally {
			studioOn = true;
		}

		await request(server).get('/studio-3d/projects').set(auth(owner)).expect(200);
	});

	it('requires a signed-in user', async () => {
		await request(app.getHttpServer()).get('/studio-3d/projects').expect(401);
	});

	it('creates, lists, opens, saves and detects a conflicting save', async () => {
		const server = app.getHttpServer();
		const created = await request(server)
			.post('/studio-3d/projects')
			.set(auth(owner))
			.send({ name: '  Gaon Ka Bazaar ', aspectRatio: '16:9' })
			.expect(201);

		expect(created.body).toMatchObject({ name: 'Gaon Ka Bazaar', aspectRatio: '16:9', revision: 1 });
		expect(created.body.document.scenes).toHaveLength(1);

		const listed = await request(server).get('/studio-3d/projects').set(auth(owner)).expect(200);

		expect(listed.body.map((p: { id: string }) => p.id)).toContain(created.body.id);
		expect(listed.body[0].document).toBeUndefined();

		const document = {
			version: 1,
			scenes: [
				{
					id: 'scene_1',
					name: 'Bazaar',
					objects: [
						{
							id: 'ramu',
							assetId: asset,
							kind: 'CHARACTER',
							name: 'Ramu',
							position: [1, 0, 0],
							rotation: [0, 0, 0],
							scale: [1, 1, 1],
							blocks: [],
							expression: 'happy',
							blink: true,
							hidden: false,
							locked: false,
							attachments: {}
						}
					],
					shots: [{ id: 'shot_1', preset: 'closeup', targetId: 'ramu', start: 0, duration: 3 }],
					audio: []
				}
			]
		};
		const saved = await request(server)
			.put(`/studio-3d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ document, revision: 1, aspectRatio: '9:16' })
			.expect(200);

		expect(saved.body).toMatchObject({ revision: 2, aspectRatio: '9:16' });

		const reopened = await request(server)
			.get(`/studio-3d/projects/${created.body.id}`)
			.set(auth(owner))
			.expect(200);

		expect(reopened.body.document.scenes[0].objects[0].expression).toBe('happy');
		expect(reopened.body.document.scenes[0].shots[0].preset).toBe('closeup');

		const stale = await request(server)
			.put(`/studio-3d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ document, revision: 1 })
			.expect(409);

		expect(stale.body).toMatchObject({ code: 'REVISION_CONFLICT', currentRevision: 2 });

		const renamed = await request(server)
			.patch(`/studio-3d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ name: 'Naya Naam' })
			.expect(200);

		expect(renamed.body).toMatchObject({ name: 'Naya Naam', revision: 3 });
	});

	it('keeps projects private to their owner', async () => {
		const server = app.getHttpServer();
		const created = await request(server)
			.post('/studio-3d/projects')
			.set(auth(owner))
			.send({ name: 'Private', aspectRatio: '1:1' })
			.expect(201);

		await request(server).get(`/studio-3d/projects/${created.body.id}`).set(auth(stranger)).expect(404);
		await request(server)
			.put(`/studio-3d/projects/${created.body.id}`)
			.set(auth(stranger))
			.send({ document: created.body.document, revision: 1 })
			.expect(404);
		await request(server).delete(`/studio-3d/projects/${created.body.id}`).set(auth(stranger)).expect(404);

		const theirs = await request(server).get('/studio-3d/projects').set(auth(stranger)).expect(200);

		expect(theirs.body.map((p: { id: string }) => p.id)).not.toContain(created.body.id);

		await request(server).delete(`/studio-3d/projects/${created.body.id}`).set(auth(owner)).expect(200);
		await request(server).get(`/studio-3d/projects/${created.body.id}`).set(auth(owner)).expect(404);
	});

	it('rejects invalid input and documents', async () => {
		const server = app.getHttpServer();

		await request(server)
			.post('/studio-3d/projects')
			.set(auth(owner))
			.send({ name: 'Bad', aspectRatio: '4:3' })
			.expect(400);
		await request(server)
			.post('/studio-3d/projects')
			.set(auth(owner))
			.send({ name: 'Extra', aspectRatio: '16:9', admin: true })
			.expect(400);
		await request(server).get('/studio-3d/projects/not-a-uuid').set(auth(owner)).expect(400);

		const created = await request(server)
			.post('/studio-3d/projects')
			.set(auth(owner))
			.send({ name: 'Validation', aspectRatio: '16:9' })
			.expect(201);
		const invalid = await request(server)
			.put(`/studio-3d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({
				document: { version: 1, scenes: [{ id: 'x', name: 'X', objects: [{ kind: 'DRAGON' }] }] },
				revision: 1
			})
			.expect(400);

		expect(invalid.body).toMatchObject({ code: 'INVALID_DOCUMENT' });
	});

	const streamBody = (req: request.Test) =>
		req.buffer(true).parse((res, done) => {
			const chunks: Buffer[] = [];

			res.on('data', (chunk: Buffer) => chunks.push(chunk));
			res.on('end', () => done(null, Buffer.concat(chunks)));
		});
	const withAudio = (audioIds: string[]) => ({
		version: 1,
		scenes: [
			{
				id: 'scene_1',
				name: 'Bazaar',
				objects: [],
				shots: [],
				audio: audioIds.map((audioId, index) => ({
					id: `a${index}`,
					audioId,
					name: 'Line',
					speakerId: null,
					start: index * 3,
					duration: 2
				}))
			}
		]
	});

	it("keeps one audio library for all of a user's projects, private to them", async () => {
		const server = app.getHttpServer();

		await request(server)
			.post('/user-audio')
			.set(auth(owner))
			.attach('file', Buffer.from('<html>not audio</html>'), 'line.mp3')
			.expect(400);

		const uploaded = await request(server)
			.post('/user-audio')
			.set(auth(owner))
			.attach('file', wav, 'ramu_line_1.wav')
			.expect(201);

		expect(uploaded.body).toMatchObject({
			name: 'ramu_line_1',
			contentType: 'audio/wav',
			size: wav.length,
			sourceType: 'UPLOAD'
		});
		expect((await request(server).get('/user-audio').set(auth(owner)).expect(200)).body).toHaveLength(1);
		expect((await request(server).get('/user-audio').set(auth(stranger)).expect(200)).body).toHaveLength(0);

		const streamed = await streamBody(
			request(server).get(`/user-audio/${uploaded.body.id}`).set(auth(owner))
		).expect(200);

		expect(Buffer.compare(streamed.body as Buffer, wav)).toBe(0);
		expect(streamed.headers['content-type']).toContain('audio/wav');
		// The file may be kept by the browser; a refusal must never be kept.
		expect(streamed.headers['cache-control']).toBe('private, max-age=86400, immutable');
		expect((await prisma.userAudio.findUniqueOrThrow({ where: { id: uploaded.body.id } })).location).toContain(
			`user-audio/user-${users[0]}/`
		);
		expect(
			(await request(server).get(`/user-audio/${uploaded.body.id}`).set(auth(stranger)).expect(404)).headers[
				'cache-control'
			]
		).toBe('private, no-store');
		await request(server).delete(`/user-audio/${uploaded.body.id}`).set(auth(stranger)).expect(404);

		// Two projects use the same file; another user cannot use it.
		const projects = [];

		for (const name of ['Village', 'Forest']) {
			const project = await request(server)
				.post('/studio-3d/projects')
				.set(auth(owner))
				.send({ name, aspectRatio: '16:9' })
				.expect(201);

			await request(server)
				.put(`/studio-3d/projects/${project.body.id}`)
				.set(auth(owner))
				.send({ document: withAudio([uploaded.body.id]), revision: 1 })
				.expect(200);
			projects.push(project.body.id as string);
		}

		const theirs = await request(server)
			.post('/studio-3d/projects')
			.set(auth(stranger))
			.send({ name: 'Theirs', aspectRatio: '16:9' })
			.expect(201);

		await request(server)
			.put(`/studio-3d/projects/${theirs.body.id}`)
			.set(auth(stranger))
			.send({ document: withAudio([uploaded.body.id]), revision: 1 })
			.expect(400);

		const usage = await request(server).get(`/user-audio/${uploaded.body.id}/usage`).set(auth(owner)).expect(200);

		expect(usage.body).toHaveLength(2);
		expect(usage.body.map((item: { projectName: string }) => item.projectName).sort()).toEqual([
			'Forest',
			'Village'
		]);
		expect(usage.body[0].scenes).toEqual([{ id: 'scene_1', name: 'Bazaar' }]);

		// Removing a used file hides it from the library; the timelines keep it.
		const removed = await request(server).delete(`/user-audio/${uploaded.body.id}`).set(auth(owner)).expect(200);

		expect(removed.body).toMatchObject({ removed: true, kept: true });
		expect(removed.body.usage).toHaveLength(2);
		expect((await request(server).get('/user-audio').set(auth(owner)).expect(200)).body).toHaveLength(0);

		const listedRemoved = await request(server).get('/user-audio/removed').set(auth(owner)).expect(200);

		expect(listedRemoved.body).toHaveLength(1);
		expect(listedRemoved.body[0]).toMatchObject({ id: uploaded.body.id });
		expect(listedRemoved.body[0].usage).toHaveLength(2);
		await streamBody(request(server).get(`/user-audio/${uploaded.body.id}`).set(auth(owner))).expect(200);
		await request(server)
			.put(`/studio-3d/projects/${projects[0]}`)
			.set(auth(owner))
			.send({ document: withAudio([uploaded.body.id]), revision: 2 })
			.expect(200);
		expect(
			deletedFiles.some(location => location.includes(uploaded.body.id)),
			'a used file is never deleted'
		).toBe(false);

		// Restore brings it back; removing it again keeps it again.
		await request(server).post(`/user-audio/${uploaded.body.id}/restore`).set(auth(owner)).expect(201);
		expect((await request(server).get('/user-audio').set(auth(owner)).expect(200)).body).toHaveLength(1);
		await request(server).delete(`/user-audio/${uploaded.body.id}`).set(auth(owner)).expect(200);

		// Once no timeline uses it, it is deleted after the grace period, not before.
		await request(server)
			.put(`/studio-3d/projects/${projects[0]}`)
			.set(auth(owner))
			.send({ document: withAudio([]), revision: 3 })
			.expect(200);
		await request(server)
			.put(`/studio-3d/projects/${projects[1]}`)
			.set(auth(owner))
			.send({ document: withAudio([]), revision: 2 })
			.expect(200);

		const library = app.get(UserAudioService);
		const location = (await prisma.userAudio.findUniqueOrThrow({ where: { id: uploaded.body.id } })).location;

		await library.purgeRemoved(users[0]);
		expect(await prisma.userAudio.count({ where: { id: uploaded.body.id } })).toBe(1);
		await library.purgeRemoved(users[0], Date.now() + REMOVED_GRACE_MS + 60_000);
		expect(await prisma.userAudio.count({ where: { id: uploaded.body.id } })).toBe(0);
		expect(deletedFiles).toContain(location);

		// An unused file is deleted at once.
		const unused = await request(server)
			.post('/user-audio')
			.set(auth(owner))
			.attach('file', wav, 'b.wav')
			.expect(201);
		const unusedLocation = (await prisma.userAudio.findUniqueOrThrow({ where: { id: unused.body.id } })).location;
		const gone = await request(server).delete(`/user-audio/${unused.body.id}`).set(auth(owner)).expect(200);

		expect(gone.body).toMatchObject({ removed: true, kept: false, usage: [] });
		expect(deletedFiles).toContain(unusedLocation);
		await request(server).get(`/user-audio/${unused.body.id}`).set(auth(owner)).expect(404);

		// Deleting a project leaves the library alone.
		const kept = await request(server)
			.post('/user-audio')
			.set(auth(owner))
			.attach('file', wav, 'c.wav')
			.expect(201);
		const keptLocation = (await prisma.userAudio.findUniqueOrThrow({ where: { id: kept.body.id } })).location;

		await request(server)
			.put(`/studio-3d/projects/${projects[0]}`)
			.set(auth(owner))
			.send({ document: withAudio([kept.body.id]), revision: 4 })
			.expect(200);
		await request(server).delete(`/studio-3d/projects/${projects[0]}`).set(auth(owner)).expect(200);
		expect(await prisma.userAudio.count({ where: { id: kept.body.id, deletedAt: null } })).toBe(1);
		expect(stored.has(keptLocation)).toBe(true);
	});

	it("imports Audio Studio audio into the library once, only from the user's own stories", async () => {
		const server = app.getHttpServer();
		const voice = await prisma.voice.create({
			data: { name: 'Test voice', provider: 'test', providerVoiceId: randomUUID(), model: 'test' }
		});

		voices.push(voice.id);

		const story = await prisma.audioStory.create({
			data: { userId: users[0], title: 'Chalak Lomdi', characters: { create: { name: 'Ramu' } } },
			include: { characters: true }
		});
		const line = await prisma.audioScene.create({
			data: { storyId: story.id, sceneOrder: 3, text: 'Namaste', characterId: story.characters[0].id }
		});
		const sourceLocation = `local://audio-stories/${randomUUID()}.wav`;

		stored.set(sourceLocation, wav);

		const sceneAudio = await prisma.sceneAudio.create({
			data: {
				sceneId: line.id,
				voiceId: voice.id,
				provider: 'test',
				providerVoiceId: voice.providerVoiceId,
				model: 'test',
				textSnapshot: 'Namaste',
				filePath: sourceLocation
			}
		});
		const textLocation = `local://audio-stories/${randomUUID()}.wav`;

		stored.set(textLocation, Buffer.from('<html>not audio</html>'));

		const notAudio = await prisma.audioAsset.create({
			data: { storyId: story.id, type: 'COMBINED_AUDIO', filePath: textLocation }
		});
		const whole = await prisma.audioAsset.create({
			data: { storyId: story.id, type: 'SINGLE_VOICE', filePath: sourceLocation }
		});

		const imported = await request(server)
			.post('/user-audio/import')
			.set(auth(owner))
			.send({ source: 'scene', id: sceneAudio.id })
			.expect(201);

		expect(imported.body).toMatchObject({
			name: 'Chalak Lomdi · 3 · Ramu',
			contentType: 'audio/wav',
			size: wav.length,
			sourceType: 'SCENE_AUDIO'
		});

		const copy = await prisma.userAudio.findUniqueOrThrow({ where: { id: imported.body.id } });

		expect(copy.location).not.toBe(sourceLocation);
		expect(copy.location).toContain(`user-audio/user-${users[0]}/`);
		expect(Buffer.compare(stored.get(copy.location)!, wav)).toBe(0);

		// The same recording again gives the same file, and brings it back after removal.
		const again = await request(server)
			.post('/user-audio/import')
			.set(auth(owner))
			.send({ source: 'scene', id: sceneAudio.id })
			.expect(201);

		expect(again.body.id).toBe(imported.body.id);

		const project = await request(server)
			.post('/studio-3d/projects')
			.set(auth(owner))
			.send({ name: 'Imported', aspectRatio: '16:9' })
			.expect(201);

		await request(server)
			.put(`/studio-3d/projects/${project.body.id}`)
			.set(auth(owner))
			.send({ document: withAudio([imported.body.id]), revision: 1 })
			.expect(200);
		await request(server).delete(`/user-audio/${imported.body.id}`).set(auth(owner)).expect(200);

		const restored = await request(server)
			.post('/user-audio/import')
			.set(auth(owner))
			.send({ source: 'scene', id: sceneAudio.id })
			.expect(201);

		expect(restored.body.id).toBe(imported.body.id);
		expect(await prisma.userAudio.count({ where: { id: imported.body.id, deletedAt: null } })).toBe(1);

		const wholeStory = await request(server)
			.post('/user-audio/import')
			.set(auth(owner))
			.send({ source: 'story', id: whole.id })
			.expect(201);

		expect(wholeStory.body).toMatchObject({ name: 'Chalak Lomdi', sourceType: 'STORY_AUDIO' });

		const rejected = await request(server)
			.post('/user-audio/import')
			.set(auth(owner))
			.send({ source: 'story', id: notAudio.id })
			.expect(400);

		expect(rejected.body).toMatchObject({ code: 'UNSUPPORTED_AUDIO' });

		const missing = await request(server)
			.post('/user-audio/import')
			.set(auth(stranger))
			.send({ source: 'scene', id: sceneAudio.id })
			.expect(404);

		expect(missing.body).toMatchObject({ code: 'AUDIO_SOURCE_NOT_FOUND' });
		await request(server).post('/user-audio/import').set(auth(owner)).send({ source: 'clip', id: 1 }).expect(400);
		await request(server).post('/user-audio/import').set(auth(owner)).send({ source: 'scene', id: 0 }).expect(400);
		await request(server)
			.post('/user-audio/import')
			.set(auth(owner))
			.send({ source: 'scene', id: sceneAudio.id, filePath: 'local://x' })
			.expect(400);

		// The Audio Studio file is never touched.
		expect(deletedFiles).not.toContain(sourceLocation);
		expect(stored.has(sourceLocation)).toBe(true);
	});
});
