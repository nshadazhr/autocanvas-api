import { Optional } from '@nestjs/common';
import { FinanceUsageService } from '../../finance/finance-usage.service.js';
import { ProviderCredentialsService } from '../../settings/provider-credentials.service.js';
import { AppSettingsService } from '../../settings/app-settings.service.js';
import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';

import { AIProvider, AITextRequest, AITextResponse } from './ai-provider.interface.js';

@Injectable()
export class OpenAIProvider implements AIProvider {
	constructor(
		private readonly credentials: ProviderCredentialsService,
		private readonly settings: AppSettingsService,
		@Optional() private readonly finance?: FinanceUsageService
	) {}

	private track<T>(meta: import('../../finance/finance-usage.service.js').UsageRequest, action: () => Promise<T>) {
		return this.finance ? this.finance.capture(meta, action) : action();
	}
	async generateText(request: AITextRequest): Promise<AITextResponse> {
		await this.settings.assertEnabled('openaiEnabled');
		const client = new OpenAI({
			apiKey: await this.credentials.primary('openai'),
			...(request.jsonSchema ? { maxRetries: 0, timeout: 90000 } : {})
		});
		await request.onRequest?.();
		const response = await this.track(
			{ provider: 'openai', model: request.model, userId: request.userId, feature: request.feature ?? 'text' },
			() =>
				client.responses.create({
					model: request.model,
					instructions: request.systemPrompt,
					input: request.userPrompt,
					...(request.jsonSchema && {
						store: false,
						text: {
							format: {
								type: 'json_schema' as const,
								name: 'story_analysis',
								strict: true,
								schema: request.jsonSchema
							}
						}
					}),
					...(request.temperature !== undefined && {
						temperature: request.temperature
					}),
					...(request.maxOutputTokens !== undefined && {
						max_output_tokens: request.maxOutputTokens
					})
				})
		);

		return {
			provider: 'openai',
			model: response.model,
			text: response.output_text,
			usage: response.usage
				? {
						inputTokens: response.usage.input_tokens,
						outputTokens: response.usage.output_tokens
					}
				: undefined
		};
	}
}
