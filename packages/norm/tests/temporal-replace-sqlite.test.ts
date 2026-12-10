/**
 * `temporal.replaceScheduled`: an insert at the start of a version that
 * has not started replaces it in place; every other write at an
 * existing start throws (live SQLite).
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  Entity,
  Norm,
  type NormDb,
  NormQueryError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const planColumns = {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Fees: Column.integer(),
};
const Plans = Entity('tr_plans', planColumns, {
  pk: ['Id'],
  temporal: { key: ['Name'], replaceScheduled: true },
});
/** The same table shape with the flag off: the default. */
const Fixed = Entity('tr_fixed', planColumns, {
  pk: ['Id'],
  temporal: { key: ['Name'] },
});
/** Rows that point at a plan version, one per delete action. Notes is
 * audited and cached. */
const Notes = Entity('tr_notes', {
  id: Column.integer(),
  planId: Column.varchar(40),
}, {
  pk: ['id'],
  cache: 5,
  fk: { Plan: { model: 'Plans', on: { planId: 'Id' }, onDelete: 'CASCADE' } },
  audit: { name: 'TrNoteAudit' },
});
const Pins = Entity('tr_pins', {
  id: Column.integer(),
  planId: Column.varchar(40),
}, {
  pk: ['id'],
  fk: { Plan: { model: 'Plans', on: { planId: 'Id' }, onDelete: 'RESTRICT' } },
});
const Flags = Entity('tr_flags', {
  id: Column.integer(),
  planId: Column.varchar(40).nullable(),
}, {
  pk: ['id'],
  fk: { Plan: { model: 'Plans', on: { planId: 'Id' }, onDelete: 'SET_NULL' } },
});
/** Encrypted, hashed, defaulted and nullable columns, insert hooks, and
 * a read cache. */
let cardInserts = 0;
const Cards = Entity('tr_cards', {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Secret: Column.varchar(40).encrypt().hash(),
  Tier: Column.varchar(10).default('basic'),
  Note: Column.varchar(20).nullable(),
}, {
  pk: ['Id'],
  cache: 5,
  temporal: { key: ['Name'], replaceScheduled: true },
  hooks: {
    beforeInsert: () => {
      cardInserts++;
    },
    beforeUpdate: () => {
      throw new Error('beforeUpdate ran');
    },
  },
});

const Tree = Schema('TemporalReplace', {
  Plans,
  Fixed,
  Notes,
  Pins,
  Flags,
  Cards,
});
const SENTINEL = Date.parse('2099-12-31T23:59:59.999Z');
const ms = (v: unknown) => new Date(v as string | Date).getTime();

describe('norm temporal replaceScheduled (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof Tree)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-temporal-replace-' }));
    return dirs[dirs.length - 1]!;
  };
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000);
  /** Each version as [Fees, EffectiveFrom, EffectiveTo], oldest first. */
  const history = async (name: string, key: 'Plans' | 'Fixed' = 'Plans') =>
    (await db.repo(key).find({ '@Name': name }, {
      orderBy: { '@EffectiveFrom': 'ASC' },
    })).data.map((r) => [r.Fees, ms(r.EffectiveFrom), ms(r.EffectiveTo)]);
  const overlaps = async (fn: () => Promise<unknown>) => {
    const err = await asserts.assertRejects(fn, NormQueryError);
    asserts.assertEquals(err.code, 'TEMPORAL_OVERLAP');
    return err;
  };

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      cache: { engine: 'MEMORY' },
      secret: 'x'.repeat(32),
    });
    db = norm.use(Tree);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('replaces a scheduled version between two others; the chain is unchanged', async () => {
    const repo = db.repo('Plans');
    const [s1, s2] = [inHours(1), inHours(2)];
    const now = await repo.insert({ Name: 'Mid', Fees: 1 });
    const old = await repo.insert({ Name: 'Mid', Fees: 2, EffectiveFrom: s1 });
    await repo.insert({ Name: 'Mid', Fees: 3, EffectiveFrom: s2 });
    const res = await repo.insert({ Name: 'Mid', Fees: 20, EffectiveFrom: s1 });

    asserts.assertEquals(res.count, 1);
    asserts.assertEquals(res.data[0]!.Id, old.data[0]!.Id);
    asserts.assertEquals(res.data[0]!.Fees, 20);
    asserts.assertEquals(await history('Mid'), [
      [1, ms(now.data[0]!.EffectiveFrom), s1.getTime()],
      [20, s1.getTime(), s2.getTime()],
      [3, s2.getTime(), SENTINEL],
    ]);
  });

  it('replaces the last, open-ended version', async () => {
    const repo = db.repo('Plans');
    const s1 = inHours(1);
    const now = await repo.insert({ Name: 'Last', Fees: 1 });
    await repo.insert({ Name: 'Last', Fees: 2, EffectiveFrom: s1 });
    await repo.insert({ Name: 'Last', Fees: 20, EffectiveFrom: s1 });

    asserts.assertEquals(await history('Last'), [
      [1, ms(now.data[0]!.EffectiveFrom), s1.getTime()],
      [20, s1.getTime(), SENTINEL],
    ]);
  });

  it('with the flag off, the same write throws and names the flag', async () => {
    const repo = db.repo('Fixed');
    const s1 = inHours(1);
    await repo.insert({ Name: 'Off', Fees: 1, EffectiveFrom: s1 });
    const err = await overlaps(() =>
      repo.insert({ Name: 'Off', Fees: 2, EffectiveFrom: s1 })
    );
    asserts.assertStringIncludes(err.message, 'temporal.replaceScheduled');
    asserts.assertEquals(await history('Off', 'Fixed'), [
      [1, s1.getTime(), SENTINEL],
    ]);
  });

  it('never replaces a version that has started', async () => {
    const repo = db.repo('Plans');
    const now = await repo.insert({ Name: 'Live', Fees: 1 });
    const err = await overlaps(() =>
      repo.insert({
        Name: 'Live',
        Fees: 2,
        EffectiveFrom: now.data[0]!.EffectiveFrom,
      })
    );
    asserts.assertEquals(err.message.includes('replaceScheduled'), false);
    asserts.assertEquals((await history('Live')).map(([f]) => f), [1]);
  });

  it('counts a version starting within the skew tolerance as started', async () => {
    const repo = db.repo('Plans');
    const soon = new Date(Date.now() + 500);
    await repo.insert({ Name: 'Soon', Fees: 1, EffectiveFrom: soon });
    await overlaps(() =>
      repo.insert({ Name: 'Soon', Fees: 2, EffectiveFrom: soon })
    );
    asserts.assertEquals((await history('Soon')).map(([f]) => f), [1]);
  });

  it('two rows of one batch at the same start still throw, and write nothing', async () => {
    const repo = db.repo('Plans');
    const s1 = inHours(1);
    const pair = [
      { Name: 'Pair', Fees: 1, EffectiveFrom: s1 },
      { Name: 'Pair', Fees: 2, EffectiveFrom: s1 },
    ];
    await overlaps(() => repo.insert(pair));
    asserts.assertEquals(await history('Pair'), []);

    await repo.insert({ Name: 'Pair', Fees: 0, EffectiveFrom: s1 });
    await overlaps(() => repo.insert(pair));
    asserts.assertEquals((await history('Pair')).map(([f]) => f), [0]);

    await repo.insert([
      { Name: 'Other', Fees: 9 },
      { Name: 'Pair', Fees: 1, EffectiveFrom: s1 },
    ]);
    asserts.assertEquals((await history('Pair')).map(([f]) => f), [1]);
  });

  it('stores the new row as an insert would, keeping the primary key', async () => {
    const repo = db.repo('Cards');
    const s1 = inHours(1);
    const old = await repo.insert({
      Name: 'Card',
      Secret: 'old',
      Tier: 'gold',
      Note: 'first',
      EffectiveFrom: s1,
    });
    asserts.assertEquals((await repo.find({ '@Name': 'Card' })).count, 1);
    const inserts = cardInserts;
    const res = await repo.insert({
      Name: 'Card',
      Secret: 'new',
      EffectiveFrom: s1,
    });

    asserts.assertEquals(cardInserts, inserts + 1);
    const pick = (r: Record<string, unknown>) => ({
      Id: r.Id,
      Secret: r.Secret,
      Tier: r.Tier,
      Note: r.Note,
      EffectiveFrom: ms(r.EffectiveFrom),
      EffectiveTo: ms(r.EffectiveTo),
    });
    const want = {
      Id: old.data[0]!.Id,
      Secret: 'new',
      Tier: 'basic',
      Note: null,
      EffectiveFrom: s1.getTime(),
      EffectiveTo: SENTINEL,
    };
    asserts.assertEquals(res.data.map(pick), [want]);
    const stored = await repo.find({ '@Name': 'Card' });
    asserts.assertEquals(stored.data.map(pick), [want]);
    asserts.assertEquals((await repo.find({ '@Secret': 'new' })).count, 1);
    asserts.assertEquals((await repo.find({ '@Secret': 'old' })).count, 0);
  });

  it("refuses a primary key other than the replaced version's", async () => {
    const repo = db.repo('Plans');
    const s1 = inHours(1);
    const old = await repo.insert({ Name: 'Key', Fees: 1, EffectiveFrom: s1 });
    const err = await overlaps(() =>
      repo.insert({ Id: 'other', Name: 'Key', Fees: 2, EffectiveFrom: s1 })
    );
    asserts.assertStringIncludes(err.message, "'Id'");
    asserts.assertEquals((await history('Key')).map(([f]) => f), [1]);

    const res = await repo.insert({
      Id: old.data[0]!.Id,
      Name: 'Key',
      Fees: 2,
      EffectiveFrom: s1,
    });
    asserts.assertEquals(res.data[0]!.Id, old.data[0]!.Id);
    asserts.assertEquals((await history('Key')).map(([f]) => f), [2]);
  });

  it('a RESTRICT row that references the replaced version does not block it', async () => {
    const repo = db.repo('Plans');
    const s1 = inHours(1);
    const old = await repo.insert({ Name: 'Pin', Fees: 1, EffectiveFrom: s1 });
    const id = old.data[0]!.Id;
    await db.repo('Pins').insert({ id: 1, planId: id });
    const res = await repo.insert({ Name: 'Pin', Fees: 2, EffectiveFrom: s1 });

    asserts.assertEquals(res.data[0]!.Id, id);
    asserts.assertEquals((await history('Pin')).map(([f]) => f), [2]);
    asserts.assertEquals(
      (await db.repo('Pins').find()).data.map((r) => r.planId),
      [id],
    );
  });

  it('a CASCADE row that references the replaced version stays, and its audit stays open', async () => {
    const repo = db.repo('Plans');
    const s1 = inHours(1);
    const old = await repo.insert({ Name: 'Note', Fees: 1, EffectiveFrom: s1 });
    const id = old.data[0]!.Id;
    await db.repo('Notes').insert({ id: 1, planId: id });
    asserts.assertEquals((await db.repo('Notes').find()).count, 1); // cached
    const res = await repo.insert({ Name: 'Note', Fees: 2, EffectiveFrom: s1 });

    asserts.assertEquals(
      (await db.repo('Notes').find()).data.map((r) => r.planId),
      [id],
    );
    const open = await db.repo('TrNoteAudit').find({
      '@id': 1,
      '@EffectiveTo': new Date(SENTINEL),
    });
    asserts.assertEquals(open.data.map((r) => r.planId), [id]);
    asserts.assertEquals(res.data[0]!.Id, id);
  });

  it('a SET_NULL row that references the replaced version keeps its reference', async () => {
    const repo = db.repo('Plans');
    const s1 = inHours(1);
    const old = await repo.insert({ Name: 'Flag', Fees: 1, EffectiveFrom: s1 });
    const id = old.data[0]!.Id;
    await db.repo('Flags').insert({ id: 1, planId: id });
    const res = await repo.insert({ Name: 'Flag', Fees: 2, EffectiveFrom: s1 });

    asserts.assertEquals(
      (await db.repo('Flags').find()).data.map((r) => r.planId),
      [id],
    );
    asserts.assertEquals(res.data[0]!.Id, id);
  });
});
