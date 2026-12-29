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
 * (registered with `app.onFinish`). The hook sees the reply as read-only: the
 * compiler refuses an edit, and setting one throws. It is not a copy, so on a
 * socket code that casts the type away changes what the client gets.
 *
 * The reply does not wait for a promise the hook returns, but `app.stop()`
 * does, and so does the host whose `waitUntil` `app.fetch()` got. A throw or a
 * rejection is logged.
 */
export type RapidFinishHook<S extends RapidContextState = RapidContextState> = (
  info: RapidFinishInfo<S>,
) => void | Promise<void>;
