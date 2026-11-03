import { D, pricingProposal } from './finance-math.js';
import type { modelCostReport } from './model-cost-report.js';
export type RecommendationPolicy = {
	minimumSamples: number;
	minimumCharacters: number;
	marginBps: number;
	overheadBps: number;
	creditValuePaise: number;
};
type CostRow = ReturnType<typeof modelCostReport>['rows'][number];
export const recommendationReasons = [
	'TRUNCATED',
	'HISTORICAL_GAPS',
	'UNATTRIBUTED_WORK',
	'INCOMPLETE_COVERAGE',
	'MIXED_MODELS',
	'INSUFFICIENT_SAMPLES',
	'INSUFFICIENT_CHARACTERS',
	'NO_SUCCESSFUL_OUTPUT',
	'ZERO_OBSERVED_COST'
] as const;
/** Advisory only: never updates rates, packs, wallet balances or accepted work. */
export function recommendModelCost(
	row: CostRow,
	policy: RecommendationPolicy,
	coverage: { truncated: boolean; legacyCallsWithoutTextSnapshot: number; unattributedOperations: number }
) {
	const reasons: (typeof recommendationReasons)[number][] = [];
	if (coverage.truncated) reasons.push('TRUNCATED');
	if (coverage.legacyCallsWithoutTextSnapshot) reasons.push('HISTORICAL_GAPS');
	if (coverage.unattributedOperations) reasons.push('UNATTRIBUTED_WORK');
	if (row.incompleteOperations) reasons.push('INCOMPLETE_COVERAGE');
	if (row.mixedModelOperations) reasons.push('MIXED_MODELS');
	if (row.standaloneSuccessOperations < policy.minimumSamples) reasons.push('INSUFFICIENT_SAMPLES');
	if (row.standaloneSuccessCharacters < policy.minimumCharacters) reasons.push('INSUFFICIENT_CHARACTERS');
	if (!row.standaloneSuccessCharacters || !row.standaloneSuccessOperations) reasons.push('NO_SUCCESSFUL_OUTPUT');
	if (new D(row.eligibleCostInr).eq(0)) reasons.push('ZERO_OBSERVED_COST');
	if (reasons.length)
		return {
			recommendationStatus: 'BLOCKED' as const,
			recommendationReasons: reasons,
			failureCostPer1000Inr: null,
			riskAdjustedCostPer1000Inr: null,
			suggestedRevenuePer1000Inr: null,
			suggestedCreditsPer1000: null
		};
	// Work that never delivered output still incurred cost. Amortize it over delivered characters.
	// Repeated calls inside successful operations are already included; do not charge them twice.
	const successMean = new D(row.standaloneSuccessCostInr).times(1000).div(row.standaloneSuccessCharacters);
	const failureCost = D.max(new D(row.eligibleCostInr).minus(row.standaloneSuccessCostInr), 0)
		.times(1000)
		.div(row.standaloneSuccessCharacters);
	const baseline = D.max(successMean, new D(row.p95CostPer1000Inr!)).plus(failureCost);
	const proposal = pricingProposal(
		baseline,
		policy.marginBps,
		policy.overheadBps,
		new D(policy.creditValuePaise).div(100)
	);
	return {
		recommendationStatus: row.estimatedCostCalls > 0 ? ('ESTIMATED' as const) : ('CONFIRMED' as const),
		recommendationReasons: reasons,
		failureCostPer1000Inr: failureCost.toFixed(8),
		riskAdjustedCostPer1000Inr: baseline.toFixed(8),
		suggestedRevenuePer1000Inr: proposal.minimumRevenueInr,
		suggestedCreditsPer1000: proposal.minimumCredits
	};
}
