import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthGuard } from '../auth/auth.guard.js';
import { Studio2dController } from './studio-2d.controller.js';
import { Studio2dEnabledGuard } from './studio-2d-enabled.guard.js';
import { Studio2dService } from './studio-2d.service.js';

const signedIn = {
	canActivate: (context: { switchToHttp: () => { getRequest: () => Record<string, unknown> } }) => {
		context.switchToHttp().getRequest().user = { id: 5, email: 'member@example.com' };

		return true;
	}
};

describe('2D Studio HTTP routes', () => {
	let app: INestApplication;
	const calls: unknown[][] = [];

	beforeAll(async () => {
		const service = {
			list: (...args: unknown[]) => {
				calls.push(['list', ...args]);

				return [];
			},
			get: (...args: unknown[]) => {
				calls.push(['get', ...args]);

				return { id: args[1] };
			}
		};
		const moduleRef = await Test.createTestingModule({
			controllers: [Studio2dController],
			providers: [{ provide: Studio2dService, useValue: service }]
		})
			.overrideGuard(AuthGuard)
			.useValue(signedIn)
			.overrideGuard(Studio2dEnabledGuard)
			.useValue({ canActivate: () => true })
			.compile();

		app = moduleRef.createNestApplication();
		await app.init();
	});

	afterAll(async () => {
		await app.close();
	});

	it('serves projects under /studio-2d/projects for the signed-in user', async () => {
		await request(app.getHttpServer()).get('/studio-2d/projects').expect(200, []);
		await request(app.getHttpServer()).get('/studio-2d/projects/7').expect(200, { id: 7 });

		expect(calls).toEqual([
			['list', 5],
			['get', 5, 7]
		]);
	});

	it('rejects a project id that is not a number', async () => {
		await request(app.getHttpServer()).get('/studio-2d/projects/abc').expect(400);
	});

	it('no longer answers on the old /animation path or the removed scene routes', async () => {
		await request(app.getHttpServer()).get('/animation/projects').expect(404);
		await request(app.getHttpServer()).get('/studio-2d/projects/7/scenes').expect(404);
		await request(app.getHttpServer()).get('/studio-2d/health').expect(404);
	});
});
