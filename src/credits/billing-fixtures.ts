/** Test-only consent and synthetic metering for suites whose providers are stubs.
 * Real cap validation and missing-metering behavior are exercised without these
 * adapters in usage-billing.integration.spec.ts and the HTTP boundary suite.
 */
import { CreditsService } from './credits.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { usagePolicy, reservationCredits } from './usage-billing.js';
export async function fixturePolicy(db: any) {
	const prices = (await db.configuration.findUnique({ where: { key: 'credits_settings' } }))?.value ?? {};
	const root = (await db.configuration.findUnique({ where: { key: 'backend_settings' } }))?.value ?? {};
	const usageBilling = {
		creditValuePaise: 100,
		analysisReservationCreditsPer1000Characters: 10000,
		audioReservationCreditsPer1000Characters: prices.audioCreditsPer1000Characters ?? 0,
		analysisMaximumCredits: prices.analysisCredits ?? 0,
		audioMaximumCredits: prices.audioCreditsPer1000Characters ? null : 0
	};
	await db.configuration.upsert({
		where: { key: 'backend_settings' },
		create: {
			key: 'backend_settings',
			value: { ...root, finance: { targetMarginBps: 0, costAllowanceBps: 0 }, usageBilling }
		},
		update: { value: { ...root, finance: { targetMarginBps: 0, costAllowanceBps: 0 }, usageBilling } }
	});
}
export function fixtureCredits(db: any) {
	const credits = new CreditsService(db);
	const reserve = credits.reserve.bind(credits),
		finish = credits.finish.bind(credits);
	credits.reserve = async (tx, userId, reference, kind, texts, storyId, maximum, policy, share) => {
		if (!policy) await fixturePolicy(tx);
		const accepted = policy ?? (await usagePolicy(tx));
		const script = kind === 'ANALYSIS' && !texts.length ? ['Fixture script'] : texts;
		return reserve(
			tx,
			userId,
			reference,
			kind,
			script,
			storyId,
			maximum ?? reservationCredits(accepted, kind, script),
			accepted,
			share
		);
	};
	credits.finish = async (tx, reference, success, local = false) => {
		const row = await tx.usageBillingReservation.findUnique({ where: { reference } });
		if (success && !local && row?.status === 'RESERVED' && row.heldCredits && !row.providerCalls) {
			await tx.financeUsage.create({
				data: {
					provider: 'fixture',
					requestedModel: 'stub',
					feature: 'fixture',
					environment: 'test',
					creditReference: reference,
					userId: row.userId,
					storyId: row.storyId,
					status: 'SUCCEEDED',
					estimatedInr: new Prisma.Decimal(row.heldCredits)
						.mul(row.creditValuePaise)
						.div(100)
						.mul(10000 - row.marginBps)
						.div(10000 + row.overheadBps),
					usageComplete: true
				}
			});
			await tx.usageBillingReservation.update({ where: { reference }, data: { providerCalls: 1 } });
		}
		return finish(tx, reference, success, local);
	};
	return credits;
}
/** Direct service regression calls stand in for a user accepting the current quote. */
export function fixtureConsent<T extends object>(service: T, db: any): T {
	const credits = new CreditsService(db);
	return new Proxy(service, {
		get(target, key, receiver) {
			const method = Reflect.get(target, key, receiver);
			if (typeof method !== 'function') return method;
			if (
				!['analyze', 'createGenerationJob', 'createSingleSceneJob', 'retryFailedJob', 'generate'].includes(
					String(key)
				)
			)
				return method;
			return async (...args: any[]) => {
				await fixturePolicy(db);
				let input: any,
					userId: number,
					index = 2;
				if (key === 'retryFailedJob') {
					const job = await db.audioGenerationJob.findUnique({ where: { id: args[0] } });
					input = { kind: 'AUDIO', storyId: job?.storyId, jobId: args[0] };
					userId = args[1];
				} else if (key === 'createSingleSceneJob') {
					input = { kind: 'AUDIO', storyId: args[0], sceneId: args[1] };
					userId = args[2];
					index = 3;
				} else {
					input = {
						kind: key === 'analyze' ? 'ANALYSIS' : key === 'generate' ? 'SINGLE_AUDIO' : 'AUDIO',
						storyId: args[0],
						...(key === 'generate' && args[4]?.content ? { content: args[4].content } : {})
					};
					userId = args[1];
				}
				try {
					const quote = await credits.quote(userId, input);
					if (key === 'generate') args[4] = { ...args[4], maxCredits: quote.credits };
					else args[index] = quote.credits;
				} catch {
					/* Let the actual service retain its error precedence. */
				}
				return method.apply(target, args);
			};
		}
	});
}
