/**
 * @fileoverview {@link RapidErrorMapper} — the translation of the app's own
 * errors registered with `app.mapError`.
 *
 * @module
 */

import type { RapidContext } from './Context.ts';
import type { RapidContextState } from './context/State.ts';

/**
 * Turns an error the app threw into the one rapid answers with, usually a
 * `RapidError` (registered with `app.mapError`). Return another `Error`, or
 * nothing to keep the one given; any other value keeps it too. May be async.
 *
 * It gets everything that is thrown, rapid's own errors included, and each
 * error once per request or socket frame. When it throws, what it threw is the
 * error, and unless that is a `RapidError` the one it was given is logged.
 */
export type RapidErrorMapper<S extends RapidContextState = RapidContextState> =
  (error: unknown, ctx: RapidContext<S>) => unknown;
