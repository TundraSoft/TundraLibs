/**
 * @fileoverview {@link RapidBoundSocketOptions} — socket options with binders.
 *
 * @module
 */

import type { RapidBinds } from './Binds.ts';
import type { RapidSocketOptions } from './SocketOptions.ts';

/** {@link RapidSocketOptions} for a handler that takes bound arguments. */
export type RapidBoundSocketOptions<A extends readonly unknown[]> =
  & RapidSocketOptions
  & {
    /**
     * Where each argument comes from: `param()` reads a key of the frame's
     * payload, `payload()` the whole of it, `connection()` the upgrade.
     */
    bind: RapidBinds<A>;
  };
