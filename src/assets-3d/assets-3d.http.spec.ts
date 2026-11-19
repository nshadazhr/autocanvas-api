import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAssets3dController } from '../admin/admin-assets-3d.controller.js';
import { AdminAuthGuard, AuthGuard } from '../auth/auth.guard.js';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { Studio3dEnabledGuard } from '../studio-3d/studio-3d-enabled.guard.js';
import { Assets3dController } from './assets-3d.controller.js';
import { Assets3dService } from './assets-3d.service.js';
import { buildGlb } from './glb-fixture.js';
import { fakePrisma, fakeStorage } from './testing-fakes.js';

const allow = {
	canActivate: (context: { switchToHttp: () => { getRequest: () => Record<string, unknown> } }) => {
		context.switchToHttp().getRequest().user = { id: 5 };

		return true;
	}
};

describe('asset library HTTP routes', () => {
	let app: INestApplication;
	let storage: ReturnType<typeof fakeStorage>;

	beforeAll(async () => {
		const db = fakePrisma();

		storage = fakeStorage();

		const service = new Assets3dService(
			db as never,
			storage as never,
			{ section: async () => ({ values: {} }) } as never
		);
		const moduleRef = await Test.createTestingModule({
			controllers: [AdminAssets3dController, Assets3dController],
			providers: [{ provide: Assets3dService, useValue: service }]
		})
			.overrideGuard(AuthOriginGuard)
			.useValue(allow)
			.overrideGuard(AdminAuthGuard)
			.useValue(allow)
			.overrideGuard(SuperAdminGuard)
			.useValue(allow)
			.overrideGuard(AuthGuard)
			.useValue(allow)
			.overrideGuard(Studio3dEnabledGuard)
			.useValue(allow)
			.compile();

		app = moduleRef.createNestApplication();
		app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
		await app.init();
	});

	afterAll(async () => {
		await app.close();
	});

	const upload = (fields: Record<string, string>, glb: Buffer = buildGlb()) => {
		const req = request(app.getHttpServer()).post('/admin/assets-3d');

		for (const [key, value] of Object.entries(fields)) req.field(key, value);

		return req.attach('file', glb, { filename: 'model.glb', contentType: 'model/gltf-binary' });
	};

	it('protects the admin routes with origin, admin session and Super Admin guards, and user routes with a user session', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, AdminAssets3dController)).toEqual([
			AuthOriginGuard,
			AdminAuthGuard,
			SuperAdminGuard
		]);
		expect(Reflect.getMetadata(GUARDS_METADATA, Assets3dController)).toEqual([AuthGuard, Studio3dEnabledGuard]);
	});

	it('accepts a multipart upload, validates its fields and keeps the draft away from users', async () => {
		const created = await upload({ type: 'CHARACTER', name: 'Village Man' }).expect(201);

		expect(created.body).toMatchObject({ slug: 'village_man', version: 1, status: 'DRAFT' });
		expect(JSON.stringify(created.body)).not.toContain('local://');

		await request(app.getHttpServer()).get('/assets-3d').expect(200, []);
		await request(app.getHttpServer()).get(`/assets-3d/${created.body.id}/file`).expect(404);

		const adminFile = await request(app.getHttpServer())
			.get(`/admin/assets-3d/${created.body.id}/file`)
			.buffer(true)
			.parse((res, done) => {
				const chunks: Buffer[] = [];

				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => done(null, Buffer.concat(chunks)));
			})
			.expect(200);

		expect(adminFile.headers['content-type']).toContain('model/gltf-binary');
		expect(adminFile.headers['cache-control']).toBe('private, no-store');
		expect(Buffer.compare(adminFile.body as Buffer, buildGlb())).toBe(0);

		await request(app.getHttpServer()).post(`/admin/assets-3d/${created.body.id}/publish`).expect(201);

		const catalog = await request(app.getHttpServer()).get('/assets-3d').expect(200);

		expect(catalog.body).toHaveLength(1);
		expect(catalog.body[0]).toMatchObject({ id: created.body.id, hasThumbnail: false });

		const userFile = await request(app.getHttpServer()).get(`/assets-3d/${created.body.id}/file`).expect(200);

		expect(userFile.headers['cache-control']).toBe('private, max-age=86400, immutable');

		// Failures are never kept by the browser: no thumbnail here, and an unknown file.
		const noThumbnail = await request(app.getHttpServer()).get(`/assets-3d/${created.body.id}/thumbnail`);

		expect(noThumbnail.status).toBeGreaterThanOrEqual(400);
		expect(noThumbnail.headers['cache-control']).toBe('private, no-store');

		const unknown = await request(app.getHttpServer())
			.get('/assets-3d/00000000-0000-4000-8000-000000000999/file')
			.expect(404);

		expect(unknown.headers['cache-control']).toBe('private, no-store');
	});

	it('rejects unknown fields, a missing type and malformed identifiers', async () => {
		await upload({ type: 'CHARACTER', name: 'X', surprise: '1' }).expect(400);
		await upload({ name: 'No Type' }).expect(400);
		await upload({ type: 'DRAGON', name: 'Wrong Type' }).expect(400);
		await request(app.getHttpServer()).get('/admin/assets-3d/not-a-uuid').expect(400);
		await request(app.getHttpServer()).get('/admin/assets-3d?status=BOGUS').expect(400);
		await request(app.getHttpServer()).get('/assets-3d?type=BOGUS').expect(400);
	});

	it('returns the failed checks when the model does not meet the specification', async () => {
		const response = await upload(
			{ type: 'CHARACTER', name: 'Broken' },
			buildGlb({ bones: [], morphs: [] })
		).expect(400);

		expect(response.body).toMatchObject({ code: 'ASSET_INVALID' });
		expect(
			response.body.checks.some(
				(check: { id: string; status: string }) => check.id === 'bones' && check.status === 'fail'
			)
		).toBe(true);
	});

	it('reports a missing file clearly', async () => {
		const response = await request(app.getHttpServer())
			.post('/admin/assets-3d')
			.field('type', 'CHARACTER')
			.field('name', 'No File')
			.expect(400);

		expect(response.body).toMatchObject({ code: 'FILE_REQUIRED' });
	});
});
