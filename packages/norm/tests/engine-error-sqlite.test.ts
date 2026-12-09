import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { describe, it } from '@tundralibs/compat/test';
import { EngineError as DriversEngineError } from '@tundralibs/drivers/errors';
import '@tundralibs/norm/engines/sqlite';
import { Column, EngineError, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

describe('norm: a database refusal is the EngineError norm exports', () => {
  it('a duplicate key rejects with EngineError DUPLICATE_KEY', async () => {
    const data = await makeTempDir();
    const dir = await makeTempDir();
    const norm = new Norm({ database: { dialect: 'sqlite', path: data } });
    const db = norm.use(Schema('E', {
      Users: Entity('ee_users', { id: Column.integer() }, { pk: ['id'] }),
    }));
    try {
      await norm.connect();
      const migrator = new Migrator(db, { dir });
      await migrator.snapshot();
      await migrator.apply();
      await db.repo('Users').insert({ id: 1 });
      const err = await asserts.assertRejects(
        () => db.repo('Users').insert({ id: 1 }),
        EngineError,
      );
      asserts.assertEquals(err.code, 'DUPLICATE_KEY');
      asserts.assertStrictEquals(EngineError, DriversEngineError);
    } finally {
      await norm.disconnect();
      await removeDir(data, { recursive: true });
      await removeDir(dir, { recursive: true });
    }
  });
});
