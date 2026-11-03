export type { StoryAnalysisResult } from '../schemas/story-analysis.schema.js';
export type AnalyzedCharacter = import('../schemas/story-analysis.schema.js').StoryAnalysisResult['characters'][number];
export type AnalyzedScene = import('../schemas/story-analysis.schema.js').StoryAnalysisResult['scenes'][number];
