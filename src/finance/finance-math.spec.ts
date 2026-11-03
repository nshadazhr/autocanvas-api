import { describe, it, expect } from 'vitest';
import { D, decimal, deploymentEnvironment, estimateCost, pricingProposal, providerUnits } from './finance-math.js';
import { withFinanceContext, financeContext, updateFinanceContext } from './finance-context.js';
describe('Finance valuation boundaries', () => {
	it('uses decimal currency math and explicit FX without rounding each token', () => {
		expect(
			estimateCost(
				{ inputTextTokens: 1000, outputTextTokens: 200 },
				{
					inputTextTokens: { amount: '0.10', per: 1000000 },
					outputTextTokens: { amount: '0.40', per: 1000000 }
				},
				new D('83.25')
			)?.toString()
		).toBe('0.014985');
	});
	it('never treats an unpriced nonzero unit as free', () => {
		expect(estimateCost({ outputAudioTokens: 1 }, {}, new D(1))).toBeNull();
		expect(estimateCost({ outputAudioTokens: 0 }, {}, new D(1))?.toString()).toBe('0');
	});
	it('accounts for Gemini cache and separate thinking tokens once', () => {
		expect(
			providerUnits(
				'gemini',
				{
					usageMetadata: {
						promptTokenCount: 100,
						cachedContentTokenCount: 20,
						candidatesTokenCount: 50,
						thoughtsTokenCount: 10
					}
				},
				false
			)
		).toEqual({ units: { inputTextTokens: 80, cachedInputTokens: 20, outputTextTokens: 60 }, complete: true });
	});
	it('separates generated audio tokens and unknown modalities', () => {
		expect(
			providerUnits('gemini', { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }, true)
		).toEqual({
			units: { inputTextTokens: 10, cachedInputTokens: 0, outputTextTokens: 0, outputAudioTokens: 5 },
			complete: true
		});
		expect(
			providerUnits(
				'gemini',
				{
					usageMetadata: {
						promptTokenCount: 10,
						candidatesTokenCount: 5,
						promptTokensDetails: [{ modality: 'IMAGE', tokenCount: 2 }]
					}
				},
				false
			).complete
		).toBe(false);
	});
	it('does not count OpenAI reasoning output twice', () => {
		expect(
			providerUnits(
				'openai',
				{
					usage: {
						input_tokens: 100,
						input_tokens_details: { cached_tokens: 20 },
						output_tokens: 50,
						output_tokens_details: { reasoning_tokens: 10 }
					}
				},
				false
			).units
		).toEqual({ inputTextTokens: 80, cachedInputTokens: 20, outputTextTokens: 50 });
	});
	it('keeps omitted or malformed usage unknown', () => {
		expect(providerUnits('gemini', {}, true).complete).toBe(false);
		expect(
			providerUnits(
				'gemini',
				{ usageMetadata: { promptTokenCount: 1, cachedContentTokenCount: 9, candidatesTokenCount: 2 } },
				false
			).complete
		).toBe(false);
	});
	it('uses margin on sales rather than markup on cost', () => {
		expect(pricingProposal(new D(10), 5000, 1000, new D('.25'))).toEqual({
			minimumRevenueInr: '22.00000000',
			minimumCredits: '88'
		});
	});
	it('rejects floating/signed/exponential input and invalid scale', () => {
		for (const value of [1, '-1', '1e3', 'Infinity', '.1', '0.123456789']) expect(() => decimal(value)).toThrow();
	});
	it('distinguishes a hosted sandbox from NODE_ENV and does not guess production', () => {
		expect(deploymentEnvironment({ NODE_ENV: 'production', APP_ENV: 'sandbox' })).toBe('sandbox');
		expect(deploymentEnvironment({ NODE_ENV: 'production' })).toBe('unclassified');
	});
	it('isolates concurrent job references through asynchronous dispatch', async () => {
		const results = await Promise.all(
			['a', 'b'].map(creditReference =>
				withFinanceContext({ creditReference }, async () => {
					await Promise.resolve();
					updateFinanceContext({ analysisAttemptId: creditReference + '-attempt' });
					return financeContext();
				})
			)
		);
		expect(results).toEqual([
			{ creditReference: 'a', analysisAttemptId: 'a-attempt' },
			{ creditReference: 'b', analysisAttemptId: 'b-attempt' }
		]);
		expect(financeContext()).toEqual({});
	});
});
