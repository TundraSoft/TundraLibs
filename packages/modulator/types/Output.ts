/**
 * @fileoverview {@link ModuleOutput} — an access point's declared answer.
 *
 * @module
 */

import type { ModuleSchema } from './Schema.ts';

/** Made by `one()`, `many()`, `page()`, `stream()`, `file()`, `link()` or `nothing()`. */
export type ModuleOutput<O = unknown> = {
  readonly kind:
    | 'one'
    | 'many'
    | 'page'
    | 'stream'
    | 'file'
    | 'link'
    | 'nothing';
  /** The schema of one row; absent for `file`, `link` and `nothing`. */
  readonly schema?: ModuleSchema;
  /** Carries `O` for the compiler; never set. */
  readonly _type?: O;
};
