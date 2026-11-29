import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsModule } from '../settings/app-settings.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { Assets3dController } from './assets-3d.controller.js';
import { Assets3dService } from './assets-3d.service.js';

@Module({
	imports: [AuthModule, AppSettingsModule, StorageModule],
	controllers: [Assets3dController],
	providers: [PrismaService, Assets3dService],
	exports: [Assets3dService]
})
export class Assets3dModule {}
