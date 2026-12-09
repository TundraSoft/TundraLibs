/**
 * The read cache of a child table follows the rows the database changes
 * through a foreign-key action (live SQLite).
 *
 * @module
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
} from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Orgs = Entity('cf_orgs', { id: Column.integer() }, { pk: ['id'] });
const Members = Entity('cf_members', {
  id: Column.integer(),
  orgId: Column.integer().nullable(),
}, {
  pk: ['id'],
  cache: 5,
  fk: {
    Org: {
      model: 'Orgs',
      on: { orgId: 'id' },
      onDelete: 'SET_NULL',
      onUpdate: 'CASCADE',
    },
  },
});
const Badges = Entity('cf_badges', {
  id: Column.integer(),
  orgId: Column.integer(),
}, {
  pk: ['id'],
  cache: 5,
  fk: { Org: { model: 'Orgs', on: { orgId: 'id' } } },
});
const App = Schema('CacheFk', { Orgs, Members, Badges });

describe('norm read cache and foreign-key actions (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof App)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-cache-fk-' }));
    return dirs[dirs.length - 1]!;
  };
  const orgOfMember = async () =>
    (await db.repo('Members').find({ '@id': 1 })).data[0]!.orgId;

  beforeAll(async () => {
    norm = new Norm({
      name: 'cache-fk-sqlite',
      database: { dialect: 'sqlite', path: await dir() },
      cache: { engine: 'MEMORY' },
    });
    db = norm.use(App);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
  });

  beforeEach(async () => {
    await db.repo('Members').delete({ '@id': { $gte: 0 } });
    await db.repo('Badges').delete({ '@id': { $gte: 0 } });
    await db.repo('Orgs').delete({ '@id': { $gte: 0 } });
    await db.repo('Orgs').insert({ id: 1 });
    await db.repo('Members').insert({ id: 1, orgId: 1 });
    asserts.assertEquals(await orgOfMember(), 1); // now cached
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('a parent delete that nulls the child key is seen by the next read', async () => {
    await db.repo('Orgs').delete({ '@id': 1 });
    asserts.assertEquals(await orgOfMember(), null);
  });

  it('a parent key update that cascades is seen by the next read', async () => {
    await db.repo('Orgs').update({ id: 2 }, { '@id': 1 });
    asserts.assertEquals(await orgOfMember(), 2);
  });

  it('truncate({ cascade: true }) is seen by a table with no foreign-key action', async () => {
    await db.repo('Badges').insert({ id: 1, orgId: 1 });
    asserts.assertEquals((await db.repo('Badges').find()).data.length, 1);
    await db.repo('Orgs').truncate({ cascade: true });
    asserts.assertEquals((await db.repo('Badges').find()).data.length, 0);
  });
});
