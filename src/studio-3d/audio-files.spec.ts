import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import { audioName, audioType, importedName, readLimited } from './audio-files.js';

const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(8)]);

describe('audio uploads', () => {
	it('recognises WAV and MP3 from their bytes only', () => {
		expect(audioType(wav)).toEqual({ contentType: 'audio/wav', extension: 'wav' });
		expect(audioType(Buffer.from('ID3\u0004\u0000rest'))).toEqual({ contentType: 'audio/mpeg', extension: 'mp3' });
		expect(audioType(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toEqual({
			contentType: 'audio/mpeg',
			extension: 'mp3'
		});
		expect(audioType(Buffer.from('<html>not audio</html>'))).toBeNull();
		expect(audioType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
	});

	it('makes a readable name without folders, extension or control characters', () => {
		expect(audioName('C:\\voices\\ramu_line_1.mp3')).toBe('ramu_line_1');
		expect(audioName('../../etc/dadaji.wav')).toBe('dadaji');
		expect(audioName('bell\u0007.wav')).toBe('bell');
		expect(audioName('.mp3')).toBe('Audio');
		expect(audioName('x'.repeat(200) + '.wav')).toHaveLength(80);
	});

	it('names imported audio from the story, line number and speaker', () => {
		expect(importedName('Chalak Lomdi', 3, 'Ramu')).toBe('Chalak Lomdi · 3 · Ramu');
		expect(importedName('Chalak Lomdi', 4, null)).toBe('Chalak Lomdi · 4');
		expect(importedName('Chalak Lomdi')).toBe('Chalak Lomdi');
		expect(importedName('  \u0007 ')).toBe('Audio');

		const long = importedName('k'.repeat(200), 12, 'Dadaji');

		expect(long).toHaveLength(80);
		expect(long.endsWith('… · 12 · Dadaji')).toBe(true);
		expect(importedName('k', 1, 's'.repeat(200))).toHaveLength(80);
	});

	it('reads a stored file but stops as soon as it passes the limit', async () => {
		expect(await readLimited(Readable.from([Buffer.from('ab'), Buffer.from('cd')]), 4)).toEqual(
			Buffer.from('abcd')
		);
		await expect(readLimited(Readable.from([Buffer.from('abc'), Buffer.from('de')]), 4)).rejects.toMatchObject({
			response: { code: 'FILE_TOO_LARGE' }
		});
	});
});
