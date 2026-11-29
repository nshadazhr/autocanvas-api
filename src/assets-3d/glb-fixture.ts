import { REQUIRED_BONES, REQUIRED_MORPH_TARGETS, REQUIRED_SOCKETS } from './asset-spec.js';

/**
 * Builds small glTF binaries for tests. Accessor counts describe the requested triangle count
 * without carrying that much data: the parser only reads the JSON, never the vertex data.
 */
export interface FixtureOptions {
	bones?: readonly string[];
	sockets?: readonly string[];
	morphs?: readonly string[];
	withMesh?: boolean;
	clips?: readonly string[];
	triangles?: number;
	height?: number;
	materials?: number;
	/** Embedded image header bytes (for example from pngHeader). */
	image?: Buffer;
	bufferUri?: string;
	requiredExtensions?: string[];
}

export function pngHeader(width: number, height: number) {
	const bytes = Buffer.alloc(33);

	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
	bytes.writeUInt32BE(13, 8);
	bytes.write('IHDR', 12, 'latin1');
	bytes.writeUInt32BE(width, 16);
	bytes.writeUInt32BE(height, 20);

	return bytes;
}

export function buildGlb(options: FixtureOptions = {}): Buffer {
	const bones = options.bones ?? REQUIRED_BONES;
	const sockets = options.sockets ?? REQUIRED_SOCKETS;
	const withMesh = options.withMesh ?? true;
	const morphs = options.morphs ?? REQUIRED_MORPH_TARGETS;
	const triangles = options.triangles ?? 100;
	const height = options.height ?? 1.7;
	const materials = options.materials ?? 1;

	const nodes: Record<string, unknown>[] = [{ name: 'character', children: [] as number[] }];
	const root = nodes[0].children as number[];

	bones.forEach(name => {
		nodes.push({ name });
		root.push(nodes.length - 1);
	});
	sockets.forEach(name => {
		nodes.push({ name });
		root.push(nodes.length - 1);
	});

	const bin: Buffer[] = [];
	const bufferViews: Record<string, unknown>[] = [];
	let binSize = 0;
	const addView = (bytes: Buffer) => {
		const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);

		bufferViews.push({ buffer: 0, byteOffset: binSize, byteLength: bytes.length });
		bin.push(padded);
		binSize += padded.length;

		return bufferViews.length - 1;
	};

	const gltf: Record<string, unknown> = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes };

	if (withMesh) {
		gltf.accessors = [
			{ componentType: 5126, type: 'VEC3', count: 3, min: [-0.3, 0, 0], max: [0.3, height, 0] },
			{ componentType: 5123, type: 'SCALAR', count: triangles * 3 }
		];
		gltf.materials = Array.from({ length: materials }, (_, index) => ({ name: `material_${index}` }));
		gltf.meshes = [
			{
				name: 'body',
				primitives: Array.from({ length: materials }, (_, index) => ({
					attributes: { POSITION: 0 },
					indices: 1,
					material: index
				})),
				extras: { targetNames: [...morphs] }
			}
		];
		gltf.skins = [{ joints: bones.map((_, index) => index + 1) }];
		nodes.push({ name: 'body', mesh: 0, skin: 0 });
		root.push(nodes.length - 1);
	}

	if (options.clips?.length) {
		gltf.animations = options.clips.map(name => ({ name, samplers: [], channels: [] }));
	}

	if (options.image) {
		gltf.images = [{ bufferView: addView(options.image), mimeType: 'image/png' }];
	}

	if (options.requiredExtensions) {
		gltf.extensionsRequired = options.requiredExtensions;
	}

	const binBuffer = Buffer.concat(bin);

	gltf.buffers = [{ byteLength: binBuffer.length, ...(options.bufferUri ? { uri: options.bufferUri } : {}) }];
	gltf.bufferViews = bufferViews;

	let json = Buffer.from(JSON.stringify(gltf));

	json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);

	const header = Buffer.alloc(12);

	header.writeUInt32LE(0x46546c67, 0);
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(12 + 8 + json.length + (binBuffer.length ? 8 + binBuffer.length : 0), 8);

	const chunk = (length: number, type: number) => {
		const head = Buffer.alloc(8);

		head.writeUInt32LE(length, 0);
		head.writeUInt32LE(type, 4);

		return head;
	};

	return Buffer.concat([
		header,
		chunk(json.length, 0x4e4f534a),
		json,
		...(binBuffer.length ? [chunk(binBuffer.length, 0x004e4942), binBuffer] : [])
	]);
}
