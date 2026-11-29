import { ConfigService } from '@nestjs/config';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { CreditsService } from '../credits/credits.service.js';
import { FinanceService } from './finance.service.js';
import { deploymentEnvironment } from './finance-math.js';
const url = process.env.AUDIO_FLOW_TEST_DATABASE_URL;
if (url && (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname) || !new URL(url).pathname.endsWith('_test')))
	throw new Error('Disposable local _test database required');
describe.skipIf(!url)('Model cost database report', () => {
	const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
	const credits = new CreditsService(db as any),
		finance = new FinanceService(db as any, {} as any);
	const policy = {
		creditValuePaise: 1,
		marginBps: 0,
		overheadBps: 0,
		analysisMaximumCredits: 0,
		audioMaximumCredits: 0,
		analysisReservationCreditsPer1000Characters: 0,
		audioReservationCreditsPer1000Characters: 0
	};
	let userId: number, storyId: number;
	const from = '2026-01-01T00:00:00.000Z',
		to = '2026-02-01T00:00:00.000Z';
	const query = () => ({ from, to, environment: deploymentEnvironment(), userId });
	beforeAll(async () => {
		await db.$connect();
		userId = (await db.user.create({ data: { email: randomUUID() + '@example.test', creditWelcomeGranted: true } }))
			.id;
		storyId = (await db.audioStory.create({ data: { userId, title: 'Fixture', content: 'Editable content' } })).id;
	});
	afterAll(async () => {
		await db.$disconnect();
	});
	it('snapshots Unicode text once, preserves first terminal outcome and survives story edits/deletion', async () => {
		const reference = 'single:' + randomUUID();
		await db.$transaction(tx =>
			credits.reserve(tx, userId, reference, 'SINGLE_AUDIO', ['  A😀 हिंदी  '], storyId, 0, policy)
		);
		const first = await db.usageBillingReservation.findUniqueOrThrow({ where: { reference } });
		expect(first.inputCharacters).toBe(Array.from('A😀 हिंदी').length);
		expect(first.environment).toBe(deploymentEnvironment());
		await db.$transaction(tx =>
			credits.reserve(tx, userId, reference, 'SINGLE_AUDIO', ['changed'], storyId, 0, policy)
		);
		await db.audioStory.update({ where: { id: storyId }, data: { content: 'Different story' } });
		await db.$transaction(tx => credits.finish(tx, reference, true, true));
		await db.$transaction(tx => credits.finish(tx, reference, false));
		await db.audioStory.delete({ where: { id: storyId } });
		const saved = await db.usageBillingReservation.findUniqueOrThrow({ where: { reference } });
		expect(saved).toMatchObject({ inputCharacters: first.inputCharacters, workOutcome: 'NO_PROVIDER' });
	});
	it('uses accepted-time cohorts, includes later calls and isolates environment and historical coverage', async () => {
		const reference = 'analysis:' + randomUUID();
		await db.$transaction(tx =>
			credits.reserve(tx, userId, reference, 'ANALYSIS', ['x'.repeat(1000)], storyId, 0, policy)
		);
		await db.usageBillingReservation.update({
			where: { reference },
			data: { createdAt: new Date(from), providerCalls: 2, workOutcome: 'SUCCEEDED' }
		});
		for (const model of ['primary', 'fallback'])
			await db.financeUsage.create({
				data: {
					provider: 'fixture',
					requestedModel: model,
					feature: 'analysis',
					environment: deploymentEnvironment(),
					creditReference: reference,
					userId,
					storyId,
					startedAt: new Date('2026-03-01'),
					status: 'SUCCEEDED',
					estimatedInr: '1'
				}
			});
		await db.financeUsage.create({
			data: {
				provider: 'fixture',
				requestedModel: 'primary',
				feature: 'analysis',
				environment: deploymentEnvironment(),
				userId,
				startedAt: new Date(from),
				status: 'SUCCEEDED'
			}
		});
		await db.financeUsage.create({
			data: {
				provider: 'fixture',
				requestedModel: 'primary',
				feature: 'analysis',
				environment: 'sandbox',
				userId,
				startedAt: new Date(from),
				status: 'SUCCEEDED'
			}
		});
		const report = await finance.modelCosts({ ...query(), model: 'primary' });
		expect(report.rows).toHaveLength(1);
		expect(report.rows[0]).toMatchObject({
			model: 'primary',
			mixedModelOperations: 1,
			weightedCostPer1000Inr: '1.00000000',
			standaloneSuccessCostPer1000Inr: null
		});
		expect(report.coverage.legacyCallsWithoutTextSnapshot).toBe(1);
		await db.usageBillingReservation.update({ where: { reference }, data: { createdAt: new Date(to) } });
		expect((await finance.modelCosts(query())).rows).toHaveLength(0);
	});

	it('derives advisory credits from saved policy and recorded costs without publishing or charging', async () => {
		const original = (await db.configuration.findUnique({ where: { key: 'backend_settings' } }))?.value;
		const settings = new AppSettingsService(db as any, new ConfigService({}));
		try {
			await settings.updateSection('finance', {
				targetMarginBps: 5000,
				costAllowanceBps: 0,
				recommendationMinimumSamples: 2,
				recommendationMinimumCharacters: 2000
			});
			await settings.updateSection('usage-billing', { creditValuePaise: 10 });
			for (let i = 0; i < 2; i++) {
				const reference = 'auto:' + randomUUID();
				await db.$transaction(tx =>
					credits.reserve(tx, userId, reference, 'ANALYSIS', ['x'.repeat(1000)], storyId, 0, policy)
				);
				await db.usageBillingReservation.update({
					where: { reference },
					data: { createdAt: new Date(from), providerCalls: 1, workOutcome: 'SUCCEEDED' }
				});
				await db.financeUsage.create({
					data: {
						provider: 'fixture',
						requestedModel: 'auto-rate',
						feature: 'analysis',
						environment: deploymentEnvironment(),
						creditReference: reference,
						userId,
						storyId,
						status: 'SUCCEEDED',
						confirmedInr: '1'
					}
				});
			}
			const before = {
				wallet: (await db.user.findUniqueOrThrow({ where: { id: userId } })).creditBalance,
				transactions: await db.creditTransaction.count(),
				rates: await db.financeRate.count(),
				config: await db.configuration.findUnique({ where: { key: 'backend_settings' } })
			};
			const report = await finance.modelCosts({ ...query(), model: 'auto-rate' });
			expect(report.recommendationPolicy).toMatchObject({
				minimumSamples: 2,
				minimumCharacters: 2000,
				marginBps: 5000,
				creditValuePaise: 10
			});
			expect(report.rows[0]).toMatchObject({
				recommendationStatus: 'CONFIRMED',
				recommendationReasons: [],
				suggestedRevenuePer1000Inr: '2.00000000',
				suggestedCreditsPer1000: '20'
			});
			expect({
				wallet: (await db.user.findUniqueOrThrow({ where: { id: userId } })).creditBalance,
				transactions: await db.creditTransaction.count(),
				rates: await db.financeRate.count(),
				config: await db.configuration.findUnique({ where: { key: 'backend_settings' } })
			}).toEqual(before);
			await settings.updateSection('finance', { targetMarginBps: 0 });
			expect((await finance.modelCosts({ ...query(), model: 'auto-rate' })).rows[0].suggestedCreditsPer1000).toBe(
				'10'
			);
			await settings.updateSection('finance', { recommendationMinimumSamples: 3 });
			expect((await finance.modelCosts({ ...query(), model: 'auto-rate' })).rows[0]).toMatchObject({
				recommendationStatus: 'BLOCKED',
				recommendationReasons: ['INSUFFICIENT_SAMPLES'],
				suggestedCreditsPer1000: null
			});
		} finally {
			if (original)
				await db.configuration.update({ where: { key: 'backend_settings' }, data: { value: original as any } });
			else await db.configuration.deleteMany({ where: { key: 'backend_settings' } });
		}
	});
	it('paginates groups and rejects invalid filters without writes', async () => {
		const reference = 'audio:' + randomUUID();
		await db.$transaction(tx =>
			credits.reserve(tx, userId, reference, 'AUDIO', ['x'.repeat(1000)], storyId, 0, policy)
		);
		await db.usageBillingReservation.update({
			where: { reference },
			data: { createdAt: new Date(from), providerCalls: 51, workOutcome: 'SUCCEEDED' }
		});
		await db.financeUsage.createMany({
			data: Array.from({ length: 51 }, (_, index) => ({
				provider: 'fixture',
				requestedModel: 'page-model-' + String(index).padStart(2, '0'),
				feature: 'tts',
				environment: deploymentEnvironment(),
				creditReference: reference,
				userId,
				storyId,
				status: 'SUCCEEDED',
				estimatedInr: '0.1'
			}))
		});
		const first = await finance.modelCosts({ ...query(), feature: 'tts' });
		const second = await finance.modelCosts({ ...query(), feature: 'tts', page: 2 });
		expect(first.total).toBe(51);
		expect(first.rows).toHaveLength(50);
		expect(second.rows).toHaveLength(1);
		expect(new Set([...first.rows, ...second.rows].map(row => row.model)).size).toBe(51);

		await expect(finance.modelCosts({ ...query(), surprise: true })).rejects.toThrow('Invalid finance input');
		await expect(finance.modelCosts({ ...query(), to: from })).rejects.toThrow('Period must');
		expect((await finance.modelCosts({ ...query(), page: 3 })).rows).toEqual([]);
	});
});
