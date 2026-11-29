import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsModule } from '../settings/app-settings.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { AssetLibraryController } from './asset-library.controller.js';
import { AssetLibraryService } from './asset-library.service.js';
import { AudioLibraryController } from './audio-library.controller.js';
import { Studio2dController } from './studio-2d.controller.js';
import { Studio2dService } from './studio-2d.service.js';

@Module({
	imports: [AuthModule, AppSettingsModule, StorageModule],
	// The shared Audio area lives here with the rest of the asset library until 3D moves in.
	controllers: [Studio2dController, AssetLibraryController, AudioLibraryController],
	providers: [PrismaService, Studio2dService, AssetLibraryService],
	exports: [AssetLibraryService]
})
export class Studio2dModule {}
