/**
 * `Norm.disconnect()` closes the read cache's cacher instances, for every
 * `use()` handle, and a later `connect()` works again (live SQLite).
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { Cacher } from '@tundralibs/cacher';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Users = Entity('cd_users', { id: Column.integer() }, {
  pk: ['id'],
  cache: 5,
});
const Teams = Entity('cd_teams', { id: Column.integer() }, {
  pk: ['id'],
  cache: 5,
});

describe('norm disconnect closes the read cache (live sqlite)', () => {
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-cache-disconnect-' }));
    return dirs[dirs.length - 1]!;
  };
  afterAll(async () => {
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('closes the instances of every handle; reads work after connect()', async () => {
    const norm = new Norm({
      name: 'cache-disconnect',
      database: { dialect: 'sqlite', path: await dir() },
      cache: { engine: 'MEMORY' },
    });
    const other = new Norm({
      name: 'cache-disconnect-other',
      database: { dialect: 'sqlite', path: await dir() },
      cache: { engine: 'MEMORY' },
    });
    const all = norm.use(Schema('All', { Users, Teams }));
    const users = norm.use(Schema('U', { Users }));
    const teams = norm.use(Schema('T', { Teams }));
    const theirs = other.use(Schema('U', { Users }));
    try {
      for (const [n, db] of [[norm, all], [other, theirs]] as const) {
        await n.connect();
        const mig = new Migrator(db, { dir: await dir() });
        await mig.snapshot();
        await mig.apply();
      }
      await users.repo('Users').find();
      await teams.repo('Teams').find();
      await theirs.repo('Users').find();
      const open = () =>
        ['cache-disconnect__Users', 'cache-disconnect__Teams'].filter((n) =>
          Cacher.hasInstance(n)
        ).length;
      asserts.assertEquals(open(), 2);

      await norm.disconnect();
      asserts.assertEquals(open(), 0);
      asserts.assert(
        Cacher.hasInstance('cache-disconnect-other__Users'),
        "another Norm's instance stays open",
      );

      await norm.connect();
      await users.repo('Users').insert({ id: 1 });
      asserts.assertEquals((await users.repo('Users').find()).data.length, 1);
      const hits: unknown[] = [];
      norm.on('cacheHit', (...args) => void hits.push(args));
      await users.repo('Users').find();
      asserts.assertEquals(hits.length, 1, 'cached again after reconnect');
    } finally {
      await norm.disconnect();
      await other.disconnect();
    }
    asserts.assertFalse(Cacher.hasInstance('cache-disconnect-other__Users'));
  });
});
