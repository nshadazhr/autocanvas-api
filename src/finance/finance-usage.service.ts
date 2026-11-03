import { usageUnavailable } from '../credits/usage-billing.js';
import type { UsageBillingReservation } from '../generated/prisma/client.js';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { deploymentEnvironment, estimateCost, providerUnits, type UnitRates } from './finance-math.js';
import { financeContext } from './finance-context.js';
import type { Prisma } from '../generated/prisma/client.js';
export type UsageRequest = {
	provider: string;
	model: string;
	feature: string;
	userId?: number;
	audio?: boolean;
	billingRoute?: string;
};
@Injectable()
export class FinanceUsageService {
	private readonly logger = new Logger(FinanceUsageService.name);
	constructor(private readonly prisma: PrismaService) {}
	async capture<T>(meta: UsageRequest, action: () => Promise<T>): Promise<T> {
		const startedAt = new Date();
		const context = financeContext();
		let reservation: UsageBillingReservation | null = null;
		try {
			if (context.creditReference)
				reservation = await this.prisma.usageBillingReservation.findUnique({
					where: { reference: context.creditReference }
				});
		} catch {
			if (context.creditReference) throw usageUnavailable('USAGE_RESERVATION_UNAVAILABLE');
			this.logger.warn('Usage reservation lookup unavailable');
		}
		const metered = !!reservation && !reservation.freeOffer;
		if (
			reservation &&
			(reservation.status !== 'RESERVED' ||
				reservation.userId !== meta.userId ||
				reservation.storyId !== context.storyId)
		)
			throw usageUnavailable('USAGE_RESERVATION_UNAVAILABLE');
		let record: { id: string } | undefined;
		let rate: Awaited<ReturnType<PrismaService['financeRate']['findFirst']>> = null;
		try {
			rate = await this.prisma.financeRate.findFirst({
				where: {
					provider: meta.provider,
					model: meta.model,
					billingRoute: meta.billingRoute ?? 'DIRECT',
					effectiveFrom: { lte: startedAt }
				},
				orderBy: { effectiveFrom: 'desc' }
			});
			if (
				metered &&
				(!rate ||
					!Object.hasOwn(rate.unitRates as object, 'inputTextTokens') ||
					!Object.hasOwn(rate.unitRates as object, meta.audio ? 'outputAudioTokens' : 'outputTextTokens'))
			)
				throw usageUnavailable('USAGE_PRICING_UNAVAILABLE');
			record = await this.prisma.$transaction(async tx => {
				const record = await tx.financeUsage.create({
					data: {
						provider: meta.provider,
						requestedModel: meta.model,
						feature: meta.feature,
						userId: meta.userId,
						billingRoute: meta.billingRoute ?? 'DIRECT',
						environment: deploymentEnvironment(),
						...financeContext(),
						startedAt,
						rateId: rate?.id,
						...(rate
							? {
									rateSnapshot: {
										currency: rate.currency,
										fxToInr: rate.fxToInr.toString(),
										unitRates: rate.unitRates
									}
								}
							: {})
					}
				});
				if (reservation)
					await tx.usageBillingReservation.update({
						where: { reference: reservation.reference },
						data: { providerCalls: { increment: 1 } }
					});
				return record;
			});
		} catch (error) {
			if (metered) throw usageUnavailable('USAGE_METERING_UNAVAILABLE');
			this.logger.warn('Finance usage record unavailable; provider behavior preserved');
		}
		try {
			const result = await action();
			const body = result as any;
			const usage = providerUnits(meta.provider, result, !!meta.audio);
			const estimatedInr =
				rate && usage.complete
					? estimateCost(usage.units, rate.unitRates as unknown as UnitRates, rate.fxToInr)
					: null;
			await this.finish(record?.id, {
				status: 'SUCCEEDED',
				units: usage.units as Prisma.InputJsonObject,
				usageComplete: usage.complete,
				estimatedInr,
				servedModel: body?.modelVersion ?? body?.model ?? null,
				requestId: body?.responseId ?? body?.id ?? null,
				durationMs: Date.now() - startedAt.getTime()
			});
			return result;
		} catch (error) {
			const value = error as { status?: number; code?: number };
			const status = Number(value?.status ?? value?.code);
			await this.finish(record?.id, {
				status: 'FAILED',
				httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
				durationMs: Date.now() - startedAt.getTime()
			});
			throw error;
		}
	}
	private async finish(id: string | undefined, data: Prisma.FinanceUsageUpdateInput) {
		if (!id) return;
		try {
			await this.prisma.financeUsage.update({ where: { id }, data: { ...data, finishedAt: new Date() } });
		} catch {
			this.logger.warn('Finance usage completion unavailable; record remains unreconciled');
		}
	}
}
