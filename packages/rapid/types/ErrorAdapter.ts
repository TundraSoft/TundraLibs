/**
 * @fileoverview {@link RapidErrorAdapter} — what `app.adaptError` takes.
 *
 * @module
 */

import type { RapidError } from '../errors/mod.ts';

/** Turn an error of your own into rapid's; `undefined` for any other error. */
export type RapidErrorAdapter = (error: unknown) => RapidError | undefined;
