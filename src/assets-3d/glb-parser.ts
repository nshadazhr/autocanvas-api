/**
 * Minimal, dependency-free reader for the facts the asset library validates.
 * It never decodes meshes or textures: it reads the JSON chunk and only image headers.
 */

export class GlbParseError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
	}
}

export interface GlbInfo {
	nodeNames: string[];
	/** Names of nodes referenced as skin joints. */
	boneNames: string[];
	morphTargetNames: string[];
	clipNames: string[];
	triangleCount: number;
	materialCount: number;
	imageCount: number;
	/** Largest texture edge in pixels; null when an image format could not be measured. */
	maxTextureSize: number | null;
	hasMesh: boolean;
	/** Height of the model's bounding box, in scene units (metres expected). */
	height: number;
	/** Lowest Y of the bounding box. */
	minY: number;
}

type Json = Record<string, unknown>;

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_NODES = 5000;

/** Extensions a loader in the editor can handle; any other required extension is rejected. */
const SUPPORTED_REQUIRED_EXTENSIONS = new Set([
	'KHR_draco_mesh_compression',
	'EXT_meshopt_compression',
	'KHR_mesh_quantization',
	'KHR_texture_basisu',
	'KHR_texture_transform',
	'KHR_materials_unlit',
	'EXT_texture_webp'
]);

const asArray = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
const asNumber = (value: unknown, fallback: number) =>
	typeof value === 'number' && Number.isFinite(value) ? value : fallback;

type Matrix = number[];

function identity(): Matrix {
	return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function multiply(a: Matrix, b: Matrix): Matrix {
	const out = new Array<number>(16).fill(0);

	for (let col = 0; col < 4; col += 1) {
		for (let row = 0; row < 4; row += 1) {
			for (let k = 0; k < 4; k += 1) {
				out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
			}
		}
	}

	return out;
}

function localMatrix(node: Json): Matrix {
	if (Array.isArray(node.matrix) && node.matrix.length === 16) {
		return (node.matrix as unknown[]).map(value => asNumber(value, 0));
	}

	const [tx, ty, tz] = Array.isArray(node.translation)
		? (node.translation as unknown[]).map(v => asNumber(v, 0))
		: [0, 0, 0];
	const [qx, qy, qz, qw] = Array.isArray(node.rotation)
		? (node.rotation as unknown[]).map(v => asNumber(v, 0))
		: [0, 0, 0, 1];
	const [sx, sy, sz] = Array.isArray(node.scale) ? (node.scale as unknown[]).map(v => asNumber(v, 1)) : [1, 1, 1];

	const xx = qx * qx;
	const yy = qy * qy;
	const zz = qz * qz;
	const xy = qx * qy;
	const xz = qx * qz;
	const yz = qy * qz;
	const wx = qw * qx;
	const wy = qw * qy;
	const wz = qw * qz;

	return [
		(1 - 2 * (yy + zz)) * sx,
		2 * (xy + wz) * sx,
		2 * (xz - wy) * sx,
		0,
		2 * (xy - wz) * sy,
		(1 - 2 * (xx + zz)) * sy,
		2 * (yz + wx) * sy,
		0,
		2 * (xz + wy) * sz,
		2 * (yz - wx) * sz,
		(1 - 2 * (xx + yy)) * sz,
		0,
		tx,
		ty,
		tz,
		1
	];
}

function transformPoint(m: Matrix, x: number, y: number, z: number): [number, number, number] {
	return [
		m[0] * x + m[4] * y + m[8] * z + m[12],
		m[1] * x + m[5] * y + m[9] * z + m[13],
		m[2] * x + m[6] * y + m[10] * z + m[14]
	];
}

/** Reads width and height from the first bytes of a PNG, JPEG, WebP or KTX2 image. */
export function imageSize(bytes: Buffer): { width: number; height: number } | null {
	if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) {
		return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
	}

	if (
		bytes.length >= 30 &&
		bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
		bytes.subarray(8, 12).toString('latin1') === 'WEBP'
	) {
		const kind = bytes.subarray(12, 16).toString('latin1');

		if (kind === 'VP8 ') {
			return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
		}

		if (kind === 'VP8L') {
			const bits = bytes.readUInt32LE(21);

			return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
		}

		if (kind === 'VP8X') {
			return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
		}

		return null;
	}

	// KTX2 identifier: «KTX 20»\r\n\x1A\n, then pixelWidth/pixelHeight at offsets 20 and 24.
	if (bytes.length >= 28 && bytes[0] === 0xab && bytes.subarray(1, 7).toString('latin1') === 'KTX 20') {
		return { width: bytes.readUInt32LE(20), height: bytes.readUInt32LE(24) };
	}

	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		let offset = 2;

		while (offset + 9 < bytes.length) {
			if (bytes[offset] !== 0xff) {
				offset += 1;
				continue;
			}

			const marker = bytes[offset + 1];

			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
			}

			offset += 2 + bytes.readUInt16BE(offset + 2);
		}
	}

	return null;
}

function readChunks(buffer: Buffer) {
	if (buffer.length < 20 || buffer.readUInt32LE(0) !== GLB_MAGIC) {
		throw new GlbParseError('INVALID_GLB', 'The file is not a binary glTF (.glb) file.');
	}

	if (buffer.readUInt32LE(4) !== 2) {
		throw new GlbParseError('UNSUPPORTED_GLB_VERSION', 'Only glTF 2.0 files are supported.');
	}

	if (buffer.readUInt32LE(8) !== buffer.length) {
		throw new GlbParseError('INVALID_GLB', 'The file length does not match its header.');
	}

	let json: Buffer | null = null;
	let bin: Buffer | null = null;
	let offset = 12;

	while (offset + 8 <= buffer.length) {
		const length = buffer.readUInt32LE(offset);
		const type = buffer.readUInt32LE(offset + 4);
		const start = offset + 8;

		if (start + length > buffer.length) {
			throw new GlbParseError('INVALID_GLB', 'A chunk extends past the end of the file.');
		}

		if (type === CHUNK_JSON && !json) {
			json = buffer.subarray(start, start + length);
		} else if (type === CHUNK_BIN && !bin) {
			bin = buffer.subarray(start, start + length);
		}

		offset = start + length + ((4 - (length % 4)) % 4);
	}

	if (!json) {
		throw new GlbParseError('INVALID_GLB', 'The file has no glTF JSON chunk.');
	}

	if (json.length > MAX_JSON_BYTES) {
		throw new GlbParseError('INVALID_GLB', 'The glTF JSON chunk is too large.');
	}

	return { json, bin };
}

export function parseGlb(buffer: Buffer): GlbInfo {
	const { json, bin } = readChunks(buffer);
	let gltf: Json;

	try {
		gltf = JSON.parse(json.toString('utf8')) as Json;
	} catch {
		throw new GlbParseError('INVALID_GLB', 'The glTF JSON chunk could not be read.');
	}

	const required = Array.isArray(gltf.extensionsRequired) ? (gltf.extensionsRequired as unknown[]) : [];
	const unsupported = required.filter(name => typeof name !== 'string' || !SUPPORTED_REQUIRED_EXTENSIONS.has(name));

	if (unsupported.length) {
		throw new GlbParseError(
			'UNSUPPORTED_EXTENSION',
			`Unsupported required glTF extension: ${String(unsupported[0]).slice(0, 60)}`
		);
	}

	for (const entry of asArray(gltf.buffers)) {
		if (entry.uri !== undefined) {
			throw new GlbParseError(
				'EXTERNAL_RESOURCE',
				'External or data-URI buffers are not allowed; embed everything in the .glb.'
			);
		}
	}

	const images = asArray(gltf.images);

	for (const image of images) {
		if (image.uri !== undefined) {
			throw new GlbParseError(
				'EXTERNAL_RESOURCE',
				'External or data-URI images are not allowed; embed everything in the .glb.'
			);
		}
	}

	const nodes = asArray(gltf.nodes);

	if (nodes.length > MAX_NODES) {
		throw new GlbParseError('TOO_MANY_NODES', 'The model has too many nodes.');
	}

	const accessors = asArray(gltf.accessors);
	const meshes = asArray(gltf.meshes);
	const skins = asArray(gltf.skins);
	const bufferViews = asArray(gltf.bufferViews);

	const nodeNames = nodes.map(node => (typeof node.name === 'string' ? node.name : ''));
	const boneIndexes = new Set<number>();

	for (const skin of skins) {
		for (const joint of Array.isArray(skin.joints) ? (skin.joints as unknown[]) : []) {
			if (typeof joint === 'number' && joint >= 0 && joint < nodes.length) {
				boneIndexes.add(joint);
			}
		}
	}

	const boneNames = [...boneIndexes].map(index => nodeNames[index]).filter(Boolean);

	// World matrices, to place each mesh's bounding box.
	const parentOf = new Array<number>(nodes.length).fill(-1);

	nodes.forEach((node, index) => {
		for (const child of Array.isArray(node.children) ? (node.children as unknown[]) : []) {
			if (typeof child === 'number' && child >= 0 && child < nodes.length) {
				parentOf[child] = index;
			}
		}
	});

	const worldCache = new Map<number, Matrix>();
	const world = (index: number, depth = 0): Matrix => {
		const cached = worldCache.get(index);

		if (cached) {
			return cached;
		}

		const local = localMatrix(nodes[index]);
		const parent = parentOf[index];
		const result = parent >= 0 && depth < MAX_NODES ? multiply(world(parent, depth + 1), local) : local;

		worldCache.set(index, result);

		return result;
	};

	const morphNames = new Set<string>();
	const materialsUsed = new Set<number>();
	let triangles = 0;
	let hasMesh = false;
	let minY = Infinity;
	let maxY = -Infinity;

	const countOf = (accessorIndex: unknown) => {
		const accessor = typeof accessorIndex === 'number' ? accessors[accessorIndex] : undefined;

		return accessor ? asNumber(accessor.count, 0) : 0;
	};

	nodes.forEach((node, nodeIndex) => {
		if (typeof node.mesh !== 'number' || !meshes[node.mesh]) {
			return;
		}

		hasMesh = true;
		const mesh = meshes[node.mesh];
		const matrix = world(nodeIndex);

		const extras = mesh.extras as Json | undefined;

		for (const name of Array.isArray(extras?.targetNames) ? (extras?.targetNames as unknown[]) : []) {
			if (typeof name === 'string') {
				morphNames.add(name);
			}
		}

		for (const primitive of asArray(mesh.primitives)) {
			const primitiveExtras = primitive.extras as Json | undefined;

			for (const name of Array.isArray(primitiveExtras?.targetNames)
				? (primitiveExtras?.targetNames as unknown[])
				: []) {
				if (typeof name === 'string') {
					morphNames.add(name);
				}
			}

			materialsUsed.add(typeof primitive.material === 'number' ? primitive.material : -1);

			const mode = asNumber(primitive.mode, 4);
			const attributes = (primitive.attributes ?? {}) as Json;
			const indexCount =
				primitive.indices !== undefined ? countOf(primitive.indices) : countOf(attributes.POSITION);

			if (mode === 4) {
				triangles += Math.floor(indexCount / 3);
			} else if (mode === 5 || mode === 6) {
				triangles += Math.max(0, indexCount - 2);
			}

			const position = typeof attributes.POSITION === 'number' ? accessors[attributes.POSITION] : undefined;
			const min = position?.min;
			const max = position?.max;

			if (Array.isArray(min) && Array.isArray(max) && min.length === 3 && max.length === 3) {
				for (const x of [min[0], max[0]]) {
					for (const y of [min[1], max[1]]) {
						for (const z of [min[2], max[2]]) {
							const [, worldY] = transformPoint(matrix, asNumber(x, 0), asNumber(y, 0), asNumber(z, 0));

							minY = Math.min(minY, worldY);
							maxY = Math.max(maxY, worldY);
						}
					}
				}
			}
		}
	});

	let maxTexture: number | null = 0;

	for (const image of images) {
		const view = typeof image.bufferView === 'number' ? bufferViews[image.bufferView] : undefined;

		if (!view || !bin || asNumber(view.buffer, 0) !== 0) {
			maxTexture = null;
			continue;
		}

		const start = asNumber(view.byteOffset, 0);
		const length = asNumber(view.byteLength, 0);

		if (start < 0 || length <= 0 || start + length > bin.length) {
			throw new GlbParseError('INVALID_GLB', 'An image points outside the binary chunk.');
		}

		const size = imageSize(bin.subarray(start, Math.min(start + length, start + 65536)));

		if (!size || maxTexture === null) {
			maxTexture = null;
			continue;
		}

		maxTexture = Math.max(maxTexture, size.width, size.height);
	}

	const hasBounds = Number.isFinite(minY) && Number.isFinite(maxY);

	return {
		nodeNames,
		boneNames,
		morphTargetNames: [...morphNames],
		clipNames: asArray(gltf.animations).map((clip, index) =>
			typeof clip.name === 'string' && clip.name ? clip.name : `animation_${index}`
		),
		triangleCount: triangles,
		materialCount: materialsUsed.size,
		imageCount: images.length,
		maxTextureSize: maxTexture,
		hasMesh,
		height: hasBounds ? maxY - minY : 0,
		minY: hasBounds ? minY : 0
	};
}
