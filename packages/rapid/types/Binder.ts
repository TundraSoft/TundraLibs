/**
 * @fileoverview {@link RapidBinder} — one argument-binding descriptor:
 * WHERE a decorated method's parameter comes from, and how it is
 * validated on the way in.
 *
 * @module
 */

import type { RapidSchema } from './Schema.ts';

/** The extraction sources a binder can name. */
export type RapidBinderSource =
  | 'param'
  | 'payload'
  | 'query'
  | 'paging'
  | 'header'
  | 'cookie'
  | 'auth'
  | 'session'
  | 'connection'
  | 'config'
  | 'state'
  | 'surface'
  | 'clientAddress';

/**
 * One argument-binding descriptor, produced by the binder factories
 * (`param()`, `payload()`, `query()`, …). PURE DATA: the decorator
 * records it; extraction and validation run at MOUNT time, when the
 * module tier builds the per-transport closures. `T` is the value the
 * method parameter receives — the factories thread it so the bind
 * tuple drives the method's compile-time parameter types.
 */
export type RapidBinder<T = unknown> = {
  /** Where the value is extracted from. */
  source: RapidBinderSource;
  /** Key within the source (`param`/`header` need one). */
  name?: string;
  /**
   * Validator/transformer — a guardian schema or any function; its
   * return value IS what the method receives. Runs at mount-built
   * invocation time, never at decoration time.
   */
  validate?: (value: unknown) => T | Promise<T>;
  /**
   * The DOCUMENTATION half of a schema object passed to `payload(Schema)`,
   * `param(name, Schema)` or `query(Schema)` — read by the OpenAPI assembler
   * for the request body and parameters, never at invocation time.
   * Context-derived binders (`auth`, `session`, `cookie`, `connection`, …)
   * are not part of the request contract and never document.
   */
  schema?: Pick<RapidSchema, 'toOpenAPI' | 'toJSONSchema'>;
  /**
   * Keys of an object body the schema does not declare, and what each
   * surface does with them — set by `payload(Schema, { unknown })`.
   * Applied to the body before `validate`; off-HTTP (no surface) a key
   * the schema does not declare is always rejected.
   */
  unknownKeys?: {
    known: ReadonlySet<string>;
    api: 'drop' | 'reject';
    ui: 'drop' | 'reject';
  };
  /**
   * The surfaces where `validate` runs — set by `payload(Schema, { parse })`.
   * When present, the method receives a `RapidSurfacePayload`: the body
   * parsed where its surface is `true`, raw (after `unknownKeys`) where it
   * is `false`. Off-HTTP (no surface) counts as `api`.
   */
  parse?: { api: boolean; ui: boolean };
};
