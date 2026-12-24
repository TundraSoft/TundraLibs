/**
 * @fileoverview The emitter a {@link ModuleManager} owns, and the key under
 * which {@link BaseModule} reaches it. Neither is exported from the package, so
 * subscribers cannot publish.
 *
 * @module
 */

import { Events } from '@tundralibs/utils';

/** Key of a manager's {@link Emitter}. */
export const EMITTER: unique symbol = Symbol('modulator.emitter');

/** `Events`, with the publishing side opened to the package. */
export class Emitter extends Events {
  public publish(event: string, args: unknown[]): void {
    this._emitRaw(event, ...args);
  }

  public async publishSync(event: string, args: unknown[]): Promise<void> {
    await this._emitSync(event, ...args);
  }
}
