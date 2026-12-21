/**
 * @fileoverview The keys every entity kind of the norm design file has.
 * @module
 */
import type { DesignCache } from './DesignCache.ts';
import type { DesignColumn } from './DesignColumn.ts';
import type { DesignImport } from './DesignImport.ts';

/** The keys shared by TABLE, VIEW and QUERY entities. */
export type DesignEntityCommon = {
  /** The name used in code: export, file name, registry key, FK target. */
  readonly key: string;
  /** The table or view name in the database. */
  readonly name: string;
  readonly comment?: string;
  readonly columns: readonly DesignColumn[];
  readonly defaultPageSize?: number;
  readonly cache?: DesignCache;
  readonly imports?: readonly DesignImport[];
};
