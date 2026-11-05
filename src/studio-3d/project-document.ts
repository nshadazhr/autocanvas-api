/**
 * The saved 3D studio project document. The server rebuilds it from known fields only, so an unknown
 * or malformed field can never be stored. Times are seconds, positions metres, rotations radians.
 */

export const ASPECT_RATIOS = ['16:9', '9:16', '1:1'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

const KINDS = ['CHARACTER', 'PROP', 'ENVIRONMENT'] as const;
const EXPRESSIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised'] as const;
const SOCKETS = ['hand_l', 'hand_r', 'head', 'torso', 'back'] as const;
const SHOT_PRESETS = ['wide', 'medium', 'closeup'] as const;

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BLOCKS = 200;
const MAX_SECONDS = 3600;
const MIN_BLOCK_SECONDS = 0.5;

export interface DocumentLimits {
	maxScenes: number;
	maxObjectsPerScene: number;
}

type Vec3 = [number, number, number];

export interface TimedBlock {
	id: string;
	start: number;
	duration: number;
}

export interface AnimationBlock extends TimedBlock {
	animationAssetId: string;
	name: string;
}

/** A placed audio file; `speakerId` names the character whose mouth follows it. */
export interface AudioBlock extends TimedBlock {
	audioId: string;
	name: string;
	speakerId: string | null;
}

export interface ShotBlock extends TimedBlock {
	preset: (typeof SHOT_PRESETS)[number];
	targetId: string | null;
}

export interface SceneObject {
	id: string;
	assetId: string;
	kind: (typeof KINDS)[number];
	name: string;
	position: Vec3;
	rotation: Vec3;
	scale: Vec3;
	blocks: AnimationBlock[];
	expression: (typeof EXPRESSIONS)[number];
	blink: boolean;
	hidden: boolean;
	locked: boolean;
	attachments: Partial<Record<(typeof SOCKETS)[number], { assetId: string; name: string }>>;
}

export interface Scene {
	id: string;
	name: string;
	objects: SceneObject[];
	shots: ShotBlock[];
	audio: AudioBlock[];
}

export interface ProjectDocument {
	version: 1;
	scenes: Scene[];
}

export class DocumentError extends Error {
	constructor(
		readonly path: string,
		message: string
	) {
		super(`${path}: ${message}`);
	}
}

type Json = Record<string, unknown>;

function record(value: unknown, path: string): Json {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DocumentError(path, 'must be an object');

	return value as Json;
}

function list(value: unknown, path: string, max: number): unknown[] {
	if (!Array.isArray(value)) throw new DocumentError(path, 'must be a list');
	if (value.length > max) throw new DocumentError(path, `must have at most ${max} entries`);

	return value;
}

function text(value: unknown, path: string, pattern?: RegExp): string {
	if (typeof value !== 'string') throw new DocumentError(path, 'must be text');

	const trimmed = value.trim();

	if (pattern ? !pattern.test(trimmed) : trimmed.length < 1 || trimmed.length > 80)
		throw new DocumentError(path, 'has an invalid value');

	return trimmed;
}

function number(value: unknown, path: string, min: number, max: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
		throw new DocumentError(path, `must be a number from ${min} to ${max}`);

	return Math.round(value * 10000) / 10000;
}

function vec3(value: unknown, path: string, min: number, max: number): Vec3 {
	const items = list(value, path, 3);

	if (items.length !== 3) throw new DocumentError(path, 'must have three numbers');

	return [number(items[0], path, min, max), number(items[1], path, min, max), number(items[2], path, min, max)];
}

function oneOf<T extends string>(value: unknown, options: readonly T[], path: string): T {
	if (typeof value !== 'string' || !(options as readonly string[]).includes(value))
		throw new DocumentError(path, 'has an unknown value');

	return value as T;
}

function bool(value: unknown, path: string): boolean {
	if (typeof value !== 'boolean') throw new DocumentError(path, 'must be true or false');

	return value;
}

function timed(item: Json, path: string): TimedBlock {
	return {
		id: text(item.id, `${path}.id`, ID),
		start: number(item.start, `${path}.start`, 0, MAX_SECONDS),
		duration: number(item.duration, `${path}.duration`, MIN_BLOCK_SECONDS, MAX_SECONDS)
	};
}

/** Blocks on one track may not overlap, so one block at most is active at any time. */
function assertNoOverlap(blocks: TimedBlock[], path: string) {
	const sorted = [...blocks].sort((a, b) => a.start - b.start);

	for (let index = 1; index < sorted.length; index += 1) {
		if (sorted[index].start < sorted[index - 1].start + sorted[index - 1].duration - 1e-6)
			throw new DocumentError(path, 'blocks overlap');
	}
}

function assertUnique(ids: string[], path: string) {
	if (new Set(ids).size !== ids.length) throw new DocumentError(path, 'ids must be unique');
}

function sceneObject(value: unknown, path: string): SceneObject {
	const item = record(value, path);
	const kind = oneOf(item.kind, KINDS, `${path}.kind`);
	const blocks = list(item.blocks ?? [], `${path}.blocks`, MAX_BLOCKS).map((entry, index) => {
		const block = record(entry, `${path}.blocks[${index}]`);

		return {
			...timed(block, `${path}.blocks[${index}]`),
			animationAssetId: text(block.animationAssetId, `${path}.blocks[${index}].animationAssetId`, UUID),
			name: text(block.name, `${path}.blocks[${index}].name`)
		};
	});
	const rawAttachments = record(item.attachments ?? {}, `${path}.attachments`);
	const attachments: SceneObject['attachments'] = {};

	for (const [socket, entry] of Object.entries(rawAttachments)) {
		const key = oneOf(socket, SOCKETS, `${path}.attachments`);
		const attachment = record(entry, `${path}.attachments.${key}`);

		attachments[key] = {
			assetId: text(attachment.assetId, `${path}.attachments.${key}.assetId`, UUID),
			name: text(attachment.name, `${path}.attachments.${key}.name`)
		};
	}

	if (kind !== 'CHARACTER' && (blocks.length > 0 || Object.keys(attachments).length > 0))
		throw new DocumentError(path, 'only characters can have animations or attached props');

	assertUnique(
		blocks.map(block => block.id),
		`${path}.blocks`
	);
	assertNoOverlap(blocks, `${path}.blocks`);

	return {
		id: text(item.id, `${path}.id`, ID),
		assetId: text(item.assetId, `${path}.assetId`, UUID),
		kind,
		name: text(item.name, `${path}.name`),
		position: vec3(item.position, `${path}.position`, -1000, 1000),
		rotation: vec3(item.rotation, `${path}.rotation`, -100, 100),
		scale: vec3(item.scale, `${path}.scale`, 0.01, 100),
		blocks,
		expression: oneOf(item.expression ?? 'neutral', EXPRESSIONS, `${path}.expression`),
		blink: bool(item.blink ?? true, `${path}.blink`),
		hidden: bool(item.hidden ?? false, `${path}.hidden`),
		locked: bool(item.locked ?? false, `${path}.locked`),
		attachments
	};
}

function scene(value: unknown, path: string, limits: DocumentLimits): Scene {
	const item = record(value, path);
	const objects = list(item.objects ?? [], `${path}.objects`, limits.maxObjectsPerScene).map((entry, index) =>
		sceneObject(entry, `${path}.objects[${index}]`)
	);
	const characters = new Set(objects.filter(object => object.kind === 'CHARACTER').map(object => object.id));
	const shots = list(item.shots ?? [], `${path}.shots`, MAX_BLOCKS).map((entry, index) => {
		const shot = record(entry, `${path}.shots[${index}]`);
		const targetId =
			shot.targetId === null || shot.targetId === undefined
				? null
				: text(shot.targetId, `${path}.shots[${index}].targetId`, ID);

		if (targetId && !characters.has(targetId))
			throw new DocumentError(`${path}.shots[${index}].targetId`, 'must name a character in this scene');

		return {
			...timed(shot, `${path}.shots[${index}]`),
			preset: oneOf(shot.preset, SHOT_PRESETS, `${path}.shots[${index}].preset`),
			targetId
		};
	});

	const audio = list(item.audio ?? [], `${path}.audio`, MAX_BLOCKS).map((entry, index) => {
		const clip = record(entry, `${path}.audio[${index}]`);
		const speakerId =
			clip.speakerId === null || clip.speakerId === undefined
				? null
				: text(clip.speakerId, `${path}.audio[${index}].speakerId`, ID);

		if (speakerId && !characters.has(speakerId))
			throw new DocumentError(`${path}.audio[${index}].speakerId`, 'must name a character in this scene');

		return {
			...timed(clip, `${path}.audio[${index}]`),
			audioId: text(clip.audioId, `${path}.audio[${index}].audioId`, UUID),
			name: text(clip.name, `${path}.audio[${index}].name`),
			speakerId
		};
	});

	assertUnique(
		objects.map(object => object.id),
		`${path}.objects`
	);
	assertUnique(
		audio.map(clip => clip.id),
		`${path}.audio`
	);
	assertNoOverlap(audio, `${path}.audio`);
	assertUnique(
		shots.map(shot => shot.id),
		`${path}.shots`
	);
	assertNoOverlap(shots, `${path}.shots`);

	return { id: text(item.id, `${path}.id`, ID), name: text(item.name, `${path}.name`), objects, shots, audio };
}

export function validateProjectDocument(value: unknown, limits: DocumentLimits): ProjectDocument {
	const root = record(value, 'document');

	if (root.version !== 1) throw new DocumentError('document.version', 'must be 1');

	const scenes = list(root.scenes, 'document.scenes', limits.maxScenes).map((entry, index) =>
		scene(entry, `document.scenes[${index}]`, limits)
	);

	if (scenes.length === 0) throw new DocumentError('document.scenes', 'must have at least one scene');

	assertUnique(
		scenes.map(item => item.id),
		'document.scenes'
	);

	return { version: 1, scenes };
}

export function emptyDocument(): ProjectDocument {
	return { version: 1, scenes: [{ id: 'scene_1', name: 'Scene 1', objects: [], shots: [], audio: [] }] };
}
