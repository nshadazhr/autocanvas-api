import { Readable } from 'node:stream';

/** In-memory stand-ins for Prisma and storage, shared by the asset library tests. */
type Row = Record<string, any>;

/** Just enough of Prisma for the service: one table held in memory. */
export function fakePrisma(options: { failCreateWith?: string } = {}) {
	const rows: Row[] = [];
	const db = {
		rows,
		asset3d: {
			aggregate: async ({ where }: { where: Row }) => ({
				_max: {
					version: rows
						.filter(row => row.type === where.type && row.slug === where.slug)
						.reduce<number | null>((max, row) => Math.max(max ?? 0, row.version), null)
				}
			}),
			create: async ({ data }: { data: Row }) => {
				if (options.failCreateWith) throw Object.assign(new Error('db'), { code: options.failCreateWith });

				const row = {
					id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`,
					status: 'DRAFT',
					createdAt: new Date(),
					updatedAt: new Date(),
					publishedAt: null,
					...data
				};

				rows.push(row);

				return row;
			},
			findUnique: async ({ where }: { where: Row }) => rows.find(row => row.id === where.id) ?? null,
			findMany: async ({ where }: { where: Row }) =>
				rows
					.filter(
						row =>
							(!where.status || row.status === where.status) && (!where.type || row.type === where.type)
					)
					.sort((a, b) => b.version - a.version),
			count: async () => rows.length,
			update: async ({ where, data }: { where: Row; data: Row }) =>
				Object.assign(
					rows.find(row => row.id === where.id)!,
					data
				),
			deleteMany: async ({ where }: { where: Row }) => {
				const index = rows.findIndex(row => row.id === where.id && row.status === where.status);

				if (index >= 0) rows.splice(index, 1);

				return { count: index >= 0 ? 1 : 0 };
			}
		},
		$transaction: async (run: (tx: unknown) => unknown) => run(db)
	};

	return db;
}

export function fakeStorage() {
	const uploads: string[] = [];
	const deleted: string[] = [];
	const confirmed: string[] = [];
	const objects = new Map<string, Buffer>();

	return {
		objects,
		uploads,
		deleted,
		confirmed,
		upload: async ({ key, buffer }: { key: string; buffer?: Buffer }) => {
			uploads.push(key);
			objects.set(`local://${key}`, buffer ?? Buffer.alloc(0));

			return `local://${key}`;
		},
		confirmUpload: async (_tx: unknown, location: string) => {
			confirmed.push(location);
		},
		delete: async (location: string) => {
			deleted.push(location);
		},
		getFile: async (location: string) => {
			const bytes = objects.get(location);

			if (!bytes) throw new Error('missing object');

			return { stream: Readable.from(bytes), size: bytes.length, contentType: 'x' };
		}
	};
}
