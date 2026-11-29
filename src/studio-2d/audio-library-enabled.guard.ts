import { ForbiddenException, Injectable, type CanActivate } from '@nestjs/common';
import { AppSettingsService } from '../settings/app-settings.service.js';

/**
 * Lets requests through while either studio that uses the shared Audio area is switched on: the
 * `enable2dStudio` or `enable3dStudio` key of the web app settings. Use after the user guard.
 */
@Injectable()
export class AudioLibraryEnabledGuard implements CanActivate {
	constructor(private readonly settings: AppSettingsService) {}

	async canActivate() {
		const { values } = await this.settings.section('web-settings');

		if (values.enable2dStudio === true || values.enable3dStudio === true) return true;

		throw new ForbiddenException({ code: 'STUDIO_DISABLED', message: '2D and 3D Studio are turned off.' });
	}
}
