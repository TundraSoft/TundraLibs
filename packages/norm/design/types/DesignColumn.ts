/**
 * @fileoverview The column type of the norm design file.
 * @module
 */
import type { DigestAlgorithm } from '../../definition/mod.ts';
import type { DesignCode } from './DesignCode.ts';
import type { DesignDefault } from './DesignDefault.ts';

/**
 * One column: the `Column` factory it uses (`use`), that factory's
 * parameters by name, then the chain flags.
 */
export type DesignColumn = {
  readonly name: string;
  /** A `Column` factory name, such as `varchar` or `ulid`. */
  readonly use: string;
  readonly length?: number;
  readonly size?: number;
  readonly precision?: number;
  readonly scale?: number;
  readonly values?:
    | readonly string[]
    | readonly number[]
    | { readonly bigint: readonly string[] };
  readonly algorithm?: DigestAlgorithm;
  readonly keyed?: boolean;
  readonly source?: string;
  readonly fn?: DesignCode;
  /** `Column.json(<code>)`: a Guardian object schema. */
  readonly schema?: DesignCode;
  /** `Column.json<shape>()`: TypeScript type text. */
  readonly shape?: string;
  readonly nullable?: boolean;
  readonly encrypt?: boolean;
  readonly hash?: boolean;
  readonly hidden?: boolean;
  readonly unfilterable?: boolean;
  readonly insertOnly?: boolean;
  readonly renamedFrom?: string;
  readonly comment?: string;
  readonly default?: DesignDefault;
  readonly defaultOnUpdate?: DesignDefault;
  readonly guard?: DesignCode;
  readonly beforeWrite?: DesignCode;
  readonly afterRead?: DesignCode;
};
