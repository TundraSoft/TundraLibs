/**
 * The `<col>_hash` sibling of a `.hidden()` column is hidden with it.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Users = Entity('hh_users', {
  id: Column.integer(),
  email: Column.varchar(80).encrypt().hash().hidden(),
  phone: Column.varchar(20).encrypt().hash(),
}, { pk: ['id'] });
const App = Schema('HiddenHash', { Users });

describe('norm: hash sibling of a hidden column (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof App)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-hidden-hash-' }));
    return dirs[dirs.length - 1]!;
  };

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'hidden-hash-secret',
    });
    db = norm.use(App);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Users').insert({
      id: 1,
      email: 'ada@example.com',
      phone: '555-0100',
    });
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('a default read returns neither the hidden column nor its hash', async () => {
    const row = (await db.repo('Users').getByPK({ id: 1 })).data!;
    asserts.assertEquals(Object.keys(row).sort(), [
      'id',
      'phone',
      'phone_hash',
    ]);
    // @ts-expect-error the hidden column's hash is not in the default row type
    void row.email_hash;
  });

  it('the hidden column still filters by value, and its hash can be projected', async () => {
    const found = await db.repo('Users').find({ '@email': 'ada@example.com' }, {
      project: { '@id': true, '@email_hash': true },
    });
    asserts.assertEquals(found.data.length, 1);
    asserts.assertMatch(String(found.data[0]!.email_hash), /^[0-9a-f]{64}$/);
  });
});
