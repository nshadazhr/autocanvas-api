export const runtimeDefaults = {
	'web-settings': { showStats: true, showChannels: true, defaultLanguage: 'en' },
	features: {
		maintenanceMode: false,
		audioEnabled: true,
		analysisEnabled: true,
		scriptEnabled: true,
		geminiEnabled: true,
		openaiEnabled: true
	},
	maintenance: {
		noticeEnabled: false,
		message: '',
		startsAt: '',
		endsAt: '',
		earlyReminderMinutes: 30,
		soonReminderMinutes: 10,
		finalReminderMinutes: 2
	},
	finance: {
		targetMarginBps: 5000,
		costAllowanceBps: 1000,
		recommendationMinimumSamples: 20,
		recommendationMinimumCharacters: 10000
	},
	models: { outlineModel: 'gpt-4.1' },
	storage: { cleanupEnabled: true },
	payments: { checkoutEnabled: false },
	security: { adminLoginAccountLimit: 5, adminLoginIpLimit: 30, loginAccountLimit: 10, loginIpLimit: 60 },
	processing: {
		maxRecoveryAttempts: 3,
		recoveryRetryDelayMs: 60000,
		retryScanIntervalMs: 30000,
		globalRequestsPerMinute: 10,
		globalRequestsPerDay: 300,
		userRequestsPerMinute: 5,
		userRequestsPerDay: 100,
		globalCharactersPerDay: 500000,
		userCharactersPerDay: 100000
	},
	'usage-billing': {
		creditValuePaise: 1,
		analysisReservationCreditsPer1000Characters: 0,
		audioReservationCreditsPer1000Characters: 0,
		analysisMaximumCredits: null as number | null,
		audioMaximumCredits: null as number | null
	},
	pricing: { welcomeCredits: 0 },
	// Upload limits for the 3D studio asset library (draft values; see the private 3D asset specification).
	'assets-3d': {
		maxCharacterFileMb: 5,
		maxAnimationFileMb: 1,
		maxPropFileMb: 1,
		maxEnvironmentFileMb: 15,
		maxCharacterTriangles: 30000,
		maxPropTriangles: 5000,
		maxEnvironmentTriangles: 150000,
		maxTextureSize: 2048
	},
	// 2D Studio project limits per user. The document limit stays under the API's 100 KB JSON body limit.
	'studio-2d': {
		maxProjectsPerUser: 50,
		maxScenesPerProject: 50,
		maxObjectsPerScene: 100,
		maxCameraShots: 50,
		// Audio clips in one scene (they can play on several lanes at once).
		maxAudioClips: 20,
		maxDocumentKb: 90,
		// Longest scene a user can make, in minutes: each scene's own timeline is at most this long.
		maxSceneMinutes: 10,
		// Picture library uploads (Super Admin): file size and the longest side in pixels.
		maxPictureFileMb: 5,
		maxPictureSide: 4096,
		// Each user's My Assets: folder nesting, folder count, file count and total storage.
		maxUserFolderDepth: 2,
		maxUserFolders: 100,
		maxUserAssets: 500,
		maxUserStorageMb: 500
	},
	// The Audio area of the asset library, shared by 2D and 3D Studio: upload size and each user's own
	// audio folders (nesting, folder count, file count and total storage).
	'audio-library': {
		maxAudioFileMb: 20,
		maxUserFolderDepth: 2,
		maxUserFolders: 100,
		maxUserFiles: 200,
		maxUserStorageMb: 500
	},
	// 3D studio project limits per user. The document limit stays under the API's 100 KB JSON body limit.
	'studio-3d': {
		maxProjectsPerUser: 50,
		maxScenesPerProject: 20,
		maxObjectsPerScene: 100,
		maxDocumentKb: 90,
		maxAudioFileMb: 10,
		// Per user audio library, shared by all of their projects.
		maxAudioFilesPerUser: 200
	}
};
export type RuntimeSection = keyof typeof runtimeDefaults;
export type RuntimeValues = Record<string, string | number | boolean | null>;

export const processingEnvironment = {
	maxRecoveryAttempts: 'AUDIO_MAX_RECOVERY_ATTEMPTS',
	recoveryRetryDelayMs: 'AUDIO_RECOVERY_RETRY_DELAY_MS',
	retryScanIntervalMs: 'AUDIO_RETRY_SCAN_INTERVAL_MS',
	globalRequestsPerMinute: 'AI_GLOBAL_REQUESTS_PER_MINUTE',
	globalRequestsPerDay: 'AI_GLOBAL_REQUESTS_PER_DAY',
	userRequestsPerMinute: 'AI_USER_REQUESTS_PER_MINUTE',
	userRequestsPerDay: 'AI_USER_REQUESTS_PER_DAY',
	globalCharactersPerDay: 'AI_GLOBAL_CHARACTERS_PER_DAY',
	userCharactersPerDay: 'AI_USER_CHARACTERS_PER_DAY'
} as const;

export const loginSecurityEnvironment = {
	adminLoginAccountLimit: 'ADMIN_LOGIN_ACCOUNT_LIMIT',
	adminLoginIpLimit: 'ADMIN_LOGIN_IP_LIMIT',
	loginAccountLimit: 'LOGIN_ACCOUNT_LIMIT',
	loginIpLimit: 'LOGIN_IP_LIMIT'
} as const;
