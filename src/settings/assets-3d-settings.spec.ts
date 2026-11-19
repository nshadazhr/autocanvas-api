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

	it('has defaults for every 2D Studio limit', () => {
		expect(Object.keys(runtimeDefaults['studio-2d']).sort()).toEqual([
			'maxAudioClips',
			'maxCameraShots',
			'maxDocumentKb',
			'maxObjectsPerScene',
			'maxPictureFileMb',
			'maxPictureSide',
			'maxProjectsPerUser',
			'maxSceneMinutes',
			'maxScenesPerProject',
			'maxUserAssets',
			'maxUserFolderDepth',
			'maxUserFolders',
			'maxUserStorageMb'
		]);
	});

	it.each([
		[{ maxDocumentKb: 96 }],
		[{ maxProjectsPerUser: 10001 }],
		[{ maxScenesPerProject: 201 }],
		[{ maxScenesPerProject: 0 }],
		[{ maxProjectsPerUser: '5' }],
		[{ maxObjectsPerScene: 501 }],
		[{ maxPictureFileMb: 21 }],
		[{ maxPictureSide: 8193 }],
		[{ maxSceneMinutes: 61 }],
		[{ maxCameraShots: 501 }],
		[{ maxAudioClips: 101 }],
		[{ maxUserFolderDepth: 11 }],
		[{ maxUserFolders: 1001 }],
		[{ maxUserAssets: 10001 }],
		[{ maxUserStorageMb: 100001 }],
		[{ maxAudioFileMb: 10 }]
	])('rejects studio-2d %j', async values => {
		await expect(service.updateSection('studio-2d', values)).rejects.toBeInstanceOf(BadRequestException);
	});

	it('has defaults for every audio library limit', () => {
		expect(Object.keys(runtimeDefaults['audio-library']).sort()).toEqual([
			'maxAudioFileMb',
			'maxUserFiles',
			'maxUserFolderDepth',
			'maxUserFolders',
			'maxUserStorageMb'
		]);
	});

	it.each([
		[{ maxAudioFileMb: 51 }],
		[{ maxAudioFileMb: 0 }],
		[{ maxUserFolderDepth: 11 }],
		[{ maxUserFolders: 1001 }],
		[{ maxUserFiles: 10001 }],
		[{ maxUserStorageMb: 100001 }],
		[{ maxUserFiles: '5' }],
		[{ maxPictureFileMb: 5 }]
	])('rejects audio-library %j', async values => {
		await expect(service.updateSection('audio-library', values)).rejects.toBeInstanceOf(BadRequestException);
	});
});
