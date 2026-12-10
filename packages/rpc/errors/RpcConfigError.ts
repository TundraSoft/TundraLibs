/**
 * @fileoverview {@link RpcConfigError} — raised at construction
 * time when Server / Client options are invalid.
 *
 * @module
 */

import { RpcError } from './Base.ts';

/**
 * Thrown by `Server`/`Client` constructors when configuration is
 * invalid (missing required field, wrong type, …). Distinct from
 * runtime / state errors so consumers can fail fast on bad config
 * without conflating with operational issues.
 */
export class RpcConfigError extends RpcError {
  /** `'RpcConfigError'` for a RpcConfigError itself, as a literal a bundler cannot rename. */
  override name: string = this.constructor === RpcConfigError
    ? 'RpcConfigError'
    : this.constructor.name;
}
