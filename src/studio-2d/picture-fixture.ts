/**
 * Tiny picture files for tests. Only the headers matter to the picture reader, so the JPEG and WebP
 * builders write just the header bytes it reads; the PNG and the two WebP samples are real images.
 */

/** A real 37×21 PNG. */
export const PNG_37X21 = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACUAAAAVCAYAAADB5CeuAAAAGklEQVR4nO3BgQAAAADDoPlTH+ECVQEAABwDDDkAAdc5gUwAAAAASUVORK5CYII=',
	'base64'
);

/** A real 1×1 lossy WebP. */
export const WEBP_LOSSY_1X1 = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');

/** A real 1×1 lossless WebP. */
export const WEBP_LOSSLESS_1X1 = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

/** JPEG header: an APP0 segment, then a baseline frame header with the size, then end of image. */
export function jpegHeader(width: number, height: number) {
	const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
	const frame = Buffer.alloc(19);

	frame.writeUInt16BE(0xffc0, 0);
	frame.writeUInt16BE(17, 2);
	frame[4] = 8;
	frame.writeUInt16BE(height, 5);
	frame.writeUInt16BE(width, 7);
	frame[9] = 3;

	return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, frame, Buffer.from([0xff, 0xd9])]);
}

/** Extended WebP header (VP8X), as written for pictures with transparency or metadata. */
export function webpExtendedHeader(width: number, height: number) {
	const bytes = Buffer.alloc(30);

	bytes.write('RIFF', 0, 'latin1');
	bytes.writeUInt32LE(22, 4);
	bytes.write('WEBPVP8X', 8, 'latin1');
	bytes.writeUInt32LE(10, 16);
	bytes.writeUIntLE(width - 1, 24, 3);
	bytes.writeUIntLE(height - 1, 27, 3);

	return bytes;
}
