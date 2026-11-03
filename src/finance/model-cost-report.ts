import { D } from './finance-math.js';

export type CostOperation = {
	reference: string;
	kind: string;
	inputCharacters: number | null;
	workOutcome: string | null;
	providerCalls: number;
};
export type CostCall = {
	creditReference: string | null;
	provider: string;
	requestedModel: string;
	billingRoute: string;
	feature: string;
	status: string;
	estimatedInr: { toString(): string } | null;
	confirmedInr: { toString(): string } | null;
};
type Filters = { provider?: string; model?: string; feature?: string };
const groupKey = (call: CostCall) =>
	JSON.stringify([call.provider, call.requestedModel, call.billingRoute, call.feature]);
const knownCost = (call: CostCall) => call.confirmedInr ?? call.estimatedInr;
const normalized = (cost: InstanceType<typeof D>, characters: number) =>
	characters > 0 ? cost.times(1000).div(characters).toFixed(8) : null;

/** Each accepted script/scene is counted once per model, regardless of chunk/retry count. */
export function modelCostReport(
	operations: CostOperation[],
	calls: CostCall[],
	filters: Filters = {},
	truncated = false
) {
	const byReference = new Map<string, CostCall[]>();
	for (const call of calls) {
		if (!call.creditReference) continue;
		const list = byReference.get(call.creditReference) ?? [];
		list.push(call);
		byReference.set(call.creditReference, list);
	}
	const groups = new Map<
		string,
		{
			provider: string;
			model: string;
			billingRoute: string;
			feature: string;
			operationKind: string;
			operations: number;
			sdkCalls: number;
			failedCalls: number;
			unknownCostCalls: number;
			estimatedCostCalls: number;
			confirmedCostCalls: number;
			knownCost: InstanceType<typeof D>;
			confirmedCost: InstanceType<typeof D>;
			estimatedCost: InstanceType<typeof D>;
			eligibleOperations: number;
			eligibleCharacters: number;
			eligibleCost: InstanceType<typeof D>;
			standaloneSuccessOperations: number;
			standaloneSuccessCharacters: number;
			standaloneSuccessCost: InstanceType<typeof D>;
			samples: InstanceType<typeof D>[];
			multipleCallOperations: number;
			mixedModelOperations: number;
			unsuccessfulOperations: number;
			incompleteOperations: number;
		}
	>();
	const coverage = {
		operations: 0,
		unattributedOperations: 0,
		sdkCalls: 0,
		noProviderOperations: 0,
		missingTextOperations: 0,
		activeOrUnknownOutcomeOperations: 0,
		incompleteCostOperations: 0,
		noRecordedCallsOperations: 0,
		truncated
	};
	for (const operation of operations) {
		const all = byReference.get(operation.reference) ?? [];
		if (!all.length && !(operation.workOutcome === 'NO_PROVIDER' && operation.providerCalls === 0))
			coverage.unattributedOperations++;
		const selected = all.filter(
			call =>
				(!filters.provider || call.provider === filters.provider) &&
				(!filters.model || call.requestedModel === filters.model) &&
				(!filters.feature || call.feature === filters.feature)
		);
		if ((filters.provider || filters.model || filters.feature) && !selected.length) continue;
		coverage.operations++;
		coverage.sdkCalls += selected.length;
		if (operation.workOutcome === 'NO_PROVIDER' && !all.length && operation.providerCalls === 0) {
			coverage.noProviderOperations++;
			continue;
		}
		const characters = operation.inputCharacters;
		const hasText = characters !== null && Number.isSafeInteger(characters) && characters > 0;
		const terminal = ['SUCCEEDED', 'UNSUCCESSFUL'].includes(operation.workOutcome ?? '');
		const complete =
			all.length > 0 &&
			all.length === operation.providerCalls &&
			all.every(call => call.status !== 'STARTED' && knownCost(call) !== null);
		if (!hasText) coverage.missingTextOperations++;
		if (!terminal) coverage.activeOrUnknownOutcomeOperations++;
		if (!complete) coverage.incompleteCostOperations++;
		if (!all.length) coverage.noRecordedCallsOperations++;
		const eligible = hasText && terminal && complete && !truncated;
		const mixed = new Set(all.map(groupKey)).size > 1;
		const groupedCalls = new Map<string, CostCall[]>();
		for (const call of selected) {
			const key = groupKey(call);
			groupedCalls.set(key, [...(groupedCalls.get(key) ?? []), call]);
		}
		for (const [key, ownCalls] of groupedCalls) {
			const id = JSON.stringify([operation.kind, key]);
			let group = groups.get(id);
			if (!group) {
				const call = ownCalls[0];
				group = {
					provider: call.provider,
					model: call.requestedModel,
					billingRoute: call.billingRoute,
					feature: call.feature,
					operationKind: operation.kind,
					operations: 0,
					sdkCalls: 0,
					failedCalls: 0,
					unknownCostCalls: 0,
					estimatedCostCalls: 0,
					confirmedCostCalls: 0,
					knownCost: new D(0),
					confirmedCost: new D(0),
					estimatedCost: new D(0),
					eligibleOperations: 0,
					eligibleCharacters: 0,
					eligibleCost: new D(0),
					standaloneSuccessOperations: 0,
					standaloneSuccessCharacters: 0,
					standaloneSuccessCost: new D(0),
					samples: [],
					multipleCallOperations: 0,
					mixedModelOperations: 0,
					unsuccessfulOperations: 0,
					incompleteOperations: 0
				};
				groups.set(id, group);
			}
			group.operations++;
			group.sdkCalls += ownCalls.length;
			group.failedCalls += ownCalls.filter(call => call.status === 'FAILED').length;
			group.unknownCostCalls += ownCalls.filter(call => knownCost(call) === null).length;
			const cost = ownCalls.reduce((total, call) => total.plus(knownCost(call)?.toString() ?? 0), new D(0));
			group.knownCost = group.knownCost.plus(cost);
			for (const call of ownCalls) {
				if (call.confirmedInr !== null) {
					group.confirmedCostCalls++;
					group.confirmedCost = group.confirmedCost.plus(call.confirmedInr.toString());
				} else if (call.estimatedInr !== null) {
					group.estimatedCostCalls++;
					group.estimatedCost = group.estimatedCost.plus(call.estimatedInr.toString());
				}
			}
			if (all.length > 1) group.multipleCallOperations++;
			if (mixed) group.mixedModelOperations++;
			if (operation.workOutcome === 'UNSUCCESSFUL') group.unsuccessfulOperations++;
			if (!eligible) group.incompleteOperations++;
			if (eligible) {
				group.eligibleOperations++;
				group.eligibleCharacters += characters!;
				group.eligibleCost = group.eligibleCost.plus(cost);
				if (!mixed && operation.workOutcome === 'SUCCEEDED') {
					group.standaloneSuccessOperations++;
					group.standaloneSuccessCharacters += characters!;
					group.standaloneSuccessCost = group.standaloneSuccessCost.plus(cost);
					group.samples.push(cost.times(1000).div(characters!));
				}
			}
		}
	}
	const rows = [...groups.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, group]) => {
			const { knownCost, confirmedCost, estimatedCost, eligibleCost, standaloneSuccessCost, samples, ...counts } =
				group;
			samples.sort((a, b) => a.comparedTo(b));
			const percentile = (fraction: number) =>
				samples.length ? samples[Math.ceil(samples.length * fraction) - 1].toFixed(8) : null;
			return {
				...counts,
				knownCostInr: knownCost.toFixed(8),
				confirmedCostInr: confirmedCost.toFixed(8),
				estimatedCostInr: estimatedCost.toFixed(8),
				eligibleCostInr: eligibleCost.toFixed(8),
				standaloneSuccessCostInr: standaloneSuccessCost.toFixed(8),
				weightedCostPer1000Inr: normalized(eligibleCost, group.eligibleCharacters),
				standaloneSuccessCostPer1000Inr: normalized(standaloneSuccessCost, group.standaloneSuccessCharacters),
				p50CostPer1000Inr: percentile(0.5),
				p95CostPer1000Inr: percentile(0.95),
				maxCostPer1000Inr: percentile(1)
			};
		});
	return { rows, coverage };
}
