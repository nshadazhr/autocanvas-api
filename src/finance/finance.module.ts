import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppSettingsModule } from '../settings/app-settings.module.js';
import { FinanceUsageService } from './finance-usage.service.js';
import { FinanceService } from './finance.service.js';
@Module({
	imports: [AppSettingsModule],
	providers: [PrismaService, FinanceUsageService, FinanceService],
	exports: [FinanceUsageService, FinanceService]
})
export class FinanceModule {}
