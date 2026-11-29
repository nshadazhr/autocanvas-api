import 'reflect-metadata';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AdminCreditsController, UsageReviewDto } from './admin-credits.controller.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreditsService } from '../credits/credits.service.js';
import { TokenService } from '../auth/services/token.service.js';
import { AdminAuthGuard } from '../auth/auth.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
const rows = vi.fn(async () => []);
const review = vi.fn(async () => ({ status: 'SETTLED' }));
describe('usage billing administrative HTTP boundary', () => {
	let app: INestApplication;
	beforeAll(async () => {
		Reflect.defineMetadata('design:paramtypes', [TokenService], AdminAuthGuard);
		Reflect.defineMetadata('design:paramtypes', [PrismaService], SuperAdminGuard);
		Reflect.defineMetadata('design:paramtypes', [PrismaService, CreditsService], AdminCreditsController);
		Reflect.defineMetadata(
			'design:paramtypes',
			[Object, String, UsageReviewDto],
			AdminCreditsController.prototype,
			'reconcileUsage'
		);
		const module = await Test.createTestingModule({
			controllers: [AdminCreditsController],
			providers: [
				AdminAuthGuard,
				SuperAdminGuard,
				AuthOriginGuard,
				{
					provide: PrismaService,
					useValue: {
						user: {
							findUnique: async ({ where }: any) => ({
								id: where.id,
								role: where.id === 2 ? 'SUPERADMIN' : where.id === 1 ? 'ADMIN' : 'USER'
							})
						},
						usageBillingReservation: { findMany: rows }
					}
				},
				{ provide: CreditsService, useValue: { billingReview: review } },
				{
					provide: TokenService,
					useValue: {
						verifyAccessToken: async (token: string, realm: string) => ({
							id: Number(token),
							realm: token === '9' ? 'user' : realm
						})
					}
				}
			]
		}).compile();
		app = module.createNestApplication();
		app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
		await app.init();
	});
	afterAll(async () => app.close());
	const path = '/admin/credits/usage-reservations';
	const payload = {
		providerCostInr: '1.25',
		note: 'Verified provider invoice',
		requestId: '11111111-1111-4111-8111-111111111111'
	};
	it('requires the current SUPERADMIN role and admin token realm for reads and writes', async () => {
		for (const token of ['', '1', '3', '9']) {
			const headers = token ? { Authorization: 'Bearer ' + token } : {};
			const status = !token || token === '9' ? 401 : 403;
			await request(app.getHttpServer()).get(path).set(headers).expect(status);
			await request(app.getHttpServer())
				.post(path + '/fixture/reconcile')
				.set(headers)
				.send(payload)
				.expect(status);
		}
		const response = await request(app.getHttpServer()).get(path).set('Authorization', 'Bearer 2').expect(200);
		expect(response.headers['cache-control']).toBe('private, no-store');
	});
	it('validates pagination and status before reaching persistence', async () => {
		const count = rows.mock.calls.length;
		for (const query of ['page=0', 'page=1.5', 'page=10001', 'status=INVALID'])
			await request(app.getHttpServer())
				.get(path + '?' + query)
				.set('Authorization', 'Bearer 2')
				.expect(400);
		expect(rows.mock.calls.length).toBe(count);
	});
	it('rejects cross-origin reconciliation and invalid DTOs before any balance mutation', async () => {
		const count = review.mock.calls.length;
		await request(app.getHttpServer())
			.post(path + '/fixture/reconcile')
			.set('Authorization', 'Bearer 2')
			.set('Origin', 'https://untrusted.example')
			.send(payload)
			.expect(403);
		for (const patch of [{ requestId: 'bad' }, { note: '  ' }, { providerCostInr: 1 }, { extra: true }])
			await request(app.getHttpServer())
				.post(path + '/fixture/reconcile')
				.set('Authorization', 'Bearer 2')
				.send({ ...payload, ...patch })
				.expect(400);
		expect(review.mock.calls.length).toBe(count);
	});
	it('passes authenticated actor and validated reconciliation to the locked service', async () => {
		await request(app.getHttpServer())
			.post(path + '/fixture/reconcile')
			.set('Authorization', 'Bearer 2')
			.send(payload)
			.expect(201);
		expect(review).toHaveBeenCalledWith('fixture', '1.25', 2, payload.note, payload.requestId);
	});
});
