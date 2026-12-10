/**
 * A column rename on a REAL MongoDB moves the field in every document,
 * and a rename that fails midway completes when `apply()` runs again.
 * Skipped when the server in `packages/norm/.env` is unreachable; with
 * `LIVE_DB_REQUIRED=true` that fails the run instead.
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/mongo';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_mongo_rename`;
const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || 'admin',
};
const COLLECTION = 'mr_mr_users';
const EMAILS = ['a@x.io', 'b@x.io', 'c@x.io'];

const UsersV1 = Entity('mr_users', {
  id: Column.integer(),
  email: Column.varchar(80),
}, { pk: ['id'], dbSchema: 'mr', unique: { email: ['email'] } });
const UsersV2 = Entity('mr_users', {
  id: Column.integer(),
  emailAddress: Column.varchar(80).renamedFrom('email'),
}, { pk: ['id'], dbSchema: 'mr', unique: { email: ['emailAddress'] } });

/** Version 1 with three users applied; version 2, the rename, snapshotted
 * but not applied. */
async function renamePending(norm: Norm, dir: string) {
  const v1 = norm.use(Schema('App', { Users: UsersV1 }));
  const m1 = new Migrator(v1, { dir });
  await m1.snapshot();
  await m1.apply();
  for (const [i, email] of EMAILS.entries()) {
    await v1.repo('Users').insert({ id: i + 1, email });
  }
  const v2 = norm.use(Schema('App', { Users: UsersV2 }));
  const m2 = new Migrator(v2, { dir });
  await m2.snapshot();
  return { v1, m1, v2, m2 };
}

const admin = new MongoEngine('norm-mongo-rename-live-admin', {
  ...MONGO,
  database: DATABASE,
});
let up = false;
try {
  await admin.connect();
  up = await admin.ping();
} catch {
  up = false;
}

if (!up) {
  await admin.disconnect().catch(() => {});
  const why = `mongo at ${MONGO.host}:${MONGO.port} unreachable`;
  describe('norm.mongo-rename-live', () => {
    it(`SKIPPED — ${why}`, () => requireLive(why));
  });
} else {
  describe('norm.mongo-rename-live', () => {
    afterAll(async () => {
      await (await admin.db()).dropDatabase();
      await admin.disconnect();
    });

    const open = async () => {
      await (await admin.db()).dropDatabase();
      const dir = await makeTempDir({ prefix: 'norm-mongo-rename-' });
      const norm = new Norm({
        database: { dialect: 'mongo', ...MONGO, database: DATABASE },
      });
      return {
        dir,
        norm,
        close: async () => {
          await norm.disconnect();
          await removeDir(dir, { recursive: true });
        },
      };
    };
    const uniqueKeys = async () =>
      (await (await admin.db()).collection(COLLECTION).indexes())
        .filter((i) => i.unique && i.name !== '_pk')
        .map((i) => i.key);

    it('moves the values to the new field, enforces the unique index, and rolls back', async () => {
      const { dir, norm, close } = await open();
      try {
        const { v1, v2, m2 } = await renamePending(norm, dir);
        await m2.apply();
        const rows = (await v2.repo('Users').find(undefined, {
          orderBy: { '@id': 'ASC' },
        }))
          .data!;
        asserts.assertEquals(rows.map((r) => r.emailAddress), EMAILS);
        const docs = await (await admin.db()).collection(COLLECTION).find({})
          .toArray();
        asserts.assertEquals(docs.filter((d) => 'email' in d), []);
        asserts.assertEquals(await uniqueKeys(), [{ emailAddress: 1 }]);
        await asserts.assertRejects(() =>
          v2.repo('Users').insert({ id: 4, emailAddress: EMAILS[0]! })
        );

        await m2.rollback();
        const back = (await v1.repo('Users').find(undefined, {
          orderBy: { '@id': 'ASC' },
        }))
          .data!;
        asserts.assertEquals(back.map((r) => r.email), EMAILS);
        asserts.assertEquals(await uniqueKeys(), [{ email: 1 }]);
      } finally {
        await close();
      }
    });

    it('a rename that fails midway completes when apply() runs again', async () => {
      const { dir, norm, close } = await open();
      try {
        const { v2, m2 } = await renamePending(norm, dir);
        // The third document refuses to lose `email`: the first two are
        // renamed before the update stops.
        const mdb = await admin.db();
        await mdb.command({
          collMod: COLLECTION,
          validator: {
            $or: [{ id: { $ne: 3 } }, { email: { $exists: true } }],
          },
        });
        await asserts.assertRejects(() => m2.apply());
        const half = await mdb.collection(COLLECTION).find({}, {
          sort: { id: 1 },
        }).toArray();
        asserts.assertEquals(half.map((d) => 'email' in d), [
          false,
          false,
          true,
        ]);
        asserts.assertEquals((await m2.status()).dbVersion, 1);

        await mdb.command({ collMod: COLLECTION, validator: {} });
        await m2.apply();
        asserts.assertEquals((await m2.status()).dbVersion, 2);
        const rows = (await v2.repo('Users').find(undefined, {
          orderBy: { '@id': 'ASC' },
        }))
          .data!;
        asserts.assertEquals(rows.map((r) => r.emailAddress), EMAILS);
        asserts.assertEquals(await uniqueKeys(), [{ emailAddress: 1 }]);
        asserts.assertEquals(
          await mdb.collection('_norm_migration_progress').countDocuments(),
          0,
        );
      } finally {
        await close();
      }
    });
  });
}
