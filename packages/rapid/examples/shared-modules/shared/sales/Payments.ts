/**
 * `sales.Payments`: what the payment provider calls.
 *
 * @module
 */

import { inject } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  Module,
  ModuleError,
  nothing,
} from '@tundralibs/modulator';
import { PAYMENT_SECRET } from '../ports.ts';
import { hmacVerify } from '../hmac.ts';
import { Orders } from './Orders.ts';
import { OrderId } from './schemas.ts';

const Paid = Guardian.object({ tenant: Guardian.string(), order: OrderId });

@Module({
  namespace: 'sales',
  name: 'Payments',
  description: 'Calls from the payment provider',
  asks: [Orders],
})
export class Payments extends BaseModule {
  private readonly __secret = inject(PAYMENT_SECRET);

  @AccessPoint({
    command: 'sales.payments.receive',
    open: true,
    // For the provider only: no agent tool, no command.
    unlisted: true,
    effect: 'change',
    summary: 'An order was paid for; the signature covers the exact body',
    input: {
      body: Guardian.string().maxLength(10_000),
      signature: Guardian.string(),
    },
    output: nothing(),
  })
  async receive(body: string, signature: string): Promise<void> {
    if (!await hmacVerify(this.__secret.value, body, signature)) {
      throw new ModuleError('UNPROVEN', 'BAD_SIGNATURE', 'Not signed by us');
    }
    const { tenant, order } = Paid.parse(JSON.parse(body));
    // The provider belongs to no shop; what it signed says which one.
    await this.askAsSystem(Orders, { tenant }).settle(order);
  }
}
