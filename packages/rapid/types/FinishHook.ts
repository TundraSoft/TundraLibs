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
 * (registered with `app.onFinish`): setting one throws, and a promise the hook
 * returns is not waited for. A throw or a rejection is logged.
 */
export type RapidFinishHook<S extends RapidContextState = RapidContextState> = (
  info: RapidFinishInfo<S>,
) => void | Promise<void>;
