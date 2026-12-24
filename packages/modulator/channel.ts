/**
 * @fileoverview The event channel all modules share. {@link BaseModule}
 * publishes on it; {@link moduleEvents} gives the subscribing side.
 *
 * @module
 */

import { type EventCallback, Events } from '@tundralibs/utils';
import type { ModuleEventChannel, ModuleEventsOf } from './types/mod.ts';

class Channel extends Events {
  public publish(event: string, args: unknown[]): void {
    this._emitRaw(event, ...args);
  }

  public async publishSync(event: string, args: unknown[]): Promise<void> {
    await this._emitSync(event, ...args);
  }
}

const channel = new Channel();

// A separate object, so that a subscriber cannot reach the publishing methods.
const subscribers = Object.freeze({
  on(event: string, callback: EventCallback) {
    channel.on(event, callback);
    return subscribers;
  },
  off(event: string, callback: EventCallback) {
    // `Events.off` without one removes every subscriber's listeners.
    if (callback === undefined) {
      throw new TypeError(`off('${event}') needs the listener to remove`);
    }
    channel.off(event, callback);
    return subscribers;
  },
  once(event: string, callback: EventCallback) {
    channel.once(event, callback);
    return subscribers;
  },
});

/** Publishes for a module without awaiting listeners. */
export const publish = (event: string, args: unknown[]): void =>
  channel.publish(event, args);

/** Publishes for a module, awaiting each listener in turn. */
export const publishSync = (event: string, args: unknown[]): Promise<void> =>
  channel.publishSync(event, args);

/**
 * The channel every module publishes on, to subscribe by full event name,
 * `namespace:name:event`. There is one per copy of the package in a process.
 *
 * A listener that throws or rejects under `_emit` is reported to
 * `console.error` and the others still run. Under `_emitSync` the error reaches
 * the module that emitted and later listeners do not run.
 *
 * @typeParam M - The module classes to listen to, as a union. Without it any
 *   name is accepted.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule<{ added: (id: string) => void }> {
 *   public readonly namespace = 'demo';
 *   public readonly name = 'Notes';
 * }
 * moduleEvents<Notes>().on('demo:Notes:added', (id) => console.log(id));
 * ```
 */
export function moduleEvents<M = never>(): ModuleEventChannel<
  [M] extends [never] ? Record<string, EventCallback>
    : ModuleEventsOf<M> extends Record<string, EventCallback>
      ? ModuleEventsOf<M>
    : never
> {
  return subscribers as unknown as ReturnType<typeof moduleEvents<M>>;
}
