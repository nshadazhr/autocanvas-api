import { describe, expect, it } from 'vitest';
import { parseStoryCsv } from './story-csv-parser.js';
import { normalizeProviderAnalysis, normalizeStoryAnalysis } from '../../ai/schemas/story-analysis.schema.js';

const header = 'sceneOrder,speakerName,gender,text,language,style,emotion';
const row = '1,Narrator,Male,"रात के ठीक तीन बजे बंद कमरे से आवाज़ आई।",hi-IN,"Slow, suspenseful narration",uneasy';

describe('CSV and lean analysis normalization', () => {
	it('derives numbered scenes, unique characters and six-word titles without any provider', () => {
		const result = parseStoryCsv(`${header}\n${row}`);
		expect(result).toMatchObject({
			storyTitle: 'रात के ठीक तीन बजे बंद',
			characters: [{ name: 'Narrator', gender: 'Male' }],
			scenes: [
				{
					sceneOrder: 1,
					sceneTitle: 'रात के ठीक तीन बजे बंद',
					gender: 'Male',
					style: 'Slow, suspenseful narration'
				}
			]
		});
	});
	it('handles BOM, CRLF, blank lines, commas, escaped quotes and multiline text', () => {
		const result = parseStoryCsv(
			`\uFEFF${header}\r\n1,Narrator,Male,"He said ""hello, friend""\r\nthen left",en-US,Narrative,calm\r\n\r\n`
		);
		expect(result.scenes[0].text).toBe('He said "hello, friend"\r\nthen left');
	});
	it('keeps provided titles and prioritizes user title over CSV', () => {
		const csv = `${header},sceneTitle,storyTitle\n${row},My scene,CSV title`;
		expect(parseStoryCsv(csv, ' User title ')).toMatchObject({
			storyTitle: 'User title',
			scenes: [{ sceneTitle: 'My scene' }]
		});
		expect(parseStoryCsv(csv).storyTitle).toBe('CSV title');
	});
	it.each([
		['missing required column', `${header.replace(',gender', '')}\n${row}`, /missing required column/],
		['duplicate column', `${header},text\n${row},x`, /duplicate/],
		['unknown column', `${header},status\n${row},done`, /Unknown CSV column/],
		['wrong first column', `text,${header}\nX,${row}`, /first CSV column/],
		['missing number', `${header}\n${row.replace('1,', '2,')}`, /Row 2: expected sceneOrder 1/],
		['duplicate number', `${header}\n${row}\n${row}`, /Row 3: expected sceneOrder 2/],
		['missing emotion', `${header}\n${row.replace(',uneasy', ',')}`, /emotion is required/],
		['column count', `${header}\n${row},extra`, /column count/],
		['unclosed quotes', `${header}\n1,Narrator,Male,"text`, /unclosed/],
		['invalid quotes', `${header}\n1,Narrator,Male,"text"bad,en-US,Narrative,calm`, /quoting/],
		[
			'conflicting gender',
			`${header}\n${row}\n${row.replace('1,', '2,').replace(',Male,', ',Female,')}`,
			/gender must be consistent/
		],
		[
			'multiple story titles',
			`${header},storyTitle\n${row},First\n${row.replace('1,', '2,')},Second`,
			/one storyTitle/
		]
	])('rejects %s with row/column feedback', (_name, csv, message) => {
		expect(() => parseStoryCsv(csv)).toThrow(message);
	});
	it('normalizes lean provider output to the same canonical representation', () => {
		const csv = parseStoryCsv(`${header}\n${row}`);
		const { sceneOrder: _, sceneTitle: __, ...scene } = csv.scenes[0];
		expect(normalizeProviderAnalysis({ scenes: [scene] })).toEqual(csv);
		expect(() => normalizeProviderAnalysis({ scenes: [{ ...scene, sceneOrder: 1 }] })).toThrow();
		expect(() => normalizeProviderAnalysis({ scenes: [{ ...scene, gender: '' }] })).toThrow();
	});
	it('rejects inconsistent provider genders and preserves readable legacy snapshots', () => {
		const result = parseStoryCsv(`${header}\n${row}`);
		expect(() =>
			normalizeStoryAnalysis({ ...result, scenes: [{ ...result.scenes[0], gender: 'Female' }] })
		).toThrow(/gender/);
		const { gender: _, sceneTitle: __, ...scene } = result.scenes[0];
		expect(normalizeStoryAnalysis({ characters: result.characters, scenes: [scene] })).toEqual(result);
	});
});
