/**
 * Reads the format and pixel size of an uploaded picture from its bytes, without decoding it.
 * Only PNG, JPEG and WebP are accepted; the file name and the browser's content type are ignored.
 */

export interface PictureInfo {
	contentType: 'image/png' | 'image/jpeg' | 'image/webp';
	extension: 'png' | 'jpg' | 'webp';
	width: number;
	height: number;
}

export class PictureError extends Error {
	constructor(
		readonly code: 'UNSUPPORTED_PICTURE' | 'INVALID_PICTURE',
		message: string
	) {
		super(message);
	}
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const invalid = () => new PictureError('INVALID_PICTURE', 'The picture file is damaged or incomplete.');

function png(bytes: Buffer): PictureInfo {
	if (bytes.length < 24 || bytes.subarray(12, 16).toString('latin1') !== 'IHDR') throw invalid();

	return {
		contentType: 'image/png',
		extension: 'png',
		width: bytes.readUInt32BE(16),
		height: bytes.readUInt32BE(20)
	};
}

/** Walks the JPEG markers up to the first frame header, which holds the size. */
function jpeg(bytes: Buffer): PictureInfo {
	let offset = 2;

	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) throw invalid();

		const marker = bytes[offset + 1];

		// Fill bytes and markers without a length.
		if (marker === 0xff) {
			offset += 1;
			continue;
		}

		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			offset += 2;
			continue;
		}

		if (marker === 0xd9 || marker === 0xda) break;

		const length = bytes.readUInt16BE(offset + 2);

		if (length < 2) throw invalid();

		// Start-of-frame markers, except DHT (C4), JPG (C8) and DAC (CC).
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			if (offset + 9 > bytes.length) throw invalid();

			return {
				contentType: 'image/jpeg',
				extension: 'jpg',
				height: bytes.readUInt16BE(offset + 5),
				width: bytes.readUInt16BE(offset + 7)
			};
		}

		offset += 2 + length;
	}

	throw invalid();
}

function webp(bytes: Buffer): PictureInfo {
	const chunk = bytes.subarray(12, 16).toString('latin1');
	const info = { contentType: 'image/webp', extension: 'webp' } as const;

	if (chunk === 'VP8 ') {
		if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) throw invalid();

		return { ...info, width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
	}

	if (chunk === 'VP8L') {
		if (bytes.length < 25 || bytes[20] !== 0x2f) throw invalid();

		const bits = bytes.readUInt32LE(21);

		return { ...info, width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}

	if (chunk === 'VP8X') {
		if (bytes.length < 30) throw invalid();

		return { ...info, width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
	}

	throw invalid();
}

export function readPictureInfo(bytes: Buffer): PictureInfo {
	let info: PictureInfo;

	if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) info = png(bytes);
	else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) info = jpeg(bytes);
	else if (
		bytes.length >= 16 &&
		bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
		bytes.subarray(8, 12).toString('latin1') === 'WEBP'
	)
		info = webp(bytes);
	else throw new PictureError('UNSUPPORTED_PICTURE', 'The picture must be a PNG, JPEG or WebP image.');

	if (info.width < 1 || info.height < 1) throw invalid();

	return info;
}
