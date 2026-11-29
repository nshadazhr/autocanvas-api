import { expect, it } from 'vitest';
import { storyInputSource } from './story-input-source.js';

it('separates public CSV provenance from private provider metadata and supports historical CSV imports', () => {
	expect(storyInputSource({ inputSource: 'CSV' })).toBe('CSV');
	expect(storyInputSource({ source: 'CSV_IMPORT' })).toBe('CSV');
	for (const value of [null, {}, [], { source: 'LOCAL_PARSER' }, { source: 'GEMINI_AI' }, { source: 'OPENAI_AI' }]) {
		expect(storyInputSource(value)).toBe('ANALYSIS');
	}
});
