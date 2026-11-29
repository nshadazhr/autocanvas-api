import { FinanceModule } from '../finance/finance.module.js';
import { AdminFinanceController } from './admin-finance.controller.js';
import { AdminAssets3dController } from './admin-assets-3d.controller.js';
import { Assets3dModule } from '../assets-3d/assets-3d.module.js';
import { AdminAssetLibraryController } from './admin-asset-library.controller.js';
import { AdminAudioLibraryController } from './admin-audio-library.controller.js';
import { Studio2dModule } from '../studio-2d/studio-2d.module.js';
import { AdminAnalysisPerformanceController } from './admin-analysis-performance.controller.js';
import { AdminAnalysisPerformanceService } from './admin-analysis-performance.service.js';
import { AdminAnalysisSettingsController } from './admin-analysis-settings.controller.js';
import { AdminAnalysisJobsController } from './admin-analysis-jobs.controller.js';
import { AdminAnalysisJobsService } from './admin-analysis-jobs.service.js';
import { AdminCreditsController } from './admin-credits.controller.js';
import { CreditsModule } from '../credits/credits.module.js';
import { AdminRuntimeSettingsController } from './admin-runtime-settings.controller.js';
import { AppSettingsModule } from '../settings/app-settings.module.js';
import { AdminSettingsController } from './admin-settings.controller.js';
import { AdminAudioJobsController } from './admin-audio-jobs.controller.js';
import { AdminAudioJobsService } from './admin-audio-jobs.service.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AdminDashboardController } from './admin-dashboard.controller.js';
import { AdminDashboardService } from './admin-dashboard.service.js';
@Module({
	imports: [FinanceModule, CreditsModule, AuthModule, AppSettingsModule, Assets3dModule, Studio2dModule],
	controllers: [
		AdminFinanceController,
		AdminAssets3dController,
		AdminAssetLibraryController,
		AdminAudioLibraryController,
		AdminAnalysisPerformanceController,
		AdminAnalysisSettingsController,
		AdminAnalysisJobsController,
		AdminCreditsController,
		AdminDashboardController,
		AdminAudioJobsController,
		AdminSettingsController,
		AdminRuntimeSettingsController
	],
	providers: [
		AdminAnalysisPerformanceService,
		AdminAnalysisJobsService,
		PrismaService,
		AdminDashboardService,
		AdminAudioJobsService
	]
})
export class AdminModule {}
