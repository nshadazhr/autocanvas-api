import { fixtureCredits, fixtureConsent, fixturePolicy } from '../credits/billing-fixtures.js';
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { ConfigService } from '@nestjs/config';
import { FinanceService } from './finance.service.js';
import { FinanceUsageService } from './finance-usage.service.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { CreditsService } from '../credits/credits.service.js';
import { capturePayment } from './credit-accounting.js';
import { deploymentEnvironment } from './finance-math.js';
import { withFinanceContext } from './finance-context.js';
const url = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (url) {
	const parsed = new URL(url);
	if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
		throw new Error('Finance tests require a disposable local _test database');
}
describe.skipIf(!url)('Finance ledger transactions', () => {
	const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
	const settings = new AppSettingsService(db as any, new ConfigService({}));
	const finance = new FinanceService(db as any, settings);
	const usage = new FinanceUsageService(db as any);
	const credits = fixtureCredits(db as any);
	let userId: number;
	const start = '2020-01-01T00:00:00.000Z',
		finish = '2021-01-01T00:00:00.000Z';
	const query = () => ({
		environment: deploymentEnvironment(),
		from: new Date(Date.now() - 86400000).toISOString(),
		to: new Date(Date.now() + 86400000).toISOString()
	});
	beforeAll(async () => {
		await db.$connect();
	});
	beforeEach(async () => {
		await db.creditTransaction.deleteMany();
		await db.creditPurchase.deleteMany();
		await db.financeCreditAllocation.deleteMany();
		await db.financeCreditLot.deleteMany();
		await db.financeUsage.deleteMany();
		await db.financeRate.deleteMany();
		await db.financePayment.deleteMany();
		await db.financeExpense.deleteMany();
		await db.financeStatement.deleteMany();
		await db.financeAudit.deleteMany();
		await db.financePeriodReview.deleteMany();
		userId = (await db.user.create({ data: { email: randomUUID() + '@example.test', creditWelcomeGranted: true } }))
			.id;
		await db.configuration.upsert({
			where: { key: 'credits_settings' },
			create: { key: 'credits_settings', value: { analysisCredits: 10 } },
			update: { value: { analysisCredits: 10 } }
		});
	});
	afterAll(async () => {
		await db.$disconnect();
	});
	const purchase = async () =>
		db.creditPurchase.create({
			data: {
				userId,
				requestId: randomUUID(),
				packId: randomUUID(),
				packName: 'Fixture',
				credits: 100,
				amountPaise: 10000,
				currency: 'INR',
				providerKeyId: 'rzp_test_fixture',
				orderId: randomUUID(),
				status: 'PAID'
			}
		});
	it('values discounted paid credits once and restores failed reservations exactly once', async () => {
		const p = await purchase();
		await db.$transaction(tx => credits.grant(tx, userId, 100, 'purchase:' + p.id, 'PURCHASE', 'Fixture'));
		await db
			.$transaction(tx => credits.reserve(tx, userId, 'analysis:' + randomUUID(), 'ANALYSIS', ['x'], 1))
			.then(async entry => {
				expect(
					(await db.financeCreditAllocation.findMany({ where: { transactionId: entry.id } }))[0].quantity
				).toBe(10);
				await db.$transaction(tx => credits.finish(tx, entry.reference, false));
				await db.$transaction(tx => credits.finish(tx, entry.reference, false));
			});
		expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).creditBalance).toBe(100);
		expect((await db.financeCreditLot.findFirstOrThrow({ where: { userId } })).remaining).toBe(100);
	});
	it('seeds legacy balance as unknown and separates promotional grants', async () => {
		await db.user.update({ where: { id: userId }, data: { creditBalance: 15 } });
		await db.$transaction(tx => credits.grant(tx, userId, 20, 'admin:' + randomUUID(), 'ADMIN', 'Fixture'));
		const lots = await db.financeCreditLot.findMany({ where: { userId }, orderBy: { sequence: 'asc' } });
		expect(lots.map(l => [l.kind, l.issued, l.grossUnitInr?.toString() ?? null])).toEqual([
			['UNKNOWN', 15, null],
			['PROMOTIONAL', 20, '0']
		]);
		const entry = await db.$transaction(tx =>
			credits.reserve(tx, userId, 'analysis:' + randomUUID(), 'ANALYSIS', ['x'], 1)
		);
		const allocation = await db.financeCreditAllocation.findFirstOrThrow({
			where: { transactionId: entry.id },
			include: { lot: true }
		});
		expect(allocation.lot.kind).toBe('UNKNOWN');
	});
	it('keeps duplicate grants from issuing duplicate lots', async () => {
		const ref = 'admin:' + randomUUID();
		await db.$transaction(tx => credits.grant(tx, userId, 10, ref, 'ADMIN', 'Fixture'));
		await db.$transaction(tx => credits.grant(tx, userId, 10, ref, 'ADMIN', 'Fixture'));
		expect(await db.financeCreditLot.count({ where: { userId } })).toBe(1);
	});
	it('snapshots fees without double subtracting GST and deduplicates captures', async () => {
		const p = await purchase();
		const payment = { id: randomUUID(), amount: 10000, captured: true, fee: 236, tax: 36, amount_refunded: 0 };
		await db.$transaction(tx => capturePayment(tx, p, payment, false));
		await db.$transaction(tx => capturePayment(tx, p, payment, false));
		const row = await db.financePayment.findUniqueOrThrow({ where: { purchaseId: p.id } });
		expect(row.feeInr?.toString()).toBe('2.36');
		expect(row.feeTaxInr?.toString()).toBe('.36'.replace(/^\./, '0.'));
		expect(await db.financePayment.count()).toBe(1);
		await finance.reconcile(
			userId,
			row.id,
			{
				feeInr: '2.36',
				feeTaxInr: '0.36',
				salesTaxInr: '0',
				refundedInr: '0',
				reviewRequired: false,
				note: 'Verified fixture'
			},
			true
		);
		const overview = await finance.overview(query());
		expect(overview.netCashCollectedInr?.toString()).toBe('97.64');
	});
	it('captures usage before result validation, freezes rates and does not fabricate failed cost', async () => {
		const dto = {
			requestId: randomUUID(),
			provider: 'gemini',
			model: 'fixture',
			billingRoute: 'DIRECT',
			currency: 'INR',
			fxToInr: '1',
			effectiveFrom: start,
			note: 'Verified fixture',
			unitRates: { inputTextTokens: { amount: '10', per: 1000 }, outputTextTokens: { amount: '20', per: 1000 } }
		};
		await finance.createRate(userId, dto);
		await finance.createRate(userId, dto);
		expect(await db.financeRate.count()).toBe(1);
		await withFinanceContext({ storyId: 12, creditReference: 'analysis:fixture' }, () =>
			usage.capture({ provider: 'gemini', model: 'fixture', feature: 'analysis', userId }, async () => ({
				text: 'invalid JSON',
				modelVersion: 'fixture-served',
				usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 }
			}))
		);
		await finance.createRate(userId, {
			...dto,
			requestId: randomUUID(),
			effectiveFrom: finish,
			unitRates: { inputTextTokens: { amount: '30', per: 1000 }, outputTextTokens: { amount: '40', per: 1000 } }
		});
		const row = await db.financeUsage.findFirstOrThrow();
		expect(row.estimatedInr?.toString()).toBe('2');
		expect(row.creditReference).toBe('analysis:fixture');
		const failure = Object.assign(new Error('fixture'), { status: 503 });
		await expect(
			usage.capture({ provider: 'gemini', model: 'fixture', feature: 'analysis' }, async () => {
				throw failure;
			})
		).rejects.toBe(failure);
		const failed = await db.financeUsage.findFirstOrThrow({ where: { status: 'FAILED' } });
		expect(failed.estimatedInr).toBeNull();
		expect(failed.httpStatus).toBe(503);
		expect((await finance.overview(query())).reviewedOperatingResultInr).toBeNull();
	});
	it('rejects overlapping provider statements and never double counts their usage', async () => {
		const q = query();
		const input = {
			requestId: randomUUID(),
			provider: 'gemini',
			billingRoute: 'DIRECT',
			reference: 'fixture-invoice',
			environment: deploymentEnvironment(),
			currency: 'INR',
			amount: '50',
			fxToInr: '1',
			periodStart: q.from,
			periodEnd: q.to,
			note: 'Verified fixture'
		};
		await db.financeUsage.create({
			data: {
				provider: 'gemini',
				requestedModel: 'fixture',
				feature: 'tts',
				environment: deploymentEnvironment(),
				estimatedInr: 30,
				units: {}
			}
		});
		await finance.createExpense(userId, input, true);
		await expect(
			finance.createExpense(userId, { ...input, requestId: randomUUID(), reference: 'overlap' }, true)
		).rejects.toThrow('overlap');
		expect((await finance.overview(q)).knownAiCostInr.toString()).toBe('50');
	});
	it('prorates service periods and refuses invalid FX or changed idempotent payloads', async () => {
		const input = {
			requestId: randomUUID(),
			service: 'fixture',
			reference: randomUUID(),
			environment: deploymentEnvironment(),
			currency: 'INR',
			amount: '100',
			fxToInr: '1',
			periodStart: '2020-01-01T00:00:00.000Z',
			periodEnd: '2020-01-11T00:00:00.000Z',
			note: 'Fixture expense',
			category: 'HOSTING',
			status: 'CONFIRMED',
			recurrence: 'MONTHLY'
		};
		await finance.createExpense(userId, input);
		await finance.createExpense(userId, input);
		await expect(finance.createExpense(userId, { ...input, requestId: randomUUID() })).rejects.toThrow(
			'reference already exists'
		);
		await expect(finance.createExpense(userId, { ...input, amount: '200' })).rejects.toThrow('already used');
		const result = await finance.overview({
			environment: deploymentEnvironment(),
			from: input.periodStart,
			to: '2020-01-06T00:00:00.000Z'
		});
		expect(result.allocatedInfrastructureInr.toString()).toBe('50');
		await expect(
			finance.createExpense(userId, { ...input, requestId: randomUUID(), reference: randomUUID(), fxToInr: '2' })
		).rejects.toThrow('FX');
	});
	it('reports reviewed operating result only after complete valuation and invalidates stale review', async () => {
		const p = await purchase();
		await db.$transaction(tx => credits.grant(tx, userId, 100, 'purchase:' + p.id, 'PURCHASE', 'Fixture'));
		const payment = { id: randomUUID(), amount: 10000, captured: true, fee: 236, tax: 36, amount_refunded: 0 };
		await db.$transaction(tx => capturePayment(tx, p, payment, false));
		const paymentRow = await db.financePayment.findUniqueOrThrow({ where: { purchaseId: p.id } });
		await finance.reconcile(
			userId,
			paymentRow.id,
			{
				feeInr: '2.36',
				feeTaxInr: '0.36',
				salesTaxInr: '0',
				refundedInr: '0',
				reviewRequired: false,
				note: 'Invoice checked'
			},
			true
		);
		const entry = await db.$transaction(tx =>
			credits.reserve(tx, userId, 'analysis:' + randomUUID(), 'ANALYSIS', ['x'], 1)
		);
		await db.$transaction(tx => credits.finish(tx, entry.reference, true));
		// Replace the provider stub's synthetic metering with this separately reconciled report fixture.
		await db.financeUsage.deleteMany({ where: { creditReference: entry.reference, provider: 'fixture' } });
		await db.financeUsage.create({
			data: {
				provider: 'gemini',
				requestedModel: 'fixture',
				feature: 'analysis',
				environment: deploymentEnvironment(),
				creditReference: entry.reference,
				estimatedInr: '2',
				confirmedInr: '3',
				units: {}
			}
		});
		const q = query();
		await finance.createExpense(userId, {
			requestId: randomUUID(),
			service: 'hosting',
			reference: randomUUID(),
			environment: deploymentEnvironment(),
			currency: 'INR',
			amount: '2',
			fxToInr: '1',
			periodStart: q.from,
			periodEnd: q.to,
			note: 'Invoice checked',
			category: 'HOSTING',
			status: 'CONFIRMED',
			recurrence: 'ONE_TIME'
		});
		expect((await finance.overview(q)).reviewedOperatingResultInr).toBeNull();
		await finance.review(userId, {
			environment: deploymentEnvironment(),
			periodStart: q.from,
			periodEnd: q.to,
			expensesComplete: true,
			billingComplete: true,
			note: 'All invoices checked'
		});
		const result = await finance.overview(q);
		expect(result.knownNetConsumedRevenueInr.toString()).toBe('9.764');
		expect(result.reviewedOperatingResultInr?.toString()).toBe('4.764');
		expect(result.grossCollectedInr.toString()).toBe('100');
		expect(result.outstandingCredits).toEqual([{ kind: 'PAID', available: 90, reserved: 0, total: 90 }]);
		await finance.createExpense(userId, {
			requestId: randomUUID(),
			service: 'storage',
			reference: randomUUID(),
			environment: deploymentEnvironment(),
			currency: 'INR',
			amount: '1',
			fxToInr: '1',
			periodStart: q.from,
			periodEnd: q.to,
			note: 'Late invoice',
			category: 'STORAGE',
			status: 'CONFIRMED',
			recurrence: 'ONE_TIME'
		});
		expect((await finance.overview(q)).reviewedOperatingResultInr).toBeNull();
	});
	it('retains full refunds even when processing fees are not returned', async () => {
		const p = await purchase();
		const payment = { id: randomUUID(), amount: 10000, captured: true, fee: 236, tax: 36, amount_refunded: 10000 };
		await db.$transaction(tx => capturePayment(tx, p, payment, true));
		const row = await db.financePayment.findUniqueOrThrow({ where: { purchaseId: p.id } });
		await finance.reconcile(
			userId,
			row.id,
			{
				feeInr: '2.36',
				feeTaxInr: '0.36',
				salesTaxInr: '0',
				refundedInr: '100',
				reviewRequired: false,
				note: 'Refund checked'
			},
			true
		);
		expect((await finance.overview(query())).netCashCollectedInr?.toString()).toBe('-2.36');
		await db.$transaction(tx => capturePayment(tx, p, { ...payment, amount_refunded: 0 }, false));
		expect((await db.financePayment.findUniqueOrThrow({ where: { id: row.id } })).refundedInr.toString()).toBe(
			'100'
		);
	});
	it('blocks profit claims for legacy consumption and separates reserved from spend', async () => {
		await db.user.update({ where: { id: userId }, data: { creditBalance: 100 } });
		await db.$transaction(tx => credits.reserve(tx, userId, 'analysis:' + randomUUID(), 'ANALYSIS', ['x'], 1));
		const q = query();
		const reserved = await finance.overview(q);
		expect(reserved.outstandingCredits).toEqual([{ kind: 'UNKNOWN', available: 90, reserved: 10, total: 100 }]);
		await db.creditTransaction.create({
			data: {
				userId,
				reference: 'legacy:' + randomUUID(),
				amount: -5,
				type: 'ANALYSIS',
				status: 'COMPLETED',
				reason: 'Legacy fixture'
			}
		});
		const report = await finance.overview(q);
		expect(report.coverage.legacyConsumption).toBe(1);
		expect(report.estimatedOperatingResultInr).toBeNull();
	});
});
