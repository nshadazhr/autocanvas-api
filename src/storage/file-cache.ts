import type { Response } from 'express';

/**
 * Cache headers for routes that stream a stored file that never changes (a replacement is a new upload).
 * Put `@Header('Cache-Control', NO_STORE)` on the route and call `keepFile(res)` only after the file has
 * opened: a decorator alone would also mark errors as cacheable, and the browser would then keep showing
 * a passing failure (such as a 500 while the API restarts) for a day.
 */
export const NO_STORE = 'private, no-store';

export const KEEP_FILE = 'private, max-age=86400, immutable';

export function keepFile(res: Response) {
	res.setHeader('Cache-Control', KEEP_FILE);
}
