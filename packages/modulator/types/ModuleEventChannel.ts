import type { EventCallback } from '@tundralibs/utils';

/**
 * The subscribing side of the shared channel. `on`, `off` and `once` behave as
 * in `Events` of `@tundralibs/utils`, except that `off` needs the listener: the
 * channel is shared, so one subscriber cannot remove another's.
 *
 * @typeParam E - Map of full event names to callback signatures.
 */
export type ModuleEventChannel<E extends Record<string, EventCallback>> = {
  /** Adds a listener, or each listener of an array. */
  on<K extends keyof E>(
    event: K,
    callback: E[K] | E[K][],
  ): ModuleEventChannel<E>;
  /** Removes a listener, or each listener of an array. */
  off<K extends keyof E>(
    event: K,
    callback: E[K] | E[K][],
  ): ModuleEventChannel<E>;
  /** Adds a listener that fires at most once. */
  once<K extends keyof E>(
    event: K,
    callback: E[K] | E[K][],
  ): ModuleEventChannel<E>;
};
