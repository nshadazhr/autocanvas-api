import { ConflictException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { UsageBillingReservation } from '../generated/prisma/client.js';
import { readConfiguration, objectValue } from '../settings/configuration-store.js';
import { runtimeDefaults } from '../settings/runtime-settings.js';
import { settleLots } from '../finance/credit-accounting.js';
export type Tx = Prisma.TransactionClient;
export async function usagePolicy(tx: Tx) {
	const root = await readConfiguration(tx, 'backend_settings');
	const stored = objectValue(root.usageBilling);
	const config = Object.fromEntries(
		Object.entries(runtimeDefaults['usage-billing']).map(([key, fallback]) => [key, stored[key] ?? fallback])
	) as unknown as (typeof runtimeDefaults)['usage-billing'];
	const finance = { ...runtimeDefaults.finance, ...objectValue(root.finance) };
	for (const [key, value] of Object.entries(config)) {
		if (key.endsWith('MaximumCredits') && value === null) continue;
		if (
			!Number.isSafeInteger(value) ||
			Number(value) < (key === 'creditValuePaise' ? 1 : 0) ||
			Number(value) > 1000000
		)
			throw new ServiceUnavailableException('Invalid usage billing policy');
	}
	if (
		!Number.isSafeInteger(finance.targetMarginBps) ||
		Number(finance.targetMarginBps) < 0 ||
		Number(finance.targetMarginBps) > 9900 ||
		!Number.isSafeInteger(finance.costAllowanceBps) ||
		Number(finance.costAllowanceBps) < 0 ||
		Number(finance.costAllowanceBps) > 100000
	)
		throw new ServiceUnavailableException('Invalid usage billing margin');
	return { ...config, marginBps: Number(finance.targetMarginBps), overheadBps: Number(finance.costAllowanceBps) };
}
export function publicBilling(policy: Awaited<ReturnType<typeof usagePolicy>>) {
	return {
		analysisReservationCreditsPer1000Characters: policy.analysisReservationCreditsPer1000Characters,
		audioReservationCreditsPer1000Characters: policy.audioReservationCreditsPer1000Characters,
		analysisMaximumCredits: policy.analysisMaximumCredits,
		audioMaximumCredits: policy.audioMaximumCredits
	};
}
export function reservationCredits(policy: Awaited<ReturnType<typeof usagePolicy>>, kind: string, texts: string[]) {
	const cap = kind === 'ANALYSIS' ? policy.analysisMaximumCredits : policy.audioMaximumCredits;
	if (cap === 0) return 0;
	const rate =
		kind === 'ANALYSIS'
			? policy.analysisReservationCreditsPer1000Characters
			: policy.audioReservationCreditsPer1000Characters;
	if (rate <= 0) throw new ServiceUnavailableException('Configure the usage reservation budget before submitting');
	const value = texts.reduce((sum, text) => sum + Math.ceil((Array.from(text.trim()).length * rate) / 1000), 0);
	if (!Number.isSafeInteger(value) || value < 0 || value > 2000000000)
		throw new ServiceUnavailableException('Usage reservation is out of range');
	return cap === null ? value : Math.min(value, cap);
}
/** Split one request-wide hold across its independently settled scene items. */
export function audioReservationShares(policy: Awaited<ReturnType<typeof usagePolicy>>, texts: string[]) {
	if (policy.audioMaximumCredits === 0) return texts.map(() => 0);
	const weights = texts.map(text => reservationCredits({ ...policy, audioMaximumCredits: null }, 'AUDIO', [text]));
	const total = reservationCredits(policy, 'AUDIO', texts);
	const sum = weights.reduce((a, b) => a + b, 0);
	if (!sum || !total) return weights.map(() => 0);
	let allocated = 0;
	return weights.map(weight => {
		const previous = Number((BigInt(allocated) * BigInt(total)) / BigInt(sum));
		allocated += weight;
		return Number((BigInt(allocated) * BigInt(total)) / BigInt(sum)) - previous;
	});
}

export function meteredCredits(
	providerCostInr: Prisma.Decimal,
	row: Pick<UsageBillingReservation, 'freeOffer' | 'creditValuePaise' | 'marginBps' | 'overheadBps'>
) {
	if (row.freeOffer) return new Prisma.Decimal(0);
	return providerCostInr
		.mul(10000 + row.overheadBps)
		.div(10000 - row.marginBps)
		.mul(100)
		.div(row.creditValuePaise)
		.ceil();
}
/** Called only while holding the existing user's wallet row lock. */
async function completeUsage(
	tx: Tx,
	row: UsageBillingReservation,
	providerCostInr: Prisma.Decimal | null,
	source?: { actorId: number; note: string; requestId: string }
) {
	const calculated = row.freeOffer ? new Prisma.Decimal(0) : meteredCredits(providerCostInr!, row);
	const charged = Math.min(row.heldCredits, calculated.toNumber());
	if (!Number.isSafeInteger(charged) || charged < 0) throw new ServiceUnavailableException('Invalid metered charge');
	const entry = await tx.creditTransaction.findUniqueOrThrow({ where: { id: row.transactionId } });
	if (entry.status !== 'RESERVED' || entry.userId !== row.userId || -entry.amount !== row.heldCredits)
		throw new ConflictException('Usage reservation is no longer available');
	let toCharge = charged;
	const allocations = await tx.financeCreditAllocation.findMany({
		where: { transactionId: entry.id, status: 'RESERVED' },
		include: { lot: { select: { sequence: true } } },
		orderBy: { lot: { sequence: 'asc' } }
	});
	for (const allocation of allocations) {
		const used = Math.min(toCharge, allocation.quantity);
		await tx.financeCreditAllocation.update({
			where: { id: allocation.id },
			data: {
				reservedQuantity: allocation.quantity,
				quantity: used || allocation.quantity,
				status: used ? 'COMPLETED' : 'REFUNDED',
				settledAt: new Date()
			}
		});
		if (allocation.quantity > used)
			await tx.financeCreditLot.update({
				where: { id: allocation.lotId },
				data: { remaining: { increment: allocation.quantity - used } }
			});
		toCharge -= used;
	}
	if (toCharge) throw new ServiceUnavailableException('Usage value allocation is incomplete');
	await tx.creditTransaction.update({ where: { id: entry.id }, data: { amount: -charged, status: 'COMPLETED' } });
	if (row.heldCredits > charged)
		await tx.user.update({
			where: { id: row.userId },
			data: { creditBalance: { increment: row.heldCredits - charged } }
		});
	const result = await tx.usageBillingReservation.update({
		where: { reference: row.reference },
		data: {
			status: 'SETTLED',
			chargedCredits: charged,
			calculatedCredits: calculated.lte(2000000000) ? calculated.toNumber() : null,
			providerCostInr,
			reviewReason: calculated.gt(row.heldCredits) ? 'CAPPED_AT_RESERVATION' : null,
			settledAt: new Date(),
			...(source
				? { actorId: source.actorId, sourceNote: source.note, reconciliationRequestId: source.requestId }
				: {})
		}
	});
	if (source)
		await tx.financeAudit.create({
			data: {
				actorId: source.actorId,
				action: 'USAGE_BILLING_RECONCILED',
				entityId: row.reference,
				details: {
					requestId: source.requestId,
					providerCostInr: providerCostInr?.toString() ?? null,
					chargedCredits: charged,
					note: source.note
				}
			}
		});
	return result;
}
export async function settleUsage(tx: Tx, reference: string, success: boolean, noProviderUsage = false) {
	const row = await tx.usageBillingReservation.findUnique({ where: { reference } });
	if (!row) return false;
	if (['SETTLED', 'RELEASED'].includes(row.status)) return true;
	if (!success) {
		const entry = await tx.creditTransaction.findUniqueOrThrow({ where: { id: row.transactionId } });
		if (entry.status !== 'RESERVED') throw new ConflictException('Usage reservation state changed');
		await settleLots(tx, entry.id, false);
		await tx.creditTransaction.update({ where: { id: entry.id }, data: { status: 'REFUNDED' } });
		await tx.user.update({ where: { id: row.userId }, data: { creditBalance: { increment: row.heldCredits } } });
		await tx.usageBillingReservation.update({
			where: { reference },
			data: { status: 'RELEASED', chargedCredits: 0, settledAt: new Date() }
		});
		return true;
	}
	const calls = await tx.financeUsage.findMany({
		where: { creditReference: reference, userId: row.userId, storyId: row.storyId }
	});
	const successful = calls.filter(call => call.status === 'SUCCEEDED');
	// Failed SDK calls are operating costs, not passed through to the customer's charge.
	const incomplete =
		(!noProviderUsage && (!row.providerCalls || !successful.length)) ||
		(noProviderUsage && row.providerCalls > 0) ||
		calls.length !== row.providerCalls ||
		calls.some(call => call.status === 'STARTED') ||
		successful.some(call => call.confirmedInr === null && call.estimatedInr === null);
	if (row.freeOffer) {
		const cost = incomplete
			? null
			: successful.reduce(
					(sum, call) => sum.plus(call.confirmedInr ?? call.estimatedInr!),
					new Prisma.Decimal(0)
				);
		await completeUsage(tx, row, cost);
		return true;
	}
	if (incomplete) {
		await tx.usageBillingReservation.update({
			where: { reference },
			data: { status: 'REVIEW', reviewReason: 'INCOMPLETE_USAGE' }
		});
		return true;
	}
	const cost = successful.reduce(
		(sum, call) => sum.plus(call.confirmedInr ?? call.estimatedInr!),
		new Prisma.Decimal(0)
	);
	await completeUsage(tx, row, cost);
	return true;
}
export async function reconcileUsage(
	tx: Tx,
	reference: string,
	cost: Prisma.Decimal,
	actorId: number,
	note: string,
	requestId: string
) {
	const row = await tx.usageBillingReservation.findUnique({ where: { reference } });
	if (!row) throw new ConflictException('Usage reservation not found');
	if (row.reconciliationRequestId === requestId) {
		if (row.actorId !== actorId || row.sourceNote !== note || !row.providerCostInr?.eq(cost))
			throw new ConflictException('Reconciliation request ID already used');
		return row;
	}
	if (row.status !== 'REVIEW') throw new ConflictException('Only pending usage review can be reconciled');
	const previous = await tx.usageBillingReservation.findUnique({ where: { reconciliationRequestId: requestId } });
	if (previous) throw new ConflictException('Reconciliation request ID already used');
	return completeUsage(tx, row, cost, { actorId, note, requestId });
}
export function usageUnavailable(code: string) {
	return Object.assign(
		new HttpException(
			{ code, message: 'Usage billing is unavailable. No new provider request was submitted.' },
			503
		),
		{ nonRetryable: true }
	);
}

export function assertUsageMaximum(_policy: Awaited<ReturnType<typeof usagePolicy>>, amount: number, maximum?: number) {
	if (!Number.isSafeInteger(maximum) || maximum !== amount)
		throw new HttpException(
			{
				code: 'CREDIT_QUOTE_CHANGED',
				message: 'Credit pricing changed. Refresh and review the amount before trying again.'
			},
			409
		);
}
