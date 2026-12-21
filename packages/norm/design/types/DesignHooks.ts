/**
 * @fileoverview The `hooks` option type of the norm design file.
 * @module
 */
import type { DesignCode } from './DesignCode.ts';

/** Whole-row hooks. A VIEW or QUERY takes `afterRead` only. */
export type DesignHooks = {
  readonly beforeInsert?: DesignCode;
  readonly beforeUpdate?: DesignCode;
  readonly afterRead?: DesignCode;
  readonly beforeDelete?: DesignCode;
};
