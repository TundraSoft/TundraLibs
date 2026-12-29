/**
 * @fileoverview {@link RapidFinishHook} — the per-request hook registered
 * with `app.onFinish`.
 *
 * @module
 */

import type { RapidContextState } from './context/State.ts';
import type { RapidFinishInfo } from './FinishInfo.ts';

/**
 * Runs once per HTTP request and socket command, when the reply is final
 * (registered with `app.onFinish`): setting one throws, and its content is the
 * object being sent, so read it and do not edit it. The reply does not wait
 * for a promise the hook returns, but `app.stop()` does, and so does the host
 * whose `waitUntil` `app.fetch()` got. A throw or a rejection is logged.
 */
export type RapidFinishHook<S extends RapidContextState = RapidContextState> = (
  info: RapidFinishInfo<S>,
) => void | Promise<void>;
