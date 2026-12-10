/**
 * A table rebuild against a REAL MariaDB, for a table that holds foreign
 * keys of its own, with and without an index on the key column. Then,
 * on SQLite, Postgres and MariaDB, for a table whose foreign key points
 * at itself. A server in `packages/norm/.env` (`MARIA_*`, `POSTGRES_*`)
 * that is unreachable is skipped; with `LIVE_DB_REQUIRED=true` that
 * fails the run instead.
 *
 * `_norm_migrations` is one table per database, so the run creates
 * databases of its own and drops them afterwards.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { PostgresEngine } from '@tundralibs/drivers/postgres';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/postgres';
import '@tundralibs/norm/engines/sqlite';
import { Column, type DatabaseConfig, Entity, Norm, Schema } from '../mod.ts';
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
  });
}

// A foreign key from a table to itself, on every SQL engine: to its
// unique `Code`, or to its primary key. Row 1 points at row 2, and the
// crypto copy writes one row per page, so it meets the child first.
const SELF_DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_rebuild_self_fk`;
const PG = {
  host: env.get('POSTGRES_HOST') || 'localhost',
  port: Number.parseInt(env.get('POSTGRES_PORT') || '5432', 10),
  username: env.get('POSTGRES_USERNAME') || env.get('POSTGRES_USER') ||
    'postgres',
  password: env.get('POSTGRES_PASSWORD') || undefined,
};
const pgAdmin = new PostgresEngine('norm-rebuild-self-fk-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-rebuild-self-fk-admin', {
  ...SERVER,
  database: 'mysql',
});
type Admin = typeof pgAdmin | typeof mariaAdmin;
let sqliteDir = '';
const ENGINES: {
  name: string;
  admin?: Admin;
  /** Creates the database and returns its config. */
  open(): Promise<DatabaseConfig>;
  drop(): Promise<void>;
  /** Names of the foreign keys on `rf_nodes`. */
  fks: string;
  /** The keys the engine can create on a fresh table. */
  targets: readonly ('Code' | 'Id')[];
}[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-rebuild-self-fk-' });
      return { dialect: 'sqlite', path: sqliteDir };
    },
    drop: () => removeDir(sqliteDir, { recursive: true }),
    // SQLite keeps a constraint's name only in the table's DDL.
    fks: `SELECT 'fk_rf_nodes_Parent' AS fk FROM sqlite_master
          WHERE name = 'rf_nodes'
            AND sql LIKE '%CONSTRAINT "fk_rf_nodes_Parent" FOREIGN KEY%'`,
    targets: ['Code', 'Id'],
  },
  {
    name: 'postgres',
    admin: pgAdmin,
    open: async () => {
      await pgAdmin.execute({
        sql: `DROP DATABASE IF EXISTS ${SELF_DATABASE}`,
      });
      await pgAdmin.execute({ sql: `CREATE DATABASE ${SELF_DATABASE}` });
      return { dialect: 'postgres', ...PG, database: SELF_DATABASE };
    },
    drop: async () => {
      await pgAdmin.execute({
        sql: `DROP DATABASE IF EXISTS ${SELF_DATABASE}`,
      });
    },
    fks: `SELECT conname AS fk FROM pg_constraint
          WHERE contype = 'f' AND conrelid = 'rf_nodes'::regclass`,
    targets: ['Code', 'Id'],
  },
  {
    name: 'maria',
    admin: mariaAdmin,
    open: async () => {
      await mariaAdmin.execute({
        sql: `DROP DATABASE IF EXISTS ${SELF_DATABASE}`,
      });
      await mariaAdmin.execute({ sql: `CREATE DATABASE ${SELF_DATABASE}` });
      return { dialect: 'maria', ...SERVER, database: SELF_DATABASE };
    },
    drop: async () => {
      await mariaAdmin.execute({
        sql: `DROP DATABASE IF EXISTS ${SELF_DATABASE}`,
      });
    },
    fks: `SELECT CONSTRAINT_NAME AS fk FROM information_schema.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = '${SELF_DATABASE}'
            AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    targets: ['Code', 'Id'],
  },
];

for (const engine of ENGINES) {
  const reachable = engine.admin === undefined ||
    await engine.admin.connect().then(() => engine.admin!.ping()).catch(() =>
      false
    );
  if (!reachable) {
    await engine.admin?.disconnect().catch(() => {});
    const why = `${engine.name} unreachable`;
    describe(`norm.rebuild-fk-live ${engine.name}: a foreign key to itself`, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }

  describe(`norm.rebuild-fk-live ${engine.name}: a foreign key to itself`, () => {
    afterAll(() => engine.admin?.disconnect());

    for (const target of engine.targets) {
      describe(`to its ${target === 'Id' ? 'primary key' : 'unique column'}`, () => {
        const column = target === 'Id' ? 'ParentId' : 'ParentCode';
        let norm: Norm;
        let dir: string;
        const open = (encrypt: boolean) =>
          norm.use(Schema('App', {
            Nodes: Entity('rf_nodes', {
              Id: Column.integer(),
              Code: Column.varchar(20),
              ParentCode: Column.varchar(20).nullable(),
              ParentId: Column.integer().nullable(),
              Note: encrypt
                ? Column.varchar(200).encrypt()
                : Column.varchar(200),
            }, {
              pk: ['Id'],
              unique: { code: ['Code'] },
              fk: { Parent: { model: 'Nodes', on: { [column]: target } } },
            }),
          }));
        const migrator = (encrypt: boolean) =>
          new Migrator(open(encrypt), { dir, rebuildChunkSize: 1 });
        const check = async (encrypt: boolean) => {
          const app = open(encrypt);
          const fks = await app.raw<{ fk: string }>(engine.fks);
          asserts.assertEquals(fks.data.map((row) => row.fk), [
            'fk_rf_nodes_Parent',
          ]);
          const rows = await app.repo('Nodes').find({}, {
            orderBy: { '@Id': 'ASC' },
          });
          asserts.assertEquals(
            rows.data.map((r) => [r.Id, r.Code, r[column], r.Note]),
            [[1, 'a', target === 'Id' ? 2 : 'b', 'one'], [2, 'b', null, 'two']],
          );
          const q = engine.name === 'maria' ? '`' : '"';
          const rejected = await app.raw(
            `INSERT INTO rf_nodes (${q}Id${q}, ${q}Code${q}, ${q}${column}${q}, ${q}Note${q})
             VALUES (9, 'z', ${target === 'Id' ? 99 : `'none'`}, 'x')`,
          ).then(() => false, () => true);
          asserts.assert(rejected, 'the self-reference is enforced');
        };

        beforeAll(async () => {
          norm = new Norm({
            name: `rebuild-self-fk-${engine.name}-${target}`,
            database: await engine.open(),
            secret: 'rebuild-fk-live-secret-32-bytes!',
          });
          dir = await makeTempDir({ prefix: 'norm-rebuild-self-fk-live-' });
          const mig = migrator(false);
          await mig.snapshot();
          await mig.apply();
          const nodes = open(false).repo('Nodes');
          await nodes.insert({
            Id: 2,
            Code: 'b',
            ParentCode: null,
            ParentId: null,
            Note: 'two',
          });
          await nodes.insert({
            Id: 1,
            Code: 'a',
            ParentCode: target === 'Code' ? 'b' : null,
            ParentId: target === 'Id' ? 2 : null,
            Note: 'one',
          });
        });
        afterAll(async () => {
          await norm.disconnect();
          await removeDir(dir, { recursive: true });
          await engine.drop();
        });

        it('rebuilds with the rows and the self-reference', async () => {
          const mig = migrator(true);
          await mig.snapshot();
          await mig.apply();
          await check(true);
        });

        it('rolls back with the rows and the self-reference', async () => {
          await migrator(true).rollback();
          await check(false);
        });
      });
    }
  });
}
