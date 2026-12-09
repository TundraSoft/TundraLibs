/**
 * Filtering a VIEW by the plaintext of an `.encrypt().hash()` column:
 * rewritten to `<col>_hash` when the view selects it, refused with a
 * norm error when it does not.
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
  Norm,
  type NormDb,
  NormQueryError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Users = Entity('vh_users', {
  id: Column.integer(),
  email: Column.varchar(80).encrypt().hash(),
}, { pk: ['id'] });
const Bare = Entity('vh_bare', {
  id: Column.integer(),
  email: Column.varchar(80).encrypt().hash(),
}, {
  type: 'VIEW',
  query: {
    type: 'SELECT',
    table: 'vh_users',
    columns: ['id', 'email'],
    projection: { '@id': true, '@email': true },
  },
});
const WithHash = Entity('vh_with_hash', {
  id: Column.integer(),
  email: Column.varchar(80).encrypt().hash(),
  email_hash: Column.varchar(64),
}, {
  type: 'VIEW',
  query: {
    type: 'SELECT',
    table: 'vh_users',
    columns: ['id', 'email', 'email_hash'],
    projection: { '@id': true, '@email': true, '@email_hash': true },
  },
});
const App = Schema('ViewHash', { Users, Bare, WithHash });

describe('norm: hashed filter on a view (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof App)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-view-hash-' }));
    return dirs[dirs.length - 1]!;
  };

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'view-hash-secret',
    });
    db = norm.use(App);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Users').insert([
      { id: 1, email: 'ada@example.com' },
      { id: 2, email: 'bob@example.com' },
    ]);
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('a view that does not select the hash refuses the filter with a norm error', async () => {
    const err = await asserts.assertRejects(
      () => db.repo('Bare').find({ '@email': 'ada@example.com' }),
      NormQueryError,
      "does not select its 'email_hash' digest",
    );
    asserts.assertEquals(err.context.code, 'NON_FILTERABLE_COLUMN');
    // Reads through the view are unaffected.
    asserts.assertEquals(
      (await db.repo('Bare').find({ '@id': 2 })).data,
      [{ id: 2, email: 'bob@example.com' }],
    );
  });

  it('a view that selects the hash filters by plaintext', async () => {
    const found = await db.repo('WithHash').find({
      '@email': 'ada@example.com',
    });
    asserts.assertEquals(found.data.map((r) => [r.id, r.email]), [
      [1, 'ada@example.com'],
    ]);
  });
});
