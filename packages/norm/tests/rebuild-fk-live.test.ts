/**
 * A table rebuild against a REAL MariaDB, for a table that holds foreign
 * keys of its own, with and without an index on the key column, and for
 * one whose foreign key points at a unique column of its own. Skipped
 * when the server in `packages/norm/.env` (`MARIA_*`) is unreachable;
 * with `LIVE_DB_REQUIRED=true` that fails the run instead.
 *
 * `_norm_migrations` is one table per database, so the run creates a
 * database of its own and drops it afterwards.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const SERVER = {
  host: env.get('MARIA_HOST') || 'localhost',
  port: Number.parseInt(env.get('MARIA_PORT') || '3306', 10),
  username: env.get('MARIA_USERNAME') || env.get('MARIA_USER') || 'root',
  password: env.get('MARIA_PASSWORD') || undefined,
};
const DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_rebuild_fk`;

const admin = new MariaEngine('norm-rebuild-fk-admin', {
  ...SERVER,
  database: 'mysql',
});
const available = await (async () => {
  try {
    await admin.connect();
    return await admin.ping();
  } catch {
    return false;
  }
})();
if (!available) await admin.disconnect().catch(() => {});

const Parents = Entity('rf_parents', { Id: Column.integer() }, { pk: ['Id'] });
const children = (encrypt: boolean, indexed: boolean) =>
  Entity('rf_children', {
    Id: Column.integer(),
    ParentId: Column.integer(),
    BossId: Column.integer().nullable(),
    Note: encrypt ? Column.varchar(200).encrypt() : Column.varchar(200),
  }, {
    pk: ['Id'],
    fk: {
      Parent: { model: 'Parents', on: { ParentId: 'Id' } },
      Boss: { model: 'Children', on: { BossId: 'Id' } },
    },
    ...(indexed ? { index: { byParent: ['ParentId'] } } : {}),
  });
// Another table's foreign key into the rebuilt one.
const Grand = Entity('rf_grand', {
  Id: Column.integer(),
  ChildId: Column.integer(),
}, { pk: ['Id'], fk: { Child: { model: 'Children', on: { ChildId: 'Id' } } } });

const FKS = [
  'rf_children.fk_rf_children_Boss',
  'rf_children.fk_rf_children_Parent',
  'rf_grand.fk_rf_grand_Child',
];

if (!available) {
  const why = `MariaDB at ${SERVER.host}:${SERVER.port} unreachable`;
  describe('norm.rebuild-fk-live maria', () => {
    it(`SKIPPED — ${why}`, () => requireLive(why));
  });
} else {
  describe('norm.rebuild-fk-live maria', () => {
    afterAll(async () => {
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.disconnect();
    });

    for (const indexed of [true, false]) {
      describe(`${indexed ? 'an' : 'no'} index on the key column`, () => {
        let dir: string;
        const norm = new Norm({
          database: { dialect: 'maria', ...SERVER, database: DATABASE },
          secret: 'rebuild-fk-live-secret-32-bytes!',
        });
        const open = (encrypt: boolean) =>
          norm.use(Schema('App', {
            Parents,
            Children: children(encrypt, indexed),
            Grand,
          }));
        const v1 = open(false);
        const v2 = open(true);
        const fks = async () =>
          (await v1.raw<{ fk: string }>(
            `SELECT CONCAT(TABLE_NAME, '.', CONSTRAINT_NAME) AS fk
             FROM information_schema.TABLE_CONSTRAINTS
             WHERE CONSTRAINT_SCHEMA = '${DATABASE}'
               AND CONSTRAINT_TYPE = 'FOREIGN KEY' ORDER BY 1`,
          )).data.map((row) => row.fk);
        const rejected = (sql: string) =>
          v1.raw(sql).then(() => false, () => true);

        beforeAll(async () => {
          await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
          await admin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
          dir = await makeTempDir({ prefix: 'norm-rebuild-fk-live-' });
          const mig = new Migrator(v1, { dir });
          await mig.snapshot();
          await mig.apply();
          await v1.repo('Parents').insert({ Id: 1 });
          await v1.repo('Children').insert([
            { Id: 1, ParentId: 1, BossId: null, Note: 'one' },
            { Id: 2, ParentId: 1, BossId: 1, Note: 'two' },
          ]);
          await v1.repo('Grand').insert({ Id: 1, ChildId: 2 });
        });
        afterAll(async () => {
          await norm.disconnect();
          await removeDir(dir, { recursive: true });
        });

        it('applies, keeps the rows and every foreign key under its name', async () => {
          const mig = new Migrator(v2, { dir });
          await mig.snapshot();
          await mig.apply();
          asserts.assertEquals(await fks(), FKS);
          const rows = await v2.repo('Children').find({}, {
            orderBy: { '@Id': 'ASC' },
          });
          asserts.assertEquals(rows.data.map((r) => r.Note), ['one', 'two']);
          asserts.assert(
            await rejected(
              `INSERT INTO rf_children (Id, ParentId, Note) VALUES (9, 99, 'x')`,
            ),
            'the rebuilt table enforces its own foreign key',
          );
          asserts.assert(
            await rejected(`INSERT INTO rf_grand (Id, ChildId) VALUES (9, 99)`),
            'a foreign key into the rebuilt table is enforced',
          );
        });

        it('rolls back to the same foreign keys', async () => {
          await new Migrator(v2, { dir }).rollback();
          asserts.assertEquals(await fks(), FKS);
          const rows = await v1.repo('Children').find({}, {
            orderBy: { '@Id': 'ASC' },
          });
          asserts.assertEquals(rows.data.map((r) => r.Note), ['one', 'two']);
        });
      });
    }

    describe('a foreign key to a unique column of the table itself', () => {
      let dir: string;
      const norm = new Norm({
        database: { dialect: 'maria', ...SERVER, database: DATABASE },
        secret: 'rebuild-fk-live-secret-32-bytes!',
      });
      const open = (encrypt: boolean) =>
        norm.use(Schema('App', {
          Nodes: Entity('rf_nodes', {
            Id: Column.integer(),
            Code: Column.varchar(20),
            ParentCode: Column.varchar(20).nullable(),
            Note: encrypt ? Column.varchar(200).encrypt() : Column.varchar(200),
          }, {
            pk: ['Id'],
            unique: { code: ['Code'] },
            fk: { Parent: { model: 'Nodes', on: { ParentCode: 'Code' } } },
          }),
        }));
      const v1 = open(false);
      const v2 = open(true);
      const check = async (app: typeof v1) => {
        const fks = await app.raw<{ fk: string }>(
          `SELECT CONSTRAINT_NAME AS fk FROM information_schema.TABLE_CONSTRAINTS
           WHERE CONSTRAINT_SCHEMA = '${DATABASE}'
             AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
        );
        asserts.assertEquals(fks.data.map((row) => row.fk), [
          'fk_rf_nodes_Parent',
        ]);
        const rows = await app.repo('Nodes').find({}, {
          orderBy: { '@Id': 'ASC' },
        });
        asserts.assertEquals(
          rows.data.map((r) => [r.Code, r.ParentCode, r.Note]),
          [['a', 'b', 'one'], ['b', null, 'two']],
        );
        const rejected = await app.raw(
          `INSERT INTO rf_nodes (Id, Code, ParentCode, Note)
           VALUES (9, 'z', 'none', 'x')`,
        ).then(() => false, () => true);
        asserts.assert(rejected, 'the self-reference is enforced');
      };

      beforeAll(async () => {
        await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
        await admin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
        dir = await makeTempDir({ prefix: 'norm-rebuild-fk-live-' });
        const mig = new Migrator(v1, { dir });
        await mig.snapshot();
        await mig.apply();
        // Row 1 points at row 2: the copy meets the child first.
        await v1.repo('Nodes').insert({
          Id: 2,
          Code: 'b',
          ParentCode: null,
          Note: 'two',
        });
        await v1.repo('Nodes').insert({
          Id: 1,
          Code: 'a',
          ParentCode: 'b',
          Note: 'one',
        });
      });
      afterAll(async () => {
        await norm.disconnect();
        await removeDir(dir, { recursive: true });
      });

      it('rebuilds with the rows and the self-reference', async () => {
        const mig = new Migrator(v2, { dir });
        await mig.snapshot();
        await mig.apply();
        await check(v2);
      });

      it('rolls back with the rows and the self-reference', async () => {
        await new Migrator(v2, { dir }).rollback();
        await check(v1);
      });
    });
  });
}
