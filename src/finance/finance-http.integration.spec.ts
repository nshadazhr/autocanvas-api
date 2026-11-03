import 'reflect-metadata';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TokenService } from '../auth/services/token.service.js';
import { AdminAuthGuard } from '../auth/auth.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
import { AdminFinanceController } from '../admin/admin-finance.controller.js';
import { FinanceService } from './finance.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { ConfigService } from '@nestjs/config';
const url = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (url && (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname) || !new URL(url).pathname.endsWith('_test')))
	throw new Error('Disposable local test database required');
describe.skipIf(!url)('Finance HTTP authorization', () => {
	const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
	const tokens = new TokenService(new JwtService({ secret: 'finance-fixture-access' }), db as any);
	let app: INestApplication;
	const accounts: { id: number; role: string; token: string }[] = [];
	beforeAll(async () => {
		vi.stubEnv('JWT_REFRESH_SECRET', 'finance-fixture-refresh');
		vi.stubEnv('NODE_ENV', 'test');
		vi.stubEnv('ADMIN_ORIGIN', 'http://localhost:3001');
		await db.$connect();
		for (const role of ['SUPERADMIN', 'ADMIN', 'USER'] as const) {
			const account = await db.user.create({
				data: { email: randomUUID() + '@example.test', role, email_verified_at: new Date() }
			});
			accounts.push({
				id: account.id,
				role,
				token: (await tokens.generateTokens(account, role === 'USER' ? 'user' : 'admin')).access_token
			});
		}
		Reflect.defineMetadata('design:paramtypes', [FinanceService], AdminFinanceController);
		const settings = new AppSettingsService(db as any, new ConfigService({}));
		const module = await Test.createTestingModule({
			controllers: [AdminFinanceController],
			providers: [
				{ provide: FinanceService, useValue: new FinanceService(db as any, settings) },
				{ provide: PrismaService, useValue: db },
				{ provide: TokenService, useValue: tokens },
				{ provide: AdminAuthGuard, useValue: new AdminAuthGuard(tokens) },
				{ provide: SuperAdminGuard, useValue: new SuperAdminGuard(db as any) },
				AuthOriginGuard
			]
		}).compile();
		app = module.createNestApplication();
		await app.init();
	});
	afterAll(async () => {
		await app?.close();
		await db.authSession.deleteMany({ where: { userId: { in: accounts.map(a => a.id) } } });
		await db.user.deleteMany({ where: { id: { in: accounts.map(a => a.id) } } });
		await db.$disconnect();
		vi.unstubAllEnvs();
	});
	it('rejects guest, user-realm and ordinary admin reads', async () => {
		await request(app.getHttpServer()).get('/admin/finance/metadata').expect(401);
		await request(app.getHttpServer())
			.get('/admin/finance/metadata')
			.set('Authorization', 'Bearer ' + accounts[2].token)
			.expect(401);
		await request(app.getHttpServer())
			.get('/admin/finance/metadata')
			.set('Authorization', 'Bearer ' + accounts[1].token)
			.expect(403);
	});
	it('allows Super Admin metadata without shared caching', async () => {
		const response = await request(app.getHttpServer())
			.get('/admin/finance/metadata')
			.set('Authorization', 'Bearer ' + accounts[0].token)
			.expect(200);
		expect(response.headers['cache-control']).toBe('private, no-store');
		expect(response.body.billingUnits).toContain('outputAudioTokens');
	});

	it('guards the model-cost report and validates its private query contract', async () => {
		const path = '/admin/finance/model-costs';
		for (const [account, status] of [
			[undefined, 401],
			[accounts[1], 403],
			[accounts[2], 401]
		] as const) {
			const req = request(app.getHttpServer()).get(path);
			if (account) req.set('Authorization', 'Bearer ' + account.token);
			await req.expect(status);
		}
		const query = { environment: 'test', from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' };
		const response = await request(app.getHttpServer())
			.get(path)
			.query(query)
			.set('Authorization', 'Bearer ' + accounts[0].token)
			.expect(200);
		expect(response.headers['cache-control']).toBe('private, no-store');
		expect(response.body.coverage.sourceLimit).toBe(10000);
		await request(app.getHttpServer())
			.get(path)
			.query({ ...query, extra: 'bad' })
			.set('Authorization', 'Bearer ' + accounts[0].token)
			.expect(400);
	});
	it('checks mutation origins and rejects malformed monetary payloads', async () => {
		await request(app.getHttpServer())
			.post('/admin/finance/rates')
			.set('Authorization', 'Bearer ' + accounts[0].token)
			.set('Origin', 'https://evil.example')
			.send({})
			.expect(403);
		await request(app.getHttpServer())
			.post('/admin/finance/rates')
			.set('Authorization', 'Bearer ' + accounts[0].token)
			.set('Origin', 'http://localhost:3001')
			.send({})
			.expect(400);
		await request(app.getHttpServer())
			.post('/admin/finance/proposal')
			.set('Authorization', 'Bearer ' + accounts[1].token)
			.set('Origin', 'http://localhost:3001')
			.send({ costInr: '1' })
			.expect(403);
	});
	it('enforces current role on an existing token after demotion', async () => {
		await db.user.update({ where: { id: accounts[0].id }, data: { role: 'ADMIN' } });
		await request(app.getHttpServer())
			.get('/admin/finance/metadata')
			.set('Authorization', 'Bearer ' + accounts[0].token)
			.expect(403);
	});
});
