/**
 * MariaDB and the rebuild of a table that holds foreign keys of its own,
 * and MariaDB and Postgres with a table whose foreign key points at
 * itself.
 *
 * MariaDB refuses to drop an index one of the table's foreign keys
 * needs, and an older server (11.4 does, 13.1 does not) refuses the new
 * table's constraints while the table renamed aside still holds their
 * names. The rebuild drops the table's own foreign keys first there.
 *
 * No server is needed: the engine is a stand-in that records the DDL the
 * Migrator hands it, rendered with the dialect's real translator.
 *
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, readTextFile, removeDir } from '@tundralibs/compat/file';
import {
  MariaTranslator,
  PostgresTranslator,
} from '@tundralibs/oql/translator';
import type { Query } from '@tundralibs/oql/types';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/postgres';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { registerEngine, resolveEngineFactory } from '../engines/mod.ts';
import { Migrator } from './mod.ts';

const TRANSLATORS = {
  maria: new MariaTranslator(),
  postgres: new PostgresTranslator(),
};
type Dialect = keyof typeof TRANSLATORS;

/** An engine on `dialect` that records the DDL of every table but the
 * Migrator's own as that dialect's SQL, and keeps the migration history
 * in memory. Every other table reads as empty. */
function recording(dialect: Dialect) {
  const executed: string[] = [];
  const history: Record<string, unknown>[] = [];
  const t = TRANSLATORS[dialect];
  const ok = () => Promise.resolve({ data: [], count: 0 });
  const record = (sql: string[]) => {
    executed.push(...sql.filter((one) => !one.includes('_norm_migration')));
    return Promise.resolve();
  };
  const engine = {
    Engine: dialect.toUpperCase(),
    Dialect: dialect,
    Capabilities: {
      transactions: true,
      advisoryLock: false,
      inPlaceAlter: true,
    },
    select: (q: Query<'SELECT'>) =>
      Promise.resolve(
        q.table === '_norm_migrations'
          ? { data: history, count: history.length }
          : { data: [], count: 0 },
      ),
    insert: (q: Query<'INSERT'>) => {
      if (q.table === '_norm_migrations') history.push(q.data as never);
      return ok();
    },
    insertQuery: ok,
    // With no advisory lock the Migrator also takes a TableLock, whose
    // re-stamp must find its row.
    update: (q: Query<'UPDATE'>) =>
      Promise.resolve({
        data: [],
        count: q.table === '_norm_migration_lock' ? 1 : 0,
      }),
    delete: ok,
    count: () => Promise.resolve({ data: [{ Count: 0 }], count: 0 }),
    transaction: (fn: (scope: { id: string }) => Promise<unknown>) =>
      fn({ id: 'tx' }),
    createTable: (q: Query<'CREATE_TABLE'>) =>
      record(t.createTable(q).map((s) => s.sql)),
    alterTable: (q: Query<'ALTER_TABLE'>) =>
      record(t.alterTable(q).map((s) => s.sql)),
    dropTable: (q: Query<'DROP_TABLE'>) => record([t.dropTable(q).sql]),
    createIndex: (q: Query<'CREATE_INDEX'>) => record([t.createIndex(q).sql]),
    dropIndex: (q: Query<'DROP_INDEX'>) => record([t.dropIndex(q).sql]),
  };
  const norm = (): Norm => {
    const stock = resolveEngineFactory(dialect);
    registerEngine(dialect, () => engine as never);
    try {
      return new Norm({
        database: {
          dialect,
          host: 'h',
          database: 'app',
          username: 'u',
        } as never,
        secret: 'maria-rebuild-fk-test-secret',
      });
    } finally {
      registerEngine(dialect, stock as never);
    }
  };
  return { norm, executed };
}

const note = (encrypt: boolean) =>
  encrypt ? Column.varchar(200).encrypt() : Column.varchar(200);
const parents = (encrypt = false) =>
  Entity('parents', { Id: Column.integer(), Note: note(encrypt) }, {
    pk: ['Id'],
  });
const children = (encrypt: boolean, indexed: boolean) =>
  Entity('children', {
    Id: Column.integer(),
    ParentId: Column.integer(),
    Note: note(encrypt),
  }, {
    pk: ['Id'],
    fk: { Parent: { model: 'Parents', on: { ParentId: 'Id' } } },
    ...(indexed ? { index: { byParent: ['ParentId'] } } : {}),
  });

/** Apply v1, then a v2 that flips `Note` to encrypted on `children`
 * (and on `parents` when `both`), which rebuilds the table. Returns the
 * DDL of v2 and v2's plan artifact for the dialect. */
async function rebuild(dialect: Dialect, indexed: boolean, both = false) {
  const { norm, executed } = recording(dialect);
  const dir = await makeTempDir({ prefix: 'norm-maria-rebuild-fk-' });
  try {
    const v1 = new Migrator(
      norm().use(Schema('App', {
        Parents: parents(),
        Children: children(false, indexed),
      })),
      { dir },
    );
    await v1.snapshot();
    await v1.apply();
    executed.length = 0;
    const v2 = new Migrator(
      norm().use(Schema('App', {
        Parents: parents(both),
        Children: children(true, indexed),
      })),
      { dir },
    );
    await v2.snapshot();
    const files = (await v2.renderPlans()).flatMap((r) => r.files);
    await v2.apply();
    return {
      executed: [...executed],
      artifact: await readTextFile(
        files.find((f) => f.endsWith(`0002.${dialect}.sql`))!,
      ),
    };
  } finally {
    await removeDir(dir, { recursive: true });
  }
}

const DROP_OWN = 'ALTER TABLE `children` DROP FOREIGN KEY `fk_children_Parent`';

describe('norm.migrations: MariaDB rebuild of a table with its own foreign keys', () => {
  it('drops them before the index a foreign key needs, and the CREATE brings them back', async () => {
    const { executed } = await rebuild('maria', true);
    asserts.assertEquals(executed.slice(0, 3), [
      DROP_OWN,
      'DROP INDEX `ix_children_byParent` ON `children`',
      'ALTER TABLE `children` RENAME TO `children__pre_migrate`',
    ]);
    asserts.assertStringIncludes(
      executed[3]!,
      'CONSTRAINT `fk_children_Parent` FOREIGN KEY (`ParentId`) ' +
        'REFERENCES `parents` (`Id`)',
    );
  });

  it('drops them before the rename, so the aside table holds no constraint name', async () => {
    const { executed } = await rebuild('maria', false);
    asserts.assertEquals(executed.slice(0, 2), [
      DROP_OWN,
      'ALTER TABLE `children` RENAME TO `children__pre_migrate`',
    ]);
  });

  it('does not drop twice a foreign key the version already dropped', async () => {
    // `parents` is rebuilt too: the plan drops the key that points at it
    // before any rebuild and adds it back after them.
    const { executed } = await rebuild('maria', true, true);
    asserts.assertEquals(executed.filter((sql) => sql === DROP_OWN).length, 1);
    asserts.assertEquals(
      executed.at(-1),
      'ALTER TABLE `children` ADD CONSTRAINT `fk_children_Parent` ' +
        'FOREIGN KEY (`ParentId`) REFERENCES `parents` (`Id`)',
    );
  });

  it('renders the same statements into the plan artifact', async () => {
    const { artifact } = await rebuild('maria', true);
    asserts.assertStringIncludes(
      artifact,
      `${DROP_OWN};\nDROP INDEX \`ix_children_byParent\` ON \`children\`;`,
    );
  });

  it('leaves Postgres alone: its constraint names are per table', async () => {
    const { executed } = await rebuild('postgres', true);
    asserts.assertEquals(executed.slice(0, 2), [
      'DROP INDEX IF EXISTS "ix_children_byParent"',
      'ALTER TABLE "children" RENAME TO "children__pre_migrate"',
    ]);
  });
});

/** A table whose `Parent` key points at itself: at its unique `Code`
 * from v1 (`held`) or from the rebuilding v2 only (`added`), or at its
 * primary key (`pk`). */
type SelfRef = 'added' | 'held' | 'pk';
const nodes = (encrypt: boolean, ref: SelfRef) =>
  Entity('nodes', {
    Id: Column.integer(),
    Code: Column.varchar(20),
    ParentCode: Column.varchar(20).nullable(),
    ParentId: Column.integer().nullable(),
    Note: note(encrypt),
  }, {
    pk: ['Id'],
    unique: { code: ['Code'] },
    ...(ref === 'pk'
      ? { fk: { Parent: { model: 'Nodes', on: { ParentId: 'Id' } } } }
      : encrypt || ref === 'held'
      ? { fk: { Parent: { model: 'Nodes', on: { ParentCode: 'Code' } } } }
      : {}),
  });

describe('norm.migrations: rebuild of a table with a foreign key to itself', () => {
  for (const dialect of ['maria', 'postgres'] as const) {
    const q = dialect === 'maria' ? '`' : '"';
    /** The DDL of the v2 that encrypts `Note`, which rebuilds the table. */
    const rebuild = async (ref: SelfRef) => {
      const { norm, executed } = recording(dialect);
      const dir = await makeTempDir({ prefix: 'norm-rebuild-self-fk-' });
      try {
        for (const encrypt of [false, true]) {
          executed.length = 0;
          const mig = new Migrator(
            norm().use(Schema('App', { Nodes: nodes(encrypt, ref) })),
            { dir },
          );
          await mig.snapshot();
          await mig.apply();
        }
      } finally {
        await removeDir(dir, { recursive: true });
      }
      return executed;
    };

    for (
      const [ref, column, target] of [
        ['added', 'ParentCode', 'Code'],
        ['held', 'ParentCode', 'Code'],
        ['pk', 'ParentId', 'Id'],
      ] as const
    ) {
      it(`${dialect}, key to ${target}, ${ref === 'added' ? 'added by' : 'held before'} the rebuild: adds it after the copy`, async () => {
        const executed = await rebuild(ref);
        const create = executed.find((sql) => sql.startsWith('CREATE TABLE'))!;
        asserts.assert(!create.includes('FOREIGN KEY'), create);
        asserts.assertEquals(executed.slice(-2), [
          `ALTER TABLE ${q}nodes${q} ADD CONSTRAINT ${q}fk_nodes_Parent${q} ` +
          `FOREIGN KEY (${q}${column}${q}) REFERENCES ${q}nodes${q} (${q}${target}${q})`,
          `DROP TABLE ${q}nodes__pre_migrate${q}`,
        ]);
      });
    }

    it(`${dialect}: drops a key to its own unique column before that column's index`, async () => {
      const executed = await rebuild('held');
      const dropFk = executed.findIndex((sql) =>
        sql.startsWith(`ALTER TABLE ${q}nodes${q} DROP`) &&
        sql.includes(`${q}fk_nodes_Parent${q}`)
      );
      const dropIndex = executed.findIndex((sql) =>
        sql.startsWith('DROP INDEX') && sql.includes('ux_nodes_code')
      );
      asserts.assert(dropFk >= 0 && dropFk < dropIndex, executed.join('\n'));
    });
  }
});
