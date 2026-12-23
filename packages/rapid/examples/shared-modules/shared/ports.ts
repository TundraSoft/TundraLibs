/**
 * What the shared modules `inject()`. Every app chooses what stands behind.
 *
 * @module
 */

import { label } from '@tundralibs/doctor';

/** The shops a job goes through. */
export const TENANTS = label<readonly string[]>('Tenants');

/** Sends a line of text to whoever this app tells. */
export type Sender = { send(text: string): void | Promise<void> };
export const SENDER = label<Sender>('Sender');

/** Files kept outside the database. */
export type FileStore = {
  put(key: string, body: AsyncIterable<Uint8Array>): Promise<void>;
  get(key: string): Promise<AsyncIterable<Uint8Array>>;
  /** An address anyone can fetch `key` from until `expiresAt`. */
  link(key: string, expiresAt: Date): Promise<string>;
};
export const FILES = label<FileStore>('FileStore');

/** What the payment provider signs its calls with. */
export const PAYMENT_SECRET = label<{ value: string }>('PaymentSecret');
