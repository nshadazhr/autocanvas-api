import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { deploymentEnvironment } from './finance-math.js';
type Tx = Prisma.TransactionClient;
/** Caller holds the user's wallet row lock. Valuation never changes wallet balances. */
export async function seedOpeningLots(tx: Tx, userId: number, available: number) {
	const total = await tx.financeCreditLot.aggregate({
		where: { userId, environment: deploymentEnvironment() },
		_sum: { remaining: true }
	});
	const missing = available - (total._sum.remaining ?? 0);
	if (missing > 0)
		await tx.financeCreditLot.create({
			data: {
				environment: deploymentEnvironment(),
				userId,
				reference: 'opening:' + randomUUID(),
				kind: 'UNKNOWN',
				issued: missing,
				remaining: missing
			}
		});
}
export async function issueLot(tx: Tx, userId: number, amount: number, reference: string, type: string) {
	if (amount <= 0) return;
	const purchase =
		type === 'PURCHASE'
			? await tx.creditPurchase.findUnique({ where: { id: reference.slice('purchase:'.length) } })
			: null;
	await tx.financeCreditLot.create({
		data: {
			environment: deploymentEnvironment(),
			userId,
			reference,
			purchaseId: purchase?.id,
			kind: purchase ? 'PAID' : type === 'PURCHASE' ? 'UNKNOWN' : 'PROMOTIONAL',
			issued: amount,
			remaining: amount,
			grossUnitInr: purchase
				? new Prisma.Decimal(purchase.amountPaise).div(100).div(amount)
				: type === 'PURCHASE'
					? null
					: 0
		}
	});
}
export async function allocateLots(
	tx: Tx,
	entry: { id: string; userId: number; reference: string; amount: number; storyId?: number | null },
	adjustment = false
) {
	let remaining = -entry.amount;
	if (remaining <= 0) return;
	const lots = await tx.financeCreditLot.findMany({
		where: { userId: entry.userId, environment: deploymentEnvironment(), remaining: { gt: 0 } },
		orderBy: { sequence: 'asc' }
	});
	for (const lot of lots) {
		const quantity = Math.min(remaining, lot.remaining);
		await tx.financeCreditLot.update({ where: { id: lot.id }, data: { remaining: { decrement: quantity } } });
		await tx.financeCreditAllocation.create({
			data: {
				environment: deploymentEnvironment(),
				transactionId: entry.id,
				creditReference: entry.reference,
				userId: entry.userId,
				storyId: entry.storyId,
				lotId: lot.id,
				quantity,
				kind: adjustment ? 'ADJUSTMENT' : 'SPEND',
				status: adjustment ? 'COMPLETED' : 'RESERVED',
				settledAt: adjustment ? new Date() : null
			}
		});
		remaining -= quantity;
		if (!remaining) break;
	}
	if (remaining) throw new Error('Financial credit lot coverage mismatch');
}
export async function settleLots(tx: Tx, transactionId: string, success: boolean) {
	const allocations = await tx.financeCreditAllocation.findMany({ where: { transactionId, status: 'RESERVED' } });
	for (const allocation of allocations) {
		await tx.financeCreditAllocation.update({
			where: { id: allocation.id },
			data: { status: success ? 'COMPLETED' : 'REFUNDED', settledAt: new Date() }
		});
		if (!success)
			await tx.financeCreditLot.update({
				where: { id: allocation.lotId },
				data: { remaining: { increment: allocation.quantity } }
			});
	}
}
export async function capturePayment(
	tx: Tx,
	purchase: { id: string; userId: number; orderId: string | null; providerKeyId: string },
	payment: any,
	review: boolean
) {
	if (!payment.captured && payment.status !== 'refunded') return;
	const money = (n: unknown) =>
		Number.isSafeInteger(n) && Number(n) >= 0 ? new Prisma.Decimal(Number(n)).div(100) : null;
	const fee = money(payment.fee),
		tax = money(payment.tax),
		refunded = money(payment.amount_refunded);
	const data = {
		feeInr: fee,
		feeTaxInr: tax,
		refundedInr: refunded ?? new Prisma.Decimal(0),
		reviewRequired: review || (refunded?.gt(0) ?? false)
	};
	const existing = await tx.financePayment.findUnique({ where: { purchaseId: purchase.id } });
	if (existing && existing.paymentId !== payment.id) return; // Never overwrite a purchase with another attempt.
	if (existing) {
		await tx.financePayment.update({
			where: { id: existing.id },
			data: {
				...(fee !== null ? { feeInr: fee } : {}),
				...(tax !== null ? { feeTaxInr: tax } : {}),
				refundedInr: Prisma.Decimal.max(existing.refundedInr, data.refundedInr),
				reviewRequired: existing.reviewRequired || data.reviewRequired,
				...((fee !== null && !existing.feeInr?.eq(fee)) ||
				(tax !== null && !existing.feeTaxInr?.eq(tax)) ||
				data.refundedInr.gt(existing.refundedInr)
					? { deductionsVerified: false }
					: {})
			}
		});
	} else
		await tx.financePayment.create({
			data: {
				...data,
				purchaseId: purchase.id,
				userId: purchase.userId,
				orderId: purchase.orderId!,
				paymentId: payment.id,
				environment: deploymentEnvironment(),
				mode: purchase.providerKeyId.startsWith('rzp_test_') ? 'TEST' : 'LIVE',
				grossInr: money(payment.amount)!,
				capturedAt: new Date()
			}
		});
}
