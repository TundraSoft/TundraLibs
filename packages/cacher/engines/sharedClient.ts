/**
 * @fileoverview Process-wide, reference-counted registry that lets Redis and
 * Memcached cacher instances with an identical connection share one drivers
 * engine instead of opening one each. Internal; not exported.
 *
 * @module
 */
import { isWorkers } from '@tundralibs/compat/runtime';
import type { EnginePoolOptions } from '@tundralibs/drivers';

/**
 * Pool a shared engine gets when the cacher options carry no `pool`. Without
 * one, drivers keeps a single connection, so the instances sharing it would
 * queue behind each other. `min: 1` keeps `init()` dialing the server, so an
 * unreachable server still fails there with `CONNECTION_FAILED`.
 */
export const DEFAULT_SHARED_POOL: EnginePoolOptions = { min: 1, max: 20 };

/**
 * Whether engines are shared. Not on Cloudflare Workers: a socket there
 * belongs to the request that opened it, so an engine opened while serving
 * one request cannot serve another.
 */
export const SHARE_CLIENTS: boolean = !isWorkers;

type SharedClient = { disconnect(): void | Promise<void> };

type SharedEntry = { refs: number; client: Promise<SharedClient> };

/**
 * Entries per cacher class, so a subclass that builds its client differently
 * (an overridden `_createClient`) never joins its parent's engine.
 */
const SHARED_CLIENTS = new WeakMap<object, Map<string, SharedEntry>>();

/**
 * Takes a reference on the engine registered under `owner` + `key`, opening
 * it with `open` when there is none. Concurrent calls for one key share one
 * `open`. A failed `open` is dropped from the registry, so the next call
 * retries.
 *
 * @param owner - The cacher class (`this.constructor`).
 * @param key - Identity of the connection: every option forwarded to the engine.
 * @param open - Creates and connects the engine.
 * @returns The shared engine.
 * @throws Whatever `open` throws.
 */
export async function acquireSharedClient<T extends SharedClient>(
  owner: object,
  key: string,
  open: () => Promise<T>,
): Promise<T> {
  let entries = SHARED_CLIENTS.get(owner);
  if (entries === undefined) {
    entries = new Map();
    SHARED_CLIENTS.set(owner, entries);
  }
  let entry = entries.get(key);
  if (entry === undefined) {
    const created: SharedEntry = { refs: 0, client: open() };
    const registry = entries;
    created.client.catch(() => {
      if (registry.get(key) === created) registry.delete(key);
    });
    registry.set(key, created);
    entry = created;
  }
  entry.refs++;
  try {
    return await entry.client as T;
  } catch (e) {
    entry.refs--;
    throw e;
  }
}

/**
 * Drops one reference taken by {@link acquireSharedClient}; the last one
 * removes the entry and disconnects the engine.
 *
 * @param owner - The cacher class the reference was taken with.
 * @param key - The key the reference was taken with.
 * @throws Whatever the engine's `disconnect()` throws.
 */
export async function releaseSharedClient(
  owner: object,
  key: string,
): Promise<void> {
  const entries = SHARED_CLIENTS.get(owner);
  const entry = entries?.get(key);
  if (entry === undefined || --entry.refs > 0) return;
  entries!.delete(key);
  await (await entry.client).disconnect();
}
