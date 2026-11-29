import { z } from 'zod';

const text = z.string().trim().min(1);

export const AnalyzedCharacterSchema = z.object({ name: text, gender: text });

// Optional added metadata keeps previously saved analysis snapshots readable.
export const AnalyzedSceneSchema = z.object({
	sceneOrder: z.number().int().positive(),
	sceneTitle: z.string().optional(),
	speakerName: text,
	gender: text.optional(),
	text,
	language: text,
	emotion: text,
	style: text
});

export const StoryAnalysisSchema = z.object({
	storyTitle: z.string().optional(),
	characters: z.array(AnalyzedCharacterSchema).min(1),
	scenes: z.array(AnalyzedSceneSchema).min(1)
});

/** Provider output omits all metadata that can be derived without another AI call. */
export const ProviderStoryAnalysisSchema = z
	.object({
		scenes: z
			.array(
				z
					.object({
						speakerName: text,
						gender: text,
						text,
						language: text,
						emotion: text,
						style: text
					})
					.strict()
			)
			.min(1)
	})
	.strict();

export type StoryAnalysisResult = z.infer<typeof StoryAnalysisSchema>;

export function titleFromText(value: string): string {
	return Array.from(value.trim().split(/\s+/u).slice(0, 6).join(' ')).slice(0, 120).join('');
}

/** Shared canonical representation for AI, structured scripts and CSV imports. */
export function normalizeStoryAnalysis(input: StoryAnalysisResult, title?: string): StoryAnalysisResult {
	const parsed = StoryAnalysisSchema.parse(input);
	const characters = new Map<string, { name: string; gender: string }>();
	for (const character of parsed.characters) {
		const previous = characters.get(character.name);
		if (previous && previous.gender !== character.gender) throw new Error('Inconsistent speaker gender');
		characters.set(character.name, character);
	}
	const scenes = parsed.scenes.map(scene => {
		const character = characters.get(scene.speakerName);
		if (!character || (scene.gender && scene.gender !== character.gender)) {
			throw new Error('Scene speaker/gender does not match characters');
		}
		return {
			...scene,
			gender: character.gender,
			sceneTitle: scene.sceneTitle?.trim() || titleFromText(scene.text)
		};
	});
	return {
		storyTitle: title?.trim() || parsed.storyTitle?.trim() || titleFromText(scenes[0].text),
		characters: [...characters.values()],
		scenes
	};
}

export function normalizeProviderAnalysis(value: unknown): StoryAnalysisResult {
	const { scenes } = ProviderStoryAnalysisSchema.parse(value);
	return normalizeStoryAnalysis({
		characters: scenes.map(scene => ({ name: scene.speakerName, gender: scene.gender })),
		scenes: scenes.map((scene, index) => ({ ...scene, sceneOrder: index + 1 }))
	});
}
