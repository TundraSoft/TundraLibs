/**
 * Two projected values under one output key on a REAL engine (SQLite,
 * offline): refused while the projection is validated, before a query
 * is built or sent.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  Entity,
  type FindOptions,
  Norm,
  type NormDb,
  NormQueryError,
  Schema,
  use,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Owners = Entity('pc_owners', {
  id: Column.integer(),
  name: Column.varchar(20),
  card: Column.varchar(20).hidden(),
  last4: Column.mask('card', (v: string) => v.slice(-4)),
}, { pk: ['id'] });
const Pets = Entity('pc_pets', {
  id: Column.integer(),
  ownerId: Column.integer(),
  name: Column.varchar(20),
}, {
  pk: ['id'],
  fk: { Owner: { model: 'Owners', on: { ownerId: 'id' }, reverseAs: 'Pets' } },
});

function registry() {
  return use(Schema('ProjectionCollision', { Owners, Pets }));
}

describe('norm projection output keys (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';
  let queries = 0;
  /** A read whose options the projection types would refuse. */
  const read = (options: FindOptions) =>
    (db.repo('Owners').find as (
      filter: undefined,
      options: FindOptions,
    ) => Promise<{ data: Record<string, unknown>[] }>)(undefined, options);

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-projection-collision-db-' });
    migDir = await makeTempDir({ prefix: 'norm-projection-collision-mig-' });
    norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    db = norm.use(Schema('ProjectionCollision', { Owners, Pets }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Owners').insert({ id: 1, name: 'ann', card: '11112222' });
    await db.repo('Pets').insert({ id: 7, ownerId: 1, name: 'rex' });
    norm.on('query', () => void queries++);
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  for (
    const [what, options, code] of [
      ['two columns renamed to one key', {
        project: { '@id': 'x', '@name': 'x' },
      }, 'INVALID_PROJECTION'],
      ['a column renamed onto a projected column', {
        project: { '@id': 'name', '@name': true },
      }, 'INVALID_PROJECTION'],
      ['a column renamed onto a mask', {
        project: { '@id': 'last4', '@last4': true },
      }, 'INVALID_PROJECTION'],
      ['a mask renamed onto a column', {
        project: { '@name': true, '@last4': 'name' },
      }, 'INVALID_PROJECTION'],
      ['a column renamed onto a relation', {
        project: { '@id': 'Pets', '@Pets': true },
      }, 'INVALID_PROJECTION'],
      ['a relation renamed onto a column', {
        project: { '@id': true, '@Pets': 'id' },
      }, 'INVALID_PROJECTION'],
      ['two relation columns renamed to one key', {
        project: { '@id': true, '@Pets': { '@id': 'x', '@name': 'x' } },
      }, 'INVALID_PROJECTION'],
      ['a column renamed onto an aggregate', {
        project: { '@name': 'n' },
        aggregates: { n: { fn: 'COUNT', column: '@id' } },
      }, 'AGGREGATE_MISUSE'],
    ] as Array<[string, FindOptions, string]>
  ) {
    it(`refuses ${what} before any query is sent`, async () => {
      const before = queries;
      const err = await asserts.assertRejects(
        () => read(options),
        NormQueryError,
      );
      asserts.assertEquals(err.context.code, code);
      asserts.assertEquals(queries, before);
    });
  }

  it('fetches a hidden mask source beside a column renamed to its name', async () => {
    const rows = (await read({
      project: { '@name': 'card', '@last4': true },
    })).data;
    asserts.assertEquals(rows, [{ card: 'ann', last4: '2222' }]);
  });

  it('still lets a mask take the key of its own hidden source', async () => {
    const rows = (await read({ project: { '@id': true, '@last4': 'card' } }))
      .data;
    asserts.assertEquals(rows, [{ id: 1, card: '2222' }]);
  });
});
