/**
 * A unique index names its nullable columns, so MongoDB can build it as
 * a partial index; on MongoDB a change in them builds it again, and a
 * plain lookup index goes beside it.
 *
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import {
  diffSnapshots,
  type MigrationSnapshot,
  type SnapEntity,
} from './mod.ts';

const snap = (entities: Record<string, SnapEntity>): MigrationSnapshot => ({
  format: 1,
  generatedAt: '2026-12-10T00:00:00.000Z',
  hash: 'test',
  entities,
});

const people = (codeNullable: boolean): SnapEntity => ({
  kind: 'TABLE',
  name: 'people',
  columns: {
    id: { type: 'INTEGER' },
    email: { type: 'VARCHAR', length: 90, nullable: true },
    tenant: { type: 'INTEGER' },
    code: {
      type: 'VARCHAR',
      length: 9,
      ...(codeNullable ? { nullable: true as const } : {}),
    },
    handle: { type: 'VARCHAR', length: 20 },
  },
  primaryKeys: ['id'],
  uniques: {
    email: ['email'],
    tenantCode: ['tenant', 'code'],
    handle: ['handle'],
  },
});

/** The index creates of a diff, by name → their `nullable`. */
const uniques = (actions: ReadonlyArray<unknown>) =>
  Object.fromEntries(
    actions.flatMap((a) => {
      const q = a as { type?: string; index?: string; nullable?: string[] };
      return q.type === 'CREATE_INDEX' ? [[q.index, q.nullable ?? null]] : [];
    }),
  );

describe('norm.migrations a unique index over nullable columns', () => {
  it('names the nullable columns of each unique index it creates', () => {
    const { actions } = diffSnapshots(null, snap({ People: people(true) }));
    asserts.assertEquals(uniques(actions), {
      ux_people_email: ['@email'],
      ux_people_tenantCode: ['@code'],
      ux_people_handle: null,
    });
  });

  it('on MongoDB, adds a lookup index beside each, unless one is declared on exactly its columns', () => {
    const declared: SnapEntity = {
      ...people(true),
      indexes: { byEmail: ['email'] },
    };
    const cases: Array<[SnapEntity, string[]]> = [
      [people(true), ['email']],
      [declared, []],
    ];
    for (const [e, lookups] of cases) {
      const { actions } = diffSnapshots(
        null,
        snap({ People: e }),
        { dialect: 'mongo' },
      );
      const plain = actions.flatMap((a) => {
        const q = a as { type?: string; index?: string; unique?: boolean };
        return q.type === 'CREATE_INDEX' && q.unique !== true ? [q.index] : [];
      });
      asserts.assertEquals(plain, [
        ...(lookups.length === 0 ? ['ix_people_byEmail'] : []),
        ...lookups.map((k) => `ul_people_${k}`),
        'ul_people_tenantCode',
      ]);
    }
  });

  it('on MongoDB, builds the index again when a column of it changes nullability', () => {
    for (const [from, to] of [[false, true], [true, false]]) {
      const { actions } = diffSnapshots(
        snap({ People: people(from) }),
        snap({ People: people(to) }),
        { dialect: 'mongo' },
      );
      const drops = actions.flatMap((a) => {
        const q = a as { type?: string; index?: string };
        return q.type === 'DROP_INDEX' ? [q.index] : [];
      });
      // The lookup index comes and goes with the nullable column.
      asserts.assertEquals(drops, [
        'ux_people_tenantCode',
        ...(from ? ['ul_people_tenantCode'] : []),
      ]);
      asserts.assertEquals(uniques(actions), {
        ux_people_tenantCode: to ? ['@code'] : null,
        ...(to ? { ul_people_tenantCode: null } : {}),
      });
    }
  });

  it('on MongoDB, drops the lookup index with its unique, and on a rollback that removes the unique', () => {
    const plain: SnapEntity = { ...people(true), uniques: {} };
    for (const reverse of [false, true]) {
      // A rollback diffs from the newer snapshot to the older one.
      const { actions } = diffSnapshots(
        snap({ People: people(true) }),
        snap({ People: plain }),
        { dialect: 'mongo', reverse },
      );
      asserts.assertEquals(
        actions.flatMap((a) => {
          const q = a as { type?: string; index?: string };
          return q.type === 'DROP_INDEX' ? [q.index] : [];
        }),
        [
          'ux_people_email',
          'ux_people_tenantCode',
          'ux_people_handle',
          'ul_people_email',
          'ul_people_tenantCode',
        ],
      );
    }
  });

  it('on a SQL engine, leaves the index alone when a column changes nullability', () => {
    const { actions } = diffSnapshots(
      snap({ People: people(false) }),
      snap({ People: people(true) }),
      { dialect: 'postgres' },
    );
    asserts.assertEquals(
      actions.filter((a) =>
        (a as { type?: string }).type?.endsWith('_INDEX') === true
      ),
      [],
    );
  });
});
