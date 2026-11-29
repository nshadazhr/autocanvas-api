import { describe, expect, it } from 'vitest';
import { PNG_37X21, WEBP_LOSSLESS_1X1, WEBP_LOSSY_1X1, jpegHeader, webpExtendedHeader } from './picture-fixture.js';
import { PictureError, readPictureInfo } from './picture-info.js';

const code = (bytes: Buffer) => {
	try {
		readPictureInfo(bytes);
	} catch (error) {
		return error instanceof PictureError ? error.code : 'other';
	}

	return 'none';
};

describe('2D Studio picture reader', () => {
	it('reads the format and size of PNG, JPEG and WebP files', () => {
		expect(readPictureInfo(PNG_37X21)).toEqual({
			contentType: 'image/png',
			extension: 'png',
			width: 37,
			height: 21
		});
		expect(readPictureInfo(jpegHeader(1920, 1080))).toMatchObject({
			contentType: 'image/jpeg',
			width: 1920,
			height: 1080
		});
		expect(readPictureInfo(WEBP_LOSSY_1X1)).toMatchObject({ contentType: 'image/webp', width: 1, height: 1 });
		expect(readPictureInfo(WEBP_LOSSLESS_1X1)).toMatchObject({ contentType: 'image/webp', width: 1, height: 1 });
		expect(readPictureInfo(webpExtendedHeader(4000, 3000))).toMatchObject({ width: 4000, height: 3000 });
	});

	it('refuses other formats and damaged files', () => {
		expect(code(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('UNSUPPORTED_PICTURE');
		expect(code(Buffer.from('GIF89a......'))).toBe('UNSUPPORTED_PICTURE');
		expect(code(Buffer.alloc(0))).toBe('UNSUPPORTED_PICTURE');
		expect(code(PNG_37X21.subarray(0, 20))).toBe('INVALID_PICTURE');
		expect(code(jpegHeader(10, 10).subarray(0, 24))).toBe('INVALID_PICTURE');
		expect(code(jpegHeader(0, 10))).toBe('INVALID_PICTURE');
		expect(code(WEBP_LOSSY_1X1.subarray(0, 20))).toBe('INVALID_PICTURE');
	});
});
