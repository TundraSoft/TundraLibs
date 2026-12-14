/**
 * Type-level coverage for {@link Query}. Each `satisfies` is itself an
 * assertion: the suite fails to type-check if the query type rejects a
 * shape it is meant to accept. The translator call confirms the shape
 * reaches the output intact.
 *
 * @module types/query/Query.test
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { Query } from '../mod.ts';
import { MongoTranslator } from '../../translator/mod.ts';

describe('oql.types.Query', () => {
  it('takes CREATE_INDEX column lists kept as `as const` constants', () => {
    const COLUMNS = ['@tenant', '@code'] as const;
    const NULLABLE = ['@code'] as const;
    const query = {
      type: 'CREATE_INDEX',
      index: 'idx_tenant_code',
      table: 'orgs',
      columns: COLUMNS,
      unique: true,
      nullable: NULLABLE,
    } satisfies Query<'CREATE_INDEX'>;
    const { keys, options } = new MongoTranslator().createIndex(query).params;
    asserts.assertEquals(keys, { tenant: 1, code: 1 });
    asserts.assertEquals(
      Object.keys(options.partialFilterExpression as object),
      ['code'],
    );

    const unprefixed = {
      type: 'CREATE_INDEX',
      index: 'idx_code',
      table: 'orgs',
      // @ts-expect-error a read-only list still takes `@` identifiers only
      columns: ['code'] as const,
    } satisfies Query<'CREATE_INDEX'>;
    asserts.assert(unprefixed);
  });
});
