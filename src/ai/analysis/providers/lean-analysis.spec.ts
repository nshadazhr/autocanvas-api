import { describe, expect, it, vi } from 'vitest';
import { AiService } from '../../ai.service.js';

const scene = {
	speakerName: 'Narrator',
	gender: 'Male',
	text: 'Hello world',
	language: 'en-US',
	style: 'Narrative',
	emotion: 'calm'
};
function fixture(value: unknown) {
	const generateContent = vi.fn(async () => ({ text: JSON.stringify(value) }));
	const settings = { assertEnabled: vi.fn(async () => {}) };
	const ai = new AiService(
		{} as any,
		{ getPrompt: async () => 'fixture' } as any,
		{ execute: async (_id: number, _kind: string, _length: number, fn: () => unknown) => fn() } as any,
		settings as any,
		{} as any,
		{} as any
	);
	Object.assign(ai, { geminiClient: async () => ({ models: { generateContent } }) });
	return { ai, generateContent, settings };
}

describe('lean Gemini response contract', () => {
	it('requests only six fields per scene and normalizes all saved metadata locally', async () => {
		const { ai, generateContent } = fixture({ scenes: [scene, scene] });
		const onRequest = vi.fn(async () => {});
		const result = await ai.analyzeStory('Hello world', 1, 'fixture-model', onRequest);
		expect(result).toMatchObject({
			storyTitle: 'Hello world',
			characters: [{ name: 'Narrator', gender: 'Male' }],
			scenes: [{ sceneOrder: 1, sceneTitle: 'Hello world', gender: 'Male' }, { sceneOrder: 2 }]
		});
		const schema = (generateContent.mock.calls[0] as unknown as [any])[0].config.responseSchema;
		expect(Object.keys(schema.properties)).toEqual(['scenes']);
		expect(schema.properties.scenes.items.required).toEqual([
			'speakerName',
			'gender',
			'text',
			'language',
			'emotion',
			'style'
		]);
		expect(schema.properties.scenes.items.properties.sceneOrder).toBeUndefined();
		expect(onRequest).toHaveBeenCalledOnce();
	});
	it('rejects missing gender and contradictory speaker genders without silently repairing them', async () => {
		const { gender: _, ...missing } = scene;
		for (const scenes of [[missing], [scene, { ...scene, gender: 'Female' }]]) {
			await expect(fixture({ scenes }).ai.analyzeStory('story', 1, 'fixture')).rejects.toMatchObject({
				code: 'INVALID_ANALYSIS_RESPONSE'
			});
		}
	});
	it('uses the audio/maintenance admission control independently of provider switches for CSV imports', async () => {
		const { ai, settings } = fixture({ scenes: [scene] });
		await ai.assertAudioEnabled();
		expect(settings.assertEnabled).toHaveBeenCalledWith('audioEnabled');
	});
});
