/**
 * The module host, put together the same way in every process.
 *
 * @module
 */

import { Doctor, type DoctorContainer } from '@tundralibs/doctor';
import {
  createHost,
  type ModuleClass,
  type ModuleHost,
  type ModuleHostOptions,
} from '@tundralibs/modulator';
import { Pricing, Products, Stock } from './catalog/mod.ts';
import { DATA_DIR, openDatabase, transactions } from './database.ts';
import { fileStore } from './files.ts';
import type { ShopDb } from './models/mod.ts';
import { Audit, Notifications, Reports } from './platform/mod.ts';
import {
  FILES,
  type FileStore,
  PAYMENT_SECRET,
  SENDER,
  type Sender,
  TENANTS,
} from './ports.ts';
import { Orders, Payments } from './sales/mod.ts';

/** The tenants. A real shop would keep them in a table. */
export const SHOPS: readonly string[] = ['north', 'south'];

/** What an app brings to the shared modules. */
export type Shop = { db: ShopDb; files: FileStore; sender: Sender };

/** A demo value. The provider would give each shop its own. */
export const DEMO_PAYMENT_SECRET = 'demo-payment-secret';

/** The demo's own data, and what closes it. */
export async function openShop(
  sender: Sender,
  dir: string = DATA_DIR,
): Promise<Shop & { close: () => Promise<void> }> {
  return {
    ...await openDatabase(dir),
    files: fileStore(`${dir}/files`),
    sender,
  };
}

type ShopHostOptions =
  & Pick<ModuleHostOptions, 'app' | 'paging' | 'onRun' | 'onFailure'>
  & {
    container?: DoctorContainer;
    /** The app's own modules, after the shared ones. */
    modules?: readonly ModuleClass[];
  };

export function shopHost(
  { db, files, sender }: Shop,
  { container = Doctor.createContainer(), modules = [], ...rest }:
    ShopHostOptions = {},
): ModuleHost {
  container.stock(TENANTS, SHOPS);
  container.stock(FILES, files);
  container.stock(SENDER, sender);
  container.stock(PAYMENT_SECRET, { value: DEMO_PAYMENT_SECRET });
  return createHost({
    // Notifications first, so that it stops last and still sends.
    modules: [
      Notifications,
      Audit,
      Pricing,
      Products,
      Stock,
      Orders,
      Payments,
      Reports,
      ...modules,
    ],
    container,
    unitOfWork: transactions(db),
    ...rest,
  });
}
