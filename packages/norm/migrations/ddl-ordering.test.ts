/**
 * DDL-emission ordering — regressions for the MarketMaker field report
 * (packages/norm/BUGREPORT-2026-07-14): Postgres BYTEA typmod (F1),
 * `CREATE SCHEMA` namespace provisioning (F2), circular-FK ALTER-split
 * (F3), and self-referential non-PK-unique FK deferral (F5).
 *
 * Pure emission tests — `diffSnapshots` → `renderPlan` — so no live
 * database is needed; the fresh-DB plan's statement order is asserted
 * directly.
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { diffSnapshots, type MigrationSnapshot, renderPlan } from './mod.ts';
import type { SnapEntity } from './mod.ts';
import type { SqlDialect } from './plans.ts';
import { NormMigrationError } from '../errors/mod.ts';

const GEN = '2026-07-15T00:00:00.000Z';

function snap(entities: Record<string, SnapEntity>): MigrationSnapshot {
  return { format: 1, generatedAt: GEN, hash: 'test', entities };
}

/** Executable statements of the fresh-DB plan for one dialect. */
function fresh(
  entities: Record<string, SnapEntity>,
  dialect: SqlDialect = 'postgres',
): string[] {
  const { actions } = diffSnapshots(null, snap(entities), { dialect });
  return renderPlan(1, dialect, actions).statements;
}

/** Two new tables whose foreign keys point at each other. */
const CYCLE: Record<string, SnapEntity> = {
  Bot: {
    kind: 'TABLE',
    name: 'Bot',
    columns: {
      Id: { type: 'UUID' },
      ActiveConfigVersionId: { type: 'UUID', nullable: true },
    },
    primaryKeys: ['Id'],
    foreignKeys: {
      activeConfig: {
        columns: ['ActiveConfigVersionId'],
        references: { table: 'ConfigVersion', columns: ['Id'] },
      },
    },
  },
  ConfigVersion: {
    kind: 'TABLE',
    name: 'ConfigVersion',
    columns: { Id: { type: 'UUID' }, BotId: { type: 'UUID' } },
    primaryKeys: ['Id'],
    foreignKeys: {
      bot: {
        columns: ['BotId'],
        references: { table: 'Bot', columns: ['Id'] },
      },
    },
  },
};

/** A new table whose foreign key points at a unique column of its own. */
const SELF_REF: Record<string, SnapEntity> = {
  User: {
    kind: 'TABLE',
    name: 'User',
    columns: {
      Id: { type: 'UUID' },
      ReferralCode: { type: 'VARCHAR', length: 12 },
      ReferredBy: { type: 'VARCHAR', length: 12, nullable: true },
    },
    primaryKeys: ['Id'],
    uniques: { ReferralCode: ['ReferralCode'] },
    foreignKeys: {
      referredBy: {
        columns: ['ReferredBy'],
        references: { table: 'User', columns: ['ReferralCode'] },
      },
    },
  },
};

describe('norm.migrations DDL ordering (MarketMaker field report)', () => {
  it('F1: a binary length is dropped on Postgres (BYTEA, never BYTEA(32))', () => {
    const [create] = fresh({
      Instrument: {
        kind: 'TABLE',
        name: 'Instrument',
        columns: { Id: { type: 'UUID' }, Ref: { type: 'BINARY', length: 32 } },
        primaryKeys: ['Id'],
      },
    }).filter((s) => s.includes('CREATE TABLE'));
    asserts.assert(create.includes('BYTEA'), create);
    asserts.assertFalse(create.includes('BYTEA(32)'), create);
    // A real length type still carries its typmod.
    asserts.assert(create.includes('UUID'), create);
  });

  it('F2: CREATE SCHEMA IF NOT EXISTS precedes its qualified CREATE TABLE', () => {
    const stmts = fresh({
      User: {
        kind: 'TABLE',
        name: 'User',
        dbSchema: 'UserGroup',
        columns: { Id: { type: 'UUID' } },
        primaryKeys: ['Id'],
      },
    });
    const schemaIdx = stmts.findIndex((s) =>
      /CREATE SCHEMA IF NOT EXISTS "UserGroup"/.test(s)
    );
    const tableIdx = stmts.findIndex((s) =>
      s.includes('CREATE TABLE') && s.includes('"UserGroup"')
    );
    asserts.assert(schemaIdx >= 0, 'CREATE SCHEMA must be emitted');
    asserts.assert(tableIdx >= 0, 'qualified CREATE TABLE must be emitted');
    asserts.assert(schemaIdx < tableIdx, 'schema is created before its table');
  });

  it('F3: a circular FK pair is applyable — one edge ALTER-split after both CREATEs', () => {
    const stmts = fresh(CYCLE);
    const inlineFk = stmts.filter((s) =>
      s.includes('CREATE TABLE') && s.includes('FOREIGN KEY')
    );
    const alterFk = stmts.filter((s) =>
      s.startsWith('ALTER TABLE') && s.includes('FOREIGN KEY')
    );
    asserts.assertEquals(inlineFk.length, 1, 'exactly one FK stays inline');
    asserts.assertEquals(alterFk.length, 1, 'the cycle edge is deferred');
    // The deferred FK is applied after EVERY table exists.
    const alterIdx = stmts.findIndex((s) =>
      s.startsWith('ALTER TABLE') && s.includes('FOREIGN KEY')
    );
    const lastCreate = stmts.reduce(
      (acc, s, i) => (s.includes('CREATE TABLE') ? i : acc),
      -1,
    );
    asserts.assert(alterIdx > lastCreate, 'deferred FK follows all CREATEs');
  });

  it('F5: a self-ref FK to a non-PK unique column defers past its unique index', () => {
    const stmts = fresh(SELF_REF);
    const [create] = stmts.filter((s) => s.includes('CREATE TABLE'));
    asserts.assertFalse(
      create.includes('FOREIGN KEY'),
      'the self-ref FK is not inline',
    );
    const uxIdx = stmts.findIndex((s) =>
      /UNIQUE INDEX/i.test(s) && s.includes('ReferralCode')
    );
    const fkIdx = stmts.findIndex((s) =>
      s.startsWith('ALTER TABLE') && s.includes('FOREIGN KEY')
    );
    asserts.assert(uxIdx >= 0, 'the unique index is created');
    asserts.assert(fkIdx > uxIdx, 'the FK ALTER follows the unique index');
  });

  it('F3 and F5 on SQLite: every FK stays inline, as SQLite has no ALTER to add one', () => {
    for (const [entities, keys] of [[CYCLE, 2], [SELF_REF, 1]] as const) {
      const stmts = fresh(entities, 'sqlite');
      asserts.assertFalse(
        stmts.some((s) => s.startsWith('ALTER TABLE')),
        stmts.join('\n'),
      );
      asserts.assertEquals(
        stmts.filter((s) => s.startsWith('CREATE TABLE'))
          .join('\n').split('FOREIGN KEY').length - 1,
        keys,
      );
    }
  });

  it('a plain acyclic FK to a parent PK stays inline (no needless ALTER)', () => {
    const stmts = fresh({
      Post: {
        kind: 'TABLE',
        name: 'Post',
        columns: { Id: { type: 'UUID' }, AuthorId: { type: 'UUID' } },
        primaryKeys: ['Id'],
        foreignKeys: {
          author: {
            columns: ['AuthorId'],
            references: { table: 'User', columns: ['Id'] },
          },
        },
      },
      User: {
        kind: 'TABLE',
        name: 'User',
        columns: { Id: { type: 'UUID' } },
        primaryKeys: ['Id'],
      },
    });
    asserts.assertFalse(
      stmts.some((s) =>
        s.startsWith('ALTER TABLE') && s.includes('FOREIGN KEY')
      ),
      'acyclic PK-target FK needs no ALTER-split',
    );
    asserts.assert(
      stmts.some((s) =>
        s.includes('CREATE TABLE') && s.includes('FOREIGN KEY')
      ),
      'it stays inline',
    );
  });
});

describe('norm.migrations VIEW ordering', () => {
  const table: SnapEntity = {
    kind: 'TABLE',
    name: 'links',
    columns: { id: { type: 'INTEGER' }, n: { type: 'INTEGER' } },
    primaryKeys: ['id'],
  };
  const view = (
    name: string,
    query: Record<string, unknown>,
  ): SnapEntity => ({
    kind: 'VIEW',
    name,
    columns: { id: { type: 'INTEGER' } },
    query: {
      type: 'SELECT',
      columns: ['id'],
      projection: { '@id': true },
      ...query,
    } as SnapEntity['query'],
  });
  const viewOrder = (
    actions: ReturnType<typeof diffSnapshots>['actions'],
    type: 'CREATE_VIEW' | 'DROP_VIEW',
  ) =>
    actions.filter((a) => 'type' in a && a.type === type).map((a) =>
      (a as { view: string }).view
    );

  it('creates each view after the views it reads, whatever the key order', () => {
    // a_totals joins b_live, which reads c_base: keys sort the wrong way.
    const { actions } = diffSnapshots(
      null,
      snap({
        ATotals: view('a_totals', {
          table: 'links',
          joins: {
            live: {
              table: 'b_live',
              columns: ['id'],
              on: { '@live.@id': '@id' },
            },
          },
        }),
        BLive: view('b_live', { table: 'c_base' }),
        CBase: view('c_base', { table: 'links' }),
        Links: table,
      }),
    );
    asserts.assertEquals(viewOrder(actions, 'CREATE_VIEW'), [
      'c_base',
      'b_live',
      'a_totals',
    ]);
  });

  it('recreates an unchanged view that reads a changed one, readers dropped first', () => {
    const prev = snap({
      Links: table,
      ATotals: view('a_totals', { table: 'z_live' }),
      ZLive: view('z_live', { table: 'links' }),
    });
    const curr = snap({
      Links: table,
      ATotals: view('a_totals', { table: 'z_live' }),
      ZLive: view('z_live', { table: 'links', where: { '@n': 1 } }),
    });
    const { actions } = diffSnapshots(prev, curr);
    asserts.assertEquals(viewOrder(actions, 'DROP_VIEW'), [
      'a_totals',
      'z_live',
    ]);
    asserts.assertEquals(viewOrder(actions, 'CREATE_VIEW'), [
      'z_live',
      'a_totals',
    ]);
  });

  it('rejects views that read each other in a cycle', () => {
    const err = asserts.assertThrows(
      () =>
        diffSnapshots(
          null,
          snap({
            A: view('a', { table: 'b' }),
            B: view('b', { table: 'a' }),
          }),
        ),
      NormMigrationError,
    );
    asserts.assertEquals(err.code, 'VIEW_CYCLE');
  });
});

describe('norm.migrations foreign key column order', () => {
  const slots: SnapEntity = {
    kind: 'TABLE',
    name: 'slots',
    columns: {
      room: { type: 'INTEGER' },
      hour: { type: 'INTEGER' },
      code: { type: 'VARCHAR', length: 10 },
      zone: { type: 'VARCHAR', length: 10 },
    },
    primaryKeys: ['room', 'hour'],
    uniques: { place: ['code', 'zone'] },
  };
  // Both keys list their columns in the other order from their target.
  const bookings: SnapEntity = {
    kind: 'TABLE',
    name: 'bookings',
    columns: {
      id: { type: 'INTEGER' },
      atHour: { type: 'INTEGER' },
      inRoom: { type: 'INTEGER' },
      zone: { type: 'VARCHAR', length: 10 },
      code: { type: 'VARCHAR', length: 10 },
    },
    primaryKeys: ['id'],
    foreignKeys: {
      Slot: {
        columns: ['atHour', 'inRoom'],
        references: { table: 'slots', columns: ['hour', 'room'] },
      },
      Place: {
        columns: ['zone', 'code'],
        references: { table: 'slots', columns: ['zone', 'code'] },
        onDelete: 'CASCADE',
      },
    },
  };
  const entities = { Slots: slots, Bookings: bookings };

  for (const dialect of ['postgres', 'maria', 'sqlite'] as const) {
    it(`${dialect}: both lists follow the target key, pairs kept`, () => {
      const q = dialect === 'maria' ? '`' : '"';
      const list = (...cols: string[]) =>
        `(${cols.map((c) => `${q}${c}${q}`).join(', ')})`;
      const sql = fresh(entities, dialect).join('\n');
      asserts.assertStringIncludes(
        sql,
        `FOREIGN KEY ${list('inRoom', 'atHour')} REFERENCES ${q}slots${q} ${
          list('room', 'hour')
        }`,
      );
      asserts.assertStringIncludes(
        sql,
        `FOREIGN KEY ${list('code', 'zone')} REFERENCES ${q}slots${q} ${
          list('code', 'zone')
        } ON DELETE CASCADE`,
      );
    });
  }

  it('plans nothing for a key already applied in its declared order', () => {
    asserts.assertEquals(
      diffSnapshots(snap(entities), snap(entities)).actions,
      [],
    );
    const widened: Record<string, SnapEntity> = {
      ...entities,
      Bookings: {
        ...bookings,
        columns: {
          ...bookings.columns,
          note: { type: 'VARCHAR', length: 20, nullable: true },
        },
      },
    };
    const stmts = renderPlan(
      2,
      'postgres',
      diffSnapshots(snap(entities), snap(widened)).actions,
    ).statements;
    asserts.assertEquals(stmts.length, 1, stmts.join('\n'));
    asserts.assertStringIncludes(stmts[0]!, 'ADD COLUMN "note"');
  });

  it('a rebuild recreates the key in the target key order', () => {
    const relaxed: Record<string, SnapEntity> = {
      ...entities,
      Bookings: {
        ...bookings,
        columns: {
          ...bookings.columns,
          zone: { type: 'VARCHAR', length: 10, nullable: true },
        },
      },
    };
    const { actions } = diffSnapshots(snap(entities), snap(relaxed), {
      inPlaceAlter: false,
    });
    const rebuild = actions.find((a) => 'kind' in a);
    asserts.assertEquals(rebuild?.to.foreignKeys?.Slot, {
      columns: ['inRoom', 'atHour'],
      references: { table: 'slots', columns: ['room', 'hour'] },
    });
  });

  it('keeps the declared order when a unique group already has it', () => {
    const both = {
      Slots: {
        ...slots,
        uniques: { place: ['code', 'zone'], back: ['zone', 'code'] },
      },
      Bookings: bookings,
    };
    asserts.assertStringIncludes(
      fresh(both).join('\n'),
      'FOREIGN KEY ("zone", "code") REFERENCES "slots" ("zone", "code")',
    );
  });
});
