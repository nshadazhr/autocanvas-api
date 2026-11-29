import { ForbiddenException, Injectable, type CanActivate } from '@nestjs/common';
import { AppSettingsService } from '../settings/app-settings.service.js';

/**
 * Lets requests through only while 2D Studio is switched on: the `enable2dStudio` key of the web app
 * settings (Super Admin → App Settings → Studio availability). Off unless explicitly turned on, so the
 * studio can be held back in production while the web app hides it. Use after the user guard.
 */
@Injectable()
export class Studio2dEnabledGuard implements CanActivate {
	constructor(private readonly settings: AppSettingsService) {}

	async canActivate() {
		const { values } = await this.settings.section('web-settings');

		if (values.enable2dStudio === true) return true;

		throw new ForbiddenException({ code: 'STUDIO_DISABLED', message: '2D Studio is turned off.' });
	}
}
