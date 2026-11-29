import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { AuthGuard } from '../auth/auth.guard.js';
import type { AppSettingsService } from '../settings/app-settings.service.js';
import { Studio2dController } from './studio-2d.controller.js';
import { Studio2dEnabledGuard } from './studio-2d-enabled.guard.js';

const guardWith = (values: Record<string, unknown>) =>
	new Studio2dEnabledGuard({
		section: async () => ({ values, defaults: {} })
	} as unknown as AppSettingsService);

describe('2D Studio switch', () => {
	it('lets requests through only when enable2dStudio is exactly true', async () => {
		expect(await guardWith({ enable2dStudio: true }).canActivate()).toBe(true);

		for (const values of [{}, { enable2dStudio: false }, { enable2dStudio: 'true' }, { enable3dStudio: true }]) {
			const refused = await guardWith(values)
				.canActivate()
				.catch((error: unknown) => error);

			expect(refused).toBeInstanceOf(ForbiddenException);
			expect((refused as ForbiddenException).getResponse()).toMatchObject({ code: 'STUDIO_DISABLED' });
		}
	});

	it('guards every 2D Studio route after sign-in', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, Studio2dController)).toEqual([AuthGuard, Studio2dEnabledGuard]);
	});
});
