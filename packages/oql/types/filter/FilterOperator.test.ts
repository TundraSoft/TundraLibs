/**
 * Type-level and round-trip coverage for {@link FilterOperator}.
 *
 * Every `satisfies` in this file is itself an assertion: the suite
 * fails to type-check if the filter type rejects a shape it is meant
 * to accept. The translator calls then confirm the accepted shapes
 * reach SQL intact, so a type is never widened past what the runtime
 * supports.
 *
 * @module types/filter/FilterOperator.test
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { Query, QueryFilter } from '../mod.ts';
import { PostgresTranslator } from '../../translator/mod.ts';

type User = { id: number; email: string; status: string; createdAt: Date };

const pg = new PostgresTranslator();

/**
 * The translator's public surface takes the defaulted `Query`, whose
 * filter keys come from a catch-all index signature. A query written
 * against a declared schema is structurally narrower, so the cast is
 * only bridging the generic — the value is unchanged.
 */
const translate = (q: unknown) => pg.select(q as Query<'SELECT'>);

describe('oql.types.FilterOperator', () => {
  it('accepts a direct value as equality on a declared column', () => {
    const query = {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'email', 'status'],
      projection: { '@id': true, '@email': true },
      where: { '@status': 'active' },
    } satisfies Query<'SELECT', User>;

    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, 'WHERE "status" = :p_0:');
    asserts.assertEquals(params, { p_0: 'active' });
  });

  it('accepts direct values and operator objects side by side', () => {
    const cutoff = new Date('2024-01-01T00:00:00.000Z');
    const query = {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'email', 'status', 'createdAt'],
      projection: { '@id': true },
      where: {
        '@status': 'active',
        '@createdAt': { $gte: cutoff },
      },
    } satisfies Query<'SELECT', User>;

    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, '"status" = :p_0:');
    asserts.assertStringIncludes(sql, '"createdAt" >= :p_1:');
    asserts.assertEquals(params, { p_0: 'active', p_1: cutoff });
  });

  it('accepts a direct value on a numeric column', () => {
    const query = {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'email'],
      projection: { '@email': true },
      where: { '@id': 42 },
    } satisfies Query<'SELECT', User>;

    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, 'WHERE "id" = :p_0:');
    asserts.assertEquals(params, { p_0: 42 });
  });

  it('accepts a same-typed column reference as the value of =, <>, comparisons and BETWEEN — and rejects a mismatched type or an $in list of refs', () => {
    type Event = {
      id: number;
      createdAt: Date;
      updatedAt: Date;
      clicks: number;
      cap: number;
      label: string;
    };
    const query = {
      type: 'SELECT',
      table: 'events',
      columns: ['id', 'createdAt', 'updatedAt', 'clicks', 'cap', 'label'],
      projection: { '@id': true },
      where: {
        '@updatedAt': { $gt: '@createdAt' },
        '@clicks': { $between: [0, '@cap'] },
        '@cap': { $ne: '@clicks' },
        '@id': '@clicks',
      },
    } satisfies Query<'SELECT', Event>;
    const { sql } = translate(query);
    asserts.assertStringIncludes(sql, '"updatedAt" > "createdAt"');
    asserts.assertStringIncludes(sql, '"clicks" BETWEEN :p_0: AND "cap"');
    asserts.assertStringIncludes(sql, '"cap" <> "clicks"');
    asserts.assertStringIncludes(sql, '"id" = "clicks"');

    const mismatched = {
      type: 'SELECT',
      table: 'events',
      columns: ['id', 'createdAt', 'clicks'],
      projection: { '@id': true },
      // @ts-expect-error a Date column cannot compare against a number column
      where: { '@createdAt': { $gt: '@clicks' } },
    } satisfies Query<'SELECT', Event>;
    const listOfRefs = {
      type: 'SELECT',
      table: 'events',
      columns: ['id', 'clicks', 'cap'],
      projection: { '@id': true },
      // @ts-expect-error $in takes literals only (MongoDB cannot list columns)
      where: { '@clicks': { $in: ['@cap'] } },
    } satisfies Query<'SELECT', Event>;
    asserts.assert(mismatched && listOfRefs);
  });

  it('accepts ordered comparisons on a string column, and still rejects them on a boolean one', () => {
    type Account = { id: string; code: string; active: boolean };
    const query = {
      type: 'SELECT',
      table: 'accounts',
      columns: ['id', 'code', 'active'],
      projection: { '@id': true },
      where: {
        '@id': { $gt: '01J' },
        '@code': { $between: ['A', 'M'], $lte: '@id' },
      },
    } satisfies Query<'SELECT', Account>;
    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, '"id" > :p_0:');
    asserts.assertStringIncludes(sql, '"code" BETWEEN :p_1: AND :p_2:');
    asserts.assertStringIncludes(sql, '"code" <= "id"');
    asserts.assertEquals(params, { p_0: '01J', p_1: 'A', p_2: 'M' });

    const onBoolean = {
      type: 'SELECT',
      table: 'accounts',
      columns: ['id', 'active'],
      projection: { '@id': true },
      // @ts-expect-error a boolean column has no ordered comparison
      where: { '@active': { $gt: false } },
    } satisfies Query<'SELECT', Account>;
    const wrongType = {
      type: 'SELECT',
      table: 'accounts',
      columns: ['id', 'code'],
      projection: { '@id': true },
      // @ts-expect-error a string column does not compare against a number
      where: { '@code': { $gt: 1 } },
    } satisfies Query<'SELECT', Account>;
    asserts.assert(onBoolean && wrongType);
  });

  it('accepts a number wherever a bigint column takes a literal, and nowhere else', () => {
    type Counter = { id: number; visits: bigint; label: string };
    const query = {
      type: 'SELECT',
      table: 'counters',
      columns: ['id', 'visits', 'label'],
      projection: { '@id': true },
      where: {
        $and: [
          { '@visits': 0 },
          { '@visits': [1, 2n] },
          { '@visits': { $gt: 0, $ne: 5, $in: [7, 8n], $between: [1, 9n] } },
        ],
      },
    } satisfies Query<'SELECT', Counter>;
    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, '"visits" > :p_');
    asserts.assertEquals(
      new Set(Object.values(params)),
      new Set([0, 1, 2n, 5, 7, 8n, 9n]),
    );

    const bigintOnNumber = {
      type: 'SELECT',
      table: 'counters',
      columns: ['id'],
      projection: { '@id': true },
      // @ts-expect-error a number column stays a number: no bigint literal
      where: { '@id': { $gt: 1n } },
    } satisfies Query<'SELECT', Counter>;
    const numberOnString = {
      type: 'SELECT',
      table: 'counters',
      columns: ['id', 'label'],
      projection: { '@id': true },
      // @ts-expect-error only a bigint column widens to number
      where: { '@label': 1 },
    } satisfies Query<'SELECT', Counter>;
    asserts.assert(bigintOnNumber && numberOnString);
  });

  it('accepts the value operators as an object on a boolean column, and no others', () => {
    type Flag = { id: number; active: boolean | null };
    const query = {
      type: 'SELECT',
      table: 'flags',
      columns: ['id', 'active'],
      projection: { '@id': true },
      where: {
        $or: [
          { '@active': { $eq: true } },
          { '@active': { $ne: false } },
          { '@active': { $in: [true] } },
          { '@active': { $nin: [false] } },
          { '@active': { $null: false } },
        ],
      },
    } satisfies Query<'SELECT', Flag>;
    const { sql } = translate(query);
    asserts.assertStringIncludes(sql, '"active" = :p_');
    asserts.assertStringIncludes(sql, '"active" IS NOT NULL');

    const pattern = {
      type: 'SELECT',
      table: 'flags',
      columns: ['id', 'active'],
      projection: { '@id': true },
      // @ts-expect-error a boolean column has no pattern operator
      where: { '@active': { $like: 't%' } },
    } satisfies Query<'SELECT', Flag>;
    const wrongValue = {
      type: 'SELECT',
      table: 'flags',
      columns: ['id', 'active'],
      projection: { '@id': true },
      // @ts-expect-error the value is still checked against the column
      where: { '@active': { $eq: 1 } },
    } satisfies Query<'SELECT', Flag>;
    asserts.assert(pattern && wrongValue);
  });

  it('accepts a Uint8Array column: a direct value, a list, the value and ordering operators, but no pattern', () => {
    type File = { id: number; hash: Uint8Array };
    const bytes = new Uint8Array([1, 2]);
    const query = {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'hash'],
      projection: { '@id': true },
      where: {
        $or: [
          { '@hash': bytes },
          { '@hash': [bytes] },
          { '@hash': { $eq: bytes, $ne: bytes, $in: [bytes], $nin: [bytes] } },
          { '@hash': { $gt: bytes, $between: [bytes, bytes] } },
        ],
      },
    } satisfies Query<'SELECT', File>;
    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, '"hash" = :p_0:');
    asserts.assertEquals(Object.values(params), [bytes]);

    const pattern = {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'hash'],
      projection: { '@id': true },
      // @ts-expect-error bytes have no pattern operator
      where: { '@hash': { $like: 'a%' } },
    } satisfies Query<'SELECT', File>;
    const untyped: QueryFilter = { '@hash': bytes };
    asserts.assert(pattern && untyped);
  });

  it('type-checks a filter over 3,000 joined columns', () => {
    // The per-key clause once recomputed the concrete keys for every
    // key, and about 1,600 columns hit the instantiation limit (TS2589).
    type D = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
    type Joined = {
      [C in `c${D}` | `d${'0' | '1' | '2' | '3' | '4'}`]: string;
    };
    type Wide = { id: number } & { [A in `R${'0' | '1'}${D}${D}`]: Joined };
    const where = {
      '@id': 1,
      '@R199.@d4': { $like: 'b%' },
    } satisfies QueryFilter<Wide>;
    // @ts-expect-error a column no joined table has is still refused
    const unknownColumn = { '@R199.@d5': 'a' } satisfies QueryFilter<Wide>;
    asserts.assert(where && unknownColumn);
  });

  it('accepts a filter kept as an `as const` constant', () => {
    type Account = { id: number; code: string; status: 'ACTIVE' | 'CLOSED' };
    const OPEN = ['ACTIVE'] as const;
    const where = {
      $or: [
        { '@status': { $in: OPEN } },
        { $and: [{ '@code': ['A', 'B'] }, { '@id': { $between: [1, 9] } }] },
        { '@status': { $nin: OPEN } },
      ],
    } as const;
    const query = {
      type: 'SELECT',
      table: 'accounts',
      columns: ['id', 'code', 'status'],
      projection: { '@id': true },
      where,
    } satisfies Query<'SELECT', Account>;
    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, '"id" BETWEEN');
    asserts.assertEquals(Object.values(params), ['ACTIVE', 'A', 'B', 1, 9]);

    const BAD = ['OPEN'] as const;
    const wrongMember = {
      type: 'SELECT',
      table: 'accounts',
      columns: ['id', 'status'],
      projection: { '@id': true },
      // @ts-expect-error a read-only list is still checked against the column
      where: { '@status': { $in: BAD } },
    } satisfies Query<'SELECT', Account>;
    asserts.assert(wrongMember);
  });

  it('still accepts operator objects on a query with no declared schema', () => {
    // Regression guard for the catch-all fallback: a query built
    // against the defaulted `TableType` has no concrete column keys,
    // so `FilterOperator` keeps its index signature. Dropping it
    // unconditionally would reject every filter key here.
    const query = {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'status'],
      projection: { '@id': true },
      where: { '@status': { $eq: 'active' } },
    } satisfies Query<'SELECT'>;

    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, 'WHERE "status" = :p_0:');
    asserts.assertEquals(params, { p_0: 'active' });
  });

  it('accepts a direct value nested inside $and / $or', () => {
    const query = {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'email', 'status'],
      projection: { '@id': true },
      where: {
        $or: [
          { '@status': 'active' },
          { '@email': 'root@example.com' },
        ],
      },
    } satisfies Query<'SELECT', User>;

    const { sql, params } = translate(query);
    asserts.assertStringIncludes(sql, '"status" = :p_0:');
    asserts.assertStringIncludes(sql, '"email" = :p_1:');
    asserts.assertEquals(params, {
      p_0: 'active',
      p_1: 'root@example.com',
    });
  });
});
