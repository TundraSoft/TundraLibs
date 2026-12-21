/**
 * A rebuild's structural copy selects each renamed column under its new
 * name, so MongoDB, which writes the fields the copy's projection names,
 * stores it there. The SQL engines insert by position. The live proof
 * is `tests/mongo-rebuild-rename-live.test.ts`.
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { MongoTranslator } from '@tundralibs/oql/translator';
import { Column, Entity } from '../mod.ts';
import {
  buildSnapshot,
  diffSnapshots,
  isRebuild,
  rebuildDdlPlan,
  renderPlan,
} from './mod.ts';

const GEN = '2026-12-21T00:00:00.000Z';
const snapshot = (items: Parameters<typeof buildSnapshot>[0][string]) =>
  buildSnapshot({ Items: items }, GEN);

const before = snapshot(Entity('items', {
  id: Column.integer(),
  label: Column.varchar(40),
  note: Column.varchar(40),
}, { pk: ['id'] }));
// The key column's rename is a primary-key change: a rebuild that also
// carries the rename of `note`, which is no key.
const after = snapshot(Entity('items', {
  uid: Column.integer().renamedFrom('id'),
  label: Column.varchar(40),
  memo: Column.varchar(40).renamedFrom('note'),
}, { pk: ['uid'] }));

describe('norm.migrations rebuild copy of a renamed column', () => {
  it('MongoDB writes each renamed column under its new name', () => {
    const rebuild = diffSnapshots(before, after, { dialect: 'mongo' })
      .actions.find(isRebuild);
    asserts.assertExists(rebuild);
    const copy = rebuildDdlPlan(rebuild, 'mongo').structuralCopy;
    asserts.assertExists(copy);
    const [project] = new MongoTranslator().insertQuery(copy).params
      .pipeline as Record<string, Record<string, unknown>>[];
    asserts.assertEquals(project!.$project, {
      label: 1,
      memo: '$note',
      uid: '$id',
      _id: 0,
    });
  });

  it('the SQL engines still insert the old values into the new columns', () => {
    const q = { sqlite: '"', postgres: '"', maria: '`' } as const;
    for (const dialect of ['sqlite', 'postgres', 'maria'] as const) {
      const { actions } = diffSnapshots(before, after, {
        dialect,
        inPlaceAlter: dialect !== 'sqlite',
      });
      const c = (name: string) => `${q[dialect]}${name}${q[dialect]}`;
      asserts.assertEquals(
        renderPlan(2, dialect, actions).statements
          .filter((s) => s.startsWith('INSERT')),
        [
          `INSERT INTO ${c('items')} (${c('label')}, ${c('memo')}, ` +
          `${c('uid')}) SELECT ${c('label')} AS ${c('label')}, ` +
          `${c('note')} AS ${c('memo')}, ${c('id')} AS ${c('uid')} ` +
          `FROM ${c('items__pre_migrate')}`,
        ],
        dialect,
      );
    }
  });
});
