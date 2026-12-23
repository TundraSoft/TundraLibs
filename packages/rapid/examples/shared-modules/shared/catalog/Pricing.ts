/**
 * `catalog.Pricing`: what a price may be.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  Module,
  ModuleError,
  one,
} from '@tundralibs/modulator';

const LIMIT = 5000;

const refuse = (code: string, message: string): never => {
  throw new ModuleError('INVALID', code, message, {
    fields: { price: message },
  });
};

@Module({
  namespace: 'catalog',
  name: 'Pricing',
  description: 'What a price may be',
})
export class Pricing extends BaseModule {
  @AccessPoint({
    command: 'catalog.pricing.quote',
    open: true,
    effect: 'read',
    summary: 'Check a price and give it in cents',
    input: { price: Guardian.number() },
    output: one(Guardian.number()),
  })
  async quote(price: number): Promise<number> {
    const cents = Math.round(price * 100);
    if (price <= 0) refuse('PRICE_NOT_POSITIVE', 'Must be more than 0');
    if (Math.abs(cents - price * 100) > 1e-6) {
      refuse('PRICE_NOT_WHOLE_CENTS', 'Use at most two decimals');
    }
    if (price > LIMIT) {
      refuse('PRICE_ABOVE_LIMIT', `Cannot be above ${LIMIT}`);
    }
    return await Promise.resolve(cents);
  }
}
