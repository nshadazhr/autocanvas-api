import { describe, expect, it } from 'vitest';
import {
	DEFAULT_LIMITS,
	REQUIRED_BONES,
	REQUIRED_MORPH_TARGETS,
	REQUIRED_SOCKETS,
	evaluateAsset,
	limitsFromSettings,
	type AssetCheck,
	type CheckId
} from './asset-spec.js';
import { buildGlb, pngHeader } from './glb-fixture.js';
import { GlbParseError, imageSize, parseGlb } from './glb-parser.js';

const status = (checks: AssetCheck[], id: CheckId) => checks.find(check => check.id === id)?.status;
const evaluate = (kind: Parameters<typeof evaluateAsset>[0], glb: Buffer, limits = DEFAULT_LIMITS) =>
	evaluateAsset(kind, parseGlb(glb), glb.length, limits);

describe('GLB parser', () => {
	it('reads names, counts and bounds from a character', () => {
		const info = parseGlb(buildGlb({ triangles: 250, clips: ['walk', 'idle'] }));

		expect(REQUIRED_BONES).toHaveLength(65);
		expect(info.boneNames).toHaveLength(65);
		expect(info.nodeNames).toEqual(expect.arrayContaining([...REQUIRED_SOCKETS]));
		expect(info.morphTargetNames).toHaveLength(REQUIRED_MORPH_TARGETS.length);
		expect(info.triangleCount).toBe(250);
		expect(info.materialCount).toBe(1);
		expect(info.clipNames).toEqual(['walk', 'idle']);
		expect(info.hasMesh).toBe(true);
		expect(info.height).toBeCloseTo(1.7);
		expect(info.minY).toBeCloseTo(0);
	});

	it('rejects anything that is not a well-formed glb', () => {
		const valid = buildGlb();

		expect(() => parseGlb(Buffer.from('not a model at all, just text'))).toThrow(GlbParseError);
		expect(() => parseGlb(valid.subarray(0, valid.length - 10))).toThrow(GlbParseError);

		const wrongVersion = Buffer.from(valid);

		wrongVersion.writeUInt32LE(1, 4);
		expect(() => parseGlb(wrongVersion)).toThrow(GlbParseError);
	});

	it('rejects external buffers and unsupported required extensions', () => {
		expect(() => parseGlb(buildGlb({ bufferUri: 'https://example.test/data.bin' }))).toThrow(/embed everything/);
		expect(() => parseGlb(buildGlb({ requiredExtensions: ['KHR_materials_clearcoat'] }))).toThrow(
			/Unsupported required/
		);
		expect(parseGlb(buildGlb({ requiredExtensions: ['EXT_meshopt_compression'] })).hasMesh).toBe(true);
	});

	it('measures embedded images and reports unmeasurable ones as unknown', () => {
		expect(parseGlb(buildGlb({ image: pngHeader(1024, 512) })).maxTextureSize).toBe(1024);
		expect(parseGlb(buildGlb({ image: Buffer.from('definitely not an image header') })).maxTextureSize).toBeNull();
		expect(parseGlb(buildGlb()).maxTextureSize).toBe(0);
	});

	it('reads the size of PNG, WebP and KTX2 headers', () => {
		const webp = Buffer.alloc(32);

		webp.write('RIFF', 0, 'latin1');
		webp.write('WEBP', 8, 'latin1');
		webp.write('VP8X', 12, 'latin1');
		webp.writeUIntLE(799, 24, 3);
		webp.writeUIntLE(399, 27, 3);

		const ktx = Buffer.alloc(32);

		Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(ktx, 0);
		ktx.writeUInt32LE(2048, 20);
		ktx.writeUInt32LE(1024, 24);

		expect(imageSize(pngHeader(64, 32))).toEqual({ width: 64, height: 32 });
		expect(imageSize(webp)).toEqual({ width: 800, height: 400 });
		expect(imageSize(ktx)).toEqual({ width: 2048, height: 1024 });
		expect(imageSize(Buffer.from('nope'))).toBeNull();
	});
});

describe('asset evaluation', () => {
	it('accepts a character that meets the specification', () => {
		const checks = evaluate('CHARACTER', buildGlb());

		expect(checks.every(check => check.status === 'pass')).toBe(true);
	});

	it('blocks a character with missing bones, sockets or morph targets and names what is missing', () => {
		const checks = evaluate(
			'CHARACTER',
			buildGlb({ bones: REQUIRED_BONES.slice(1), sockets: ['socket_head'], morphs: ['jawOpen'] })
		);

		expect(status(checks, 'bones')).toBe('fail');
		expect(checks.find(check => check.id === 'bones')?.values.missing).toBe('mixamorigHips');
		expect(status(checks, 'sockets')).toBe('fail');
		expect(status(checks, 'morphTargets')).toBe('fail');
	});

	it('enforces the configured size, triangle, material and texture limits', () => {
		const limits = { ...DEFAULT_LIMITS, maxTriangles: { ...DEFAULT_LIMITS.maxTriangles, CHARACTER: 99 } };

		expect(status(evaluate('CHARACTER', buildGlb({ triangles: 100 }), limits), 'triangles')).toBe('fail');
		expect(status(evaluate('CHARACTER', buildGlb({ triangles: 99 }), limits), 'triangles')).toBe('pass');
		expect(status(evaluate('CHARACTER', buildGlb({ materials: 3 })), 'materials')).toBe('fail');
		expect(status(evaluate('CHARACTER', buildGlb({ image: pngHeader(4096, 4096) })), 'textureSize')).toBe('fail');
		expect(status(evaluate('CHARACTER', buildGlb({ image: Buffer.from('mystery bytes') })), 'textureSize')).toBe(
			'fail'
		);

		const tiny = { ...DEFAULT_LIMITS, maxFileBytes: { ...DEFAULT_LIMITS.maxFileBytes, CHARACTER: 10 } };

		expect(status(evaluate('CHARACTER', buildGlb(), tiny), 'fileSize')).toBe('fail');
	});

	it('only warns about height and ground level', () => {
		const checks = evaluate('CHARACTER', buildGlb({ height: 170 }));

		expect(status(checks, 'height')).toBe('warn');
		expect(checks.some(check => check.status === 'fail')).toBe(false);
	});

	it('accepts an animation-only file whose skeleton is plain nodes', () => {
		const checks = evaluate('ANIMATION', buildGlb({ withMesh: false, clips: ['walk'] }));

		expect(checks.every(check => check.status === 'pass')).toBe(true);
	});

	it('blocks animations that contain a mesh, no clip, or bad or duplicate clip names', () => {
		expect(status(evaluate('ANIMATION', buildGlb({ withMesh: true, clips: ['walk'] })), 'noMesh')).toBe('fail');
		expect(status(evaluate('ANIMATION', buildGlb({ withMesh: false })), 'clips')).toBe('fail');
		expect(status(evaluate('ANIMATION', buildGlb({ withMesh: false, clips: ['Walk Fast'] })), 'clipNames')).toBe(
			'fail'
		);
		expect(status(evaluate('ANIMATION', buildGlb({ withMesh: false, clips: ['walk', 'walk'] })), 'clipNames')).toBe(
			'fail'
		);
	});

	it('checks props only for size, triangles, materials and textures', () => {
		const checks = evaluate('PROP', buildGlb({ bones: [], sockets: [], morphs: [], triangles: 6000 }));

		expect(checks.map(check => check.id)).toEqual(['fileSize', 'triangles', 'materials', 'textureSize']);
		expect(status(checks, 'triangles')).toBe('fail');
	});
});

describe('limits from settings', () => {
	it('converts megabytes to bytes and falls back per field for unusable values', () => {
		const limits = limitsFromSettings({ maxCharacterFileMb: 8, maxPropFileMb: 0, maxTextureSize: 'big' });

		expect(limits.maxFileBytes.CHARACTER).toBe(8 * 1024 * 1024);
		expect(limits.maxFileBytes.PROP).toBe(DEFAULT_LIMITS.maxFileBytes.PROP);
		expect(limits.maxTextureSize).toBe(DEFAULT_LIMITS.maxTextureSize);
	});
});
