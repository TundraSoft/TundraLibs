/**
 * @fileoverview The design types against norm's option types: every key
 * of the TABLE, VIEW and QUERY options, a foreign key, `temporal`,
 * `audit` and the hooks has a design key of the same name, and the
 * design adds none norm lacks. Checked by the compiler: a new norm
 * option fails `deno test`'s and `deno task check`'s type-check here.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type {
  AnyColumnBuilder,
  AuditTableOptions,
  EntityQueryOptions,
  EntityTableOptions,
  EntityViewOptions,
  ForeignKeyDef,
  ReadHooks,
  TableHooks,
  TemporalTableOptions,
} from '../definition/mod.ts';
import type {
  DesignAudit,
  DesignForeignKey,
  DesignHooks,
  DesignQueryEntity,
  DesignTableEntity,
  DesignTemporal,
  DesignViewEntity,
} from './types/mod.ts';

type C = Record<string, AnyColumnBuilder>;

/** `true` only when `A` and `B` hold the same keys. */
type SameKeys<A, B> =
  [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never]
    ? true
    : {
      onlyInNorm: Exclude<keyof A, keyof B>;
      onlyInDesign: Exclude<keyof B, keyof A>;
    };

/** The keys of a design entity that describe the call, not its options. */
type CallKeys = 'key' | 'name' | 'columns' | 'imports';
type ViewFk = NonNullable<DesignViewEntity['fk']>[number];

const COVERAGE: {
  table: SameKeys<EntityTableOptions<C>, Omit<DesignTableEntity, CallKeys>>;
  view: SameKeys<EntityViewOptions<C>, Omit<DesignViewEntity, CallKeys>>;
  query: SameKeys<EntityQueryOptions<C>, Omit<DesignQueryEntity, CallKeys>>;
  fk: SameKeys<ForeignKeyDef<C>, Omit<DesignForeignKey, 'alias'>>;
  viewFk: SameKeys<
    Omit<ForeignKeyDef<C>, 'onDelete' | 'onUpdate'>,
    Omit<ViewFk, 'alias'>
  >;
  temporal: SameKeys<TemporalTableOptions<C>, DesignTemporal>;
  audit: SameKeys<AuditTableOptions<C>, DesignAudit>;
  hooks: SameKeys<TableHooks<C>, DesignHooks>;
  readHooks: SameKeys<
    ReadHooks<C>,
    NonNullable<DesignViewEntity['hooks']>
  >;
} = {
  table: true,
  view: true,
  query: true,
  fk: true,
  viewFk: true,
  temporal: true,
  audit: true,
  hooks: true,
  readHooks: true,
};

describe('norm.design types', () => {
  it('cover every option key norm declares (a type-check failure otherwise)', () => {
    asserts.assert(Object.values(COVERAGE).every((v) => v === true));
  });
});
