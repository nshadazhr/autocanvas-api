import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsModule } from '../settings/app-settings.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { Studio3dProjectsController } from './studio-3d-projects.controller.js';
import { Studio3dProjectsService } from './studio-3d-projects.service.js';
import { UserAudioController } from './user-audio.controller.js';
import { UserAudioService } from './user-audio.service.js';

@Module({
	imports: [AuthModule, AppSettingsModule, StorageModule],
	controllers: [Studio3dProjectsController, UserAudioController],
	providers: [PrismaService, Studio3dProjectsService, UserAudioService]
})
export class Studio3dModule {}
