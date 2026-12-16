/**
 * `Migrator.verify()` against REAL Postgres, MariaDB and MongoDB: a
 * migrated database reports nothing, each leftover a migration by norm
 * 1.15 could leave on that engine, made here by hand, is reported as
 * one, and so is a primary key or foreign-key action changed by hand. Skipped when the server in `packages/norm/.env` is
 * unreachable; with `LIVE_DB_REQUIRED=true` that fails the run instead.
 *
 * Each engine gets databases of its own, dropped afterwards.
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import { PostgresEngine } from '@tundralibs/drivers/postgres';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/mongo';
import '@tundralibs/norm/engines/postgres';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Migrator, type VerifyFinding } from '../migrations/mod.ts';
import { runtimeOf } from '../Norm.ts';
import { onMysql } from './onMysql.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_verify`;
const OTHER = `${DATABASE}_s`;

const PG = {
  host: env.get('POSTGRES_HOST') || 'localhost',
  port: Number.parseInt(env.get('POSTGRES_PORT') || '5432', 10),
  username: env.get('POSTGRES_USERNAME') || env.get('POSTGRES_USER') ||
    'postgres',
  password: env.get('POSTGRES_PASSWORD') || undefined,
};
const MARIA = {
  host: env.get('MARIA_HOST') || 'localhost',
  port: Number.parseInt(env.get('MARIA_PORT') || '3306', 10),
  username: env.get('MARIA_USERNAME') || env.get('MARIA_USER') || 'root',
  password: env.get('MARIA_PASSWORD') || undefined,
};
const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || 'admin',
};

const Base = Entity('vl_base', {
  id: Column.integer(),
  code: Column.varchar(10),
}, { pk: ['id'], index: { byCode: ['code'] } });
const People = Entity('vl_people', {
  id: Column.integer(),
  baseId: Column.integer(),
}, { pk: ['id'], fk: { Parent: { model: 'Base', on: { baseId: 'id' } } } });

type Admin = {
  connect(): Promise<unknown>;
  ping(): Promise<boolean>;
  disconnect(): Promise<unknown>;
  execute(query: { sql: string }): Promise<unknown>;
};

const reachable = async (
  admin: { connect(): Promise<unknown>; ping(): Promise<boolean> },
) => {
  try {
    await admin.connect();
    return await admin.ping();
  } catch {
    return false;
  }
};

/** Migrate `entities` into a fresh database and hand back a raw-SQL
 * runner and `verify()`. */
async function migrated(
  norm: Norm,
  entities: Parameters<typeof Schema>[1],
) {
  const dir = await makeTempDir({ prefix: 'norm-verify-live-' });
  const db = norm.use(Schema('App', entities));
  const mig = new Migrator(db, { dir });
  await mig.snapshot();
  await mig.apply();
  return {
    raw: (sql: string) => runtimeOf(db).executor.raw(sql),
    verify: async () => (await mig.verify()).findings,
    done: () => removeDir(dir, { recursive: true }),
  };
}

const tagged = (findings: ReadonlyArray<VerifyFinding>) =>
  findings.map((f) => [f.kind, f.object, f.name, f.leftover ?? null]);

const sqlFixtures: Array<{
  dialect: 'postgres' | 'maria';
  server: typeof PG;
  admin: Admin;
}> = [
  {
    dialect: 'postgres',
    server: PG,
    admin: new PostgresEngine('norm-verify-live-admin', {
      ...PG,
      database: env.get('POSTGRES_DB') || 'postgres',
    }),
  },
  {
    dialect: 'maria',
    server: MARIA,
    admin: new MariaEngine('norm-verify-live-admin', {
      ...MARIA,
      database: 'mysql',
    }),
  },
];

for (const fx of sqlFixtures) {
  const { admin } = fx;
  const name = `norm.verify-live ${fx.dialect}`;
  if (!(await reachable(admin))) {
    await admin.disconnect().catch(() => {});
    const why =
      `${fx.dialect} at ${fx.server.host}:${fx.server.port} unreachable`;
    describe(name, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }
  // The other database holds keys into this one: drop it first.
  const dropAll = async () => {
    if (fx.dialect === 'maria') {
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${OTHER}` });
    }
    await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
  };
  const fresh = async () => {
    await dropAll();
    await admin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
    return new Norm({
      database: { dialect: fx.dialect, ...fx.server, database: DATABASE },
    });
  };

  describe(name, () => {
    afterAll(async () => {
      await dropAll();
      await admin.disconnect();
    });

    it('a migrated database reports nothing; a foreign key named after the table before a rename is reported', async () => {
      const norm = await fresh();
      const db = await migrated(norm, { Base, People });
      try {
        asserts.assertEquals(await db.verify(), []);
        if (fx.dialect === 'postgres') {
          await db.raw(
            'ALTER TABLE "vl_people" RENAME CONSTRAINT ' +
              '"fk_vl_people_Parent" TO "fk_vl_folks_Parent"',
          );
        } else {
          await db.raw(
            'ALTER TABLE vl_people DROP FOREIGN KEY fk_vl_people_Parent, ' +
              'ADD CONSTRAINT fk_vl_folks_Parent FOREIGN KEY (baseId) ' +
              'REFERENCES vl_base (id)',
          );
        }
        const fold = (n: string) =>
          fx.dialect === 'maria' ? n.toLowerCase() : n;
        asserts.assertEquals(tagged(await db.verify()), [
          [
            'missing',
            'foreignKey',
            fold('fk_vl_people_Parent'),
            'RENAMED_TABLE_FK',
          ],
          [
            'extra',
            'foreignKey',
            fold('fk_vl_folks_Parent'),
            'RENAMED_TABLE_FK',
          ],
        ]);
      } finally {
        await db.done();
        await norm.disconnect();
      }
    });

    it('a primary key on other columns and a foreign key with another ON DELETE action are reported', async () => {
      const norm = await fresh();
      const db = await migrated(norm, { Base, People });
      try {
        if (fx.dialect === 'postgres') {
          const pk = (await db.raw(
            `SELECT conname FROM pg_constraint WHERE contype = 'p' ` +
              `AND conrelid = 'vl_people'::regclass`,
          )).data[0]!.conname;
          await db.raw(
            `ALTER TABLE "vl_people" DROP CONSTRAINT "${pk}", ` +
              'ADD PRIMARY KEY ("id", "baseId"), ' +
              'DROP CONSTRAINT "fk_vl_people_Parent", ' +
              'ADD CONSTRAINT "fk_vl_people_Parent" FOREIGN KEY ("baseId") ' +
              'REFERENCES "vl_base" ("id") ON DELETE CASCADE',
          );
        } else {
          await db.raw(
            'ALTER TABLE vl_people DROP PRIMARY KEY, ADD PRIMARY KEY (id, baseId)',
          );
          await db.raw(
            'ALTER TABLE vl_people DROP FOREIGN KEY fk_vl_people_Parent',
          );
          await db.raw(
            'ALTER TABLE vl_people ADD CONSTRAINT fk_vl_people_Parent ' +
              'FOREIGN KEY (baseId) REFERENCES vl_base (id) ON DELETE CASCADE',
          );
        }
        // MariaDB gives a key that names no action RESTRICT, MySQL NO
        // ACTION, and both show names in lower case.
        const [none, pkCols, fk] = fx.dialect === 'postgres'
          ? ['NO ACTION', '(id, baseId)', 'fk_vl_people_Parent']
          : ['RESTRICT', '(id, baseid)', 'fk_vl_people_parent'];
        const update = fx.dialect === 'maria' && await onMysql(db.raw)
          ? 'NO ACTION'
          : none;
        asserts.assertEquals(
          (await db.verify()).map((
            f,
          ) => [f.object, f.name, f.expected, f.actual]),
          [
            ['primaryKey', 'vl_people', '(id)', pkCols],
            [
              'foreignKey',
              fk,
              `ON DELETE ${none}, ON UPDATE ${update}`,
              `ON DELETE CASCADE, ON UPDATE ${update}`,
            ],
          ],
        );
      } finally {
        await db.done();
        await norm.disconnect();
      }
    });

    if (fx.dialect === 'postgres') {
      it('a plain view where the snapshot has a materialized one is reported', async () => {
        const Daily = Entity('vl_daily', { id: Column.integer() }, {
          type: 'VIEW',
          materialized: true,
          query: {
            type: 'SELECT',
            table: 'vl_base',
            columns: ['id'],
            projection: { '@id': true },
          },
        });
        const norm = await fresh();
        const db = await migrated(norm, { Base, Daily });
        try {
          asserts.assertEquals(await db.verify(), []);
          await db.raw('DROP MATERIALIZED VIEW "vl_daily"');
          await db.raw('CREATE VIEW "vl_daily" AS SELECT "id" FROM "vl_base"');
          asserts.assertEquals(tagged(await db.verify()), [
            ['differs', 'view', 'vl_daily', 'MATERIALIZED_FLIP'],
          ]);
        } finally {
          await db.done();
          await norm.disconnect();
        }
      });
    }

    if (fx.dialect === 'maria') {
      it('a constraint for a key to indexed columns that are not unique, and a key bound to the wrong database, are reported', async () => {
        const Book = Entity('vl_book', {
          id: Column.integer(),
          code: Column.varchar(10),
        }, {
          pk: ['id'],
          fk: { ByCode: { model: 'Base', on: { code: 'code' } } },
        });
        const Users = Entity('vl_users', { id: Column.integer() }, {
          pk: ['id'],
        });
        const OtherUsers = Entity('vl_users', { id: Column.integer() }, {
          pk: ['id'],
          dbSchema: OTHER,
        });
        const Orders = Entity('vl_orders', {
          id: Column.integer(),
          userId: Column.integer(),
        }, {
          pk: ['id'],
          dbSchema: OTHER,
          fk: { User: { model: 'Users', on: { userId: 'id' } } },
        });
        const norm = await fresh();
        const db = await migrated(norm, {
          Base,
          Book,
          Users,
          OtherUsers,
          Orders,
        });
        try {
          asserts.assertEquals(await db.verify(), []);
          // MySQL 8.4 refuses a foreign key to columns that are not unique.
          const mysql = fx.dialect === 'maria' && await onMysql(db.raw);
          if (!mysql) {
            await db.raw(
              'ALTER TABLE vl_book ADD CONSTRAINT fk_vl_book_ByCode ' +
                'FOREIGN KEY (code) REFERENCES vl_base (code)',
            );
          }
          // Two statements: MariaDB 11 refuses dropping and re-adding a
          // constraint of the same name in one ALTER (errno 121).
          await db.raw(
            `ALTER TABLE ${OTHER}.vl_orders DROP FOREIGN KEY fk_vl_orders_User`,
          );
          await db.raw(
            `ALTER TABLE ${OTHER}.vl_orders ` +
              'ADD CONSTRAINT fk_vl_orders_User FOREIGN KEY (userId) ' +
              `REFERENCES ${OTHER}.vl_users (id)`,
          );
          asserts.assertEquals(tagged(await db.verify()), [
            ...(mysql ? [] : [
              ['extra', 'foreignKey', 'fk_vl_book_bycode', 'FK_NOT_UNIQUE'],
            ]),
            [
              'differs',
              'foreignKey',
              'fk_vl_orders_user',
              'FK_WRONG_DATABASE',
            ],
          ]);
        } finally {
          await db.done();
          await norm.disconnect();
        }
      });
    }
  });
}

const mongoAdmin = new MongoEngine('norm-verify-live-admin', {
  ...MONGO,
  database: DATABASE,
});
if (!(await reachable(mongoAdmin))) {
  await mongoAdmin.disconnect().catch(() => {});
  const why = `mongo at ${MONGO.host}:${MONGO.port} unreachable`;
  describe('norm.verify-live mongo', () => {
    it(`SKIPPED — ${why}`, () => requireLive(why));
  });
} else {
  describe('norm.verify-live mongo', () => {
    afterAll(async () => {
      await (await mongoAdmin.db()).dropDatabase();
      await mongoAdmin.disconnect();
    });

    it('a migrated database reports nothing; a missing index and a collection without its dbSchema prefix are reported', async () => {
      await (await mongoAdmin.db()).dropDatabase();
      const Scoped = Entity('vl_base', {
        id: Column.integer(),
        code: Column.varchar(10),
      }, { pk: ['id'], dbSchema: 'vs', index: { byCode: ['code'] } });
      const norm = new Norm({
        database: { dialect: 'mongo', ...MONGO, database: DATABASE },
      });
      const db = await migrated(norm, { Scoped });
      try {
        asserts.assertEquals(await db.verify(), []);
        const mdb = await mongoAdmin.db();
        await mdb.collection('vs_vl_base').dropIndex('ix_vl_base_byCode');
        asserts.assertEquals(tagged(await db.verify()), [
          ['missing', 'index', 'ix_vl_base_byCode', null],
        ]);
        await mdb.collection('vs_vl_base').rename('vl_base');
        asserts.assertEquals(tagged(await db.verify()), [
          ['missing', 'table', 'vs.vl_base', 'UNPREFIXED_COLLECTION'],
        ]);
      } finally {
        await db.done();
        await norm.disconnect();
      }
    });

    it('a primary-key index on other fields is reported', async () => {
      await (await mongoAdmin.db()).dropDatabase();
      const norm = new Norm({
        database: { dialect: 'mongo', ...MONGO, database: DATABASE },
      });
      const db = await migrated(norm, { Base });
      try {
        asserts.assertEquals(await db.verify(), []);
        const base = (await mongoAdmin.db()).collection('vl_base');
        await base.dropIndex('_pk');
        await base.createIndex({ code: 1, id: 1 }, {
          unique: true,
          name: '_pk',
        });
        asserts.assertEquals(await db.verify(), [{
          kind: 'differs',
          object: 'primaryKey',
          entity: 'Base',
          name: 'vl_base',
          expected: '(id)',
          actual: '(code, id)',
        }]);
      } finally {
        await db.done();
        await norm.disconnect();
      }
    });
  });
}
