import { describe, expect, it } from 'vitest';
import {
	audioAssetIds,
	DocumentError,
	emptyDocument,
	pictureAssetIds,
	studioLimits,
	validateProjectDocument
} from './project-document.js';

const limits = { maxScenes: 3, maxObjectsPerScene: 2, maxCameraShots: 3, maxSceneSeconds: 600, maxAudioClips: 3 };

const doc = (scenes: unknown[] = [{ id: 'scene_1', name: 'Bazaar', duration: 5 }]) => ({ version: 1, scenes });

const fails = (value: unknown, path: RegExp) => {
	let caught: unknown;

	try {
		validateProjectDocument(value, limits);
	} catch (error) {
		caught = error;
	}

	expect(caught).toBeInstanceOf(DocumentError);
	expect((caught as DocumentError).path).toMatch(path);
};

describe('2D Studio project document', () => {
	it('starts new projects with one five-second scene that passes validation', () => {
		expect(validateProjectDocument(emptyDocument(), limits)).toEqual({
			version: 1,
			scenes: [{ id: 'scene_1', name: 'Scene 1', duration: 5, tracks: [], objects: [] }]
		});
	});

	it('keeps known fields only, trims names and rounds lengths', () => {
		const saved = validateProjectDocument(
			{
				version: 1,
				extra: 'dropped',
				scenes: [{ id: ' s_1 ', name: '  Gaon  ', duration: 2.123456 }]
			},
			limits
		);

		expect(saved).toEqual({
			version: 1,
			scenes: [{ id: 's_1', name: 'Gaon', duration: 2.123, tracks: [], objects: [] }]
		});
	});

	it('rejects malformed documents with the path of the problem', () => {
		fails(null, /^document$/);
		fails({ ...doc(), version: 2 }, /document\.version/);
		fails(doc([]), /document\.scenes/);
		fails(doc([{}, {}, {}, {}]), /document\.scenes/);
		fails(doc([{ id: 'a b', name: 'x', duration: 5 }]), /scenes\[0\]\.id/);
		fails(doc([{ id: 'a', name: '   ', duration: 5 }]), /scenes\[0\]\.name/);
		fails(doc([{ id: 'a', name: 'x'.repeat(81), duration: 5 }]), /scenes\[0\]\.name/);
		fails(doc([{ id: 'a', name: 'x', duration: 0.5 }]), /scenes\[0\]\.duration/);
		fails(doc([{ id: 'a', name: 'x', duration: 601 }]), /scenes\[0\]\.duration/);
		fails(doc([{ id: 'a', name: 'x', duration: '5' }]), /scenes\[0\]\.duration/);
		fails(
			doc([
				{ id: 'a', name: 'x', duration: 5 },
				{ id: 'a', name: 'y', duration: 5 }
			]),
			/document\.scenes/
		);
	});

	it('reads limits from settings and falls back for missing or invalid values', () => {
		expect(studioLimits({})).toEqual({
			maxProjectsPerUser: 50,
			maxScenesPerProject: 50,
			maxObjectsPerScene: 100,
			maxCameraShots: 50,
			maxAudioClips: 20,
			maxDocumentBytes: 90 * 1024,
			maxSceneSeconds: 600,
			maxPictureBytes: 5 * 1024 * 1024,
			maxPictureSide: 4096,
			maxUserFolderDepth: 2,
			maxUserFolders: 100,
			maxUserAssets: 500,
			maxUserStorageBytes: 500 * 1024 * 1024
		});
		expect(
			studioLimits({
				maxProjectsPerUser: 3,
				maxScenesPerProject: 0,
				maxDocumentKb: 1.5,
				maxPictureSide: 2000,
				maxUserFolderDepth: 50,
				maxUserStorageMb: 1
			})
		).toEqual({
			maxProjectsPerUser: 3,
			maxScenesPerProject: 50,
			maxObjectsPerScene: 100,
			maxCameraShots: 50,
			maxAudioClips: 20,
			maxDocumentBytes: 90 * 1024,
			maxSceneSeconds: 600,
			maxPictureBytes: 5 * 1024 * 1024,
			maxPictureSide: 2000,
			// Folder depth never goes past the Library's 10 levels.
			maxUserFolderDepth: 10,
			maxUserFolders: 100,
			maxUserAssets: 500,
			maxUserStorageBytes: 1024 * 1024
		});
	});

	const shape = (overrides: Record<string, unknown> = {}) => ({
		id: 'box',
		kind: 'shape',
		name: 'Box',
		x: 960,
		y: 540,
		width: 300,
		height: 200,
		rotation: 15,
		opacity: 0.5,
		flipX: false,
		hidden: false,
		locked: false,
		shape: 'rect',
		fill: '#FF8800',
		...overrides
	});
	const label = (overrides: Record<string, unknown> = {}) => ({
		id: 'title',
		kind: 'text',
		name: 'Title',
		x: 960,
		y: 200,
		width: 800,
		rotation: 0,
		opacity: 1,
		flipX: true,
		hidden: false,
		locked: true,
		text: 'Ek gaon mein\nek kisaan',
		fontSize: 72,
		fontWeight: 'bold',
		align: 'center',
		color: '#222222',
		...overrides
	});
	const withObjects = (objects: unknown[]) => doc([{ id: 's', name: 'S', duration: 5, objects }]);

	it('keeps shape and text objects with their own fields only', () => {
		const saved = validateProjectDocument(
			withObjects([shape({ height: 99, extra: 1 }), label({ height: 50 })]),
			limits
		);
		const [box, title] = saved.scenes[0].objects;

		// Objects saved before timing existed run for the whole scene.
		// Documents without tracks get one track per object; the object's flags move to its track.
		expect(box).toEqual({ ...shape({ height: 99 }), fill: '#ff8800', start: 0, end: 5, trackId: 't_box' });
		expect(title).toEqual({ ...label(), locked: false, start: 0, end: 5, trackId: 't_title' });
		expect(saved.scenes[0].tracks).toEqual([
			{ id: 't_box', name: 'Box', hidden: false, locked: false },
			{ id: 't_title', name: 'Title', hidden: false, locked: true }
		]);
		expect('height' in title).toBe(false);
	});

	it('rejects invalid objects with the path of the problem', () => {
		fails(withObjects([shape({ kind: 'image' })]), /objects\[0\]\.kind/);
		fails(withObjects([shape({ shape: 'star' })]), /objects\[0\]\.shape/);
		fails(withObjects([shape({ fill: 'red' })]), /objects\[0\]\.fill/);
		fails(withObjects([shape({ width: 0 })]), /objects\[0\]\.width/);
		fails(withObjects([shape({ height: undefined })]), /objects\[0\]\.height/);
		fails(withObjects([shape({ opacity: 1.5 })]), /objects\[0\]\.opacity/);
		fails(withObjects([shape({ rotation: 400 })]), /objects\[0\]\.rotation/);
		fails(withObjects([shape({ x: 20000 })]), /objects\[0\]\.x/);
		fails(withObjects([shape({ hidden: 'no' })]), /objects\[0\]\.hidden/);
		fails(withObjects([label({ text: '' })]), /objects\[0\]\.text/);
		fails(withObjects([label({ text: 'x'.repeat(501) })]), /objects\[0\]\.text/);
		fails(withObjects([label({ text: 'bell\u0007' })]), /objects\[0\]\.text/);
		fails(withObjects([label({ fontSize: 4 })]), /objects\[0\]\.fontSize/);
		fails(withObjects([label({ align: 'justify' })]), /objects\[0\]\.align/);
		fails(withObjects([shape(), shape()]), /scenes\[0\]\.objects/);
		fails(withObjects([shape({ id: 'a' }), shape({ id: 'b' }), shape({ id: 'c' })]), /scenes\[0\]\.objects/);
	});

	const ASSET = '0b7e3a52-6d0c-4f3e-9a51-2f1c8d4e7a10';
	const picture = (overrides: Record<string, unknown> = {}) => ({
		...shape(),
		id: 'tree',
		kind: 'picture',
		name: 'Tree',
		assetId: ASSET,
		shape: undefined,
		fill: undefined,
		...overrides
	});

	it('keeps picture objects with their library id and size, and lists the ids used', () => {
		const saved = validateProjectDocument(withObjects([picture({ extra: 1 }), picture({ id: 'tree_2' })]), limits);
		const [tree] = saved.scenes[0].objects;

		expect(tree).toEqual({
			id: 'tree',
			kind: 'picture',
			name: 'Tree',
			x: 960,
			y: 540,
			width: 300,
			height: 200,
			rotation: 15,
			opacity: 0.5,
			flipX: false,
			hidden: false,
			locked: false,
			assetId: ASSET,
			start: 0,
			end: 5,
			trackId: 't_tree'
		});
		expect(pictureAssetIds(saved)).toEqual([ASSET]);
	});

	it('rejects pictures without a valid library id or height', () => {
		fails(withObjects([picture({ assetId: 'tree.png' })]), /objects\[0\]\.assetId/);
		fails(withObjects([picture({ assetId: undefined })]), /objects\[0\]\.assetId/);
		fails(withObjects([picture({ height: 0 })]), /objects\[0\]\.height/);
	});

	it('keeps object timing inside the scene and at least a tenth of a second long', () => {
		const saved = validateProjectDocument(withObjects([shape({ start: 1.23456, end: 4.5 })]), limits);

		expect(saved.scenes[0].objects[0]).toMatchObject({ start: 1.235, end: 4.5 });
		fails(withObjects([shape({ start: -1 })]), /objects\[0\]\.start/);
		fails(withObjects([shape({ end: 5.5 })]), /objects\[0\]\.end/);
		fails(withObjects([shape({ start: 3, end: 3 })]), /objects\[0\]\.end/);
		fails(withObjects([shape({ start: 3, end: 3.05 })]), /objects\[0\]\.end/);
		fails(withObjects([shape({ start: '1' })]), /objects\[0\]\.start/);
		expect(
			validateProjectDocument(withObjects([shape({ start: 4.9, end: 5 })]), limits).scenes[0].objects[0]
		).toMatchObject({ start: 4.9, end: 5 });
	});

	it('keeps tracks, checks each object names one, and refuses overlapping clips on a track', () => {
		const track = (id: string, overrides: Record<string, unknown> = {}) => ({
			id,
			name: id,
			hidden: false,
			locked: false,
			...overrides
		});
		const scene = (tracks: unknown, objects: unknown[]) =>
			doc([{ id: 's', name: 'S', duration: 5, tracks, objects }]);
		const saved = validateProjectDocument(
			scene(
				[track('back', { hidden: true }), track('front')],
				[
					shape({ id: 'a', start: 0, end: 2, trackId: 'back' }),
					shape({ id: 'b', start: 2, end: 5, trackId: 'back' }),
					shape({ id: 'c', trackId: 'front' })
				]
			),
			{ ...limits, maxObjectsPerScene: 5 }
		);

		expect(saved.scenes[0].tracks.map(item => item.id)).toEqual(['back', 'front']);
		expect(saved.scenes[0].objects.map(item => item.trackId)).toEqual(['back', 'back', 'front']);
		fails(scene([track('t')], [shape({ trackId: 'missing' })]), /objects\[0\]\.trackId/);
		fails(scene([track('t')], [shape()]), /objects\[0\]\.trackId/);
		fails(scene([track('t'), track('t')], []), /scenes\[0\]\.tracks/);
		fails(scene([track('t', { locked: 'yes' })], []), /tracks\[0\]\.locked/);
		fails(
			scene(
				[track('t')],
				[
					shape({ id: 'a', start: 0, end: 3, trackId: 't' }),
					shape({ id: 'b', start: 2.5, end: 4, trackId: 't' })
				]
			),
			/objects\[1\]\.start/
		);
	});

	it('limits each scene to the configured length', () => {
		const long = doc([{ id: 'a', name: 'x', duration: 900 }]);

		expect(validateProjectDocument(long, { ...limits, maxSceneSeconds: 1800 }).scenes[0].duration).toBe(900);
		fails(long, /scenes\[0\]\.duration/);
		// Each scene is checked on its own; scenes are not added together.
		expect(
			validateProjectDocument(
				doc([
					{ id: 'a', name: 'x', duration: 600 },
					{ id: 'b', name: 'y', duration: 600 }
				]),
				limits
			).scenes
		).toHaveLength(2);
		expect(studioLimits({ maxSceneMinutes: 30 }).maxSceneSeconds).toBe(1800);
		expect(studioLimits({ maxSceneMinutes: 500 }).maxSceneSeconds).toBe(3600);
	});

	it('keeps clip enter and exit effects only when given and refuses unknown ones', () => {
		const shape = (extra: Record<string, unknown>) =>
			doc([
				{
					id: 'a',
					name: 'x',
					duration: 5,
					tracks: [{ id: 't1', name: 'Box', hidden: false, locked: false }],
					objects: [
						{
							id: 'box',
							kind: 'shape',
							name: 'Box',
							hidden: false,
							locked: false,
							trackId: 't1',
							start: 0,
							end: 5,
							x: 10,
							y: 10,
							width: 100,
							height: 100,
							rotation: 0,
							opacity: 1,
							flipX: false,
							shape: 'rect',
							fill: '#112233',
							...extra
						}
					]
				}
			]);
		const object = (extra: Record<string, unknown>) =>
			validateProjectDocument(shape(extra), limits).scenes[0].objects[0] as unknown as Record<string, unknown>;

		expect(object({})).not.toHaveProperty('enter');
		expect(object({})).not.toHaveProperty('exit');
		expect(object({ enter: { effect: 'bounce-down', duration: 0.5, extra: 1 } }).enter).toEqual({
			effect: 'bounce-down',
			duration: 0.5
		});
		expect(object({ exit: { effect: 'fade', duration: 1 } }).exit).toEqual({ effect: 'fade', duration: 1 });
		fails(shape({ enter: { effect: 'neon', duration: 1 } }), /objects\[0\]\.enter\.effect$/);
		fails(shape({ exit: { effect: 'fade', duration: 0 } }), /objects\[0\]\.exit\.duration$/);
		fails(shape({ exit: { effect: 'fade', duration: 6 } }), /objects\[0\]\.exit\.duration$/);
	});

	it('keeps a scene transition only when given and refuses unknown types or lengths', () => {
		const withTransition = (transition: unknown) => doc([{ id: 'a', name: 'x', duration: 5, transition }]);

		expect(validateProjectDocument(doc(), limits).scenes[0]).not.toHaveProperty('transition');
		expect(
			validateProjectDocument(withTransition({ type: 'fade', duration: 1, extra: true }), limits).scenes[0]
				.transition
		).toEqual({ type: 'fade', duration: 1 });
		fails(withTransition({ type: 'wipe', duration: 1 }), /scenes\[0\]\.transition\.type$/);
		fails(withTransition({ type: 'fade', duration: 0.1 }), /scenes\[0\]\.transition\.duration$/);
		fails(withTransition({ type: 'fade', duration: 4 }), /scenes\[0\]\.transition\.duration$/);
		fails(withTransition('fade'), /scenes\[0\]\.transition$/);
	});

	it('keeps camera clips sorted, with frames A and B, and refuses invalid or overlapping clips', () => {
		const frame = (overrides: Record<string, unknown> = {}) => ({ x: 960, y: 540, zoom: 1, ...overrides });
		const shot = (id: string, start: number, end: number, overrides: Record<string, unknown> = {}) => ({
			id,
			start,
			end,
			path: true,
			from: frame(),
			to: frame({ zoom: 2 }),
			...overrides
		});
		const withCamera = (camera: unknown) => doc([{ id: 's', name: 'S', duration: 5, camera }]);
		const saved = validateProjectDocument(
			withCamera({ shots: [shot('b', 3, 5, { extra: 1 }), shot('a', 0, 2)] }),
			limits
		);

		expect(saved.scenes[0].camera).toEqual({ shots: [shot('a', 0, 2), shot('b', 3, 5)] });
		// The camera's hide and lock switches are kept when on, dropped when off, and must be booleans.
		expect(
			validateProjectDocument(withCamera({ shots: [], hidden: true, locked: false }), limits).scenes[0].camera
		).toEqual({ shots: [], hidden: true });
		expect(validateProjectDocument(withCamera({ shots: [], locked: true }), limits).scenes[0].camera).toEqual({
			shots: [],
			locked: true
		});
		fails(withCamera({ shots: [], hidden: 'yes' }), /camera\.hidden$/);
		// Scenes without a camera track stay without one.
		expect('camera' in validateProjectDocument(doc(), limits).scenes[0]).toBe(false);
		fails(withCamera({ shots: [shot('a', 1, 6)] }), /shots\[0\]\.end/);
		fails(withCamera({ shots: [shot('a', 1, 2, { from: frame({ zoom: 0.5 }) })] }), /shots\[0\]\.from\.zoom/);
		fails(withCamera({ shots: [shot('a', 1, 2, { to: frame({ zoom: 11 }) })] }), /shots\[0\]\.to\.zoom/);
		fails(withCamera({ shots: [shot('a', 1, 2, { path: 'yes' })] }), /shots\[0\]\.path/);
		fails(withCamera({ shots: [shot('a', 0, 2), shot('a', 3, 4)] }), /camera\.shots/);
		fails(withCamera({ shots: [shot('a', 0, 3), shot('b', 2, 4)] }), /camera\.shots/);
		fails(
			withCamera({ shots: [shot('a', 0, 1), shot('b', 1, 2), shot('c', 2, 3), shot('d', 3, 4)] }),
			/camera\.shots/
		);
	});

	describe('audio objects', () => {
		const ASSET = '2b7e0b8e-4c1a-4f55-9d6c-1a2b3c4d5e6f';
		const OTHER = '9c1f0e2d-3b4a-4c5d-8e7f-6a5b4c3d2e1f';
		const audio = (
			id: string,
			trackId: string,
			start: number,
			end: number,
			extra: Record<string, unknown> = {}
		) => ({
			id,
			kind: 'audio',
			name: 'Rain',
			hidden: false,
			locked: false,
			start,
			end,
			trackId,
			assetId: ASSET,
			offset: 0,
			sourceDuration: 10,
			volume: 0.8,
			...extra
		});
		const shape = (id: string, trackId: string) => ({
			id,
			kind: 'shape',
			name: 'Box',
			x: 10,
			y: 10,
			width: 10,
			rotation: 0,
			opacity: 1,
			flipX: false,
			hidden: false,
			locked: false,
			start: 0,
			end: 2,
			trackId,
			shape: 'rect',
			height: 10,
			fill: '#ffffff'
		});
		const track = (id: string) => ({ id, name: id, hidden: false, locked: false });
		const withObjects = (objects: unknown[], tracks = [track('t1'), track('t2')], duration = 8) =>
			doc([{ id: 's', name: 'S', duration, tracks, objects }]);
		const many = { ...limits, maxObjectsPerScene: 10 };

		it('keeps audio objects on their tracks without visual fields and lists the files used', () => {
			const saved = validateProjectDocument(
				withObjects([
					audio('a', 't1', 0, 4, { x: 5, extra: 'dropped' }),
					audio('b', 't2', 1, 7, { assetId: OTHER, offset: 2, volume: 0 })
				]),
				limits
			);

			expect(saved.scenes[0].objects).toEqual([
				audio('a', 't1', 0, 4),
				audio('b', 't2', 1, 7, { assetId: OTHER, offset: 2, volume: 0 })
			]);
			expect(audioAssetIds(saved).sort()).toEqual([ASSET, OTHER].sort());
			expect(pictureAssetIds(saved)).toEqual([]);
		});

		it.each([
			['past the end of the file', [audio('a', 't1', 0, 6, { offset: 5 })], /end$/],
			['past the scene', [audio('a', 't1', 0, 9)], /end$/],
			['loud volume', [audio('a', 't1', 0, 2, { volume: 1.5 })], /volume$/],
			['bad asset id', [audio('a', 't1', 0, 2, { assetId: 'rain.mp3' })], /assetId$/],
			['negative offset', [audio('a', 't1', 0, 2, { offset: -1 })], /offset$/],
			['overlap on a track', [audio('a', 't1', 0, 4), audio('b', 't1', 3, 6)], /start$/],
			['audio and a shape on one track', [audio('a', 't1', 0, 1), shape('b', 't1')], /trackId$/]
		])('refuses %s', (_case, objects, path) => {
			fails(withObjects(objects), path);
		});

		it('limits audio objects per scene', () => {
			const objects = [0, 1, 2, 3].map(index => audio(`a${index}`, `t${index}`, 0, 1));
			let caught: unknown;

			try {
				validateProjectDocument(
					withObjects(
						objects,
						objects.map(item => track(item.trackId))
					),
					many
				);
			} catch (error) {
				caught = error;
			}

			expect((caught as DocumentError).path).toMatch(/objects$/);
		});
	});

	describe('object paths', () => {
		const box = (extra: Record<string, unknown> = {}) => ({
			id: 'b',
			kind: 'shape',
			name: 'Box',
			x: 10,
			y: 10,
			width: 10,
			rotation: 0,
			opacity: 1,
			flipX: false,
			hidden: false,
			locked: false,
			start: 0,
			end: 2,
			trackId: 't',
			shape: 'rect',
			height: 10,
			fill: '#ffffff',
			...extra
		});
		const withBox = (object: unknown) =>
			doc([
				{
					id: 's',
					name: 'S',
					duration: 5,
					tracks: [{ id: 't', name: 't', hidden: false, locked: false }],
					objects: [object]
				}
			]);
		const to = { x: 500, y: -20, scale: 2.5, rotation: -90, opacity: 0.25 };

		it('keeps a path and state B only when given, and keeps B while the path is off', () => {
			expect(validateProjectDocument(withBox(box({ path: true, to })), limits).scenes[0].objects[0]).toEqual(
				box({ path: true, to })
			);
			expect(validateProjectDocument(withBox(box({ path: false, to })), limits).scenes[0].objects[0]).toEqual(
				box({ to })
			);
			expect(validateProjectDocument(withBox(box()), limits).scenes[0].objects[0]).toEqual(box());
		});

		it.each([
			['a path without state B', box({ path: true }), /to$/],
			['a tiny scale', box({ to: { ...to, scale: 0 } }), /to\.scale$/],
			['a huge scale', box({ to: { ...to, scale: 101 } }), /to\.scale$/],
			['bad opacity', box({ to: { ...to, opacity: 2 } }), /to\.opacity$/],
			['a far position', box({ to: { ...to, x: 20000 } }), /to\.x$/],
			['a non-boolean path flag', box({ path: 'yes', to }), /path$/]
		])('refuses %s', (_case, object, path) => {
			fails(withBox(object), path);
		});
	});
});
