/**
 * A rebuild on a REAL MongoDB writes every document with a renamed
 * column under its new name, in both the structural copy and the
 * transforming copy. Skipped when the server is unreachable; with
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
const DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_mongo_rebuild_rename`;
const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || 'admin',
};
const COLLECTION = 'rb_items';
const NOTES = ['n1', 'n2', 'n3'];

const ItemsV1 = Entity('rb_items', {
  id: Column.integer(),
  label: Column.varchar(40),
  note: Column.varchar(40),
}, { pk: ['id'] });
/** The key column is renamed: a primary-key change, so a rebuild. */
const ItemsKeyRenamed = Entity('rb_items', {
  uid: Column.integer().renamedFrom('id'),
  label: Column.varchar(40),
  memo: Column.varchar(40).renamedFrom('note'),
}, { pk: ['uid'] });
/** `label` gains encryption: a transforming rebuild. */
const ItemsEncrypted = Entity('rb_items', {
  id: Column.integer(),
  label: Column.varchar(40).encrypt(),
  memo: Column.varchar(40).renamedFrom('note'),
}, { pk: ['id'] });

const admin = new MongoEngine('norm-mongo-rebuild-rename-live-admin', {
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
  describe('norm.mongo-rebuild-rename-live', () => {
    it(`SKIPPED — ${why}`, () => requireLive(why));
  });
} else {
  describe('norm.mongo-rebuild-rename-live', () => {
    afterAll(async () => {
      await (await admin.db()).dropDatabase();
      await admin.disconnect();
    });

    /** Version 1 with three items applied, then `next` applied. */
    const migrate = async (
      next: typeof ItemsKeyRenamed | typeof ItemsEncrypted,
    ) => {
      const mdb = await admin.db();
      await mdb.dropDatabase();
      const dir = await makeTempDir({ prefix: 'norm-mongo-rebuild-rename-' });
      const norm = new Norm({
        database: { dialect: 'mongo', ...MONGO, database: DATABASE },
        secret: 'mongo-rebuild-rename-live-secret',
      });
      try {
        const v1 = norm.use(Schema('App', { Items: ItemsV1 }));
        const m1 = new Migrator(v1, { dir });
        await m1.snapshot();
        await m1.apply();
        for (const [i, note] of NOTES.entries()) {
          await v1.repo('Items').insert({ id: i + 1, label: `l${i}`, note });
        }
        const v2 = norm.use(Schema('App', { Items: next }));
        const m2 = new Migrator(v2, { dir });
        await m2.snapshot();
        await m2.apply();
        const docs = await mdb.collection(COLLECTION).find({}).toArray();
        const collections = (await mdb.listCollections().toArray())
          .map((c) => c.name);
        const rows = (await v2.repo('Items').find()).data;
        return { docs, collections, rows };
      } finally {
        await norm.disconnect();
        await removeDir(dir, { recursive: true });
      }
    };

    it('a renamed key column and a renamed column reach every document', async () => {
      const { docs, collections, rows } = await migrate(ItemsKeyRenamed);
      asserts.assertEquals(docs.length, 3);
      asserts.assertEquals(
        docs.map((d) => [d.uid, d.memo]).sort(),
        [[1, 'n1'], [2, 'n2'], [3, 'n3']],
      );
      asserts.assertEquals(docs.filter((d) => 'id' in d || 'note' in d), []);
      asserts.assert(!collections.includes(`${COLLECTION}__pre_migrate`));
      asserts.assertEquals(rows.map((r) => r.memo).sort(), NOTES);
    });

    it('a transforming rebuild writes a renamed column under its new name', async () => {
      const { docs, collections, rows } = await migrate(ItemsEncrypted);
      asserts.assertEquals(docs.length, 3);
      asserts.assertEquals(docs.map((d) => d.memo).sort(), NOTES);
      asserts.assertEquals(docs.filter((d) => 'note' in d), []);
      asserts.assert(docs.every((d) => !String(d.label).startsWith('l')));
      asserts.assert(!collections.includes(`${COLLECTION}__pre_migrate`));
      asserts.assertEquals(rows.map((r) => r.label).sort(), ['l0', 'l1', 'l2']);
    });
  });
}
