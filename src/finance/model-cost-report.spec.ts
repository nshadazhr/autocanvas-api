import { describe, it, expect } from 'vitest';
import { modelCostReport, type CostOperation, type CostCall } from './model-cost-report.js';
const operation = (reference: string, inputCharacters = 1000, changes: Partial<CostOperation> = {}): CostOperation => ({
	reference,
	kind: 'ANALYSIS',
	inputCharacters,
	providerCalls: 1,
	workOutcome: 'SUCCEEDED',
	...changes
});
const call = (creditReference: string, cost: string | null = '1', changes: Partial<CostCall> = {}): CostCall => ({
	creditReference,
	provider: 'gemini',
	requestedModel: 'test',
	billingRoute: 'DIRECT',
	feature: 'analysis',
	status: 'SUCCEEDED',
	estimatedInr: cost,
	confirmedInr: null,
	...changes
});
describe('Observed model cost report', () => {
	it('weights by original characters, counts chunks once and uses exact decimal totals', () => {
		const report = modelCostReport(
			[operation('a', 100, { providerCalls: 2 }), operation('b', 900)],
			[call('a', '0.1'), call('a', '0.2'), call('b', '0.7')]
		);
		expect(report.rows[0]).toMatchObject({
			eligibleCharacters: 1000,
			eligibleOperations: 2,
			sdkCalls: 3,
			knownCostInr: '1.00000000',
			weightedCostPer1000Inr: '1.00000000',
			standaloneSuccessCostPer1000Inr: '1.00000000',
			p50CostPer1000Inr: '0.77777778',
			p95CostPer1000Inr: '3.00000000',
			multipleCallOperations: 1
		});
	});
	it('includes known failed attempts in success cost but never pretends multiple calls are exact retries', () => {
		const report = modelCostReport(
			[operation('a', 1000, { providerCalls: 2 })],
			[call('a', null, { status: 'FAILED', confirmedInr: '0.5' }), call('a', '1')]
		);
		expect(report.rows[0]).toMatchObject({
			standaloneSuccessCostPer1000Inr: '1.50000000',
			confirmedCostInr: '0.50000000',
			estimatedCostInr: '1.00000000',
			failedCalls: 1
		});
	});
	it('excludes an entire incomplete operation even if one call has known cost', () => {
		const report = modelCostReport(
			[operation('a', 1000, { providerCalls: 2 })],
			[call('a'), call('a', null, { status: 'FAILED' })]
		);
		expect(report.rows[0]).toMatchObject({
			knownCostInr: '1.00000000',
			weightedCostPer1000Inr: null,
			eligibleOperations: 0,
			unknownCostCalls: 1
		});
		expect(report.coverage.incompleteCostOperations).toBe(1);
	});
	it('detects mixed-model fallback even when filtered to a single model', () => {
		const report = modelCostReport(
			[operation('a', 1000, { providerCalls: 2 })],
			[call('a'), call('a', '2', { requestedModel: 'fallback' })],
			{ model: 'test' }
		);
		expect(report.rows).toHaveLength(1);
		expect(report.rows[0]).toMatchObject({
			mixedModelOperations: 1,
			weightedCostPer1000Inr: '1.00000000',
			standaloneSuccessCostPer1000Inr: null,
			p95CostPer1000Inr: null
		});
	});
	it('does not mix analysis, single audio and scene audio samples', () => {
		const report = modelCostReport(
			[operation('a'), operation('b', 1000, { kind: 'AUDIO' }), operation('c', 1000, { kind: 'SINGLE_AUDIO' })],
			[call('a'), call('b'), call('c')]
		);
		expect(report.rows).toHaveLength(3);
	});
	it('distinguishes explicit zero cost, missing text, unknown outcome, active calls and no-provider work', () => {
		const report = modelCostReport(
			[
				operation('zero'),
				operation('missing', 0),
				operation('unknown', 1000, { workOutcome: null }),
				operation('active'),
				operation('local', 1000, { workOutcome: 'NO_PROVIDER', providerCalls: 0 }),
				operation('no-call')
			],
			[call('zero', '0'), call('missing'), call('unknown'), call('active', '1', { status: 'STARTED' })]
		);
		expect(report.rows[0]).toMatchObject({ eligibleOperations: 1, weightedCostPer1000Inr: '0.00000000' });
		expect(report.coverage).toMatchObject({
			operations: 6,
			noProviderOperations: 1,
			missingTextOperations: 1,
			activeOrUnknownOutcomeOperations: 1,
			incompleteCostOperations: 2,
			noRecordedCallsOperations: 1
		});
	});
	it('includes unsuccessful terminal work only in all-outcome contribution', () => {
		const report = modelCostReport(
			[operation('a', 1000, { workOutcome: 'UNSUCCESSFUL' })],
			[call('a', '2', { status: 'FAILED' })]
		);
		expect(report.rows[0]).toMatchObject({
			weightedCostPer1000Inr: '2.00000000',
			standaloneSuccessOperations: 0,
			unsuccessfulOperations: 1
		});
	});
	it('withholds normalized rates if any source was truncated or provider calls are missing', () => {
		for (const report of [
			modelCostReport([operation('a')], [call('a')], {}, true),
			modelCostReport([operation('a', 1000, { providerCalls: 2 })], [call('a')])
		]) {
			expect(report.rows[0]).toMatchObject({
				weightedCostPer1000Inr: null,
				standaloneSuccessCostPer1000Inr: null,
				p50CostPer1000Inr: null,
				knownCostInr: '1.00000000'
			});
		}
	});
	it('returns no invented rate for an empty cohort', () => {
		expect(modelCostReport([], []).rows).toEqual([]);
	});
});
