import type { GlbInfo } from './glb-parser.js';

/**
 * Draft 3D asset specification, enforced on upload. The wording and values follow the private
 * 3D asset specification; adjustable limits come from the `assets-3d` runtime settings section.
 * The web Asset Test page keeps its own copy of the same names for local, offline checking.
 */

export type AssetKind = 'CHARACTER' | 'ANIMATION' | 'PROP' | 'ENVIRONMENT';

export type CheckStatus = 'pass' | 'fail' | 'warn';

export type CheckId =
	| 'fileSize'
	| 'triangles'
	| 'materials'
	| 'textureSize'
	| 'height'
	| 'groundLevel'
	| 'bones'
	| 'sockets'
	| 'morphTargets'
	| 'clips'
	| 'clipNames'
	| 'noMesh';

export interface AssetCheck {
	id: CheckId;
	status: CheckStatus;
	/** Machine-readable values; clients turn these into display text. */
	values: Record<string, number | string>;
}

export interface AssetLimits {
	maxFileBytes: Record<AssetKind, number>;
	maxTriangles: Record<'CHARACTER' | 'PROP' | 'ENVIRONMENT', number>;
	maxTextureSize: number;
}

const MB = 1024 * 1024;

const MAX_MATERIALS: Record<'CHARACTER' | 'PROP' | 'ENVIRONMENT', number> = {
	CHARACTER: 2,
	PROP: 1,
	ENVIRONMENT: 8
};

const CHARACTER_HEIGHT = { min: 0.9, max: 1.85 } as const;
const GROUND_TOLERANCE = 0.05;
const CLIP_NAME = /^[a-z][a-z0-9_]{0,39}$/;

const SKELETON_PREFIX = 'mixamorig';
// The standard Mixamo skeleton has 65 bones and no eye bones, so eyes are not required.
const CENTRAL_BONES = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'HeadTop_End'];
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];

function sideBones(side: 'Left' | 'Right') {
	const bones = [`${side}Shoulder`, `${side}Arm`, `${side}ForeArm`, `${side}Hand`];

	for (const finger of FINGERS) {
		for (let joint = 1; joint <= 4; joint += 1) {
			bones.push(`${side}Hand${finger}${joint}`);
		}
	}

	bones.push(`${side}UpLeg`, `${side}Leg`, `${side}Foot`, `${side}ToeBase`, `${side}Toe_End`);

	return bones;
}

export const REQUIRED_BONES: readonly string[] = [...CENTRAL_BONES, ...sideBones('Left'), ...sideBones('Right')].map(
	name => `${SKELETON_PREFIX}${name}`
);

export const REQUIRED_SOCKETS: readonly string[] = [
	'socket_hand_l',
	'socket_hand_r',
	'socket_head',
	'socket_torso',
	'socket_back'
];

export const REQUIRED_MORPH_TARGETS: readonly string[] = [
	'eyeBlinkLeft',
	'eyeBlinkRight',
	'eyeWideLeft',
	'eyeWideRight',
	'jawOpen',
	'mouthClose',
	'mouthFunnel',
	'mouthPucker',
	'mouthSmileLeft',
	'mouthSmileRight',
	'mouthFrownLeft',
	'mouthFrownRight',
	'browDownLeft',
	'browDownRight',
	'browInnerUp',
	'browOuterUpLeft',
	'browOuterUpRight'
];

/** Fallbacks used when a runtime setting is missing or not a usable number. */
export const DEFAULT_LIMITS: AssetLimits = {
	maxFileBytes: { CHARACTER: 5 * MB, ANIMATION: 1 * MB, PROP: 1 * MB, ENVIRONMENT: 15 * MB },
	maxTriangles: { CHARACTER: 30_000, PROP: 5_000, ENVIRONMENT: 150_000 },
	maxTextureSize: 2048
};

function missingNames(required: readonly string[], present: readonly string[]) {
	const available = new Set(present);

	return required.filter(name => !available.has(name));
}

function presence(id: CheckId, required: readonly string[], present: readonly string[]): AssetCheck {
	const missing = missingNames(required, present);

	return {
		id,
		status: missing.length === 0 ? 'pass' : 'fail',
		values: {
			found: required.length - missing.length,
			required: required.length,
			missing: missing.slice(0, 10).join(', ')
		}
	};
}

function limit(id: CheckId, value: number, max: number): AssetCheck {
	return { id, status: value <= max ? 'pass' : 'fail', values: { value, max } };
}

/** Runs every check that applies to the asset type. Any `fail` blocks the upload; `warn` does not. */
export function evaluateAsset(
	kind: AssetKind,
	info: GlbInfo,
	fileSizeBytes: number,
	limits: AssetLimits
): AssetCheck[] {
	const checks: AssetCheck[] = [limit('fileSize', fileSizeBytes, limits.maxFileBytes[kind])];

	if (kind === 'ANIMATION') {
		checks.push({ id: 'noMesh', status: info.hasMesh ? 'fail' : 'pass', values: {} });
		// Without a mesh there is no skin, so the skeleton exists only as plain nodes.
		checks.push(presence('bones', REQUIRED_BONES, [...info.boneNames, ...info.nodeNames]));
		checks.push({
			id: 'clips',
			status: info.clipNames.length > 0 ? 'pass' : 'fail',
			values: { count: info.clipNames.length }
		});

		const invalid = info.clipNames.filter(name => !CLIP_NAME.test(name));
		const duplicated = info.clipNames.filter((name, index) => info.clipNames.indexOf(name) !== index);

		checks.push({
			id: 'clipNames',
			status: invalid.length === 0 && duplicated.length === 0 ? 'pass' : 'fail',
			values: { invalid: invalid.slice(0, 5).join(', '), duplicated: duplicated.slice(0, 5).join(', ') }
		});

		return checks;
	}

	checks.push(limit('triangles', info.triangleCount, limits.maxTriangles[kind]));
	checks.push(limit('materials', info.materialCount, MAX_MATERIALS[kind]));
	checks.push({
		id: 'textureSize',
		// An image whose size cannot be measured is rejected so the limit cannot be bypassed.
		status: info.maxTextureSize === null ? 'fail' : info.maxTextureSize <= limits.maxTextureSize ? 'pass' : 'fail',
		values: { value: info.maxTextureSize ?? -1, max: limits.maxTextureSize }
	});

	if (kind === 'CHARACTER') {
		const heightOk = info.height >= CHARACTER_HEIGHT.min && info.height <= CHARACTER_HEIGHT.max;

		checks.push({
			id: 'height',
			status: heightOk ? 'pass' : 'warn',
			values: { value: Number(info.height.toFixed(2)), min: CHARACTER_HEIGHT.min, max: CHARACTER_HEIGHT.max }
		});
		checks.push({
			id: 'groundLevel',
			status: Math.abs(info.minY) <= GROUND_TOLERANCE ? 'pass' : 'warn',
			values: { value: Number(info.minY.toFixed(2)) }
		});
		checks.push(presence('bones', REQUIRED_BONES, info.boneNames));
		checks.push(presence('sockets', REQUIRED_SOCKETS, info.nodeNames));
		checks.push(presence('morphTargets', REQUIRED_MORPH_TARGETS, info.morphTargetNames));
	}

	return checks;
}

/** Reads the runtime `assets-3d` section into limits, falling back per field to the defaults. */
export function limitsFromSettings(values: Record<string, unknown>): AssetLimits {
	const pick = (key: string, fallback: number) => {
		const value = values[key];

		return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
	};

	return {
		maxFileBytes: {
			CHARACTER: pick('maxCharacterFileMb', 5) * MB,
			ANIMATION: pick('maxAnimationFileMb', 1) * MB,
			PROP: pick('maxPropFileMb', 1) * MB,
			ENVIRONMENT: pick('maxEnvironmentFileMb', 15) * MB
		},
		maxTriangles: {
			CHARACTER: pick('maxCharacterTriangles', 30_000),
			PROP: pick('maxPropTriangles', 5_000),
			ENVIRONMENT: pick('maxEnvironmentTriangles', 150_000)
		},
		maxTextureSize: pick('maxTextureSize', 2048)
	};
}
