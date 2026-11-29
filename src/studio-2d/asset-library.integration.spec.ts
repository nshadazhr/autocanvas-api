import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AdminAssetLibraryController } from '../admin/admin-asset-library.controller.js';
import { AdminAudioLibraryController } from '../admin/admin-audio-library.controller.js';
import { fakeStorage } from '../assets-3d/testing-fakes.js';
import { AdminAuthGuard, AuthGuard } from '../auth/auth.guard.js';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { TokenService } from '../auth/services/token.service.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import { AssetLibraryController } from './asset-library.controller.js';
import { AssetLibraryService } from './asset-library.service.js';
import { AudioLibraryController } from './audio-library.controller.js';
import { PNG_37X21 } from './picture-fixture.js';

/** A WAV file: RIFF/WAVE header with a short silent data chunk. */
const WAV = Buffer.concat([
	Buffer.from('RIFF'),
	Buffer.from([0x24, 0x00, 0x00, 0x00]),
	Buffer.from('WAVEfmt '),
	Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0]),
	Buffer.from('data'),
	Buffer.from([8, 0, 0, 0]),
	Buffer.alloc(8)
]);
/** An MP3 file starting with an ID3 tag. */
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32)]);

const databaseUrl = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (databaseUrl) {
	const url = new URL(databaseUrl);
	if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.endsWith('_test'))
		throw new Error('Disposable local test database required');
}

describe.skipIf(!databaseUrl)('Asset library: admin Library and My Assets (PostgreSQL + HTTP)', () => {
	const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
	const jwt = new JwtService({ secret: 'assets-test-access', signOptions: { expiresIn: '15m' } });
	const tokens = new TokenService(jwt, prisma as never);
	const users: number[] = [];
	const libraryFolders: string[] = [];
	const libraryAssets: string[] = [];
	const oldSecret = process.env.JWT_REFRESH_SECRET;
	const storage = fakeStorage();
	const tag = randomUUID().slice(0, 8);
	let app: INestApplication;
	let owner: { access_token: string };
	let stranger: { access_token: string };
	let studioOn = true;
	let studio3dOn = false;
	let limits: Record<string, unknown> = {};
	let audioLimits: Record<string, unknown> = {};
	const auth = (token: { access_token: string }) => ({ Authorization: `Bearer ${token.access_token}` });

	beforeAll(async () => {
		process.env.JWT_REFRESH_SECRET = 'assets-test-refresh';
		await prisma.$connect();

		const created = [];

		for (const name of ['admin', 'owner', 'stranger']) {
			const account = await prisma.user.create({
				data: { email: `assets-${name}-${randomUUID()}@example.test`, name, email_verified_at: new Date() }
			});

			users.push(account.id);
			created.push(account);
		}

		owner = await tokens.generateTokens(created[1], 'user');
		stranger = await tokens.generateTokens(created[2], 'user');

		// Admin sign-in is covered by the guards' own tests; here the admin routes act as the first user.
		const admin = {
			canActivate: (context: { switchToHttp: () => { getRequest: () => Record<string, unknown> } }) => {
				context.switchToHttp().getRequest().user = { id: users[0] };

				return true;
			}
		};
		const moduleRef = await Test.createTestingModule({
			controllers: [
				AssetLibraryController,
				AdminAssetLibraryController,
				AudioLibraryController,
				AdminAudioLibraryController
			],
			providers: [
				AssetLibraryService,
				AppSettingsService,
				AuthGuard,
				{ provide: StorageService, useValue: storage },
				{ provide: TokenService, useValue: tokens },
				{ provide: PrismaService, useValue: prisma },
				{ provide: ConfigService, useValue: { get: () => undefined } }
			]
		})
			.overrideGuard(AuthOriginGuard)
			.useValue(admin)
			.overrideGuard(AdminAuthGuard)
			.useValue(admin)
			.overrideGuard(SuperAdminGuard)
			.useValue(admin)
			.compile();

		app = moduleRef.createNestApplication();
		app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
		await app.init();

		const settings = app.get(AppSettingsService);
		const readSection = settings.section.bind(settings);

		settings.section = (async (name: string, locale?: string) =>
			name === 'web-settings'
				? { values: { enable2dStudio: studioOn, enable3dStudio: studio3dOn }, defaults: {} }
				: name === 'studio-2d'
					? { values: limits, defaults: {} }
					: name === 'audio-library'
						? { values: audioLimits, defaults: {} }
						: readSection(name, locale)) as typeof settings.section;
	});

	afterAll(async () => {
		await app?.close();
		await prisma.asset.deleteMany({ where: { OR: [{ id: { in: libraryAssets } }, { ownerId: { in: users } }] } });
		// Children before parents: folders were recorded as they were made.
		for (const id of [...libraryFolders].reverse()) await prisma.assetFolder.deleteMany({ where: { id } });
		await prisma.assetFolder.deleteMany({ where: { ownerId: { in: users } } });
		await prisma.authSession.deleteMany({ where: { userId: { in: users } } });
		await prisma.user.deleteMany({ where: { id: { in: users } } });
		await prisma.$disconnect();
		process.env.JWT_REFRESH_SECRET = oldSecret;
	});

	const adminFolder = async (name: string, parentId?: string) => {
		const response = await request(app.getHttpServer())
			.post('/admin/studio-2d/folders')
			.send({ name, parentId })
			.expect(201);

		libraryFolders.push(response.body.id);

		return response.body.id as string;
	};

	const adminUpload = async (name: string, folderId?: string) => {
		const call = request(app.getHttpServer())
			.post('/admin/studio-2d/assets')
			.field('name', name)
			.field('imageRole', 'PROP');

		if (folderId) call.field('folderId', folderId);

		const response = await call.attach('file', PNG_37X21, 'tree.png').expect(201);

		libraryAssets.push(response.body.id);

		return response.body;
	};

	const userUpload = (token: { access_token: string }, name: string, folderId?: string) => {
		const call = request(app.getHttpServer())
			.post('/studio-2d/my-assets')
			.set(auth(token))
			// The editor no longer sends a picture role; it is stored as PROP.
			.field('name', name);

		if (folderId) call.field('folderId', folderId);

		return call.attach('file', PNG_37X21, 'sky.png');
	};

	it('requires sign-in and refuses user routes while the 2D Studio is switched off', async () => {
		const server = app.getHttpServer();

		await request(server).get('/studio-2d/library').expect(401);
		await request(server).get('/studio-2d/my-assets').expect(401);

		studioOn = false;

		try {
			await request(server).get('/studio-2d/library').set(auth(owner)).expect(403);
			await request(server).post('/studio-2d/my-folders').set(auth(owner)).send({ name: 'x' }).expect(403);
		} finally {
			studioOn = true;
		}
	});

	it('lets the admin build Library folders and shows users only published files and their folders', async () => {
		const server = app.getHttpServer();
		const nature = await adminFolder(`Nature ${tag}`);
		const forest = await adminFolder('Forest', nature);
		const empty = await adminFolder(`Empty ${tag}`);
		const tree = await adminUpload('Pine', forest);

		expect(tree).toMatchObject({ status: 'DRAFT', kind: 'IMAGE', imageRole: 'PROP', folderId: forest, width: 37 });

		const admin = (await request(server).get('/admin/studio-2d/library').expect(200)).body;

		expect(admin.folders.map((folder: { id: string }) => folder.id)).toEqual(
			expect.arrayContaining([nature, forest, empty])
		);
		expect(admin.assets.find((asset: { id: string }) => asset.id === tree.id)).toMatchObject({ status: 'DRAFT' });

		// A draft is invisible to users, and so are folders with nothing published inside.
		const hidden = (await request(server).get('/studio-2d/library').set(auth(owner)).expect(200)).body;

		expect(hidden.assets.some((asset: { id: string }) => asset.id === tree.id)).toBe(false);
		expect(hidden.folders.some((folder: { id: string }) => [nature, forest, empty].includes(folder.id))).toBe(
			false
		);
		const refused = await request(server).get(`/studio-2d/assets/${tree.id}/file`).set(auth(owner)).expect(404);

		// A failure must never be cached as if it were the file.
		expect(refused.headers['cache-control']).toBe('private, no-store');

		await request(server).post(`/admin/studio-2d/assets/${tree.id}/publish`).expect(201);

		const shown = (await request(server).get('/studio-2d/library').set(auth(owner)).expect(200)).body;
		const ids = shown.folders.map((folder: { id: string }) => folder.id);

		expect(ids).toEqual(expect.arrayContaining([nature, forest]));
		expect(ids).not.toContain(empty);
		expect(shown.assets.find((asset: { id: string }) => asset.id === tree.id)).toEqual({
			id: tree.id,
			kind: 'IMAGE',
			imageRole: 'PROP',
			name: 'Pine',
			tags: [],
			folderId: forest,
			width: 37,
			height: 21,
			durationMs: null,
			fileSize: PNG_37X21.length
		});

		const file = await request(server).get(`/studio-2d/assets/${tree.id}/file`).set(auth(owner)).expect(200);

		expect(file.headers['content-type']).toBe('image/png');
		expect(file.headers['cache-control']).toBe('private, max-age=86400, immutable');

		// A retired file leaves the Library but still opens for projects that use it.
		await request(server).post(`/admin/studio-2d/assets/${tree.id}/retire`).expect(201);

		const retired = (await request(server).get('/studio-2d/library').set(auth(owner)).expect(200)).body;

		expect(retired.assets.some((asset: { id: string }) => asset.id === tree.id)).toBe(false);
		await request(server).get(`/studio-2d/assets/${tree.id}/file`).set(auth(owner)).expect(200);

		// Only drafts can be deleted for good; a folder with a retired file is not empty.
		const removal = await request(server).delete(`/admin/studio-2d/assets/${tree.id}`).expect(409);

		expect(removal.body.code).toBe('NOT_DRAFT');
		expect((await request(server).delete(`/admin/studio-2d/folders/${forest}`).expect(409)).body.code).toBe(
			'FOLDER_NOT_EMPTY'
		);

		const draft = await adminUpload('Draft rock', empty);

		await request(server).delete(`/admin/studio-2d/assets/${draft.id}`).expect(200);
		await request(server).delete(`/admin/studio-2d/folders/${empty}`).expect(200);
		libraryFolders.splice(libraryFolders.indexOf(empty), 1);
	});

	it('lets the admin set, replace and remove a Library folder cover that users can open', async () => {
		const server = app.getHttpServer();
		const folder = await adminFolder(`Covered ${tag}`);
		const coverOf = async () =>
			(await request(server).get('/admin/studio-2d/library').expect(200)).body.folders.find(
				(row: { id: string }) => row.id === folder
			).coverVersion as number | null;

		expect(await coverOf()).toBeNull();
		expect(
			(await request(server).get(`/studio-2d/library/folders/${folder}/cover`).set(auth(owner)).expect(404))
				.headers['cache-control']
		).toBe('private, no-store');

		const first = await request(server)
			.post(`/admin/studio-2d/folders/${folder}/cover`)
			.attach('file', PNG_37X21, 'cover.png')
			.expect(201);

		expect(typeof first.body.coverVersion).toBe('number');
		expect(await coverOf()).toBe(first.body.coverVersion);

		const firstKey = storage.uploads.at(-1)!;

		expect(firstKey.startsWith('assets/studio_2d/folder-cover/')).toBe(true);

		const shown = await request(server)
			.get(`/studio-2d/library/folders/${folder}/cover`)
			.set(auth(owner))
			.expect(200);

		expect(shown.headers['content-type']).toBe('image/png');
		expect(shown.headers['cache-control']).toBe('private, max-age=86400, immutable');

		// A new cover gets a new version and the old file is deleted.
		await new Promise(resolve => setTimeout(resolve, 5));

		const second = await request(server)
			.post(`/admin/studio-2d/folders/${folder}/cover`)
			.attach('file', PNG_37X21, 'cover.png')
			.expect(201);

		expect(second.body.coverVersion).not.toBe(first.body.coverVersion);
		expect(storage.deleted).toContain(`local://${firstKey}`);

		expect(
			(
				await request(server)
					.post(`/admin/studio-2d/folders/${folder}/cover`)
					.attach('file', Buffer.from('not a picture'), 'cover.png')
					.expect(400)
			).body.code
		).toBe('UNSUPPORTED_PICTURE');

		const removed = await request(server).delete(`/admin/studio-2d/folders/${folder}/cover`).expect(200);

		expect(removed.body.coverVersion).toBeNull();
		await request(server).get(`/studio-2d/library/folders/${folder}/cover`).set(auth(owner)).expect(404);

		// Deleting a folder deletes its cover file too.
		await request(server)
			.post(`/admin/studio-2d/folders/${folder}/cover`)
			.attach('file', PNG_37X21, 'c.png')
			.expect(201);

		const lastKey = storage.uploads.at(-1)!;

		await request(server).delete(`/admin/studio-2d/folders/${folder}`).expect(200);
		libraryFolders.splice(libraryFolders.indexOf(folder), 1);
		expect(storage.deleted).toContain(`local://${lastKey}`);

		// The users' cover route only reaches Library folders.
		const own = (
			await request(server)
				.post('/studio-2d/my-folders')
				.set(auth(owner))
				.send({ name: `Own ${tag}` })
				.expect(201)
		).body;

		expect(own.coverVersion).toBeNull();
		await request(server).get(`/studio-2d/library/folders/${own.id}/cover`).set(auth(owner)).expect(404);
		await request(server).delete(`/studio-2d/my-folders/${own.id}`).set(auth(owner)).expect(200);
	});

	it('keeps folder names unique without case, refuses cycles and limits the depth', async () => {
		const server = app.getHttpServer();
		const top = (
			await request(server).post('/studio-2d/my-folders').set(auth(owner)).send({ name: 'Cartoon' }).expect(201)
		).body;
		const child = (
			await request(server)
				.post('/studio-2d/my-folders')
				.set(auth(owner))
				.send({ name: 'Backgrounds', parentId: top.id })
				.expect(201)
		).body;

		const taken = await request(server)
			.post('/studio-2d/my-folders')
			.set(auth(owner))
			.send({ name: 'cartoon' })
			.expect(409);

		expect(taken.body.code).toBe('FOLDER_NAME_TAKEN');

		// The same name is fine under another parent and in another user's library.
		await request(server)
			.post('/studio-2d/my-folders')
			.set(auth(owner))
			.send({ name: 'Cartoon', parentId: top.id })
			.expect(201);
		await request(server).post('/studio-2d/my-folders').set(auth(stranger)).send({ name: 'Cartoon' }).expect(201);

		// Users get two levels by default.
		const deep = await request(server)
			.post('/studio-2d/my-folders')
			.set(auth(owner))
			.send({ name: 'Too deep', parentId: child.id })
			.expect(400);

		expect(deep.body).toMatchObject({ code: 'FOLDER_TOO_DEEP', limit: 2 });

		const cycle = await request(server)
			.patch(`/studio-2d/my-folders/${top.id}`)
			.set(auth(owner))
			.send({ parentId: child.id })
			.expect(400);

		expect(cycle.body.code).toBe('FOLDER_CYCLE');

		// Moving a folder that has folders inside counts their levels too.
		const other = (
			await request(server).post('/studio-2d/my-folders').set(auth(owner)).send({ name: 'Other' }).expect(201)
		).body;

		expect(
			(
				await request(server)
					.patch(`/studio-2d/my-folders/${top.id}`)
					.set(auth(owner))
					.send({ parentId: other.id })
					.expect(400)
			).body.code
		).toBe('FOLDER_TOO_DEEP');

		limits = { maxUserFolderDepth: 3 };

		try {
			const moved = await request(server)
				.patch(`/studio-2d/my-folders/${top.id}`)
				.set(auth(owner))
				.send({ parentId: other.id, name: 'Cartoons' })
				.expect(200);

			expect(moved.body).toMatchObject({ parentId: other.id, name: 'Cartoons' });
			await request(server)
				.patch(`/studio-2d/my-folders/${top.id}`)
				.set(auth(owner))
				.send({ parentId: null })
				.expect(200);
		} finally {
			limits = {};
		}

		// The owner now has four folders.
		limits = { maxUserFolders: 4 };

		try {
			const full = await request(server)
				.post('/studio-2d/my-folders')
				.set(auth(owner))
				.send({ name: 'One more' })
				.expect(409);

			expect(full.body).toMatchObject({ code: 'FOLDER_LIMIT', limit: 4 });
		} finally {
			limits = {};
		}
	});

	it('keeps My Assets private, usable at once, limited per user and safe to delete', async () => {
		const server = app.getHttpServer();
		const folder = (
			await request(server)
				.post('/studio-2d/my-folders')
				.set(auth(owner))
				.send({ name: `Skies ${tag}` })
				.expect(201)
		).body;
		const sky = (await userUpload(owner, 'Blue sky', folder.id).expect(201)).body;

		expect(sky).toMatchObject({ kind: 'IMAGE', imageRole: 'PROP', folderId: folder.id, name: 'Blue sky' });
		expect(sky).not.toHaveProperty('status');
		expect(storage.uploads.some(key => key.startsWith('assets/studio_2d/image/'))).toBe(true);

		const mine = (await request(server).get('/studio-2d/my-assets').set(auth(owner)).expect(200)).body;

		expect(mine.assets.map((asset: { id: string }) => asset.id)).toContain(sky.id);
		expect(mine.folders.map((row: { id: string }) => row.id)).toContain(folder.id);

		// Another user cannot see, change, delete, open or upload into it; neither can the Library list it.
		const theirs = (await request(server).get('/studio-2d/my-assets').set(auth(stranger)).expect(200)).body;

		expect(theirs.assets.some((asset: { id: string }) => asset.id === sky.id)).toBe(false);
		await request(server)
			.patch(`/studio-2d/my-assets/${sky.id}`)
			.set(auth(stranger))
			.send({ name: 'x' })
			.expect(404);
		await request(server).delete(`/studio-2d/my-assets/${sky.id}`).set(auth(stranger)).expect(404);
		await request(server).get(`/studio-2d/assets/${sky.id}/file`).set(auth(stranger)).expect(404);
		await request(server).delete(`/studio-2d/my-folders/${folder.id}`).set(auth(stranger)).expect(404);
		expect((await userUpload(stranger, 'Sneaky', folder.id).expect(404)).body.code).toBe('FOLDER_NOT_FOUND');
		expect(
			(await request(server).get('/studio-2d/library').set(auth(owner)).expect(200)).body.assets.some(
				(asset: { id: string }) => asset.id === sky.id
			)
		).toBe(false);

		// Users cannot put files into Library folders.
		const libraryFolder = await adminFolder(`Shared ${tag}`);

		expect((await userUpload(owner, 'Into library', libraryFolder).expect(404)).body.code).toBe('FOLDER_NOT_FOUND');

		// Rename and move to the top level.
		const renamed = await request(server)
			.patch(`/studio-2d/my-assets/${sky.id}`)
			.set(auth(owner))
			.send({ name: 'Evening sky', folderId: null, imageRole: 'PROP' })
			.expect(200);

		expect(renamed.body).toMatchObject({ name: 'Evening sky', folderId: null, imageRole: 'PROP' });

		limits = { maxUserAssets: 1 };

		try {
			expect((await userUpload(owner, 'Second').expect(409)).body).toMatchObject({
				code: 'ASSET_LIMIT',
				limit: 1
			});
		} finally {
			limits = {};
		}

		limits = { maxUserStorageMb: 1 };

		try {
			await userUpload(owner, 'Fits').expect(201);
		} finally {
			limits = {};
		}

		// Deleting hides the file, but the stored file still opens for projects that use it.
		await request(server).delete(`/studio-2d/my-assets/${sky.id}`).set(auth(owner)).expect(200);

		const after = (await request(server).get('/studio-2d/my-assets').set(auth(owner)).expect(200)).body;

		expect(after.assets.some((asset: { id: string }) => asset.id === sky.id)).toBe(false);
		await request(server).get(`/studio-2d/assets/${sky.id}/file`).set(auth(owner)).expect(200);
		await request(server).delete(`/studio-2d/my-assets/${sky.id}`).set(auth(owner)).expect(404);
		await request(server).delete(`/studio-2d/my-folders/${folder.id}`).set(auth(owner)).expect(200);
	});

	it('rejects invalid uploads and input', async () => {
		const server = app.getHttpServer();

		expect(
			(
				await request(server)
					.post('/studio-2d/my-assets')
					.set(auth(owner))
					.field('name', 'Nothing')
					.field('imageRole', 'PROP')
					.expect(400)
			).body.code
		).toBe('FILE_REQUIRED');
		expect(
			(
				await request(server)
					.post('/studio-2d/my-assets')
					.set(auth(owner))
					.field('name', 'Text')
					.field('imageRole', 'PROP')
					.attach('file', Buffer.from('not a picture'), 'a.png')
					.expect(400)
			).body.code
		).toBe('UNSUPPORTED_PICTURE');
		await request(server)
			.post('/studio-2d/my-assets')
			.set(auth(owner))
			.field('name', 'Bad role')
			.field('imageRole', 'CHARACTER')
			.attach('file', PNG_37X21, 'a.png')
			.expect(400);
		await request(server).post('/studio-2d/my-folders').set(auth(owner)).send({ name: '' }).expect(400);
		await request(server)
			.post('/studio-2d/my-folders')
			.set(auth(owner))
			.send({ name: 'x', parentId: 'not-a-uuid' })
			.expect(400);
		await request(server)
			.patch('/studio-2d/my-folders/not-a-uuid')
			.set(auth(owner))
			.send({ name: 'x' })
			.expect(400);
		await request(server)
			.post('/studio-2d/my-folders')
			.set(auth(owner))
			.send({ name: 'x', ownerId: 1 })
			.expect(400);

		limits = { maxPictureSide: 20 };

		try {
			expect((await userUpload(owner, 'Wide').expect(400)).body.code).toBe('PICTURE_TOO_BIG');
		} finally {
			limits = {};
		}
	});

	describe('Audio area', () => {
		/** Starts an audio upload as a user, or as the admin when `token` is null. */
		const audioUpload = (token: { access_token: string } | null) => {
			const call = request(app.getHttpServer()).post(
				token ? '/audio-library/my-audio' : '/admin/audio-library/assets'
			);

			if (token) call.set(auth(token));

			return call;
		};

		it('opens while either studio is on and is closed when both are off', async () => {
			const server = app.getHttpServer();

			await request(server).get('/audio-library/library').expect(401);

			studioOn = false;
			studio3dOn = true;

			try {
				await request(server).get('/audio-library/my-audio').set(auth(owner)).expect(200);
				studio3dOn = false;
				expect(
					(await request(server).get('/audio-library/my-audio').set(auth(owner)).expect(403)).body.code
				).toBe('STUDIO_DISABLED');
			} finally {
				studioOn = true;
				studio3dOn = false;
			}
		});

		it('lets the admin upload audio that users see once published, and keeps areas apart', async () => {
			const server = app.getHttpServer();
			const folder = (
				await request(server)
					.post('/admin/audio-library/folders')
					.send({ name: `Ambience ${tag}` })
					.expect(201)
			).body;

			libraryFolders.push(folder.id);

			const rain = (
				await audioUpload(null)
					.field('folderId', folder.id)
					.field('durationMs', '12500')
					.field('tags', 'Rain, Night')
					.attach('file', WAV, 'Soft rain.wav')
					.expect(201)
			).body;

			libraryAssets.push(rain.id);
			expect(rain).toMatchObject({
				kind: 'AUDIO',
				imageRole: null,
				name: 'Soft rain',
				status: 'DRAFT',
				contentType: 'audio/wav',
				durationMs: 12500,
				tags: ['rain', 'night'],
				folderId: folder.id
			});
			expect(storage.uploads.some(key => key.startsWith('assets/audio/audio/'))).toBe(true);

			// Drafts stay hidden from users; published files and their folders show.
			let browse = (await request(server).get('/audio-library/library').set(auth(owner)).expect(200)).body;

			expect(browse.assets.some((asset: { id: string }) => asset.id === rain.id)).toBe(false);
			await request(server).get(`/audio-library/files/${rain.id}`).set(auth(owner)).expect(404);
			await request(server).post(`/admin/audio-library/assets/${rain.id}/publish`).expect(201);
			browse = (await request(server).get('/audio-library/library').set(auth(owner)).expect(200)).body;
			expect(browse.assets.find((asset: { id: string }) => asset.id === rain.id)).toMatchObject({
				name: 'Soft rain',
				durationMs: 12500
			});
			expect(browse.folders.map((row: { id: string }) => row.id)).toContain(folder.id);

			const file = await request(server).get(`/audio-library/files/${rain.id}`).set(auth(owner)).expect(200);

			expect(file.headers['content-type']).toContain('audio/wav');
			expect(file.headers['cache-control']).toBe('private, max-age=86400, immutable');

			// Audio never appears in the 2D area and pictures never in the Audio area.
			expect(
				(await request(server).get('/studio-2d/library').set(auth(owner)).expect(200)).body.assets.some(
					(asset: { id: string }) => asset.id === rain.id
				)
			).toBe(false);

			const picture = await adminUpload(`Pic ${tag}`);

			await request(server).get(`/audio-library/files/${picture.id}`).set(auth(owner)).expect(404);
			await request(server).get(`/admin/audio-library/assets/${picture.id}/file`).expect(404);
			expect(
				(await audioUpload(null).field('name', 'Picture here').attach('file', PNG_37X21, 'x.png').expect(400))
					.body.code
			).toBe('UNSUPPORTED_AUDIO');
			// An audio folder is not a 2D folder, so pictures cannot be put into it.
			expect(
				(
					await request(server)
						.post('/admin/studio-2d/assets')
						.field('name', 'Wrong folder')
						.field('imageRole', 'PROP')
						.field('folderId', folder.id)
						.attach('file', PNG_37X21, 'x.png')
						.expect(404)
				).body.code
			).toBe('FOLDER_NOT_FOUND');

			// Folder covers work for audio folders too.
			await request(server)
				.post(`/admin/audio-library/folders/${folder.id}/cover`)
				.attach('file', PNG_37X21, 'cover.png')
				.expect(201);
			await request(server).get(`/audio-library/library/folders/${folder.id}/cover`).set(auth(owner)).expect(200);
			await request(server).post(`/admin/audio-library/assets/${rain.id}/retire`).expect(201);
			await request(server).get(`/audio-library/files/${rain.id}`).set(auth(owner)).expect(200);
		});

		it('keeps each user’s audio private, limited by the audio settings and safe to delete', async () => {
			const server = app.getHttpServer();
			const folder = (
				await request(server)
					.post('/audio-library/my-folders')
					.set(auth(owner))
					.send({ name: `Voices ${tag}` })
					.expect(201)
			).body;
			const song = (
				await audioUpload(owner).field('folderId', folder.id).attach('file', MP3, 'My song.mp3').expect(201)
			).body;

			expect(song).toMatchObject({ kind: 'AUDIO', name: 'My song', folderId: folder.id, durationMs: null });
			expect(song).not.toHaveProperty('status');

			const mine = (await request(server).get('/audio-library/my-audio').set(auth(owner)).expect(200)).body;

			expect(mine.assets.map((asset: { id: string }) => asset.id)).toContain(song.id);
			// The 2D My Assets and the audio library are separate.
			expect(
				(await request(server).get('/studio-2d/my-assets').set(auth(owner)).expect(200)).body.assets.some(
					(asset: { id: string }) => asset.id === song.id
				)
			).toBe(false);

			const theirs = (await request(server).get('/audio-library/my-audio').set(auth(stranger)).expect(200)).body;

			expect(theirs.assets.some((asset: { id: string }) => asset.id === song.id)).toBe(false);
			await request(server).get(`/audio-library/files/${song.id}`).set(auth(stranger)).expect(404);
			await request(server)
				.patch(`/audio-library/my-audio/${song.id}`)
				.set(auth(stranger))
				.send({ name: 'x' })
				.expect(404);

			// Audio limits come from the audio settings, not the 2D ones.
			limits = { maxUserAssets: 1 };

			try {
				await audioUpload(owner).attach('file', WAV, 'b.wav').expect(201);
			} finally {
				limits = {};
			}

			audioLimits = { maxUserFiles: 2 };

			try {
				expect((await audioUpload(owner).attach('file', WAV, 'c.wav').expect(409)).body).toMatchObject({
					code: 'ASSET_LIMIT',
					limit: 2
				});
			} finally {
				audioLimits = {};
			}

			audioLimits = { maxUserFolderDepth: 1 };

			try {
				expect(
					(
						await request(server)
							.post('/audio-library/my-folders')
							.set(auth(owner))
							.send({ name: 'Inner', parentId: folder.id })
							.expect(400)
					).body.code
				).toBe('FOLDER_TOO_DEEP');
			} finally {
				audioLimits = {};
			}

			audioLimits = { maxAudioFileMb: 1 };

			try {
				expect(
					(
						await audioUpload(owner)
							.attach('file', Buffer.concat([WAV, Buffer.alloc(1024 * 1024)]), 'big.wav')
							.expect(413)
					).body.code
				).toBe('FILE_TOO_LARGE');
			} finally {
				audioLimits = {};
			}

			await request(server)
				.patch(`/audio-library/my-audio/${song.id}`)
				.set(auth(owner))
				.send({ name: 'Theme', folderId: null })
				.expect(200);
			await request(server).delete(`/audio-library/my-audio/${song.id}`).set(auth(owner)).expect(200);
			await request(server).get(`/audio-library/files/${song.id}`).set(auth(owner)).expect(200);
			await request(server).delete(`/audio-library/my-folders/${folder.id}`).set(auth(owner)).expect(200);
		});

		it('rejects invalid audio uploads', async () => {
			const server = app.getHttpServer();

			expect((await audioUpload(owner).field('name', 'Nothing').expect(400)).body.code).toBe('FILE_REQUIRED');
			expect(
				(await audioUpload(owner).attach('file', Buffer.from('plain text'), 'a.mp3').expect(400)).body.code
			).toBe('UNSUPPORTED_AUDIO');
			await audioUpload(owner).field('durationMs', '-5').attach('file', WAV, 'a.wav').expect(400);
			await audioUpload(owner).field('imageRole', 'PROP').attach('file', WAV, 'a.wav').expect(400);
			await request(server).post('/audio-library/my-folders').set(auth(owner)).send({ name: '' }).expect(400);
		});
	});
});
