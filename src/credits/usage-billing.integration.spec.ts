import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../generated/prisma/client.js';
import { ConfigService } from '@nestjs/config';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { FinanceUsageService } from '../finance/finance-usage.service.js';
import { withFinanceContext } from '../finance/finance-context.js';
import { CreditsService } from './credits.service.js';
import { meteredCredits, reservationCredits, audioReservationShares } from './usage-billing.js';
const url = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (url && (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname) || !new URL(url).pathname.endsWith('_test')))
	throw new Error('Disposable local _test database required');
describe.skipIf(!url)('Measured usage billing', () => {
	const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
	const credits = new CreditsService(db as any),
		settings = new AppSettingsService(db as any, new ConfigService({})),
		meter = new FinanceUsageService(db as any);
	let userId: number, storyId: number, model: string;
	let original: Prisma.JsonValue | null = null;
	const users: number[] = [];
	const config = {
		creditValuePaise: 100,
		analysisReservationCreditsPer1000Characters: 100,
		analysisMaximumCredits: null,
		audioMaximumCredits: null,
		audioReservationCreditsPer1000Characters: 100
	};
	beforeAll(async () => {
		await db.$connect();
		original = (await db.configuration.findUnique({ where: { key: 'backend_settings' } }))?.value ?? null;
	});
	beforeEach(async () => {
		await settings.updateSection('finance', { targetMarginBps: 5000, costAllowanceBps: 1000 });
		await settings.updateSection('usage-billing', config);
		const user = await db.user.create({
			data: { email: 'usage-' + randomUUID() + '@example.test', creditBalance: 1000, creditWelcomeGranted: true }
		});
		userId = user.id;
		users.push(userId);
		storyId = (
			await db.audioStory.create({
				data: { userId, title: 'Fixture', content: 'A fixture story.', status: 'DRAFT' }
			})
		).id;
		model = 'usage-' + randomUUID();
		await db.financeRate.create({
			data: {
				requestId: randomUUID(),
				provider: 'gemini',
				model,
				billingRoute: 'DIRECT',
				currency: 'INR',
				fxToInr: '1',
				unitRates: {
					inputTextTokens: { amount: '1', per: 100 },
					outputTextTokens: { amount: '1', per: 100 },
					outputAudioTokens: { amount: '1', per: 100 }
				},
				effectiveFrom: new Date('2020-01-01'),
				actorId: userId,
				note: 'Fixture rates'
			}
		});
	});
	afterAll(async () => {
		if (original === null) await db.configuration.deleteMany({ where: { key: 'backend_settings' } });
		else
			await db.configuration.upsert({
				where: { key: 'backend_settings' },
				create: { key: 'backend_settings', value: original as Prisma.InputJsonValue },
				update: { value: original as Prisma.InputJsonValue }
			});
		await db.$disconnect();
	});
	const balance = async () => (await db.user.findUniqueOrThrow({ where: { id: userId } })).creditBalance;
	const reserve = (
		reference = 'analysis:' + randomUUID(),
		kind: 'ANALYSIS' | 'AUDIO' | 'SINGLE_AUDIO' = 'ANALYSIS',
		texts: string[] = ['x'.repeat(1000)],
		maximum = 100
	) => db.$transaction(tx => credits.reserve(tx, userId, reference, kind, texts, storyId, maximum));
	const finish = (reference: string, success = true, local = false) =>
		db.$transaction(tx => credits.finish(tx, reference, success, local));
	const call = (
		reference: string,
		response: unknown = { usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100 } }
	) =>
		withFinanceContext({ creditReference: reference, storyId }, () =>
			meter.capture({ provider: 'gemini', model, feature: 'analysis', userId }, async () => response)
		);
	it('charges measured cost plus overhead and margin, releases the remainder, and settles once', async () => {
		const entry = await reserve();
		expect(await balance()).toBe(900);
		await call(entry.reference);
		await finish(entry.reference);
		await finish(entry.reference);
		expect(await balance()).toBe(995);
		const transaction = await db.creditTransaction.findUniqueOrThrow({ where: { id: entry.id } });
		expect(transaction.amount).toBe(-5);
		expect(transaction.status).toBe('COMPLETED');
		const allocation = await db.financeCreditAllocation.findFirstOrThrow({ where: { transactionId: entry.id } });
		expect(allocation.quantity).toBe(5);
		expect(allocation.reservedQuantity).toBe(100);
		const row = await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } });
		expect(row.providerCostInr?.toString()).toBe('2');
		expect(row.chargedCredits).toBe(5);
		expect(row.status).toBe('SETTLED');
	});
	it('returns unused quantities to the original FIFO lots across a partial allocation', async () => {
		await db.user.update({ where: { id: userId }, data: { creditBalance: 0 } });
		await db.$transaction(tx =>
			credits.grant(tx, userId, 3, 'grant:' + randomUUID(), 'ADMIN', 'Fixture first lot')
		);
		await db.$transaction(tx =>
			credits.grant(tx, userId, 200, 'grant:' + randomUUID(), 'ADMIN', 'Fixture second lot')
		);
		const entry = await reserve();
		await call(entry.reference);
		await finish(entry.reference);
		await finish(entry.reference);
		expect(await balance()).toBe(198);
		const allocations = await db.financeCreditAllocation.findMany({
			where: { transactionId: entry.id },
			orderBy: { lot: { sequence: 'asc' } }
		});
		expect(allocations.map(row => [row.quantity, row.reservedQuantity, row.status])).toEqual([
			[3, 3, 'COMPLETED'],
			[2, 97, 'COMPLETED']
		]);
		const remaining = await db.financeCreditLot.aggregate({ where: { userId }, _sum: { remaining: true } });
		expect(remaining._sum.remaining).toBe(198);
	});
	it('a smaller request costs less than a larger one despite the same maximum reservation', async () => {
		const small = await reserve();
		await call(small.reference, { usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } });
		await finish(small.reference);
		const large = await reserve();
		await call(large.reference);
		await finish(large.reference);
		expect((await db.creditTransaction.findUniqueOrThrow({ where: { id: small.id } })).amount).toBe(-1);
		expect((await db.creditTransaction.findUniqueOrThrow({ where: { id: large.id } })).amount).toBe(-5);
	});
	it('freezes margin, overhead, credit conversion and offer state at acceptance', async () => {
		const entry = await reserve();
		await settings.updateSection('finance', { targetMarginBps: 9900, costAllowanceBps: 100000 });
		await settings.updateSection('usage-billing', { creditValuePaise: 1, analysisMaximumCredits: 0 });
		await call(entry.reference);
		await finish(entry.reference);
		expect(await balance()).toBe(995);
	});
	it('never silently deducts above the accepted maximum', async () => {
		await settings.updateSection('usage-billing', { analysisMaximumCredits: 3 });
		const entry = await reserve(undefined, 'ANALYSIS', ['x'.repeat(1000)], 3);
		await call(entry.reference);
		await finish(entry.reference);
		expect(await balance()).toBe(997);
		const row = await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } });
		expect(row.calculatedCredits).toBe(5);
		expect(row.chargedCredits).toBe(3);
		expect(row.reviewReason).toBe('CAPPED_AT_RESERVATION');
	});
	it('releases failed or cancelled work once even when provider usage was incurred', async () => {
		const entry = await reserve();
		await call(entry.reference);
		await finish(entry.reference, false);
		await finish(entry.reference, false);
		await finish(entry.reference, true);
		expect(await balance()).toBe(1000);
		expect(
			(await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } })).status
		).toBe('RELEASED');
	});
	it('charges zero for a free offer while retaining actual provider cost', async () => {
		await settings.updateSection('usage-billing', {
			analysisMaximumCredits: 0,
			audioMaximumCredits: 0
		});
		const entry = await reserve(undefined, 'ANALYSIS', [], 0);
		await call(entry.reference);
		await finish(entry.reference);
		expect(await balance()).toBe(1000);
		const row = await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } });
		expect(row.chargedCredits).toBe(0);
		expect(row.providerCostInr?.toString()).toBe('2');
	});
	it('does not turn unknown free-offer provider cost into a fabricated zero', async () => {
		await settings.updateSection('usage-billing', { analysisMaximumCredits: 0 });
		const entry = await reserve(undefined, 'ANALYSIS', [], 0);
		await call(entry.reference, {});
		await finish(entry.reference);
		const row = await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } });
		expect(row.chargedCredits).toBe(0);
		expect(row.providerCostInr).toBeNull();
	});
	it('keeps incomplete usage for review and reconciles idempotently without repricing', async () => {
		const entry = await reserve();
		await call(entry.reference, {});
		await finish(entry.reference);
		expect(await balance()).toBe(900);
		expect(
			(await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } })).status
		).toBe('REVIEW');
		const requestId = randomUUID();
		await credits.billingReview(entry.reference, '2', userId, 'Verified invoice', requestId);
		await credits.billingReview(entry.reference, '2', userId, 'Verified invoice', requestId);
		expect(await balance()).toBe(995);
		await expect(
			credits.billingReview(entry.reference, '3', userId, 'Verified invoice', requestId)
		).rejects.toThrow('already used');
		expect(
			await db.financeAudit.count({ where: { entityId: entry.reference, action: 'USAGE_BILLING_RECONCILED' } })
		).toBe(1);
	});
	it('keeps a successful provider call with failed completion persistence in review', async () => {
		const entry = await reserve();
		const completion = vi
			.spyOn(db.financeUsage, 'update')
			.mockRejectedValueOnce(new Error('Fixture persistence outage'));
		await call(entry.reference);
		completion.mockRestore();
		await finish(entry.reference);
		expect(await balance()).toBe(900);
		expect(
			(await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } })).status
		).toBe('REVIEW');
		expect(await db.financeUsage.count({ where: { creditReference: entry.reference } })).toBe(1);
	});
	it('requires explicit no-provider proof before treating zero calls as free', async () => {
		const local = await reserve();
		await finish(local.reference, true, true);
		expect(await balance()).toBe(1000);
		const missing = await reserve();
		await finish(missing.reference);
		expect(
			(await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: missing.reference } })).status
		).toBe('REVIEW');
		expect(await balance()).toBe(900);
	});
	it('requires review if a metering record disappears after a provider call', async () => {
		const entry = await reserve();
		await call(entry.reference);
		await db.financeUsage.deleteMany({ where: { creditReference: entry.reference } });
		await finish(entry.reference);
		expect(
			(await db.usageBillingReservation.findUniqueOrThrow({ where: { reference: entry.reference } })).status
		).toBe('REVIEW');
	});
	it('does not pass failed SDK calls through to successful-work charges', async () => {
		const entry = await reserve();
		await expect(
			withFinanceContext({ creditReference: entry.reference, storyId }, () =>
				meter.capture({ provider: 'gemini', model, feature: 'analysis', userId }, async () => {
					throw Object.assign(new Error('fixture'), { status: 503 });
				})
			)
		).rejects.toThrow('fixture');
		await call(entry.reference);
		await finish(entry.reference);
		expect(await balance()).toBe(995);
	});
	it('fails closed before provider dispatch when rates are missing', async () => {
		const entry = await reserve();
		await db.financeRate.deleteMany({ where: { model } });
		const action = vi.fn(async () => ({}));
		await expect(
			withFinanceContext({ creditReference: entry.reference, storyId }, () =>
				meter.capture({ provider: 'gemini', model, feature: 'analysis', userId }, action)
			)
		).rejects.toThrow('Usage billing is unavailable');
		expect(action).not.toHaveBeenCalled();
		await finish(entry.reference, false);
		expect(await balance()).toBe(1000);
	});
	it('rejects stale, missing and altered accepted caps before reserving money', async () => {
		await expect(reserve(undefined, 'ANALYSIS', [], 99)).rejects.toThrow('Credit pricing changed');
		await expect(
			db.$transaction(tx => credits.reserve(tx, userId, 'analysis:' + randomUUID(), 'ANALYSIS', [], storyId))
		).rejects.toThrow('Credit pricing changed');
		expect(await balance()).toBe(1000);
	});
	it('publishes only public budgets/caps and ignores removed pricing-mode switches', async () => {
		const root = (await db.configuration.findUniqueOrThrow({ where: { key: 'backend_settings' } })).value as any;
		await db.configuration.update({
			where: { key: 'backend_settings' },
			data: {
				value: {
					...root,
					usageBilling: {
						...root.usageBilling,
						enabled: false,
						freeOffer: true,
						analysisReservationCredits: 999
					}
				}
			}
		});
		const quote = await credits.quote(userId, { kind: 'ANALYSIS', storyId });
		expect(quote.credits).toBe(2);
		expect(Object.keys(quote.billing).sort()).toEqual([
			'analysisMaximumCredits',
			'analysisReservationCreditsPer1000Characters',
			'audioMaximumCredits',
			'audioReservationCreditsPer1000Characters'
		]);
		expect(quote.billing.analysisMaximumCredits).toBeNull();
	});
	it('increases analysis estimates with text and supports independent blank, 0 and positive caps', () => {
		const policy = { ...config, marginBps: 5000, overheadBps: 1000 };
		expect(reservationCredits(policy, 'ANALYSIS', ['x'.repeat(100)])).toBe(10);
		expect(reservationCredits(policy, 'ANALYSIS', ['x'.repeat(1000)])).toBe(100);
		expect(reservationCredits({ ...policy, analysisMaximumCredits: 20 }, 'ANALYSIS', ['x'.repeat(1000)])).toBe(20);
		expect(reservationCredits({ ...policy, analysisMaximumCredits: 0 }, 'ANALYSIS', ['x'])).toBe(0);
		expect(reservationCredits({ ...policy, analysisMaximumCredits: 0 }, 'AUDIO', ['x'.repeat(1000)])).toBe(100);
		expect(
			audioReservationShares({ ...policy, audioMaximumCredits: 20 }, ['x'.repeat(1000), 'y'.repeat(1000)])
		).toEqual([10, 10]);
		expect(audioReservationShares({ ...policy, audioMaximumCredits: 0 }, ['x'])).toEqual([0]);
	});
	it('handles a paid zero-margin policy as cost-only rather than free', () => {
		expect(
			meteredCredits(new Prisma.Decimal('2'), {
				freeOffer: false,
				creditValuePaise: 100,
				marginBps: 0,
				overheadBps: 0
			}).toNumber()
		).toBe(2);
	});
	it('validates caps, allows independent free controls and rejects removed fields', async () => {
		await expect(settings.updateSection('usage-billing', { creditValuePaise: 0 })).rejects.toThrow('positive');
		await expect(settings.updateSection('usage-billing', { analysisMaximumCredits: -1 })).rejects.toThrow('range');
		await expect(settings.updateSection('usage-billing', { enabled: true })).rejects.toThrow('Unknown');
		await expect(settings.updateSection('pricing', { analysisCredits: 20 })).rejects.toThrow('Unknown');
		await settings.updateSection('usage-billing', { analysisMaximumCredits: 0, audioMaximumCredits: 20 });
		await settings.updateSection('usage-billing', { analysisMaximumCredits: null });
		expect((await settings.section('usage-billing')).values.analysisMaximumCredits).toBeNull();
		expect((await settings.section('finance')).values.targetMarginBps).toBe(5000);
	});
});
