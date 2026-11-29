import { normalizeStoryAnalysis, type StoryAnalysisResult } from '../../ai/schemas/story-analysis.schema.js';

const required = ['sceneOrder', 'speakerName', 'gender', 'text', 'language', 'style', 'emotion'];
const optional = ['sceneTitle', 'storyTitle'];

/** Strict CSV reader: supports UTF-8 BOM, escaped quotes, CRLF and quoted multiline dialogue. */
function readCsv(csv: string) {
	const rows: { line: number; cells: string[] }[] = [];
	let cells: string[] = [];
	let value = '';
	let quoted = false;
	let closed = false;
	let line = 1;
	let start = 1;
	const field = () => {
		cells.push(value);
		value = '';
		closed = false;
	};
	const row = () => {
		field();
		if (cells.some(cell => cell.trim())) rows.push({ line: start, cells });
		cells = [];
		start = line + 1;
	};
	const source = csv.replace(/^\uFEFF/, '');
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (quoted) {
			if (c === '"') {
				if (source[i + 1] === '"') {
					value += '"';
					i++;
				} else {
					quoted = false;
					closed = true;
				}
			} else value += c;
			if (c === '\n') line++;
			continue;
		}
		if (c === ',') field();
		else if (c === '\n' || c === '\r') {
			row();
			if (c === '\r' && source[i + 1] === '\n') i++;
			line++;
		} else if (c === '"' && !value && !closed) quoted = true;
		else if ((closed && c.trim()) || c === '"') throw new Error(`Row ${line}: invalid CSV quoting`);
		else if (!closed) value += c;
	}
	if (quoted) throw new Error(`Row ${start}: unclosed quoted field`);
	row();
	return rows;
}

export function parseStoryCsv(csv: string, title?: string): StoryAnalysisResult {
	const [header, ...rows] = readCsv(csv);
	if (!header || rows.length === 0) throw new Error('CSV must contain a header and at least one scene');
	const headers = header.cells.map(value => value.trim());
	if (headers[0] !== 'sceneOrder') throw new Error('The first CSV column must be sceneOrder');
	if (new Set(headers).size !== headers.length) throw new Error('CSV contains duplicate column names');
	for (const key of required) {
		if (!headers.includes(key)) throw new Error(`CSV is missing required column: ${key}`);
	}
	for (const key of headers) {
		if (![...required, ...optional].includes(key)) throw new Error(`Unknown CSV column: ${key}`);
	}
	const characters = new Map<string, { name: string; gender: string }>();
	let storyTitle = '';
	const scenes = rows.map((row, index) => {
		if (row.cells.length !== headers.length) throw new Error(`Row ${row.line}: column count does not match header`);
		const get = (key: string) => row.cells[headers.indexOf(key)]?.trim() ?? '';
		for (const key of required) {
			if (!get(key)) throw new Error(`Row ${row.line}: ${key} is required`);
		}
		if (!/^[1-9]\d*$/.test(get('sceneOrder')) || Number(get('sceneOrder')) !== index + 1) {
			throw new Error(`Row ${row.line}: expected sceneOrder ${index + 1}`);
		}
		const speakerName = get('speakerName');
		const gender = get('gender');
		if (characters.has(speakerName) && characters.get(speakerName)!.gender !== gender) {
			throw new Error(`Row ${row.line}: gender must be consistent for the same speakerName`);
		}
		characters.set(speakerName, { name: speakerName, gender });
		const rowTitle = get('storyTitle');
		if (rowTitle && storyTitle && storyTitle !== rowTitle) {
			throw new Error(`Row ${row.line}: one CSV can contain only one storyTitle`);
		}
		if (rowTitle) storyTitle = rowTitle;
		if (rowTitle.length > 120 || get('sceneTitle').length > 120) {
			throw new Error(`Row ${row.line}: titles must be at most 120 characters`);
		}
		return {
			sceneOrder: index + 1,
			sceneTitle: get('sceneTitle'),
			speakerName,
			gender,
			text: get('text'),
			language: get('language'),
			style: get('style'),
			emotion: get('emotion')
		};
	});
	return normalizeStoryAnalysis({ storyTitle, characters: [...characters.values()], scenes }, title);
}
