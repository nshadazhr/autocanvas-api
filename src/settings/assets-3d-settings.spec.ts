import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AppSettingsService } from './app-settings.service.js';
import { runtimeDefaults } from './runtime-settings.js';

// Validation runs before anything is saved, so storage is never reached in these cases.
const service = new AppSettingsService({} as never, { get: () => undefined } as never);

describe('assets-3d runtime settings validation', () => {
	it('has defaults for every limit used by the asset library', () => {
		expect(Object.keys(runtimeDefaults['assets-3d']).sort()).toEqual([
			'maxAnimationFileMb',
			'maxCharacterFileMb',
			'maxCharacterTriangles',
			'maxEnvironmentFileMb',
			'maxEnvironmentTriangles',
			'maxPropFileMb',
			'maxPropTriangles',
			'maxTextureSize'
		]);
	});

	it.each([
		[{ maxCharacterFileMb: 65 }],
		[{ maxTextureSize: 8193 }],
		[{ maxCharacterTriangles: 10000001 }],
		[{ maxCharacterFileMb: 0 }],
		[{ maxCharacterFileMb: 1.5 }],
		[{ maxCharacterFileMb: '5' }],
		[{ unknownLimit: 5 }]
	])('rejects %j', async values => {
		await expect(service.updateSection('assets-3d', values)).rejects.toBeInstanceOf(BadRequestException);
	});

	it.each([
		[{ maxDocumentKb: 96 }],
		[{ maxAudioFileMb: 65 }],
		[{ maxAudioFilesPerUser: 10001 }],
		[{ maxScenesPerProject: 101 }],
		[{ maxObjectsPerScene: 0 }]
	])('rejects studio-3d %j', async values => {
		await expect(service.updateSection('studio-3d', values)).rejects.toBeInstanceOf(BadRequestException);
	});
});
