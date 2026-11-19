/**
 * The saved 2D Studio project document. The server rebuilds it from known fields only, so an unknown
 * or malformed field is never stored. Times are seconds.
 *
 * Version 1 holds the scene list (name and length) and each scene's canvas objects (shapes, text and
 * pictures from the 2D picture library).
 * Each object has a `start` and `end` time inside its scene and sits on a track (layer); tracks set the drawing order. Positions and sizes are in the project's design pixels (1920×1080, 1080×1920 or 1080×1080); an object's
 * x/y is its centre and later objects are drawn on top. Audio objects (files of the shared Audio area)
 * sit on tracks like the others, but a track holds either audio or visual objects, never both. A scene
 * may also hold a camera track.
 */

export const ASPECT_RATIOS = ['16:9', '9:16', '1:1'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const OBJECT_KINDS = ['shape', 'text', 'picture', 'audio'] as const;
const SHAPES = ['rect', 'ellipse'] as const;
const FONT_WEIGHTS = ['normal', 'bold'] as const;
const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export const MAX_TEXT_LENGTH = 500;
const MAX_COORDINATE = 10000;
/** Shortest time an object can be on screen, in seconds. */
export const MIN_OBJECT_SECONDS = 0.1;
export const MIN_SCENE_SECONDS = 1;
/** Hard upper bound for a scene; the configured limit (`maxSceneMinutes`) is at most this. */
export const MAX_SCENE_SECONDS = 3600;
export const DEFAULT_SCENE_SECONDS = 5;

export interface DocumentLimits {
	maxScenes: number;
	maxObjectsPerScene: number;
	/** Camera clips allowed in one scene (runtime setting `maxCameraShots`). */
	maxCameraShots: number;
	/** Longest allowed scene, in seconds (runtime setting `maxSceneMinutes`). */
	maxSceneSeconds: number;
	/** Audio objects allowed in one scene (runtime setting `maxAudioClips`); they count as objects too. */
	maxAudioClips: number;
}

/** What every object has: a clip on a track. */
interface TimedBase {
	id: string;
	name: string;
	hidden: boolean;
	locked: boolean;
	/** When the object appears and disappears (or plays), in seconds from the start of its scene. */
	start: number;
	end: number;
	/** The track (layer) the object's clip sits on. */
	trackId: string;
}

interface ObjectBase extends TimedBase {
	/** Centre of the object in design pixels. */
	x: number;
	y: number;
	width: number;
	/** Degrees, clockwise. */
	rotation: number;
	opacity: number;
	flipX: boolean;
	/** With `path` on, the object moves from its own state (A) to `to` (B) over its clip. */
	path?: true;
	/** State B: centre, size as a multiple of the object's own size, rotation and opacity. */
	to?: MotionEnd;
	/** How the clip comes in at its start and goes out at its end; each is stored only when set. */
	enter?: ClipTransition;
	exit?: ClipTransition;
}

/**
 * A clip's entrance or exit effect over `duration` seconds: `fade`, `pan-left`/`pan-right` (in from or out
 * to that side of the frame), `drift` (a short slide with a fade), `zoom` (grows in or shrinks out with a
 * fade), `bounce-down` (drops in from above) and `bounce-left` (in from the left), both with a bounce.
 */
export const CLIP_EFFECTS = ['fade', 'pan-left', 'pan-right', 'drift', 'zoom', 'bounce-down', 'bounce-left'] as const;
export const MIN_CLIP_TRANSITION_SECONDS = 0.1;
export const MAX_CLIP_TRANSITION_SECONDS = 5;

export interface ClipTransition {
	effect: (typeof CLIP_EFFECTS)[number];
	duration: number;
}

function clipTransition(value: unknown, path: string): ClipTransition {
	const item = record(value, path);

	return {
		effect: oneOf(item.effect, CLIP_EFFECTS, `${path}.effect`),
		duration: number(item.duration, `${path}.duration`, MIN_CLIP_TRANSITION_SECONDS, MAX_CLIP_TRANSITION_SECONDS)
	};
}

export interface MotionEnd {
	x: number;
	y: number;
	scale: number;
	rotation: number;
	opacity: number;
}

/** Size multiples state B may have. */
export const MIN_MOTION_SCALE = 0.01;
export const MAX_MOTION_SCALE = 100;

function motionEnd(value: unknown, path: string): MotionEnd {
	const item = record(value, path);

	return {
		x: number(item.x, `${path}.x`, -MAX_COORDINATE, MAX_COORDINATE),
		y: number(item.y, `${path}.y`, -MAX_COORDINATE, MAX_COORDINATE),
		scale: number(item.scale, `${path}.scale`, MIN_MOTION_SCALE, MAX_MOTION_SCALE),
		rotation: number(item.rotation, `${path}.rotation`, -360, 360),
		opacity: number(item.opacity, `${path}.opacity`, 0, 1)
	};
}

export interface ShapeObject extends ObjectBase {
	kind: 'shape';
	shape: (typeof SHAPES)[number];
	height: number;
	fill: string;
}

/** Text wraps at `width`; its height follows from the text and font size. */
export interface TextObject extends ObjectBase {
	kind: 'text';
	text: string;
	fontSize: number;
	fontWeight: (typeof FONT_WEIGHTS)[number];
	align: (typeof TEXT_ALIGNS)[number];
	color: string;
}

/** A picture from the 2D picture library, stretched to `width` × `height`. */
export interface PictureObject extends ObjectBase {
	kind: 'picture';
	assetId: string;
	height: number;
}

/** Longest audio file a clip can come from, in seconds (6 hours, as the upload accepts). */
export const MAX_AUDIO_SECONDS = 21600;

/**
 * Audio from the shared Audio area: plays file `assetId` from `offset` seconds into it while its clip
 * runs, at `volume` (0–1). `sourceDuration` is the file's length, so a clip never runs past the end of
 * its file. A hidden track mutes its audio.
 */
export interface AudioObject extends TimedBase {
	kind: 'audio';
	assetId: string;
	offset: number;
	sourceDuration: number;
	volume: number;
}

export type SceneObject = ShapeObject | TextObject | PictureObject | AudioObject;

/**
 * A timeline track: a layer holding one or more clips (objects) whose times do not overlap. Tracks are
 * listed back to front, so a later track's objects are drawn on top. Hiding or locking a track applies to
 * all of its objects.
 */
export interface Track {
	id: string;
	name: string;
	hidden: boolean;
	locked: boolean;
}

/** What a camera frame shows: it looks at `x`/`y` (design pixels) with `zoom` (1 = the whole frame). */
export interface CameraFrame {
	x: number;
	y: number;
	zoom: number;
}

/**
 * A camera clip on the scene's camera track, from `start` to `end` seconds. The camera shows frame A
 * (`from`); with `path` on it moves to frame B (`to`) over the clip, easing in and out. Clips on the
 * camera track do not overlap; outside them the whole frame is shown.
 */
export interface CameraShot {
	id: string;
	start: number;
	end: number;
	path: boolean;
	from: CameraFrame;
	to: CameraFrame;
}

export interface Scene {
	id: string;
	name: string;
	duration: number;
	tracks: Track[];
	objects: SceneObject[];
	/** Present only when the scene has a camera track; shots are sorted by start time. */
	/**
	 * Present only when the scene has a camera track. `hidden` turns the camera off (the whole frame shows,
	 * the clips are kept); `locked` stops its clips being changed in the editor. Each is stored only when on.
	 */
	camera?: { shots: CameraShot[]; hidden?: true; locked?: true };
	/**
	 * How the scene begins, stored only when set: `fade` goes through black from the scene before it (the
	 * scene before fades out over the first half of `duration`, this one fades in over the second half;
	 * the first scene of a video fades in from black). Scene times and lengths do not change.
	 */
	transition?: SceneTransition;
}

export const SCENE_TRANSITIONS = ['fade'] as const;
export const MIN_TRANSITION_SECONDS = 0.2;
export const MAX_TRANSITION_SECONDS = 3;

export interface SceneTransition {
	type: (typeof SCENE_TRANSITIONS)[number];
	duration: number;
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

	return Math.round(value * 1000) / 1000;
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

function color(value: unknown, path: string): string {
	if (typeof value !== 'string' || !COLOR.test(value)) throw new DocumentError(path, 'must be a #rrggbb colour');

	return value.toLowerCase();
}

/** Text content: line breaks are kept, other control characters are refused. */
function content(value: unknown, path: string): string {
	if (typeof value !== 'string') throw new DocumentError(path, 'must be text');
	if (value.length < 1 || value.length > MAX_TEXT_LENGTH)
		throw new DocumentError(path, `must have 1 to ${MAX_TEXT_LENGTH} characters`);
	if ([...value].some(character => character < ' ' && character !== '\n'))
		throw new DocumentError(path, 'contains a control character');

	return value;
}

/**
 * When the object is on screen. Objects saved before timing existed run for the whole scene. The
 * rounded times must leave at least `MIN_OBJECT_SECONDS` inside the scene.
 */
function timing(item: Json, path: string, duration: number) {
	const start = item.start === undefined ? 0 : number(item.start, `${path}.start`, 0, duration);
	const end = item.end === undefined ? duration : number(item.end, `${path}.end`, 0, duration);

	if (end - start < MIN_OBJECT_SECONDS - 0.0005)
		throw new DocumentError(`${path}.end`, `must be at least ${MIN_OBJECT_SECONDS} seconds after start`);

	return { start, end };
}

function sceneObject(value: unknown, path: string, duration: number): SceneObject {
	const item = record(value, path);
	const kind = oneOf(item.kind, OBJECT_KINDS, `${path}.kind`);
	const timed: TimedBase = {
		id: text(item.id, `${path}.id`, ID),
		name: text(item.name, `${path}.name`),
		hidden: bool(item.hidden, `${path}.hidden`),
		locked: bool(item.locked, `${path}.locked`),
		...timing(item, path, duration),
		// Checked against the scene's tracks by `scene()`; filled in there for documents without tracks.
		trackId: item.trackId === undefined ? '' : text(item.trackId, `${path}.trackId`, ID)
	};

	if (kind === 'audio') {
		const audio: AudioObject = {
			...timed,
			kind,
			assetId: text(item.assetId, `${path}.assetId`, UUID),
			offset: number(item.offset, `${path}.offset`, 0, MAX_AUDIO_SECONDS),
			sourceDuration: number(
				item.sourceDuration,
				`${path}.sourceDuration`,
				MIN_OBJECT_SECONDS,
				MAX_AUDIO_SECONDS
			),
			volume: number(item.volume, `${path}.volume`, 0, 1)
		};

		if (audio.offset + audio.end - audio.start > audio.sourceDuration + 0.0005)
			throw new DocumentError(`${path}.end`, 'must not run past the end of the audio file');

		return audio;
	}

	const base: ObjectBase = {
		...timed,
		x: number(item.x, `${path}.x`, -MAX_COORDINATE, MAX_COORDINATE),
		y: number(item.y, `${path}.y`, -MAX_COORDINATE, MAX_COORDINATE),
		width: number(item.width, `${path}.width`, 1, MAX_COORDINATE),
		rotation: number(item.rotation, `${path}.rotation`, -360, 360),
		opacity: number(item.opacity, `${path}.opacity`, 0, 1),
		flipX: bool(item.flipX, `${path}.flipX`)
	};
	const moving = item.path === undefined ? false : bool(item.path, `${path}.path`);

	if (moving && item.to === undefined) throw new DocumentError(`${path}.to`, 'is required when the path is on');

	// Both are stored only when present, so still objects stay as they were.
	if (item.to !== undefined) base.to = motionEnd(item.to, `${path}.to`);
	if (moving) base.path = true;
	if (item.enter !== undefined) base.enter = clipTransition(item.enter, `${path}.enter`);
	if (item.exit !== undefined) base.exit = clipTransition(item.exit, `${path}.exit`);

	if (kind === 'picture')
		return {
			...base,
			kind,
			assetId: text(item.assetId, `${path}.assetId`, UUID),
			height: number(item.height, `${path}.height`, 1, MAX_COORDINATE)
		};

	if (kind === 'shape')
		return {
			...base,
			kind,
			shape: oneOf(item.shape, SHAPES, `${path}.shape`),
			height: number(item.height, `${path}.height`, 1, MAX_COORDINATE),
			fill: color(item.fill, `${path}.fill`)
		};

	return {
		...base,
		kind,
		text: content(item.text, `${path}.text`),
		fontSize: number(item.fontSize, `${path}.fontSize`, 8, 400),
		fontWeight: oneOf(item.fontWeight, FONT_WEIGHTS, `${path}.fontWeight`),
		align: oneOf(item.align, TEXT_ALIGNS, `${path}.align`),
		color: color(item.color, `${path}.color`)
	};
}

function scene(value: unknown, path: string, limits: DocumentLimits): Scene {
	const item = record(value, path);
	const duration = number(
		item.duration,
		`${path}.duration`,
		MIN_SCENE_SECONDS,
		Math.min(MAX_SCENE_SECONDS, limits.maxSceneSeconds)
	);
	// Documents saved before canvas objects existed have no object list yet.
	const objects = list(item.objects ?? [], `${path}.objects`, limits.maxObjectsPerScene).map((entry, index) =>
		sceneObject(entry, `${path}.objects[${index}]`, duration)
	);

	if (new Set(objects.map(object => object.id)).size !== objects.length)
		throw new DocumentError(`${path}.objects`, 'ids must be unique');

	if (objects.filter(object => object.kind === 'audio').length > limits.maxAudioClips)
		throw new DocumentError(`${path}.objects`, `must have at most ${limits.maxAudioClips} audio objects`);

	return {
		id: text(item.id, `${path}.id`, ID),
		name: text(item.name, `${path}.name`),
		duration,
		...sceneTracks(item.tracks, objects, path, limits),
		...(item.camera === undefined ? {} : { camera: sceneCamera(item.camera, `${path}.camera`, duration, limits) }),
		...(item.transition === undefined ? {} : { transition: sceneTransition(item.transition, `${path}.transition`) })
	};
}

function sceneTransition(value: unknown, path: string): SceneTransition {
	const item = record(value, path);

	return {
		type: oneOf(item.type, SCENE_TRANSITIONS, `${path}.type`),
		duration: number(item.duration, `${path}.duration`, MIN_TRANSITION_SECONDS, MAX_TRANSITION_SECONDS)
	};
}

export const MIN_CAMERA_ZOOM = 1;
export const MAX_CAMERA_ZOOM = 10;

function cameraFrame(value: unknown, path: string): CameraFrame {
	const item = record(value, path);

	return {
		x: number(item.x, `${path}.x`, -MAX_COORDINATE, MAX_COORDINATE),
		y: number(item.y, `${path}.y`, -MAX_COORDINATE, MAX_COORDINATE),
		zoom: number(item.zoom, `${path}.zoom`, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM)
	};
}

/** The scene's camera track: clips inside the scene that do not overlap, stored sorted by start time. */
function sceneCamera(value: unknown, path: string, duration: number, limits: DocumentLimits) {
	const camera = record(value, path);
	const shots = list(camera.shots ?? [], `${path}.shots`, limits.maxCameraShots)
		.map((entry, index) => {
			const item = record(entry, `${path}.shots[${index}]`);
			const at = `${path}.shots[${index}]`;

			return {
				id: text(item.id, `${at}.id`, ID),
				...timing(item, at, duration),
				path: bool(item.path, `${at}.path`),
				from: cameraFrame(item.from, `${at}.from`),
				to: cameraFrame(item.to, `${at}.to`)
			};
		})
		.sort((a, b) => a.start - b.start);

	if (new Set(shots.map(item => item.id)).size !== shots.length)
		throw new DocumentError(`${path}.shots`, 'ids must be unique');

	for (let index = 1; index < shots.length; index += 1) {
		if (shots[index].start < shots[index - 1].end - 0.0005)
			throw new DocumentError(`${path}.shots`, 'camera clips must not overlap');
	}

	// The switches are stored only when on, so scenes without them stay as they were.
	const hidden = camera.hidden === undefined ? false : bool(camera.hidden, `${path}.hidden`);
	const locked = camera.locked === undefined ? false : bool(camera.locked, `${path}.locked`);

	return {
		shots,
		...(hidden ? { hidden: true as const } : {}),
		...(locked ? { locked: true as const } : {})
	};
}

/**
 * The scene's tracks. Documents saved before tracks existed get one track per object, in drawing order,
 * carrying the object's hidden and locked flags. Otherwise every object must name an existing track and
 * clips on the same track must not overlap in time (touching is allowed).
 */
function sceneTracks(value: unknown, objects: SceneObject[], path: string, limits: DocumentLimits) {
	if (value === undefined) {
		const tracks = objects.map(object => ({
			id: `t_${object.id}`.slice(0, 40),
			name: object.name,
			hidden: object.hidden,
			locked: object.locked
		}));

		return {
			tracks,
			objects: objects.map((object, index) => ({
				...object,
				hidden: false,
				locked: false,
				trackId: tracks[index].id
			}))
		};
	}

	const tracks = list(value, `${path}.tracks`, limits.maxObjectsPerScene).map((entry, index) => {
		const item = record(entry, `${path}.tracks[${index}]`);

		return {
			id: text(item.id, `${path}.tracks[${index}].id`, ID),
			name: text(item.name, `${path}.tracks[${index}].name`),
			hidden: bool(item.hidden, `${path}.tracks[${index}].hidden`),
			locked: bool(item.locked, `${path}.tracks[${index}].locked`)
		};
	});
	const ids = new Set(tracks.map(track => track.id));

	if (ids.size !== tracks.length) throw new DocumentError(`${path}.tracks`, 'ids must be unique');

	objects.forEach((object, index) => {
		if (!ids.has(object.trackId))
			throw new DocumentError(`${path}.objects[${index}].trackId`, 'must name one of the scene tracks');
	});

	for (const track of tracks) {
		const clips = objects
			.map((object, index) => ({ object, index }))
			.filter(entry => entry.object.trackId === track.id)
			.sort((a, b) => a.object.start - b.object.start);
		const audio = clips.filter(entry => entry.object.kind === 'audio');

		// A track holds audio or visual objects, never both.
		if (audio.length > 0 && audio.length < clips.length)
			throw new DocumentError(
				`${path}.objects[${clips.find(entry => entry.object.kind !== 'audio')!.index}].trackId`,
				'an audio track cannot hold visual objects'
			);

		for (let next = 1; next < clips.length; next += 1) {
			if (clips[next].object.start < clips[next - 1].object.end - 0.0005)
				throw new DocumentError(
					`${path}.objects[${clips[next].index}].start`,
					'overlaps another clip on the same track'
				);
		}
	}

	return { tracks, objects };
}

export function validateProjectDocument(value: unknown, limits: DocumentLimits): ProjectDocument {
	const root = record(value, 'document');

	if (root.version !== 1) throw new DocumentError('document.version', 'must be 1');

	const scenes = list(root.scenes, 'document.scenes', limits.maxScenes).map((entry, index) =>
		scene(entry, `document.scenes[${index}]`, limits)
	);

	if (scenes.length === 0) throw new DocumentError('document.scenes', 'must have at least one scene');

	if (new Set(scenes.map(item => item.id)).size !== scenes.length)
		throw new DocumentError('document.scenes', 'ids must be unique');

	return { version: 1, scenes };
}

export function emptyDocument(): ProjectDocument {
	return {
		version: 1,
		scenes: [{ id: 'scene_1', name: 'Scene 1', duration: DEFAULT_SCENE_SECONDS, tracks: [], objects: [] }]
	};
}

export interface StudioLimits {
	maxProjectsPerUser: number;
	maxScenesPerProject: number;
	maxObjectsPerScene: number;
	maxCameraShots: number;
	maxAudioClips: number;
	maxDocumentBytes: number;
	maxSceneSeconds: number;
	maxPictureBytes: number;
	maxPictureSide: number;
	maxUserFolderDepth: number;
	maxUserFolders: number;
	maxUserAssets: number;
	maxUserStorageBytes: number;
}

/** Reads the `studio-2d` runtime section, falling back per field to the defaults. */
export function studioLimits(values: Record<string, unknown>): StudioLimits {
	const pick = (key: string, fallback: number) => {
		const value = values[key];

		return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
	};

	return {
		maxProjectsPerUser: pick('maxProjectsPerUser', 50),
		maxScenesPerProject: pick('maxScenesPerProject', 50),
		maxObjectsPerScene: pick('maxObjectsPerScene', 100),
		maxCameraShots: pick('maxCameraShots', 50),
		maxAudioClips: pick('maxAudioClips', 20),
		maxDocumentBytes: pick('maxDocumentKb', 90) * 1024,
		maxSceneSeconds: Math.min(MAX_SCENE_SECONDS, pick('maxSceneMinutes', 10) * 60),
		maxPictureBytes: pick('maxPictureFileMb', 5) * 1024 * 1024,
		maxPictureSide: pick('maxPictureSide', 4096),
		maxUserFolderDepth: Math.min(10, pick('maxUserFolderDepth', 2)),
		maxUserFolders: pick('maxUserFolders', 100),
		maxUserAssets: pick('maxUserAssets', 500),
		maxUserStorageBytes: pick('maxUserStorageMb', 500) * 1024 * 1024
	};
}

/** Every picture library id the document uses, once each. */
export function pictureAssetIds(document: ProjectDocument): string[] {
	const ids = new Set<string>();

	for (const scene of document.scenes) {
		for (const object of scene.objects) {
			if (object.kind === 'picture') ids.add(object.assetId);
		}
	}

	return [...ids];
}

/** Every audio file id the document's audio objects use, once each. */
export function audioAssetIds(document: ProjectDocument): string[] {
	const ids = new Set<string>();

	for (const scene of document.scenes) {
		for (const object of scene.objects) {
			if (object.kind === 'audio') ids.add(object.assetId);
		}
	}

	return [...ids];
}
