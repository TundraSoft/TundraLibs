/**
 * What every module that uses the database extends.
 *
 * @module
 */

import { BaseModule, ModuleError } from '@tundralibs/modulator';
import type { ShopDb } from './models/mod.ts';

export abstract class ShopModule extends BaseModule {
  /**
   * The rows of the caller's tenant and of no other, in the unit of work when
   * one is open. The only way to the database a module has.
   */
  protected get db() {
    return this.unit<ShopDb>()!.scope({ '@tenant': this.tenant });
  }

  protected get tenant(): string {
    const tenant = this.caller?.tenant;
    if (tenant !== undefined) return tenant;
    throw new ModuleError('UNPROVEN', 'TENANT_REQUIRED', 'Say which shop');
  }
}
