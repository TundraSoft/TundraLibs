/**
 * @fileoverview The `audit` option type of the norm design file.
 * @module
 */
import type { DesignColumn } from './DesignColumn.ts';

/** A TABLE's `audit` option. `AuditPK` is a column without a `name`. */
export type DesignAudit = {
  readonly name: string;
  readonly AuditPK?: Omit<DesignColumn, 'name'>;
  readonly EffectiveFromColumn?: string;
  readonly EffectiveToColumn?: string;
  readonly asOfColumn?: string;
  readonly sentinel?: string;
};
