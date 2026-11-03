import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
export const D = Prisma.Decimal;
export const billingUnits = [
	'inputTextTokens',
	'cachedInputTokens',
	'outputTextTokens',
	'outputAudioTokens',
	'audioSeconds',
	'imageCount',
	'videoSeconds',
	'renderSeconds'
] as const;
export type Units = Partial<Record<(typeof billingUnits)[number], number>>;
export type UnitRates = Record<string, { amount: string; per: number }>;
export function decimal(value: unknown, maximum = '1000000000000') {
	if (typeof value !== 'string' || !/^\d{1,12}(\.\d{1,8})?$/.test(value))
		throw new BadRequestException('Enter a non-negative decimal string (up to eight decimal places)');
	const result = new D(value);
	if (result.gt(maximum)) throw new BadRequestException('Amount out of range');
	return result;
}
export function estimateCost(units: Units, rates: UnitRates, fx: Prisma.Decimal) {
	let total = new D(0);
	for (const [unit, count] of Object.entries(units)) {
		if (!Number.isSafeInteger(count) || count < 0) return null;
		if (!count) continue;
		const rate = rates[unit];
		if (!rate) return null;
		total = total.plus(new D(rate.amount).mul(count).div(rate.per));
	}
	return total.mul(fx).toDecimalPlaces(8);
}
export function providerUnits(provider: string, response: any, audio: boolean): { units: Units; complete: boolean } {
	if (provider === 'openai') {
		const u = response?.usage;
		if (!u) return { units: {}, complete: false };
		const cached = u.input_tokens_details?.cached_tokens ?? 0;
		const units = {
			inputTextTokens: u.input_tokens - cached,
			cachedInputTokens: cached,
			outputTextTokens: u.output_tokens
		};
		return { units, complete: Object.values(units).every(n => Number.isSafeInteger(n) && n >= 0) };
	}
	const u = response?.usageMetadata;
	if (!u) return { units: {}, complete: false };
	const cached = u.cachedContentTokenCount ?? 0;
	const thoughts = u.thoughtsTokenCount ?? 0;
	const units: Units = {
		inputTextTokens: u.promptTokenCount - cached,
		cachedInputTokens: cached,
		outputTextTokens: audio ? thoughts : u.candidatesTokenCount + thoughts,
		...(audio ? { outputAudioTokens: u.candidatesTokenCount } : {})
	};
	const unsupported =
		(u.promptTokensDetails ?? []).some((v: any) => v.modality !== 'TEXT' && v.tokenCount > 0) ||
		(u.toolUsePromptTokenCount ?? 0) > 0;
	return { units, complete: !unsupported && Object.values(units).every(n => Number.isSafeInteger(n) && n >= 0) };
}
export function pricingProposal(
	cost: Prisma.Decimal,
	marginBps: number,
	allowanceBps: number,
	netInrPerCredit?: Prisma.Decimal
) {
	const minimumRevenue = cost.mul(new D(10000 + allowanceBps).div(10000)).div(new D(10000 - marginBps).div(10000));
	return {
		minimumRevenueInr: minimumRevenue.toFixed(8),
		minimumCredits: netInrPerCredit?.gt(0) ? minimumRevenue.div(netInrPerCredit).ceil().toFixed(0) : null
	};
}
export function deploymentEnvironment(env: NodeJS.ProcessEnv = process.env) {
	return ['local', 'sandbox', 'production'].includes(env.APP_ENV ?? '')
		? env.APP_ENV!
		: env.NODE_ENV === 'test'
			? 'test'
			: env.NODE_ENV !== 'production'
				? 'local'
				: 'unclassified';
}
