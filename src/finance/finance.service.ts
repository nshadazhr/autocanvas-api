import { recommendModelCost } from './cost-recommendation.js';
import { readConfiguration, objectValue } from '../settings/configuration-store.js';
import { runtimeDefaults } from '../settings/runtime-settings.js';
import { modelCostReport } from './model-cost-report.js';
import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppSettingsService } from '../settings/app-settings.service.js';
import { billingUnits, D, decimal, deploymentEnvironment, pricingProposal, type UnitRates } from './finance-math.js';
const label = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9 ._:/-]*$/);
const amount = z.string().regex(/^\d{1,12}(\.\d{1,8})?$/);
const note = z.string().trim().min(3).max(500);
const day = z.string().datetime({ offset: true });
const environment = z.enum(['local', 'sandbox', 'production', 'test', 'unclassified']);
const base = { requestId: z.string().uuid() };
const period = { periodStart: day, periodEnd: day };
const money = { currency: z.string().regex(/^[A-Z]{3}$/), amount, fxToInr: amount };
const rateSchema = z
	.object({
		...base,
		provider: label,
		model: label,
		billingRoute: label.default('DIRECT'),
		currency: money.currency,
		fxToInr: amount,
		effectiveFrom: day,
		note,
		unitRates: z.partialRecord(
			z.enum(billingUnits),
			z.object({ amount, per: z.number().int().min(1).max(1_000_000_000) }).strict()
		)
	})
	.strict();
const expenseSchema = z
	.object({
		...base,
		...period,
		...money,
		environment,
		category: z.enum(['HOSTING', 'DATABASE', 'STORAGE', 'VPS', 'DOMAIN', 'OTHER']),
		service: label,
		reference: label,
		recurrence: z.enum(['ONE_TIME', 'MONTHLY', 'YEARLY']),
		status: z.enum(['ESTIMATED', 'CONFIRMED']),
		note
	})
	.strict();
const statementSchema = z
	.object({
		...base,
		...period,
		...money,
		environment,
		provider: label,
		billingRoute: label.default('DIRECT'),
		reference: label,
		note
	})
	.strict();
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
	const result = schema.safeParse(value);
	if (!result.success)
		throw new BadRequestException(
			'Invalid finance input: ' + result.error.issues.map(i => i.path.join('.') + ': ' + i.message).join('; ')
		);
	return result.data;
}
function validPeriod(start: string, end: string) {
	const from = new Date(start),
		to = new Date(end);
	if (to <= from || to.getTime() - from.getTime() > 366 * 86400000)
		throw new BadRequestException('Period must be positive and at most 366 days');
	return { from, to };
}
function fx(currency: string, value: string) {
	const result = decimal(value, '1000000');
	if (!result.gt(0) || (currency === 'INR' && !result.eq(1)))
		throw new BadRequestException('INR requires FX 1; other currencies require a positive explicit FX snapshot');
	return result;
}
const sum = (values: (Prisma.Decimal | null)[]) => values.reduce<Prisma.Decimal>((a, b) => a.plus(b ?? 0), new D(0));
const output = (value: unknown) => JSON.parse(JSON.stringify(value));
function financeConflict(error: unknown): never {
	if ((error as { code?: string })?.code === 'P2002')
		throw new ConflictException('A finance record with this reference already exists');
	throw error;
}
@Injectable()
export class FinanceService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly settings: AppSettingsService
	) {}
	async audit(tx: Prisma.TransactionClient, actorId: number, action: string, entityId: string, details: unknown) {
		await tx.financeAudit.create({ data: { actorId, action, entityId, details: output(details) } });
	}
	filters(input: Record<string, unknown>) {
		const q = parse(
			z
				.object({
					from: day,
					to: day,
					environment,
					page: z.coerce.number().int().min(1).max(10000).default(1),
					provider: label.optional(),
					model: label.optional(),
					feature: label.optional(),
					userId: z.coerce.number().int().positive().optional(),
					storyId: z.coerce.number().int().positive().optional()
				})
				.strict(),
			input
		);
		return { ...q, ...validPeriod(q.from, q.to) };
	}
	metadata() {
		return { environment: deploymentEnvironment(), billingUnits };
	}
	async modelCosts(input: Record<string, unknown>) {
		const q = this.filters(input);
		const limit = 10000;
		return this.prisma.$transaction(
			async tx => {
				const operations = await tx.usageBillingReservation.findMany({
					where: {
						environment: q.environment,
						createdAt: { gte: q.from, lt: q.to },
						userId: q.userId,
						storyId: q.storyId
					},
					orderBy: [{ createdAt: 'asc' }, { reference: 'asc' }],
					take: limit + 1
				});
				const cohort = operations.slice(0, limit);
				const calls = await tx.financeUsage.findMany({
					where: { environment: q.environment, creditReference: { in: cohort.map(row => row.reference) } },
					orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
					take: limit + 1
				});
				// Historical/unlinked invocations are a separate invocation-time coverage counter.
				const legacy = await tx.$queryRaw<{ count: bigint }[]>(Prisma.sql`
                SELECT COUNT(*) AS count FROM "FinanceUsage" u
                WHERE u.environment = ${q.environment} AND u."startedAt" >= ${q.from} AND u."startedAt" < ${q.to}
                AND u.feature IN ('analysis', 'tts')
                ${q.provider ? Prisma.sql`AND u.provider = ${q.provider}` : Prisma.empty}
                ${q.model ? Prisma.sql`AND u."requestedModel" = ${q.model}` : Prisma.empty}
                ${q.feature ? Prisma.sql`AND u.feature = ${q.feature}` : Prisma.empty}
                ${q.userId ? Prisma.sql`AND u."userId" = ${q.userId}` : Prisma.empty}
                ${q.storyId ? Prisma.sql`AND u."storyId" = ${q.storyId}` : Prisma.empty}
                AND NOT EXISTS (SELECT 1 FROM "UsageBillingReservation" r
                    WHERE r.reference = u."creditReference" AND r."inputCharacters" IS NOT NULL AND r.environment = u.environment)
            `);
				const report = modelCostReport(
					cohort,
					calls.slice(0, limit),
					q,
					operations.length > limit || calls.length > limit
				);
				const config = await readConfiguration(tx, 'backend_settings');
				const finance = { ...runtimeDefaults.finance, ...objectValue(config.finance) };
				const billing = { ...runtimeDefaults['usage-billing'], ...objectValue(config.usageBilling) };
				const recommendationPolicy = parse(
					z
						.object({
							minimumSamples: z.number().int().min(1).max(10000),
							minimumCharacters: z.number().int().min(1).max(1000000),
							marginBps: z.number().int().min(0).max(9900),
							overheadBps: z.number().int().min(0).max(100000),
							creditValuePaise: z.number().int().min(1).max(1000000)
						})
						.strict(),
					{
						minimumSamples: finance.recommendationMinimumSamples,
						minimumCharacters: finance.recommendationMinimumCharacters,
						marginBps: finance.targetMarginBps,
						overheadBps: finance.costAllowanceBps,
						creditValuePaise: billing.creditValuePaise
					}
				);
				const coverage = {
					...report.coverage,
					legacyCallsWithoutTextSnapshot: Number(legacy[0].count),
					sourceLimit: limit
				};
				return {
					...report,
					recommendationPolicy,
					rows: report.rows.slice((q.page - 1) * 50, q.page * 50).map(row => ({
						...row,
						...recommendModelCost(row, recommendationPolicy, coverage)
					})),
					total: report.rows.length,
					coverage
				};
			},
			{ isolationLevel: 'RepeatableRead', timeout: 20000 }
		);
	}

	async rates() {
		return this.prisma.financeRate.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
	}
	async createRate(actorId: number, body: unknown) {
		const dto = parse(rateSchema, body);
		if (!Object.keys(dto.unitRates).length) throw new BadRequestException('At least one unit rate is required');
		const units: UnitRates = {};
		for (const [unit, value] of Object.entries(dto.unitRates))
			units[unit] = { amount: decimal(value!.amount).toString(), per: value!.per };
		return this.prisma
			.$transaction(async tx => {
				await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(73129, 0)`;
				const existing = await tx.financeRate.findUnique({ where: { requestId: dto.requestId } });
				if (existing) {
					if (
						existing.actorId !== actorId ||
						existing.provider !== dto.provider ||
						existing.model !== dto.model ||
						existing.note !== dto.note ||
						existing.currency !== dto.currency ||
						!existing.fxToInr.eq(dto.fxToInr) ||
						existing.billingRoute !== dto.billingRoute ||
						existing.effectiveFrom.toISOString() !== new Date(dto.effectiveFrom).toISOString() ||
						!isDeepStrictEqual(existing.unitRates, output(units))
					)
						throw new ConflictException('Request ID already used');
					return existing;
				}
				const latest = await tx.financeRate.findFirst({
					where: { provider: dto.provider, model: dto.model, billingRoute: dto.billingRoute },
					orderBy: { effectiveFrom: 'desc' }
				});
				if (latest && latest.effectiveFrom >= new Date(dto.effectiveFrom))
					throw new ConflictException('A new rate version must follow the previous effective time');
				const row = await tx.financeRate.create({
					data: {
						...dto,
						unitRates: units as unknown as Prisma.InputJsonObject,
						fxToInr: fx(dto.currency, dto.fxToInr),
						effectiveFrom: new Date(dto.effectiveFrom),
						actorId
					}
				});
				await this.audit(tx, actorId, 'RATE_CREATED', row.id, dto);
				return row;
			})
			.catch(financeConflict);
	}
	async createExpense(actorId: number, body: unknown, statement = false) {
		const dto = statement ? parse(statementSchema, body) : parse(expenseSchema, body);
		const { from, to } = validPeriod(dto.periodStart, dto.periodEnd);
		const conversion = fx(dto.currency, dto.fxToInr),
			value = decimal(dto.amount);
		return this.prisma
			.$transaction(async tx => {
				await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(73129, 0)`;
				const delegate = statement ? tx.financeStatement : tx.financeExpense;
				const existing = await (delegate.findUnique as any)({ where: { requestId: dto.requestId } });
				if (existing) {
					const same =
						existing.actorId === actorId &&
						Object.entries(dto).every(([key, val]) =>
							key === 'amount' || key === 'fxToInr'
								? existing[key].eq(String(val))
								: key === 'periodStart' || key === 'periodEnd'
									? existing[key].toISOString() === new Date(String(val)).toISOString()
									: existing[key] === val
						);
					if (!same) throw new ConflictException('Request ID already used');
					return existing;
				}
				if (statement) {
					const d = dto as z.infer<typeof statementSchema>;
					if (
						await tx.financeStatement.findFirst({
							where: {
								provider: d.provider,
								billingRoute: d.billingRoute,
								environment: d.environment,
								periodStart: { lt: to },
								periodEnd: { gt: from }
							}
						})
					)
						throw new ConflictException(
							'Provider statement periods cannot overlap for the same route and environment'
						);
				}
				const row = await (delegate.create as any)({
					data: {
						...dto,
						periodStart: from,
						periodEnd: to,
						amount: value,
						fxToInr: conversion,
						amountInr: value.mul(conversion),
						actorId
					}
				});
				await this.audit(tx, actorId, statement ? 'STATEMENT_CREATED' : 'EXPENSE_CREATED', row.id, dto);
				return row;
			})
			.catch(financeConflict);
	}
	async review(actorId: number, body: unknown) {
		const dto = parse(
			z
				.object({ ...period, environment, expensesComplete: z.boolean(), billingComplete: z.boolean(), note })
				.strict(),
			body
		);
		const { from, to } = validPeriod(dto.periodStart, dto.periodEnd);
		return this.prisma.$transaction(async tx => {
			const data = { ...dto, periodStart: from, periodEnd: to, actorId };
			const row = await tx.financePeriodReview.upsert({
				where: {
					environment_periodStart_periodEnd: {
						environment: dto.environment,
						periodStart: from,
						periodEnd: to
					}
				},
				create: data,
				update: data
			});
			await this.audit(tx, actorId, 'PERIOD_REVIEWED', row.id, dto);
			return row;
		});
	}
	async reconcile(actorId: number, id: string, body: unknown, payment = false) {
		if (!z.string().uuid().safeParse(id).success) throw new BadRequestException('Invalid record ID');
		const dto = payment
			? parse(
					z
						.object({
							feeInr: amount,
							feeTaxInr: amount,
							salesTaxInr: amount,
							refundedInr: amount,
							reviewRequired: z.boolean(),
							note
						})
						.strict(),
					body
				)
			: parse(z.object({ confirmedInr: amount, note }).strict(), body);
		return this.prisma.$transaction(async tx => {
			await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(73129, 0)`;
			let row: unknown;
			if ('feeInr' in dto) {
				const existing = await tx.financePayment.findUnique({ where: { id } });
				if (!existing) throw new NotFoundException('Payment not found');
				const feeInr = decimal(dto.feeInr),
					feeTaxInr = decimal(dto.feeTaxInr),
					salesTaxInr = decimal(dto.salesTaxInr),
					refundedInr = decimal(dto.refundedInr);
				if (
					feeTaxInr.gt(feeInr) ||
					feeInr.plus(salesTaxInr).gt(existing.grossInr) ||
					refundedInr.gt(existing.grossInr) ||
					refundedInr.lt(existing.refundedInr)
				)
					throw new BadRequestException('Invalid payment deductions');
				row = await tx.financePayment.update({
					where: { id },
					data: {
						feeInr,
						feeTaxInr,
						salesTaxInr,
						refundedInr,
						reviewRequired: dto.reviewRequired,
						deductionsVerified: true
					}
				});
			} else {
				if (!(await tx.financeUsage.findUnique({ where: { id } })))
					throw new NotFoundException('Usage not found');
				row = await tx.financeUsage.update({
					where: { id },
					data: {
						confirmedInr: decimal(dto.confirmedInr),
						reconciliationNote: dto.note,
						reconciledBy: actorId
					}
				});
			}
			await this.audit(tx, actorId, payment ? 'PAYMENT_RECONCILED' : 'USAGE_RECONCILED', id, dto);
			return row;
		});
	}
	async proposal(body: unknown) {
		const dto = parse(z.object({ costInr: amount, netInrPerCredit: amount.optional() }).strict(), body);
		const { values } = await this.settings.section('finance');
		return pricingProposal(
			decimal(dto.costInr),
			Number(values.targetMarginBps),
			Number(values.costAllowanceBps),
			dto.netInrPerCredit ? decimal(dto.netInrPerCredit) : undefined
		);
	}
	async list(kind: string, query: Record<string, unknown>) {
		const f = this.filters(query),
			skip = (f.page - 1) * 50;
		const date = { gte: f.from, lt: f.to };
		if (kind === 'audit')
			return {
				rows: await this.prisma.financeAudit.findMany({
					where: { createdAt: date },
					orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
					skip,
					take: 50
				}),
				total: await this.prisma.financeAudit.count({ where: { createdAt: date } })
			};
		if (kind === 'usage') {
			const where = {
				environment: f.environment,
				startedAt: date,
				...(f.provider ? { provider: f.provider } : {}),
				...(f.model ? { requestedModel: f.model } : {}),
				...(f.feature ? { feature: f.feature } : {}),
				...(f.userId ? { userId: f.userId } : {}),
				...(f.storyId ? { storyId: f.storyId } : {})
			};
			return {
				rows: await this.prisma.financeUsage.findMany({
					where,
					orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
					skip,
					take: 50
				}),
				total: await this.prisma.financeUsage.count({ where })
			};
		}
		if (kind === 'payments') {
			const where = { environment: f.environment, capturedAt: date };
			return {
				rows: await this.prisma.financePayment.findMany({
					where,
					orderBy: [{ capturedAt: 'desc' }, { id: 'desc' }],
					skip,
					take: 50
				}),
				total: await this.prisma.financePayment.count({ where })
			};
		}
		if (kind === 'expenses' || kind === 'statements') {
			const delegate = kind === 'expenses' ? this.prisma.financeExpense : this.prisma.financeStatement;
			const where = { environment: f.environment, periodStart: { lt: f.to }, periodEnd: { gt: f.from } };
			return {
				rows: await (delegate.findMany as any)({
					where,
					orderBy: [{ periodStart: 'desc' }, { id: 'desc' }],
					skip,
					take: 50
				}),
				total: await (delegate.count as any)({ where })
			};
		}
		throw new BadRequestException('Unknown finance report');
	}
	async overview(query: Record<string, unknown>) {
		const f = this.filters(query),
			cap = 10000;
		const result = await this.prisma.$transaction(
			async tx => {
				const [usage, payments, allocations, expenses, statements, review, outstanding, legacyPurchases] =
					await Promise.all([
						tx.financeUsage.findMany({
							where: { environment: f.environment, startedAt: { gte: f.from, lt: f.to } },
							take: cap + 1
						}),
						tx.financePayment.findMany({
							where: { environment: f.environment, capturedAt: { gte: f.from, lt: f.to } },
							take: cap + 1
						}),
						tx.financeCreditAllocation.findMany({
							where: {
								environment: f.environment,
								kind: 'SPEND',
								status: 'COMPLETED',
								settledAt: { gte: f.from, lt: f.to }
							},
							include: { lot: true },
							take: cap + 1
						}),
						tx.financeExpense.findMany({
							where: { environment: f.environment, periodStart: { lt: f.to }, periodEnd: { gt: f.from } },
							take: cap + 1
						}),
						tx.financeStatement.findMany({
							where: { environment: f.environment, periodStart: { lt: f.to }, periodEnd: { gt: f.from } },
							take: cap + 1
						}),
						tx.financePeriodReview.findUnique({
							where: {
								environment_periodStart_periodEnd: {
									environment: f.environment,
									periodStart: f.from,
									periodEnd: f.to
								}
							}
						}),
						tx.financeCreditLot.groupBy({
							by: ['kind'],
							where: { environment: f.environment },
							_sum: { remaining: true }
						}),
						tx.creditPurchase.count({
							where: {
								status: { in: ['PAID', 'REVIEW', 'REVIEWED'] },
								createdAt: { gte: f.from, lt: f.to },
								id: {
									notIn: (
										await tx.financePayment.findMany({
											select: { purchaseId: true },
											take: cap + 1
										})
									).map(p => p.purchaseId)
								}
							}
						})
					]);
				const legacyConsumption =
					f.environment === deploymentEnvironment()
						? await tx.creditTransaction.count({
								where: {
									status: 'COMPLETED',
									amount: { lt: 0 },
									type: { in: ['ANALYSIS', 'AUDIO', 'SINGLE_AUDIO'] },
									updatedAt: { gte: f.from, lt: f.to },
									id: { notIn: allocations.map(a => a.transactionId) }
								}
							})
						: 0;
				let truncated = [usage, payments, allocations, expenses, statements].some(v => v.length > cap);
				const reservedAllocations = await tx.financeCreditAllocation.findMany({
					where: { environment: f.environment, status: 'RESERVED' },
					select: { quantity: true, lot: { select: { kind: true } } },
					take: cap + 1
				});
				if (reservedAllocations.length > cap) truncated = true;
				const outstandingByKind = new Map(
					outstanding.map(row => [
						row.kind,
						{ kind: row.kind, available: row._sum.remaining ?? 0, reserved: 0 }
					])
				);
				for (const allocation of reservedAllocations) {
					const value = outstandingByKind.get(allocation.lot.kind) ?? {
						kind: allocation.lot.kind,
						available: 0,
						reserved: 0
					};
					value.reserved += allocation.quantity;
					outstandingByKind.set(value.kind, value);
				}
				const purchaseIds = [
					...new Set(allocations.map(a => a.lot.purchaseId).filter((id): id is string => !!id))
				];
				const funding = await tx.financePayment.findMany({
					where: { purchaseId: { in: purchaseIds } },
					take: cap + 1
				});
				const fundingById = new Map(funding.map(p => [p.purchaseId, p]));
				let grossEarned = new D(0),
					netEarned = new D(0),
					unknownCredits = 0,
					paidCredits = 0,
					promotionalCredits = 0;
				// Wallet lots belong to this database deployment. Cross-environment reports cannot relabel them.
				for (const a of allocations) {
					if (a.lot.kind === 'PROMOTIONAL') {
						promotionalCredits += a.quantity;
						continue;
					}
					const p = a.lot.purchaseId ? fundingById.get(a.lot.purchaseId) : null;
					if (!a.lot.grossUnitInr || a.lot.kind !== 'PAID') {
						unknownCredits += a.quantity;
						continue;
					}
					paidCredits += a.quantity;
					const value = a.lot.grossUnitInr.mul(a.quantity);
					grossEarned = grossEarned.plus(value);
					if (
						!p ||
						p.environment !== f.environment ||
						!p.deductionsVerified ||
						p.reviewRequired ||
						!p.feeInr ||
						!p.salesTaxInr ||
						!p.refundedInr.eq(0)
					) {
						unknownCredits += a.quantity;
						continue;
					}
					netEarned = netEarned.plus(
						value.mul(p.grossInr.minus(p.feeInr).minus(p.salesTaxInr)).div(p.grossInr)
					);
				}
				let aiCost = new D(0),
					unknownRequests = 0;
				const fullStatements = statements.filter(s => s.periodStart >= f.from && s.periodEnd <= f.to);
				for (const u of usage) {
					const covered = fullStatements.some(
						s =>
							s.provider === u.provider &&
							s.billingRoute === u.billingRoute &&
							u.startedAt >= s.periodStart &&
							u.startedAt < s.periodEnd
					);
					if (covered) continue;
					const cost = u.confirmedInr ?? u.estimatedInr;
					if (cost === null) unknownRequests++;
					else aiCost = aiCost.plus(cost);
				}
				aiCost = aiCost.plus(sum(fullStatements.map(s => s.amountInr)));
				const infrastructure = sum(
					expenses.map(e =>
						e.amountInr
							.mul(
								Math.min(f.to.getTime(), e.periodEnd.getTime()) -
									Math.max(f.from.getTime(), e.periodStart.getTime())
							)
							.div(e.periodEnd.getTime() - e.periodStart.getTime())
					)
				);
				const currentReview =
					!!review &&
					[
						...usage,
						...payments,
						...expenses,
						...statements,
						...funding,
						...allocations.map(a => ({ updatedAt: a.settledAt! }))
					].every(
						row =>
							('updatedAt' in row ? (row.updatedAt as Date) : (row.createdAt as Date)) <= review.updatedAt
					);
				const billingConfirmed = usage.every(
					u =>
						u.confirmedInr !== null ||
						fullStatements.some(
							s =>
								s.provider === u.provider &&
								s.billingRoute === u.billingRoute &&
								u.startedAt >= s.periodStart &&
								u.startedAt < s.periodEnd
						)
				);
				const paymentCoverage =
					!truncated &&
					payments.every(
						p => p.deductionsVerified && p.feeInr !== null && p.salesTaxInr !== null && !p.reviewRequired
					) &&
					!legacyPurchases;
				const complete =
					paymentCoverage &&
					!truncated &&
					!unknownRequests &&
					!unknownCredits &&
					!legacyPurchases &&
					!legacyConsumption &&
					currentReview &&
					review?.expensesComplete &&
					review.billingComplete &&
					expenses.every(e => e.status === 'CONFIRMED') &&
					billingConfirmed &&
					statements.length === fullStatements.length &&
					f.environment === deploymentEnvironment();

				const grossCash = sum(payments.map(p => p.grossInr)),
					refunds = sum(payments.map(p => p.refundedInr)),
					fees = sum(payments.map(p => p.feeInr));
				const modelGroups = new Map<
					string,
					{
						provider: string;
						model: string;
						requests: number;
						failed: number;
						overloads: number;
						knownCost: Prisma.Decimal;
						unknown: number;
						durations: number[];
					}
				>();
				for (const u of usage) {
					const key = u.provider + '/' + u.requestedModel;
					const group = modelGroups.get(key) ?? {
						provider: u.provider,
						model: u.requestedModel,
						requests: 0,
						failed: 0,
						overloads: 0,
						knownCost: new D(0),
						unknown: 0,
						durations: []
					};
					group.requests++;
					if (u.status === 'FAILED') group.failed++;
					if ([429, 503].includes(u.httpStatus ?? 0)) group.overloads++;
					if (u.confirmedInr !== null || u.estimatedInr !== null)
						group.knownCost = group.knownCost.plus(u.confirmedInr ?? u.estimatedInr!);
					else group.unknown++;
					if (u.durationMs !== null) group.durations.push(u.durationMs);
					modelGroups.set(key, group);
				}
				const daily = new Map<
					string,
					{
						day: string;
						grossConsumedRevenueInr: Prisma.Decimal;
						knownRequestCostInr: Prisma.Decimal;
						unknownRequests: number;
					}
				>();
				const dayEntry = (date: Date) => {
					const day = date.toISOString().slice(0, 10);
					const entry = daily.get(day) ?? {
						day,
						grossConsumedRevenueInr: new D(0),
						knownRequestCostInr: new D(0),
						unknownRequests: 0
					};
					daily.set(day, entry);
					return entry;
				};
				for (const a of allocations) {
					if (a.lot.grossUnitInr !== null) {
						const entry = dayEntry(a.settledAt!);
						entry.grossConsumedRevenueInr = entry.grossConsumedRevenueInr.plus(
							a.lot.grossUnitInr.mul(a.quantity)
						);
					}
				}
				const jobs = new Map<
					string,
					{
						creditReference: string;
						storyId: number | null;
						requests: number;
						knownRequestCostInr: Prisma.Decimal;
						unknownRequests: number;
						providers: string[];
					}
				>();
				for (const u of usage) {
					const value = u.confirmedInr ?? u.estimatedInr;
					const entry = dayEntry(u.startedAt);
					if (value === null) entry.unknownRequests++;
					else entry.knownRequestCostInr = entry.knownRequestCostInr.plus(value);
					if (u.creditReference) {
						const job = jobs.get(u.creditReference) ?? {
							creditReference: u.creditReference,
							storyId: u.storyId,
							requests: 0,
							knownRequestCostInr: new D(0),
							unknownRequests: 0,
							providers: []
						};
						job.requests++;
						if (value === null) job.unknownRequests++;
						else job.knownRequestCostInr = job.knownRequestCostInr.plus(value);
						if (!job.providers.includes(u.provider)) job.providers.push(u.provider);
						jobs.set(u.creditReference, job);
					}
				}
				return {
					environment: f.environment,
					from: f.from,
					to: f.to,
					currentEnvironment: deploymentEnvironment(),
					grossCollectedInr: grossCash,
					refundedInr: refunds,
					knownProcessingFeesInr: fees,
					netCashCollectedInr: paymentCoverage ? grossCash.minus(refunds).minus(fees) : null,
					grossConsumedCreditRevenueInr: grossEarned,
					knownNetConsumedRevenueInr: netEarned,
					paidCreditsConsumed: paidCredits,
					promotionalCreditsConsumed: promotionalCredits,
					unknownValueCredits: unknownCredits,
					outstandingCredits: [...outstandingByKind.values()].map(v => ({
						...v,
						total: v.available + v.reserved
					})),
					knownAiCostInr: aiCost,
					allocatedInfrastructureInr: infrastructure,
					estimatedOperatingResultInr:
						!unknownRequests &&
						!unknownCredits &&
						!truncated &&
						!legacyPurchases &&
						!legacyConsumption &&
						statements.length === fullStatements.length &&
						f.environment === deploymentEnvironment()
							? netEarned.minus(aiCost).minus(infrastructure)
							: null,
					reviewedOperatingResultInr: complete ? netEarned.minus(aiCost).minus(infrastructure) : null,
					daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)),
					jobs: [...jobs.values()].slice(0, 100),
					coverage: {
						truncated,
						unknownRequests,
						legacyPurchases,
						legacyConsumption,
						paymentDeductionsComplete: paymentCoverage,
						currentReview,
						billingConfirmed,
						partialStatements: statements.length - fullStatements.length
					},
					models: [...modelGroups.values()].map(g => {
						const sorted = g.durations.sort((a, b) => a - b);
						return {
							...g,
							durations: undefined,
							p95DurationMs: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null
						};
					}),
					review
				};
			},
			{ isolationLevel: 'RepeatableRead', timeout: 20000 }
		);
		return result;
	}
}
