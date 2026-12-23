/**
 * `platform.Notifications`: tells people about new and expired products and
 * new orders, through whatever sender the app stocks. Messages wait a moment
 * and go out together; stopping the host sends what is left.
 *
 * @module
 */

import { inject } from '@tundralibs/doctor';
import {
  BaseModule,
  Module,
  type ModuleEventInfo,
  OnKept,
} from '@tundralibs/modulator';
import { ProductCreated, ProductExpired } from '../catalog/mod.ts';
import { OrderPlaced } from '../sales/mod.ts';
import { SENDER } from '../ports.ts';

const WAIT_MS = 100;

@Module({
  namespace: 'platform',
  name: 'Notifications',
  description: 'Tells people about products and orders',
})
export class Notifications extends BaseModule {
  private readonly __sender = inject(SENDER);
  private readonly __waiting: string[] = [];
  private readonly __timer: { id?: ReturnType<typeof setTimeout> } = {};

  /** Once the change is kept: a message cannot be taken back. */
  @OnKept(ProductCreated, ProductExpired, OrderPlaced)
  hear(
    { subject }: { subject: string },
    { name, caller, raisedFrom }: ModuleEventInfo,
  ): void {
    const who = (raisedFrom ?? caller)?.id;
    this.__waiting.push(`${caller?.tenant}: ${name} ${subject}, by ${who}`);
    this.__timer.id ??= setTimeout(() => void this.__flush(), WAIT_MS);
  }

  protected override async _stop(): Promise<void> {
    await this.__flush();
  }

  private async __flush(): Promise<void> {
    clearTimeout(this.__timer.id);
    delete this.__timer.id;
    for (const text of this.__waiting.splice(0)) {
      await this.__sender.send(text);
    }
  }
}
