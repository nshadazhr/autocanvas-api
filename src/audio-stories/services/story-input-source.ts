import type { Prisma } from '../../generated/prisma/client.js';

export type StoryInputSource = 'CSV' | 'ANALYSIS';

/** Public input provenance is separate from private AI provider/model routing. */
export function storyInputSource(result: Prisma.JsonValue | null): StoryInputSource {
	if (!result || typeof result !== 'object' || Array.isArray(result)) return 'ANALYSIS';
	return result.inputSource === 'CSV' || result.source === 'CSV_IMPORT' ? 'CSV' : 'ANALYSIS';
}
