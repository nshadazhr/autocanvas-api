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
import { AssetLibraryService } from './asset-library.service.js';
import { Studio2dController } from './studio-2d.controller.js';
import { Studio2dService } from './studio-2d.service.js';

const databaseUrl = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (databaseUrl) {
	const url = new URL(databaseUrl);
	if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.endsWith('_test'))
		throw new Error('Disposable local test database required');
}

describe.skipIf(!databaseUrl)('2D Studio projects (PostgreSQL + HTTP)', () => {
	const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
	const jwt = new JwtService({ secret: 'studio2d-test-access', signOptions: { expiresIn: '15m' } });
	const tokens = new TokenService(jwt, prisma as never);
	const users: number[] = [];
	const pictures: string[] = [];
	const oldSecret = process.env.JWT_REFRESH_SECRET;
	let app: INestApplication;
	let owner: { access_token: string };
	let stranger: { access_token: string };
	let studioOn = true;
	let limits: Record<string, unknown> = {};
	const auth = (token: { access_token: string }) => ({ Authorization: `Bearer ${token.access_token}` });

	beforeAll(async () => {
		process.env.JWT_REFRESH_SECRET = 'studio2d-test-refresh';
		await prisma.$connect();

		const created = [];

		for (const name of ['owner', 'stranger']) {
			const account = await prisma.user.create({
				data: { email: `studio2d-${name}-${randomUUID()}@example.test`, name, email_verified_at: new Date() }
			});

			users.push(account.id);
			created.push(account);
		}

		owner = await tokens.generateTokens(created[0], 'user');
		stranger = await tokens.generateTokens(created[1], 'user');

		const moduleRef = await Test.createTestingModule({
			controllers: [Studio2dController],
			providers: [
				Studio2dService,
				AssetLibraryService,
				// Saving only reads the picture table; no file is stored or opened here.
				{ provide: StorageService, useValue: {} },
				AppSettingsService,
				AuthGuard,
				{ provide: TokenService, useValue: tokens },
				{ provide: PrismaService, useValue: prisma },
				{ provide: ConfigService, useValue: { get: () => undefined } }
			]
		}).compile();

		app = moduleRef.createNestApplication();
		app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
		await app.init();

		// The switch and the limits are set here instead of in the shared test database.
		const settings = app.get(AppSettingsService);
		const readSection = settings.section.bind(settings);

		settings.section = (async (name: string, locale?: string) =>
			name === 'web-settings'
				? { values: { enable2dStudio: studioOn }, defaults: {} }
				: name === 'studio-2d'
					? { values: limits, defaults: {} }
					: readSection(name, locale)) as typeof settings.section;
	});

	afterAll(async () => {
		await app?.close();
		await prisma.studio2dProject.deleteMany({ where: { userId: { in: users } } });
		await prisma.asset.deleteMany({ where: { id: { in: pictures } } });
		await prisma.authSession.deleteMany({ where: { userId: { in: users } } });
		await prisma.user.deleteMany({ where: { id: { in: users } } });
		await prisma.$disconnect();
		process.env.JWT_REFRESH_SECRET = oldSecret;
	});

	it('requires sign-in first, then refuses every route while the studio is switched off', async () => {
		const server = app.getHttpServer();

		await request(server).get('/studio-2d/projects').expect(401);

		studioOn = false;

		try {
			const refused = await request(server).get('/studio-2d/projects').set(auth(owner)).expect(403);

			expect(refused.body).toMatchObject({ code: 'STUDIO_DISABLED' });
			await request(server)
				.post('/studio-2d/projects')
				.set(auth(owner))
				.send({ name: 'Off', aspectRatio: '16:9' })
				.expect(403);
		} finally {
			studioOn = true;
		}

		await request(server).get('/studio-2d/projects').set(auth(owner)).expect(200);
	});

	it('creates, lists, opens, saves and detects a conflicting save', async () => {
		const server = app.getHttpServer();
		const created = await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: '  Mela  ', aspectRatio: '9:16' })
			.expect(201);

		expect(created.body).toMatchObject({ name: 'Mela', aspectRatio: '9:16', revision: 1 });
		expect(created.body.document).toEqual({
			version: 1,
			scenes: [{ id: 'scene_1', name: 'Scene 1', duration: 5, tracks: [], objects: [] }]
		});
		expect(created.body.userId).toBeUndefined();

		const listed = await request(server).get('/studio-2d/projects').set(auth(owner)).expect(200);

		expect(listed.body[0]).toMatchObject({ id: created.body.id, name: 'Mela' });
		expect(listed.body[0].document).toBeUndefined();

		const document = {
			version: 1,
			scenes: [
				{
					id: 'scene_1',
					name: 'Subah',
					duration: 4,
					tracks: [
						{ id: 'sky', name: 'Sky', hidden: false, locked: false },
						{ id: 'words', name: 'Words', hidden: false, locked: true }
					],
					objects: [
						{
							id: 'sun',
							kind: 'shape',
							name: 'Sun',
							x: 1600,
							y: 200,
							width: 180,
							height: 180,
							rotation: 0,
							opacity: 1,
							flipX: false,
							hidden: false,
							locked: false,
							shape: 'ellipse',
							fill: '#ffcc00',
							start: 0,
							end: 4,
							trackId: 'sky'
						},
						{
							id: 'title',
							kind: 'text',
							name: 'Title',
							x: 960,
							y: 900,
							width: 1200,
							rotation: 0,
							opacity: 1,
							flipX: false,
							hidden: false,
							locked: false,
							text: 'Subah ho gayi',
							fontSize: 80,
							fontWeight: 'bold',
							align: 'center',
							color: '#1f2937',
							start: 1,
							end: 3.5,
							trackId: 'words'
						}
					]
				},
				{ id: 'scene_2', name: 'Shaam', duration: 7.5, tracks: [], objects: [] }
			]
		};
		const saved = await request(server)
			.put(`/studio-2d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ document, revision: 1, aspectRatio: '1:1' })
			.expect(200);

		expect(saved.body).toMatchObject({ revision: 2, aspectRatio: '1:1' });

		const opened = await request(server).get(`/studio-2d/projects/${created.body.id}`).set(auth(owner)).expect(200);

		expect(opened.body.document).toEqual(document);
		expect(opened.body.limits).toEqual({
			maxSceneSeconds: 600,
			maxObjectsPerScene: 100,
			maxAudioClips: 20,
			maxCameraShots: 50
		});

		// A second copy still on revision 1 must not overwrite the newer save.
		const conflict = await request(server)
			.put(`/studio-2d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ document: { version: 1, scenes: [{ id: 'old', name: 'Old', duration: 5 }] }, revision: 1 })
			.expect(409);

		expect(conflict.body).toMatchObject({ code: 'REVISION_CONFLICT', currentRevision: 2, yourRevision: 1 });

		// Renaming moves the revision on, so an editor open before the rename must reload.
		const renamed = await request(server)
			.patch(`/studio-2d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ name: 'Mela 2' })
			.expect(200);

		expect(renamed.body).toMatchObject({ name: 'Mela 2', revision: 3 });
		await request(server)
			.put(`/studio-2d/projects/${created.body.id}`)
			.set(auth(owner))
			.send({ document, revision: 2 })
			.expect(409);

		await request(server).delete(`/studio-2d/projects/${created.body.id}`).set(auth(owner)).expect(200, {
			deleted: true
		});
		await request(server).get(`/studio-2d/projects/${created.body.id}`).set(auth(owner)).expect(404);
	});

	it('keeps projects private to their owner', async () => {
		const server = app.getHttpServer();
		const created = await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: 'Private', aspectRatio: '16:9' })
			.expect(201);
		const path = `/studio-2d/projects/${created.body.id}`;

		await request(server).get(path).set(auth(stranger)).expect(404);
		await request(server)
			.put(path)
			.set(auth(stranger))
			.send({ document: created.body.document, revision: 1 })
			.expect(404);
		await request(server).patch(path).set(auth(stranger)).send({ name: 'Taken' }).expect(404);
		await request(server).delete(path).set(auth(stranger)).expect(404);

		const theirs = await request(server).get('/studio-2d/projects').set(auth(stranger)).expect(200);

		expect(theirs.body).toEqual([]);
		expect((await prisma.studio2dProject.findUniqueOrThrow({ where: { id: created.body.id } })).name).toBe(
			'Private'
		);
	});

	it('rejects invalid input and applies the admin limits', async () => {
		const server = app.getHttpServer();

		await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: 'X', aspectRatio: '4:3' })
			.expect(400);
		await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: '', aspectRatio: '16:9' })
			.expect(400);
		await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: 'X', aspectRatio: '16:9', width: 1920 })
			.expect(400);

		const created = await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: 'Limits', aspectRatio: '16:9' })
			.expect(201);
		const path = `/studio-2d/projects/${created.body.id}`;
		const invalid = await request(server)
			.put(path)
			.set(auth(owner))
			.send({ document: { version: 1, scenes: [{ id: 's', name: 'S', duration: 0 }] }, revision: 1 })
			.expect(400);

		expect(invalid.body).toMatchObject({ code: 'INVALID_DOCUMENT', path: 'document.scenes[0].duration' });

		const box = (id: string) => ({
			id,
			kind: 'shape',
			name: id,
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			rotation: 0,
			opacity: 1,
			flipX: false,
			hidden: false,
			locked: false,
			shape: 'rect',
			fill: '#000000'
		});

		limits = { maxSceneMinutes: 1 };

		try {
			const tooLong = await request(server)
				.put(path)
				.set(auth(owner))
				.send({ document: { version: 1, scenes: [{ id: 'a', name: 'A', duration: 61 }] }, revision: 1 })
				.expect(400);

			expect(tooLong.body).toMatchObject({ code: 'INVALID_DOCUMENT', path: 'document.scenes[0].duration' });
			expect((await request(server).get(path).set(auth(owner)).expect(200)).body.limits).toMatchObject({
				maxSceneSeconds: 60
			});
		} finally {
			limits = {};
		}

		limits = { maxObjectsPerScene: 1 };

		try {
			const tooManyObjects = await request(server)
				.put(path)
				.set(auth(owner))
				.send({
					document: {
						version: 1,
						scenes: [{ id: 'a', name: 'A', duration: 5, objects: [box('p'), box('q')] }]
					},
					revision: 1
				})
				.expect(400);

			expect(tooManyObjects.body).toMatchObject({ code: 'INVALID_DOCUMENT', path: 'document.scenes[0].objects' });
		} finally {
			limits = {};
		}

		limits = { maxScenesPerProject: 1, maxDocumentKb: 1 };

		try {
			const tooMany = await request(server)
				.put(path)
				.set(auth(owner))
				.send({
					document: {
						version: 1,
						scenes: [
							{ id: 'a', name: 'A', duration: 5 },
							{ id: 'b', name: 'B', duration: 5 }
						]
					},
					revision: 1
				})
				.expect(400);

			expect(tooMany.body).toMatchObject({ code: 'INVALID_DOCUMENT', path: 'document.scenes' });

			const tooLarge = await request(server)
				.put(path)
				.set(auth(owner))
				.send({
					document: {
						version: 1,
						scenes: [{ id: 'a', name: 'x'.repeat(80), duration: 5 }],
						pad: 'x'.repeat(2000)
					},
					revision: 1
				})
				.expect(413);

			expect(tooLarge.body).toMatchObject({ code: 'DOCUMENT_TOO_LARGE' });

			const count = await prisma.studio2dProject.count({ where: { userId: users[0] } });

			limits = { maxProjectsPerUser: count };

			const full = await request(server)
				.post('/studio-2d/projects')
				.set(auth(owner))
				.send({ name: 'One more', aspectRatio: '16:9' })
				.expect(409);

			expect(full.body).toMatchObject({ code: 'PROJECT_LIMIT' });
		} finally {
			limits = {};
		}

		// Nothing above changed the stored project.
		expect((await prisma.studio2dProject.findUniqueOrThrow({ where: { id: created.body.id } })).revision).toBe(1);
	});

	it("saves Library pictures and own files, and refuses drafts, unknown ids and other users' files", async () => {
		const server = app.getHttpServer();
		const add = async (
			status: 'DRAFT' | 'PUBLISHED' | 'RETIRED',
			ownerId: number | null = null,
			deletedAt: Date | null = null
		) => {
			const row = await prisma.asset.create({
				data: {
					ownerId,
					space: 'STUDIO_2D',
					kind: 'IMAGE',
					imageRole: 'PROP',
					name: `Tree ${status}`,
					status,
					deletedAt,
					fileLocation: `local://assets/studio_2d/image/test-${randomUUID()}.png`,
					fileSize: 10,
					fileSha256: 'x'.repeat(64),
					contentType: 'image/png',
					width: 40,
					height: 20,
					originalName: 'tree.png',
					createdById: users[0]
				}
			});

			pictures.push(row.id);

			return row.id;
		};
		const [published, retired, draft] = [await add('PUBLISHED'), await add('RETIRED'), await add('DRAFT')];
		const own = await add('PUBLISHED', users[0]);
		const ownDeleted = await add('PUBLISHED', users[0], new Date());
		const strangers = await add('PUBLISHED', users[1]);
		const picture = (id: string, assetId: string) => ({
			id,
			kind: 'picture',
			name: id,
			x: 960,
			y: 540,
			width: 400,
			height: 200,
			rotation: 0,
			opacity: 1,
			flipX: false,
			hidden: false,
			locked: false,
			assetId,
			start: 0,
			end: 5,
			trackId: `t_${id}`
		});
		const withPictures = (...objects: { id: string }[]) => ({
			version: 1,
			scenes: [
				{
					id: 'scene_1',
					name: 'Jungle',
					duration: 5,
					tracks: objects.map(object => ({
						id: `t_${object.id}`,
						name: object.id,
						hidden: false,
						locked: false
					})),
					objects
				}
			]
		});
		const created = await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: 'Jungle', aspectRatio: '16:9' })
			.expect(201);
		const path = `/studio-2d/projects/${created.body.id}`;

		// Retired Library files and deleted own files stay usable so projects that already use them keep saving.
		const document = withPictures(
			picture('a', published),
			picture('b', retired),
			picture('c', own),
			picture('d', ownDeleted)
		);

		await request(server).put(path).set(auth(owner)).send({ document, revision: 1 }).expect(200);
		expect((await request(server).get(path).set(auth(owner)).expect(200)).body.document).toEqual(document);

		for (const assetId of [draft, randomUUID(), strangers]) {
			const refused = await request(server)
				.put(path)
				.set(auth(owner))
				.send({ document: withPictures(picture('a', published), picture('e', assetId)), revision: 2 })
				.expect(400);

			expect(refused.body).toMatchObject({ code: 'PICTURE_UNAVAILABLE', assetIds: [assetId] });
		}

		expect((await prisma.studio2dProject.findUniqueOrThrow({ where: { id: created.body.id } })).revision).toBe(2);
	});

	it("saves Library audio and the owner's audio on tracks, and refuses drafts, pictures and other users' audio", async () => {
		const server = app.getHttpServer();
		const add = async (
			status: 'DRAFT' | 'PUBLISHED' | 'RETIRED',
			ownerId: number | null = null,
			space: 'AUDIO' | 'STUDIO_2D' = 'AUDIO'
		) => {
			const row = await prisma.asset.create({
				data: {
					ownerId,
					space,
					kind: space === 'AUDIO' ? 'AUDIO' : 'IMAGE',
					imageRole: space === 'AUDIO' ? null : 'PROP',
					name: `Sound ${status}`,
					status,
					fileLocation: `local://assets/test/${randomUUID()}.bin`,
					fileSize: 10,
					fileSha256: 'x'.repeat(64),
					contentType: space === 'AUDIO' ? 'audio/mpeg' : 'image/png',
					originalName: 'sound.mp3',
					createdById: users[0]
				}
			});

			pictures.push(row.id);

			return row.id;
		};
		const [published, retired, draft] = [await add('PUBLISHED'), await add('RETIRED'), await add('DRAFT')];
		const own = await add('PUBLISHED', users[0]);
		const strangers = await add('PUBLISHED', users[1]);
		const picture = await add('PUBLISHED', null, 'STUDIO_2D');
		const clip = (id: string, assetId: string, trackId: string, start: number, end: number) => ({
			id,
			kind: 'audio',
			name: id,
			hidden: false,
			locked: false,
			start,
			end,
			trackId,
			assetId,
			offset: 0,
			sourceDuration: 30,
			volume: 1
		});
		const withAudio = (...clips: ReturnType<typeof clip>[]) => ({
			version: 1,
			scenes: [
				{
					id: 'scene_1',
					name: 'Rain',
					duration: 6,
					tracks: [...new Set(clips.map(item => item.trackId))].map(id => ({
						id,
						name: id,
						hidden: false,
						locked: false
					})),
					objects: clips
				}
			]
		});
		const created = await request(server)
			.post('/studio-2d/projects')
			.set(auth(owner))
			.send({ name: 'Rain', aspectRatio: '16:9' })
			.expect(201);
		const path = `/studio-2d/projects/${created.body.id}`;
		const document = withAudio(
			clip('a', published, 't1', 0, 3),
			clip('b', retired, 't1', 3, 6),
			clip('c', own, 't2', 0, 6)
		);

		await request(server).put(path).set(auth(owner)).send({ document, revision: 1 }).expect(200);
		expect((await request(server).get(path).set(auth(owner)).expect(200)).body.document).toEqual(document);

		for (const assetId of [draft, randomUUID(), strangers, picture]) {
			const refused = await request(server)
				.put(path)
				.set(auth(owner))
				.send({
					document: withAudio(clip('a', published, 't1', 0, 3), clip('e', assetId, 't2', 0, 3)),
					revision: 2
				})
				.expect(400);

			expect(refused.body).toMatchObject({ code: 'AUDIO_UNAVAILABLE', assetIds: [assetId] });
		}

		expect((await prisma.studio2dProject.findUniqueOrThrow({ where: { id: created.body.id } })).revision).toBe(2);
	});
});
