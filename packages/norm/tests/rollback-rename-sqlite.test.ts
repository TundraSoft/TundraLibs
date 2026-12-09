/**
 * Rolling back a rename moves the data back with the name.
 *
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

async function open() {
  const dbDir = await makeTempDir({ prefix: 'norm-rbr-db-' });
  const migDir = await makeTempDir({ prefix: 'norm-rbr-mig-' });
  const norm = new Norm({
    database: { dialect: 'sqlite', path: dbDir },
    secret: 'rollback-rename-secret',
  });
  await norm.connect();
  const close = async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  };
  return { norm, migDir, close };
}

describe('norm: rollback of a rename (live sqlite)', () => {
  it('a renamed column keeps its values', async () => {
    const { norm, migDir, close } = await open();
    try {
      const v1 = norm.use(Schema('App', {
        Users: Entity('users', {
          id: Column.integer(),
          displayName: Column.varchar(40).nullable(),
        }, { pk: ['id'] }),
      }));
      const v2 = norm.use(Schema('App', {
        Users: Entity('users', {
          id: Column.integer(),
          fullName: Column.varchar(40).nullable().renamedFrom('displayName'),
        }, { pk: ['id'] }),
      }));
      const m1 = new Migrator(v1, { dir: migDir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Users').insert({ id: 1, displayName: 'Ada' });
      const m2 = new Migrator(v2, { dir: migDir });
      await m2.snapshot();
      await m2.apply();
      await m2.rollback();
      asserts.assertEquals(
        (await v1.repo('Users').getByPK({ id: 1 })).data?.displayName,
        'Ada',
      );
    } finally {
      await close();
    }
  });

  it('a renamed primary-key column keeps its rows', async () => {
    const { norm, migDir, close } = await open();
    try {
      const v1 = norm.use(Schema('App', {
        Users: Entity('users', {
          id: Column.integer(),
          name: Column.varchar(40),
        }, { pk: ['id'] }),
      }));
      const v2 = norm.use(Schema('App', {
        Users: Entity('users', {
          uid: Column.integer().renamedFrom('id'),
          name: Column.varchar(40),
        }, { pk: ['uid'] }),
      }));
      const m1 = new Migrator(v1, { dir: migDir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Users').insert({ id: 7, name: 'Ada' });
      const m2 = new Migrator(v2, { dir: migDir });
      await m2.snapshot();
      await m2.apply();
      await m2.rollback();
      asserts.assertEquals(
        (await v1.repo('Users').getByPK({ id: 7 })).data?.name,
        'Ada',
      );
    } finally {
      await close();
    }
  });

  it('a renamed table under a new entity key keeps its rows', async () => {
    const { norm, migDir, close } = await open();
    try {
      const v1 = norm.use(Schema('App', {
        Users: Entity('users', {
          id: Column.integer(),
          name: Column.varchar(40),
        }, { pk: ['id'] }),
      }));
      const v2 = norm.use(Schema('App', {
        Members: Entity('members', {
          id: Column.integer(),
          name: Column.varchar(40),
        }, { pk: ['id'], renamedFrom: 'users' }),
      }));
      const m1 = new Migrator(v1, { dir: migDir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Users').insert({ id: 3, name: 'Ada' });
      const m2 = new Migrator(v2, { dir: migDir });
      await m2.snapshot();
      await m2.apply();
      asserts.assertEquals(
        (await v2.repo('Members').getByPK({ id: 3 })).data?.name,
        'Ada',
      );
      await m2.rollback();
      asserts.assertEquals(
        (await v1.repo('Users').getByPK({ id: 3 })).data?.name,
        'Ada',
      );
    } finally {
      await close();
    }
  });

  it('a renamed hashed column is still found by value', async () => {
    const { norm, migDir, close } = await open();
    try {
      const v1 = norm.use(Schema('App', {
        Users: Entity('users', {
          id: Column.integer(),
          email: Column.varchar(80).encrypt().hash(),
        }, { pk: ['id'] }),
      }));
      const v2 = norm.use(Schema('App', {
        Users: Entity('users', {
          id: Column.integer(),
          mail: Column.varchar(80).encrypt().hash().renamedFrom('email'),
        }, { pk: ['id'] }),
      }));
      const m1 = new Migrator(v1, { dir: migDir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Users').insert({ id: 1, email: 'ada@example.com' });
      const m2 = new Migrator(v2, { dir: migDir });
      await m2.snapshot();
      await m2.apply();
      await m2.rollback();
      const found = await v1.repo('Users').find({
        '@email': 'ada@example.com',
      });
      asserts.assertEquals(found.data.map((r) => r.id), [1]);
      asserts.assertEquals(found.data[0]?.email, 'ada@example.com');
    } finally {
      await close();
    }
  });
});
