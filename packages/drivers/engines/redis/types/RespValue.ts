/**
 * A parsed RESP reply.
 *
 * @module
 */

import type { RespError } from '../resp.ts';

/**
 * A successfully-parsed RESP frame, as {@link RedisEngine.eval} and
 * {@link RedisEngine.multi} return it. `kind` lets callers branch without
 * `instanceof`.
 */
export type RespValue =
  | { kind: 'string'; value: string }
  | { kind: 'error'; value: RespError }
  // RESP `:`-integers are 64-bit on the wire. Values within the JS
  // safe-integer range come back as `number` (the common case — small
  // counters, TTLs); values beyond ±(2^53−1) come back as `bigint` so a
  // large `INCR`/`BITCOUNT`/`MEMORY USAGE` result is never silently
  // rounded. See `_parseInteger`.
  | { kind: 'integer'; value: number | bigint }
  | { kind: 'bigint'; value: bigint }
  | { kind: 'double'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'null'; value: null }
  | { kind: 'bulk'; value: string | null }
  | { kind: 'verbatim'; value: string; format: string }
  | { kind: 'array'; value: RespValue[] | null }
  | { kind: 'set'; value: RespValue[] }
  | { kind: 'map'; value: Array<[RespValue, RespValue]> }
  | { kind: 'push'; value: RespValue[] };
