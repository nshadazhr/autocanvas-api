import { describe, expect, it } from 'vitest';
import { DocumentError, emptyDocument, validateProjectDocument } from './project-document.js';

const limits = { maxScenes: 3, maxObjectsPerScene: 4 };
const asset = '11111111-1111-4111-8111-111111111111';
const clip = '22222222-2222-4222-8222-222222222222';

const character = (overrides: Record<string, unknown> = {}) => ({
	id: 'ramu',
	assetId: asset,
	kind: 'CHARACTER',
	name: 'Ramu',
	position: [0, 0, 0],
	rotation: [0, 1.5, 0],
	scale: [1, 1, 1],
	blocks: [
		{ id: 'b1', animationAssetId: clip, name: 'walk', start: 0, duration: 2 },
		{ id: 'b2', animationAssetId: clip, name: 'talk', start: 2, duration: 3 }
	],
	expression: 'happy',
	blink: true,
	hidden: false,
	locked: false,
	attachments: { hand_r: { assetId: asset, name: 'Lota' } },
	...overrides
});

const doc = (objects: unknown[] = [character()], shots: unknown[] = [], audio: unknown[] = []) => ({
	version: 1,
	scenes: [{ id: 'scene_1', name: 'Scene 1', objects, shots, audio }]
});

const fails = (value: unknown, path: RegExp) => {
	try {
		validateProjectDocument(value, limits);
	} catch (error) {
		expect(error).toBeInstanceOf(DocumentError);
		expect((error as DocumentError).path).toMatch(path);

		return;
	}

	throw new Error('expected the document to be rejected');
};

describe('project document validation', () => {
	it('accepts a valid document and the empty starting document', () => {
		const shots = [{ id: 's1', preset: 'closeup', targetId: 'ramu', start: 0, duration: 4 }];
		const result = validateProjectDocument(doc([character()], shots), limits);

		expect(result.scenes[0].objects[0].attachments.hand_r?.name).toBe('Lota');
		expect(result.scenes[0].shots[0].targetId).toBe('ramu');
		expect(validateProjectDocument(emptyDocument(), limits).scenes).toHaveLength(1);
	});

	it('drops unknown fields instead of storing them', () => {
		const result = validateProjectDocument(
			{ ...doc([character({ secret: 'x', script: '<b>' })]), extra: true },
			limits
		);

		expect(JSON.stringify(result)).not.toMatch(/secret|script|extra/);
	});

	it('fills optional flags with safe defaults', () => {
		const result = validateProjectDocument(
			doc([{ ...character(), hidden: undefined, locked: undefined, blink: undefined, expression: undefined }]),
			limits
		);

		expect(result.scenes[0].objects[0]).toMatchObject({
			hidden: false,
			locked: false,
			blink: true,
			expression: 'neutral'
		});
	});

	it('rejects wrong structure, versions and limits', () => {
		fails(null, /^document$/);
		fails({ version: 2, scenes: [] }, /version/);
		fails({ version: 1, scenes: [] }, /scenes/);
		fails({ version: 1, scenes: Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, name: 'S' })) }, /scenes/);
		fails(
			doc(Array.from({ length: 5 }, (_, i) => character({ id: `c${i}`, blocks: [], attachments: {} }))),
			/objects/
		);
	});

	it('rejects bad values in objects', () => {
		fails(doc([character({ assetId: 'not-a-uuid' })]), /assetId/);
		fails(doc([character({ kind: 'DRAGON' })]), /kind/);
		fails(doc([character({ name: '' })]), /name/);
		fails(doc([character({ position: [0, Infinity, 0] })]), /position/);
		fails(doc([character({ position: [0, 0] })]), /position/);
		fails(doc([character({ scale: [0, 1, 1] })]), /scale/);
		fails(doc([character({ expression: 'smug' })]), /expression/);
		fails(doc([character({ attachments: { tail: { assetId: asset, name: 'x' } } })]), /attachments/);
		fails(doc([character({ id: 'has space' })]), /id/);
	});

	it('rejects overlapping or duplicate blocks and animations on non-characters', () => {
		fails(
			doc([
				character({
					blocks: [
						{ id: 'a', animationAssetId: clip, name: 'walk', start: 0, duration: 2 },
						{ id: 'b', animationAssetId: clip, name: 'talk', start: 1.5, duration: 2 }
					]
				})
			]),
			/blocks/
		);
		fails(
			doc([
				character({
					blocks: [
						{ id: 'a', animationAssetId: clip, name: 'walk', start: 0, duration: 1 },
						{ id: 'a', animationAssetId: clip, name: 'talk', start: 2, duration: 1 }
					]
				})
			]),
			/blocks/
		);
		fails(doc([character({ kind: 'PROP' })]), /objects\[0\]$/);
		fails(doc([character(), character()]), /objects/);
	});

	it('requires camera shots to target a character in the same scene and not overlap', () => {
		fails(
			doc([character()], [{ id: 's1', preset: 'wide', targetId: 'nobody', start: 0, duration: 2 }]),
			/targetId/
		);
		fails(doc([character()], [{ id: 's1', preset: 'drone', targetId: null, start: 0, duration: 2 }]), /preset/);
		fails(
			doc(
				[character()],
				[
					{ id: 's1', preset: 'wide', targetId: null, start: 0, duration: 2 },
					{ id: 's2', preset: 'wide', targetId: null, start: 1, duration: 2 }
				]
			),
			/shots/
		);
	});

	it('accepts audio blocks spoken by a character and rejects bad speakers and overlaps', () => {
		const sound = '33333333-3333-4333-8333-333333333333';
		const ok = validateProjectDocument(
			doc(
				[character()],
				[],
				[{ id: 'a1', audioId: sound, name: 'Line 1', speakerId: 'ramu', start: 0, duration: 2 }]
			),
			limits
		);

		expect(ok.scenes[0].audio[0]).toMatchObject({ speakerId: 'ramu', audioId: sound });
		expect(validateProjectDocument(doc(), limits).scenes[0].audio).toEqual([]);

		fails(
			doc(
				[character()],
				[],
				[{ id: 'a1', audioId: sound, name: 'x', speakerId: 'ghost', start: 0, duration: 2 }]
			),
			/speakerId/
		);
		fails(
			doc([character()], [], [{ id: 'a1', audioId: 'nope', name: 'x', speakerId: null, start: 0, duration: 2 }]),
			/audioId/
		);
		fails(
			doc(
				[character()],
				[],
				[
					{ id: 'a1', audioId: sound, name: 'x', speakerId: null, start: 0, duration: 2 },
					{ id: 'a2', audioId: sound, name: 'y', speakerId: null, start: 1, duration: 2 }
				]
			),
			/audio/
		);
	});
});
