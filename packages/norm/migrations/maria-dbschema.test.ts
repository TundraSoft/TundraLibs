/**
 * MariaDB and a foreign key from a table in a named `dbSchema` to a
 * table in the default one.
 *
 * MariaDB looks up a bare `REFERENCES` name in the referencing table's
 * database, so norm names the connection's database in the statement it
 * executes. The reviewed plan artifact keeps the bare name.
 *
 * No server is needed: the engine is a stand-in that records the DDL it
 * is handed, rendered here with the real MariaDB translator.
 *
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import {
  MariaTranslator,
  PostgresTranslator,
} from '@tundralibs/oql/translator';
import type { Query } from '@tundralibs/oql/types';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/postgres';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { registerEngine, resolveEngineFactory } from '../engines/mod.ts';
import { runtimeOf } from '../Norm.ts';
import { buildSnapshot, diffSnapshots, renderPlan } from './mod.ts';

const users = (dbSchema?: string) =>
  Entity('Users', { Id: Column.integer() }, {
    pk: ['Id'],
    ...(dbSchema !== undefined ? { dbSchema } : {}),
  });
const orders = (dbSchema?: string, fk = true) =>
  Entity('Orders', { Id: Column.integer(), UserId: Column.integer() }, {
    pk: ['Id'],
    ...(dbSchema !== undefined ? { dbSchema } : {}),
    ...(fk ? { fk: { User: { model: 'Users', on: { UserId: 'Id' } } } } : {}),
  });

const TRANSLATORS = {
  maria: new MariaTranslator(),
  postgres: new PostgresTranslator(),
};
type Dialect = keyof typeof TRANSLATORS;

/** A `Norm` on `dialect` whose engine records the table DDL it is
 * handed, as that dialect's SQL. */
function recording(dialect: Dialect, build: () => Norm) {
  const executed: string[] = [];
  const t = TRANSLATORS[dialect];
  const engine = {
    Engine: dialect.toUpperCase(),
    Dialect: dialect,
    Capabilities: {
      transactions: true,
      advisoryLock: true,
      inPlaceAlter: true,
    },
    createSchema: () => Promise.resolve(),
    createTable: (q: Query<'CREATE_TABLE'>) => {
      executed.push(...t.createTable(q).map((s) => s.sql));
      return Promise.resolve();
    },
    alterTable: (q: Query<'ALTER_TABLE'>) => {
      executed.push(...t.alterTable(q).map((s) => s.sql));
      return Promise.resolve();
    },
  };
  const stock = resolveEngineFactory(dialect);
  registerEngine(dialect, () => engine as never);
  try {
    return { norm: build(), executed };
  } finally {
    registerEngine(dialect, stock as never);
  }
}

const fromConfig = (dialect: Dialect) => () =>
  new Norm({
    database: { dialect, host: 'h', database: 'app', username: 'u' } as never,
  });

/** Run the plan from `prev` to `curr` through the Norm's executor.
 * Returns the executed SQL and the SQL of the plan artifact. */
async function run(
  dialect: Dialect,
  // deno-lint-ignore no-explicit-any
  curr: Record<string, any>,
  // deno-lint-ignore no-explicit-any
  prev?: Record<string, any>,
  build = fromConfig(dialect),
) {
  const { norm, executed } = recording(dialect, build);
  const snap = (
    // deno-lint-ignore no-explicit-any
    entities: Record<string, any>,
  ) =>
    buildSnapshot(
      runtimeOf(norm.use(Schema('App', entities))).registry,
      '2026-01-01T00:00:00Z',
    );
  const current = snap(curr);
  const { actions } = diffSnapshots(
    prev === undefined ? null : snap(prev),
    current,
    { dialect },
  );
  const executor = runtimeOf(norm.use(Schema('App', curr))).executor;
  for (const action of actions) await executor.ddl(action as never);
  return { executed, artifact: renderPlan(1, dialect, actions).statements };
}

const USERS = 'CREATE TABLE IF NOT EXISTS `Users` ' +
  '(`Id` INT NOT NULL, PRIMARY KEY (`Id`))';
const ordersSql = (table: string, target: string) =>
  `CREATE TABLE IF NOT EXISTS ${table} (\`Id\` INT NOT NULL, ` +
  '`UserId` INT NOT NULL, PRIMARY KEY (`Id`), CONSTRAINT `fk_Orders_User` ' +
  `FOREIGN KEY (\`UserId\`) REFERENCES ${target} (\`Id\`))`;

describe('norm.migrations: MariaDB foreign key into the default schema', () => {
  it('names the connection database when the referencing table has a dbSchema', async () => {
    const { executed, artifact } = await run('maria', {
      Users: users(),
      Orders: orders('sales'),
    });
    asserts.assertEquals(executed, [
      USERS,
      ordersSql('`sales`.`Orders`', '`app`.`Users`'),
    ]);
    // The reviewed file names no database: it is the same in every
    // environment, and its hash is taken over these statements.
    asserts.assertEquals(artifact, [
      'CREATE DATABASE IF NOT EXISTS `sales`',
      USERS,
      ordersSql('`sales`.`Orders`', '`Users`'),
    ]);
  });

  it('names it when the foreign key is added by ALTER', async () => {
    const { executed, artifact } = await run(
      'maria',
      { Users: users(), Orders: orders('sales') },
      { Users: users(), Orders: orders('sales', false) },
    );
    const alter = (target: string) =>
      'ALTER TABLE `sales`.`Orders` ADD CONSTRAINT `fk_Orders_User` ' +
      `FOREIGN KEY (\`UserId\`) REFERENCES ${target} (\`Id\`)`;
    asserts.assertEquals(executed, [alter('`app`.`Users`')]);
    asserts.assertEquals(artifact, [alter('`Users`')]);
  });

  it('reads the database from the URL form', async () => {
    const { executed } = await run(
      'maria',
      { Users: users(), Orders: orders('sales') },
      undefined,
      () => new Norm('shop', 'mariadb://u@h/app'),
    );
    asserts.assertEquals(
      executed[1],
      ordersSql('`sales`.`Orders`', '`app`.`Users`'),
    );
  });

  // The shapes MariaDB already resolved correctly: executed as rendered.
  const UNCHANGED = {
    'neither table has a dbSchema': {
      entities: { Users: users(), Orders: orders() },
      orders: ordersSql('`Orders`', '`Users`'),
    },
    'both tables have a dbSchema': {
      entities: { Users: users('core'), Orders: orders('sales') },
      orders: ordersSql('`sales`.`Orders`', '`core`.`Users`'),
    },
    'only the referenced table has a dbSchema': {
      entities: { Users: users('core'), Orders: orders() },
      orders: ordersSql('`Orders`', '`core`.`Users`'),
    },
  };
  for (const [name, { entities, orders }] of Object.entries(UNCHANGED)) {
    it(`executes the plan as rendered when ${name}`, async () => {
      const { executed, artifact } = await run('maria', entities);
      asserts.assertEquals(executed[1], orders);
      asserts.assertEquals(
        executed,
        artifact.filter((sql) => !sql.startsWith('CREATE DATABASE')),
      );
    });
  }

  it('leaves Postgres alone: search_path resolves the bare name', async () => {
    const { executed, artifact } = await run('postgres', {
      Users: users(),
      Orders: orders('sales'),
    });
    asserts.assertStringIncludes(executed[1]!, 'REFERENCES "Users" ("Id")');
    asserts.assertEquals(
      executed,
      artifact.filter((sql) => !sql.startsWith('CREATE SCHEMA')),
    );
  });
});
