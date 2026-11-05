import { BadRequestException, ConflictException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';
import { REQUIRED_BONES } from './asset-spec.js';
import { Assets3dService, type UploadedAssetFile } from './assets-3d.service.js';
import type { CreateAssetDto } from './dto/create-asset.dto.js';
import { buildGlb, pngHeader } from './glb-fixture.js';
import { fakePrisma, fakeStorage } from './testing-fakes.js';

const file = (buffer: Buffer, originalname = 'model.glb'): UploadedAssetFile => ({
	buffer,
	originalname,
	mimetype: 'model/gltf-binary',
	size: buffer.length
});
const dto = (extra: Partial<CreateAssetDto> = {}) =>
	({ type: 'CHARACTER', name: 'Village Man', ...extra }) as CreateAssetDto;

describe('Assets3dService', () => {
	let db: ReturnType<typeof fakePrisma>;
	let storage: ReturnType<typeof fakeStorage>;
	let settings: { values: Record<string, unknown> };
	let service: Assets3dService;

	const build = (options?: Parameters<typeof fakePrisma>[0]) => {
		db = fakePrisma(options);
		storage = fakeStorage();
		settings = { values: {} };
		service = new Assets3dService(db as never, storage as never, { section: async () => settings } as never);
	};

	beforeEach(() => build());

	it('stores a valid character as a draft version 1 under the 3d-assets prefix and confirms the upload', async () => {
		const result = await service.create(7, dto(), { file: [file(buildGlb())] });

		expect(result).toMatchObject({ type: 'CHARACTER', slug: 'village_man', version: 1, status: 'DRAFT' });
		expect(storage.uploads).toEqual(['3d-assets/character/village_man/v1/village_man.glb']);
		expect(storage.confirmed).toEqual(['local://3d-assets/character/village_man/v1/village_man.glb']);
		expect(db.rows[0].createdById).toBe(7);
		expect(JSON.stringify(result)).not.toContain('local://');
	});

	it('creates the next version when the same slug is uploaded again', async () => {
		await service.create(1, dto(), { file: [file(buildGlb())] });
		const second = await service.create(1, dto(), { file: [file(buildGlb())] });

		expect(second.version).toBe(2);
		expect(storage.uploads[1]).toContain('/v2/');
	});

	it('rejects an oversize file before parsing or storing it', async () => {
		settings.values = { maxCharacterFileMb: 1 };

		await expect(service.create(1, dto(), { file: [file(Buffer.alloc(1024 * 1024 + 1))] })).rejects.toBeInstanceOf(
			PayloadTooLargeException
		);
		expect(storage.uploads).toEqual([]);
	});

	it('rejects a model that fails the specification and returns the failed checks without storing it', async () => {
		const bad = buildGlb({ bones: REQUIRED_BONES.slice(1), morphs: [] });

		await expect(service.create(1, dto(), { file: [file(bad)] })).rejects.toMatchObject({
			response: { code: 'ASSET_INVALID', checks: expect.any(Array) }
		});
		expect(storage.uploads).toEqual([]);
		expect(db.rows).toHaveLength(0);
	});

	it('rejects files that are not glb and a missing file', async () => {
		await expect(service.create(1, dto(), { file: [file(Buffer.from('plain text'))] })).rejects.toMatchObject({
			response: { code: 'INVALID_GLB' }
		});
		await expect(service.create(1, dto(), {})).rejects.toBeInstanceOf(BadRequestException);
	});

	it('uses the configured triangle limit', async () => {
		settings.values = { maxCharacterTriangles: 50 };

		await expect(service.create(1, dto(), { file: [file(buildGlb({ triangles: 51 }))] })).rejects.toMatchObject({
			response: { code: 'ASSET_INVALID' }
		});
		await expect(service.create(1, dto(), { file: [file(buildGlb({ triangles: 50 }))] })).resolves.toBeTruthy();
	});

	it('limits placement to props and validates tags and thumbnails', async () => {
		await expect(
			service.create(1, dto({ placement: 'scene' }), { file: [file(buildGlb())] })
		).rejects.toMatchObject({ response: { code: 'INVALID_PLACEMENT' } });

		const prop = buildGlb({ bones: [], sockets: [], morphs: [], triangles: 100 });

		await expect(
			service.create(1, dto({ type: 'PROP', name: 'Chair', placement: 'both', tags: 'wood, Home ,wood' }), {
				file: [file(prop)],
				thumbnail: [file(pngHeader(8, 8), 'thumb.png')]
			})
		).resolves.toMatchObject({ placement: 'both', tags: ['wood', 'home'], hasThumbnail: true });

		await expect(
			service.create(1, dto({ type: 'PROP', name: 'Table' }), {
				file: [file(prop)],
				thumbnail: [file(Buffer.from('not an image'), 'thumb.png')]
			})
		).rejects.toMatchObject({ response: { code: 'INVALID_THUMBNAIL' } });
		await expect(
			service.create(
				1,
				dto({ type: 'PROP', name: 'Lamp', tags: Array.from({ length: 11 }, (_, i) => `t${i}`).join(',') }),
				{
					file: [file(prop)]
				}
			)
		).rejects.toMatchObject({ response: { code: 'INVALID_TAGS' } });
	});

	it('removes stored files and reports a conflict when two uploads race for the same version', async () => {
		build({ failCreateWith: 'P2002' });

		await expect(service.create(1, dto(), { file: [file(buildGlb())] })).rejects.toBeInstanceOf(ConflictException);
		expect(storage.deleted).toEqual(['local://3d-assets/character/village_man/v1/village_man.glb']);
	});

	it('shows users only the latest published version of each asset and never drafts', async () => {
		const v1 = await service.create(1, dto(), { file: [file(buildGlb())] });
		const v2 = await service.create(1, dto(), { file: [file(buildGlb())] });

		expect(await service.catalog()).toEqual([]);

		await service.publish(v1.id);
		await service.publish(v2.id);
		expect((await service.catalog()).map(item => [item.slug, item.version])).toEqual([['village_man', 2]]);
		expect(await service.catalog('PROP')).toEqual([]);
	});

	it('keeps retired versions downloadable for existing projects but out of the catalog', async () => {
		const created = await service.create(1, dto(), { file: [file(buildGlb())] });

		await expect(service.getForUser(created.id)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.openModel(created.id, false)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.openModel(created.id, true)).resolves.toBeTruthy();
		await expect(service.retire(created.id)).rejects.toBeInstanceOf(ConflictException);

		await service.publish(created.id);
		await service.retire(created.id);

		expect(await service.catalog()).toEqual([]);
		await expect(service.getForUser(created.id)).resolves.toMatchObject({ id: created.id });
		await expect(service.openModel(created.id, false)).resolves.toBeTruthy();
	});

	it('deletes only drafts and removes their files', async () => {
		const created = await service.create(1, dto(), { file: [file(buildGlb())] });

		await service.publish(created.id);
		await expect(service.removeDraft(created.id)).rejects.toBeInstanceOf(ConflictException);

		const draft = await service.create(1, dto({ name: 'Other Man' }), { file: [file(buildGlb())] });

		await expect(service.removeDraft(draft.id)).resolves.toEqual({ deleted: true });
		expect(storage.deleted).toEqual(['local://3d-assets/character/other_man/v1/other_man.glb']);
		await expect(service.getForAdmin(draft.id)).rejects.toBeInstanceOf(NotFoundException);
	});
});
