import { PayloadTooLargeException } from '@nestjs/common';

export interface StudioLimits {
	maxProjectsPerUser: number;
	maxScenesPerProject: number;
	maxObjectsPerScene: number;
	maxDocumentBytes: number;
	maxAudioBytes: number;
	/** Files in a user's audio library, removed files still used by a timeline included. */
	maxAudioFiles: number;
}

export interface UploadedAudioFile {
	buffer: Buffer;
	originalname: string;
	size: number;
}

/** Reads the `studio-3d` runtime section, falling back per field to the defaults. */
export function studioLimits(values: Record<string, unknown>): StudioLimits {
	const pick = (key: string, fallback: number) => {
		const value = values[key];

		return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
	};

	return {
		maxProjectsPerUser: pick('maxProjectsPerUser', 50),
		maxScenesPerProject: pick('maxScenesPerProject', 20),
		maxObjectsPerScene: pick('maxObjectsPerScene', 100),
		maxDocumentBytes: pick('maxDocumentKb', 90) * 1024,
		maxAudioBytes: pick('maxAudioFileMb', 10) * 1024 * 1024,
		maxAudioFiles: pick('maxAudioFilesPerUser', 200)
	};
}

/** Recognises WAV and MP3 by their first bytes, never by the file name or the browser's claim. */
export function audioType(bytes: Buffer): { contentType: string; extension: string } | null {
	if (
		bytes.length > 12 &&
		bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
		bytes.subarray(8, 12).toString('latin1') === 'WAVE'
	)
		return { contentType: 'audio/wav', extension: 'wav' };
	if (bytes.length > 3 && bytes.subarray(0, 3).toString('latin1') === 'ID3')
		return { contentType: 'audio/mpeg', extension: 'mp3' };
	if (bytes.length > 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
		return { contentType: 'audio/mpeg', extension: 'mp3' };

	return null;
}

/** Drops control characters (anything below a space). */
const withoutControl = (text: string) => [...text].filter(character => character >= ' ').join('');

/** A readable name from the uploaded file name, without folders or the extension. */
export function audioName(originalName: string) {
	const base = originalName.split(/[\\/]/).pop() ?? '';
	const name = withoutControl(base.replace(/\.[^.]+$/, ''))
		.trim()
		.slice(0, 80);

	return name || 'Audio';
}

/** Whole-story files from Audio Studio that can be imported. */
export const STORY_AUDIO_TYPES = ['COMBINED_AUDIO', 'SINGLE_VOICE'] as const;

/**
 * Name for imported audio, from the user's own words only: "Story · 3 · Ramu" for one line,
 * "Story" for a whole-story file.
 */
export function importedName(storyTitle: string, sceneOrder?: number, speaker?: string | null) {
	const parts = [withoutControl(storyTitle).trim() || 'Audio'];

	if (sceneOrder !== undefined) parts.push(String(sceneOrder));

	const cleanSpeaker = speaker ? withoutControl(speaker).trim() : '';

	if (cleanSpeaker) parts.push(cleanSpeaker);

	const name = parts.join(' · ');

	// The story title is cut first, so the line number and speaker stay readable.
	if (name.length <= 80) return name;

	const tail = name.slice(parts[0].length);

	return (parts[0].slice(0, Math.max(1, 80 - tail.length - 1)).trimEnd() + '…' + tail).slice(0, 80);
}

export function tooLarge(maxBytes: number) {
	return new PayloadTooLargeException({
		code: 'FILE_TOO_LARGE',
		message: `Audio files can be up to ${Math.round(maxBytes / (1024 * 1024))} MB.`
	});
}

/** Reads a stream into memory, stopping as soon as it passes the limit. */
export async function readLimited(stream: AsyncIterable<unknown> & { destroy?: () => void }, maxBytes: number) {
	const chunks: Buffer[] = [];
	let total = 0;

	for await (const chunk of stream) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);

		total += bytes.length;

		if (total > maxBytes) {
			stream.destroy?.();
			throw tooLarge(maxBytes);
		}

		chunks.push(bytes);
	}

	return Buffer.concat(chunks);
}
