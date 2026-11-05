import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { Assets3dController } from '../assets-3d/assets-3d.controller.js';
import { AuthGuard } from '../auth/auth.guard.js';
import type { AppSettingsService } from '../settings/app-settings.service.js';
import { Studio3dProjectsController } from './studio-3d-projects.controller.js';
import { Studio3dEnabledGuard } from './studio-3d-enabled.guard.js';
import { UserAudioController } from './user-audio.controller.js';

const guardWith = (values: Record<string, unknown>) =>
	new Studio3dEnabledGuard({
		section: async () => ({ values, defaults: {} })
	} as unknown as AppSettingsService);

describe('3D Studio switch', () => {
	it('lets requests through only when enable3dStudio is exactly true', async () => {
		expect(await guardWith({ enable3dStudio: true }).canActivate()).toBe(true);

		for (const values of [{}, { enable3dStudio: false }, { enable3dStudio: 'true' }, { enableVideoStudio: true }]) {
			const refused = await guardWith(values)
				.canActivate()
				.catch((error: unknown) => error);

			expect(refused).toBeInstanceOf(ForbiddenException);
			expect((refused as ForbiddenException).getResponse()).toMatchObject({ code: 'STUDIO_DISABLED' });
		}
	});

	it('guards every user-facing 3D route after sign-in', () => {
		for (const controller of [Studio3dProjectsController, UserAudioController, Assets3dController])
			expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([AuthGuard, Studio3dEnabledGuard]);
	});
});
