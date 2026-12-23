/**
 * @fileoverview {@link forwardEvents} — send chosen module events to the
 * clients connected to an app.
 *
 * @module
 */

import type { ModuleEmittedEvent, ModuleEvent } from '@tundralibs/modulator';
import type { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidContextState } from '../types/mod.ts';
import { ATTACHED } from './attached.ts';

/** Which events go where. */
export type ForwardEventsOptions = {
  /** The events to send. No other event leaves the server. */
  events: readonly Pick<ModuleEvent, 'name'>[];
  /**
   * A channel the app declared with `app.channel()`, or a function that
   * picks one for each event, such as one channel per tenant. Return
   * `undefined` to send nothing.
   */
  channel: string | ((event: ModuleEmittedEvent) => string | undefined);
  /**
   * What the clients get. The whole payload goes to every subscriber of the
   * channel, so leave out what some of them may not see.
   * @default `{ event: name, payload }`
   */
  data?: (event: ModuleEmittedEvent) => unknown;
};

/**
 * Publish module events on rapid's live channels. An event emitted in a unit
 * of work is sent once the unit is kept. Only events of this process are
 * heard; `app.pubsub()` carries them on to other processes.
 *
 * @returns A function that stops it.
 * @throws {RapidError} RAPID_CONFIG when no host is attached, or `channel`
 *   is a name the app did not declare.
 *
 * @example
 * ```ts ignore
 * app.channel('stock:acme', { authorize });
 * forwardEvents(app, {
 *   events: [StockMoved],
 *   channel: ({ caller }) => caller?.tenant && `stock:${caller.tenant}`,
 * });
 * ```
 */
export function forwardEvents<S extends RapidContextState>(
  app: Application<S>,
  { events, channel, data }: ForwardEventsOptions,
): () => void {
  if (!app.container.has(ATTACHED)) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'forwardEvents(): this app has no module host. Call it after modules() or routes()',
    });
  }
  const declared = (name: string): void => {
    if (app.channels.has(name)) return;
    throw new RapidError('RAPID_CONFIG', {
      message:
        `forwardEvents(): the app has no channel '${name}'. Declare it first: app.channel('${name}')`,
    });
  };
  if (typeof channel === 'string') declared(channel);
  const chosen = new Set(events.map(({ name }) => name));
  return app.container.dispense(ATTACHED).host.onEvent(async (event) => {
    if (!chosen.has(event.name)) return;
    const to = typeof channel === 'string' ? channel : channel(event);
    if (to === undefined) return;
    declared(to);
    await app.publish(
      to,
      data === undefined
        ? { event: event.name, payload: event.payload }
        : data(event),
    );
  });
}
