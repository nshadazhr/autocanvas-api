import { describe, it, expect } from 'vitest';
import { modelCostReport, type CostOperation, type CostCall } from './model-cost-report.js';
import { recommendModelCost } from './cost-recommendation.js';
const policy = {
	minimumSamples: 20,
	minimumCharacters: 10000,
	marginBps: 5000,
	overheadBps: 1000,
	creditValuePaise: 10
};
const coverage = { truncated: false, legacyCallsWithoutTextSnapshot: 0, unattributedOperations: 0 };
function sample(costs = Array(20).fill('1'), failureCost = '0') {
	const operations: CostOperation[] = costs.map((_, index) => ({
		reference: String(index),
		kind: 'ANALYSIS',
		inputCharacters: 1000,
		workOutcome: 'SUCCEEDED',
		providerCalls: 1
	}));
	const calls: CostCall[] = costs.map((cost, index) => ({
		creditReference: String(index),
		provider: 'fixture',
		requestedModel: 'test',
		billingRoute: 'DIRECT',
		feature: 'analysis',
		status: 'SUCCEEDED',
		confirmedInr: cost,
		estimatedInr: null
	}));
	if (failureCost !== '0') {
		operations.push({
			reference: 'failed',
			kind: 'ANALYSIS',
			inputCharacters: 2000,
			workOutcome: 'UNSUCCESSFUL',
			providerCalls: 1
		});
		calls.push({ ...calls[0], creditReference: 'failed', status: 'FAILED', confirmedInr: failureCost });
	}
	return { row: modelCostReport(operations, calls).rows[0], operations, calls };
}
describe('Automatic advisory model selling rates', () => {
	it('uses the higher of weighted success mean and P95, adds unsuccessful cost per delivered character, then margin/overhead', () => {
		const { row } = sample([...Array(18).fill('1'), '3', '5'], '10');
		expect(recommendModelCost(row, policy, coverage)).toMatchObject({
			recommendationStatus: 'CONFIRMED',
			recommendationReasons: [],
			failureCostPer1000Inr: '0.50000000',
			riskAdjustedCostPer1000Inr: '3.50000000',
			suggestedRevenuePer1000Inr: '7.70000000',
			suggestedCreditsPer1000: '77'
		});
	});
	it('does not ignore rare expensive outliers when the weighted mean exceeds P95', () => {
		const { row } = sample([...Array(19).fill('1'), '100']);
		expect(row.p95CostPer1000Inr).toBe('1.00000000');
		expect(recommendModelCost(row, policy, coverage).riskAdjustedCostPer1000Inr).toBe('5.95000000');
	});
	it('counts repeated SDK calls inside successful operations once in the denominator without adding retry cost twice', () => {
		const { operations, calls } = sample();
		operations[0].providerCalls = 2;
		calls[0].confirmedInr = '0.4';
		calls.push({ ...calls[0], confirmedInr: '0.6', status: 'FAILED' });
		const row = modelCostReport(operations, calls).rows[0];
		expect(recommendModelCost(row, policy, coverage)).toMatchObject({
			riskAdjustedCostPer1000Inr: '1.00000000',
			failureCostPer1000Inr: '0.00000000',
			suggestedCreditsPer1000: '22'
		});
	});
	it('rounds fractional credits upward using configured credit value', () => {
		expect(
			recommendModelCost(sample().row, { ...policy, creditValuePaise: 30 }, coverage).suggestedCreditsPer1000
		).toBe('8');
	});
	it('labels estimates even when one estimated request has explicitly zero cost', () => {
		const { operations, calls } = sample();
		calls[0].confirmedInr = null;
		calls[0].estimatedInr = '0';
		expect(
			recommendModelCost(modelCostReport(operations, calls).rows[0], policy, coverage).recommendationStatus
		).toBe('ESTIMATED');
	});
	it('withholds numeric suggestions for every coverage or sample blocker', () => {
		for (const [row, changedPolicy, changedCoverage, reason] of [
			[sample().row, policy, { ...coverage, truncated: true }, 'TRUNCATED'],
			[sample().row, policy, { ...coverage, legacyCallsWithoutTextSnapshot: 1 }, 'HISTORICAL_GAPS'],
			[sample().row, policy, { ...coverage, unattributedOperations: 1 }, 'UNATTRIBUTED_WORK'],
			[{ ...sample().row, incompleteOperations: 1 }, policy, coverage, 'INCOMPLETE_COVERAGE'],
			[{ ...sample().row, mixedModelOperations: 1 }, policy, coverage, 'MIXED_MODELS'],
			[sample(['1']).row, policy, coverage, 'INSUFFICIENT_SAMPLES'],
			[sample().row, { ...policy, minimumCharacters: 50000 }, coverage, 'INSUFFICIENT_CHARACTERS'],
			[sample(Array(20).fill('0')).row, policy, coverage, 'ZERO_OBSERVED_COST'],
			[
				{ ...sample().row, standaloneSuccessCharacters: 0, standaloneSuccessOperations: 0 },
				policy,
				coverage,
				'NO_SUCCESSFUL_OUTPUT'
			]
		] as const) {
			const result = recommendModelCost(row, changedPolicy, changedCoverage);
			expect(result).toMatchObject({
				recommendationStatus: 'BLOCKED',
				suggestedRevenuePer1000Inr: null,
				suggestedCreditsPer1000: null
			});
			expect(result.recommendationReasons).toContain(reason);
		}
	});
	it('changing margin/overhead/credit value changes only the derived proposal', () => {
		const row = sample().row,
			before = JSON.stringify(row);
		const zeroMargin = recommendModelCost(row, { ...policy, marginBps: 0, overheadBps: 0 }, coverage);
		expect(zeroMargin.suggestedRevenuePer1000Inr).toBe('1.00000000');
		expect(zeroMargin.suggestedCreditsPer1000).toBe('10');
		expect(JSON.stringify(row)).toBe(before);
	});
});
