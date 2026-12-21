/**
 * Generated-Guardian unit tests: per-type cell guardians (`.guard()`
 * mapped from specs, physical width/integer-ness layered on top),
 * default rehydration, write-guardian composition and batch-error
 * paths — direct, no repo pipeline.
 */

import { Buffer } from 'node:buffer';
import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import * as asserts from '@std/asserts';
import { Guardian, GuardianError } from '@tundralibs/guardian';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema } from './mod.ts';
import { Migrator } from './migrations/mod.ts';
import {
  buildCellGuardian,
  buildWriteGuardians,
  rehydrateDefault,
  validateRows,
} from './guardians.ts';
import type { ColumnSpec } from './definition/mod.ts';
import { NormValidationError } from './errors/mod.ts';

/** Emit specs through the public definition layer. */
const Specs = Entity('specs', {
  vc: Column.varchar(5).guard(Guardian.string().minLength(2)),
  txt: Column.text().guard(Guardian.string().maxLength(4)),
  patterned: Column.text().guard(Guardian.string().pattern(/^[a-z]+$/)),
  senum: Column.enum(['on', 'off']),
  int: Column.integer().guard(Guardian.number().min(1).max(10)),
  ienum: Column.enum([1, 2, 3]),
  dec: Column.decimal(6, 2).guard(Guardian.number().min(0.5).max(9.5)),
  // Decimal columns have no Column.enum() equivalent (it only derives
  // VARCHAR/INTEGER/BIGINT) — .isIn() gives the same literal-set
  // restriction without TS narrowing.
  disIn: Column.decimal(4, 1).guard(Guardian.number().isIn([1.5, 2.5])),
  big: Column.bigint().guard(Guardian.bigint().min(10n).max(100n)),
  benum: Column.enum([1n, 2n]),
  when: Column.timestamp().guard(
    Guardian.date()
      .min(new Date('2020-01-01T00:00:00Z'))
      .max(new Date('2030-01-01T00:00:00Z')),
  ),
  flag: Column.boolean(),
}, { pk: ['vc'] }).columns;

describe('norm.guardians (cell guardians + validateRows)', () => {
  it('string: physical length cap always applies, guard() adds the rest', () => {
    asserts.assertEquals(buildCellGuardian(Specs.vc).parse('abc'), 'abc');
    asserts.assertThrows(() => buildCellGuardian(Specs.vc).parse('a')); // guard() minLength
    // Physical VARCHAR(5) cap enforced regardless of the guard.
    asserts.assertThrows(() => buildCellGuardian(Specs.vc).parse('toolong'));
    asserts.assertEquals(buildCellGuardian(Specs.txt).parse('abcd'), 'abcd');
    asserts.assertThrows(() => buildCellGuardian(Specs.txt).parse('abcde')); // guard() maxLength
    asserts.assertEquals(
      buildCellGuardian(Specs.patterned).parse('abc'),
      'abc',
    );
    asserts.assertThrows(() => buildCellGuardian(Specs.patterned).parse('AB'));
  });

  it('Column.enum(): string/integer/bigint variants, narrows and validates', () => {
    asserts.assertEquals(buildCellGuardian(Specs.senum).parse('on'), 'on');
    asserts.assertThrows(() => buildCellGuardian(Specs.senum).parse('maybe'));
    asserts.assertEquals(buildCellGuardian(Specs.ienum).parse(2), 2);
    asserts.assertThrows(() => buildCellGuardian(Specs.ienum).parse(9));
    asserts.assertEquals(buildCellGuardian(Specs.benum).parse(1n), 1n);
    asserts.assertThrows(() => buildCellGuardian(Specs.benum).parse(3n));
  });

  it('integer + decimal: guard() range, physical integer-ness always applies', () => {
    asserts.assertEquals(buildCellGuardian(Specs.int).parse(5), 5);
    asserts.assertThrows(() => buildCellGuardian(Specs.int).parse(0));
    asserts.assertThrows(() => buildCellGuardian(Specs.int).parse(11));
    asserts.assertThrows(() => buildCellGuardian(Specs.int).parse(1.5)); // physical integer() check
    asserts.assertEquals(buildCellGuardian(Specs.dec).parse(1.25), 1.25);
    asserts.assertThrows(() => buildCellGuardian(Specs.dec).parse(0.1));
    asserts.assertThrows(() => buildCellGuardian(Specs.dec).parse(9.9));
    asserts.assertEquals(buildCellGuardian(Specs.disIn).parse(2.5), 2.5);
    asserts.assertThrows(() => buildCellGuardian(Specs.disIn).parse(3.5));
  });

  it('bigint: guard() range (bounds live inside the guardian, not the spec)', () => {
    asserts.assertEquals(buildCellGuardian(Specs.big).parse(50n), 50n);
    asserts.assertThrows(() => buildCellGuardian(Specs.big).parse(5n));
    asserts.assertThrows(() => buildCellGuardian(Specs.big).parse(500n));
  });

  it('date: guard() min/max bounds', () => {
    const g = buildCellGuardian(Specs.when);
    const ok = new Date('2025-06-01T00:00:00Z');
    asserts.assertEquals(g.parse(ok), ok);
    asserts.assertThrows(() => g.parse(new Date('2010-01-01T00:00:00Z')));
    asserts.assertThrows(() => g.parse(new Date('2031-01-01T00:00:00Z')));
  });

  it('date: a string that names no offset is read as UTC', () => {
    // Fails under a non-UTC TZ without the fix.
    const at = new Date('2025-06-01T10:00:00Z');
    for (const spec of [Specs.when, Column.timestamp().spec]) {
      const g = buildCellGuardian(spec);
      asserts.assertEquals(g.parse('2025-06-01T10:00:00'), at);
      asserts.assertEquals(g.parse('2025-06-01 10:00:00'), at);
      asserts.assertEquals(g.parse('2025-06-01T15:30:00+05:30'), at);
    }
  });

  it('date: a rejected string is reported as the caller sent it', () => {
    const e = asserts.assertThrows(
      () =>
        buildCellGuardian(Column.timestamp().spec).parse('2026-01-15T25:00:00'),
      GuardianError,
      'Cannot coerce "2026-01-15T25:00:00" to Date',
    );
    asserts.assertEquals(e.context.got, '2026-01-15T25:00:00');
  });

  it('date: a day or time no calendar has is rejected, not rolled over', () => {
    const impossible = [
      '2026-02-30',
      '2026-02-29',
      '2026-02-30T10:00:00Z',
      '2026-04-31 10:00:00',
      '2026-02-30T10:00:00+05:30',
      '2026-01-01T24:00:00Z',
    ];
    const specs = [
      Column.date().spec,
      Column.datetime().spec,
      Column.timestamp().spec,
      Column.timestamptz().spec,
    ];
    for (const spec of specs) {
      const g = buildCellGuardian(spec);
      for (const text of impossible) {
        asserts.assertThrows(
          () => g.parse(text),
          GuardianError,
          `Cannot coerce "${text}" to Date`,
        );
      }
      asserts.assertEquals(
        g.parse('2024-02-29'),
        new Date('2024-02-29T00:00:00Z'),
      );
      // A Date is an instant already, however it was built.
      const rolled = new Date(Date.UTC(2026, 1, 30));
      asserts.assertEquals(g.parse(rolled), rolled);
    }
  });

  it('date: text that is not ISO 8601 is rejected, under a guard() too', () => {
    // The runtime reads these in the host's zone; the first as March 2.
    const loose = [
      'Feb 30 2026',
      'Jan 15 2026 10:00',
      '2026/01/15',
      '01/15/2026',
    ];
    const specs = [
      Column.date().spec,
      Column.datetime().spec,
      Column.timestamp().spec,
      Column.timestamptz().spec,
      Specs.when,
    ];
    for (const spec of specs) {
      const g = buildCellGuardian(spec);
      for (const text of loose) {
        asserts.assertThrows(
          () => g.parse(text),
          GuardianError,
          `Cannot coerce "${text}" to Date`,
        );
      }
    }
  });

  it('date: an offset with no colon is the same instant', () => {
    const g = buildCellGuardian(Column.timestamptz().spec);
    const at = new Date('2025-06-01T10:00:00Z');
    asserts.assertEquals(g.parse('2025-06-01T15:30:00+0530'), at);
    asserts.assertEquals(g.parse('2025-06-01T02:00:00-08'), at);
  });

  it('boolean + unrecognised types', () => {
    asserts.assertEquals(buildCellGuardian(Specs.flag).parse(true), true);
    asserts.assertEquals(buildCellGuardian(Specs.flag).parse(false), false);
    // Hand-built spec with a type the definition layer never emits —
    // defensively passes anything through.
    const weird = { type: 'GEOMETRY' } as unknown as ColumnSpec;
    asserts.assertEquals(
      buildCellGuardian(weird).parse('anything'),
      'anything',
    );
  });

  it('json: no schema falls back to the generic non-array-object check', () => {
    const bare = Column.json<{ tags: string[] }>().spec;
    const g = buildCellGuardian(bare);
    asserts.assertEquals(g.parse({ tags: ['a'] }), { tags: ['a'] });
    asserts.assertThrows(() => g.parse('nope'), GuardianError);
    asserts.assertThrows(() => g.parse(['not', 'an', 'object']), GuardianError);
  });

  it("json: Column.json(schema) validates per-key with the schema's own guardian", () => {
    const Preferences = Guardian.object({
      theme: Guardian.enum(['light', 'dark'] as const),
      notifications: Guardian.boolean(),
    });
    const spec = Column.json(Preferences).spec;
    const g = buildCellGuardian(spec);

    asserts.assertEquals(
      g.parse({ theme: 'dark', notifications: true }),
      { theme: 'dark', notifications: true },
    );

    // Rejected with the SCHEMA's own per-key message, not the generic
    // "must be a non-array object" fallback.
    let issue: GuardianError | undefined;
    try {
      g.parse({ theme: 'blue', notifications: true });
    } catch (e) {
      if (e instanceof GuardianError) issue = e;
    }
    asserts.assertEquals(issue !== undefined, true);
    const messages = Array.from(issue!.leafErrors())
      .map((l) => l.error.message).join(' ');
    asserts.assertEquals(messages.includes('non-array object'), false);

    // Missing a required key is also a per-key schema error.
    asserts.assertThrows(() => g.parse({ theme: 'dark' }), GuardianError);
  });

  it('rehydrateDefault: bigint-as-string, ISO date, function passthrough, others verbatim', () => {
    const bigSpec = Specs.big;
    asserts.assertEquals(rehydrateDefault(bigSpec, '42'), 42n);
    const d = rehydrateDefault(Specs.when, '2024-05-06T07:08:09.000Z');
    asserts.assertEquals(d instanceof Date, true);
    asserts.assertEquals((d as Date).toISOString(), '2024-05-06T07:08:09.000Z');
    const fn = () => 7;
    asserts.assertEquals(rehydrateDefault(Specs.int, fn), fn);
    asserts.assertEquals(rehydrateDefault(Specs.int, 7), 7);
  });

  it('a binary default: kept as declared, a fresh plain Uint8Array per use', () => {
    for (
      const col of [Column.blob(), Column.binary(2), Column.varbinary(4)]
    ) {
      const declared = new Uint8Array([1, 2]);
      const def = Entity('bin_default', {
        id: Column.integer(),
        b: col.default(declared).defaultOnUpdate(Buffer.from([3, 4])),
        e: col.default(new Uint8Array(0)),
      }, { pk: ['id'] });
      // Changing the caller's array after defining it changes nothing.
      declared[0] = 9;
      const { insert, update } = buildWriteGuardians(
        def.columns as unknown as Record<string, ColumnSpec>,
      );
      const first = insert.parse({ id: 1 }) as { b: Uint8Array };
      first.b[1] = 9;
      const second = insert.parse({ id: 2 }) as { b: Uint8Array; e: unknown };
      asserts.assertEquals([...second.b], [1, 2]);
      asserts.assertEquals(second.e, new Uint8Array(0));
      const touched = update.parse({}) as { b: Uint8Array };
      asserts.assertStrictEquals(
        Object.getPrototypeOf(touched.b),
        Uint8Array.prototype,
      );
      asserts.assertEquals([...touched.b], [3, 4]);
    }
    // Only a binary column turns bytes into hex.
    const forced = Column.json().default(new Uint8Array(2) as never);
    asserts.assertInstanceOf(forced.spec.default?.insert, Uint8Array);
  });

  it('rehydrateDefault: a date-time default that names no offset is UTC', () => {
    // Fails under a non-UTC TZ without the fix.
    const at = new Date('2026-01-15T10:00:00Z');
    for (const spec of [Specs.when, Column.timestamp().spec]) {
      asserts.assertEquals(rehydrateDefault(spec, '2026-01-15T10:00:00'), at);
      asserts.assertEquals(rehydrateDefault(spec, '2026-01-15 10:00'), at);
    }
  });

  it('validateRows: batch failures prefix the row index; parsed rows carry defaults', () => {
    const def = Entity('rows', {
      id: Column.integer(),
      status: Column.enum(['a', 'b']).default('a'),
    }, { pk: ['id'] });
    const { insert } = buildWriteGuardians(
      def.columns as unknown as Record<string, ColumnSpec>,
    );

    const parsed = validateRows(
      insert,
      [{ id: 1 }, { id: 2, status: 'b' }],
      { model: 'rows', op: 'insert' },
      true,
    );
    asserts.assertEquals(parsed, [
      { id: 1, status: 'a' }, // guardian filled the default
      { id: 2, status: 'b' },
    ]);

    const err = asserts.assertThrows(
      () =>
        validateRows(
          insert,
          [{ id: 1 }, { id: 2, status: 'zzz' }],
          { model: 'rows', op: 'insert' },
          true,
        ),
      NormValidationError,
    );
    asserts.assertEquals(
      err.context.issues.some((i) => i.path.startsWith('[1].')),
      true,
    );

    // Strict mode: unknown keys become one addressable issue per key.
    const unknown = asserts.assertThrows(
      () =>
        validateRows(
          insert,
          [{ id: 1 }, { id: 2, ghost: true, phantom: 1 }],
          { model: 'rows', op: 'insert' },
          true,
        ),
      NormValidationError,
    );
    const issue = {
      model: 'rows',
      op: 'insert',
      message: 'Unknown property',
    } as const;
    asserts.assertEquals(unknown.context.issues, [
      { ...issue, path: '[1].ghost' },
      { ...issue, path: '[1].phantom' },
    ]);
  });

  it("guard(): ordering is the caller's — transforms run before validators run before the physical cap", () => {
    // trim() shrinks the value BEFORE the physical VARCHAR(5) cap is
    // checked, so a padded-but-short value survives.
    const trimmed = Column.varchar(5).guard(Guardian.string().trim());
    const gt = buildCellGuardian(trimmed.spec as unknown as ColumnSpec);
    asserts.assertEquals(gt.parse('  abc '), 'abc');
    asserts.assertThrows(() => gt.parse('  toolong  ')); // still too long after trim

    // Stacked rules inside ONE guardian, both enforced independently.
    const stacked = Column.varchar(10).guard(
      Guardian.string().refine((v) => v.length > 2, 'too short')
        .refine((v) => v !== 'ban', 'reserved word'),
    );
    const gs = buildCellGuardian(stacked.spec as unknown as ColumnSpec);
    asserts.assertEquals(gs.parse('ok!'), 'ok!');
    asserts.assertThrows(() => gs.parse('no'), Error, 'too short');
    asserts.assertThrows(() => gs.parse('ban'), Error, 'reserved word');

    // Encrypted column: the guardian still validates the PLAINTEXT
    // (buildCellGuardian dispatches on the logical type, not `encrypt`).
    const encrypted = Column.varchar(20).guard(
      Guardian.string().refine(
        (v) => v.includes('@'),
        'must look like an email',
      ),
    ).encrypt();
    const ge = buildCellGuardian(encrypted.spec as unknown as ColumnSpec);
    asserts.assertEquals(ge.parse('a@b.com'), 'a@b.com');
    asserts.assertThrows(() => ge.parse('nope'));
  });

  it('guard(): reaches built-in format validators, composes with encrypt()', () => {
    const email = Column.varchar(255).guard(Guardian.string().email());
    const ge = buildCellGuardian(email.spec as unknown as ColumnSpec);
    asserts.assertEquals(ge.parse('a@b.com'), 'a@b.com');
    asserts.assertThrows(() => ge.parse('not-an-email'));

    // Multiple rules composed into ONE guardian, both enforced.
    const both = Column.varchar(255).guard(
      Guardian.string().email().refine(
        (v) => !v.endsWith('@spam.test'),
        'blocked domain',
      ),
    );
    const gb = buildCellGuardian(both.spec as unknown as ColumnSpec);
    asserts.assertEquals(gb.parse('a@b.com'), 'a@b.com');
    asserts.assertThrows(() => gb.parse('not-an-email'));
    asserts.assertThrows(
      () => gb.parse('a@spam.test'),
      Error,
      'blocked domain',
    );

    // Encrypted column: still validates the PLAINTEXT.
    const encrypted = Column.varchar(255).guard(Guardian.string().email())
      .encrypt();
    const gce = buildCellGuardian(encrypted.spec as unknown as ColumnSpec);
    asserts.assertEquals(gce.parse('a@b.com'), 'a@b.com');
    asserts.assertThrows(() => gce.parse('nope'));

    // NumberGuardian / DateGuardian built-ins, same mechanism.
    const age = Column.integer().guard(Guardian.number().positive());
    const ga = buildCellGuardian(age.spec as unknown as ColumnSpec);
    asserts.assertEquals(ga.parse(5), 5);
    asserts.assertThrows(() => ga.parse(-1));

    const past = Column.date().guard(Guardian.date().past());
    const gp = buildCellGuardian(past.spec as unknown as ColumnSpec);
    asserts.assertEquals(
      gp.parse(new Date('2000-01-01')) instanceof Date,
      true,
    );
    asserts.assertThrows(() => gp.parse(new Date('2999-01-01')));
  });

  it('guard(): also enforces on boolean and bit (base-class column kinds)', () => {
    const flag = Column.boolean().guard(Guardian.boolean().true());
    const gf = buildCellGuardian(flag.spec as unknown as ColumnSpec);
    asserts.assertEquals(gf.parse(true), true);
    asserts.assertThrows(() => gf.parse(false));

    // BIT is physically validated as an integer (guardians.ts's BIT
    // branch), so .guard() resolves to NumberGuardian here too even
    // though Column.bit() is a bare ColumnBuilder<number>.
    const bits = Column.bit().guard(Guardian.number().min(0).max(1));
    const gb = buildCellGuardian(bits.spec as unknown as ColumnSpec);
    asserts.assertEquals(gb.parse(1), 1);
    asserts.assertThrows(() => gb.parse(2));
  });

  it('guard(): one-shot, rejects async/nullable/optional guards', () => {
    asserts.assertThrows(
      () =>
        Column.varchar(10).guard(Guardian.string().trim()).guard(
          Guardian.string().email(),
        ),
      Error,
      'already set',
    );
    asserts.assertThrows(
      () => Column.varchar(10).guard(Guardian.string().nullable() as never),
      Error,
      'declare nullable()/default()',
    );
    asserts.assertThrows(
      () => Column.varchar(10).guard(Guardian.string().optional('x') as never),
      Error,
      'declare nullable()/default()',
    );
    asserts.assertThrows(
      () =>
        Column.varchar(10).guard(
          Guardian.string().refine(async (v) => v.length > 0, 'x') as never,
        ),
      Error,
      'synchronously',
    );
  });

  it('update guardians: everything optional, defaultOnUpdate auto-fills', () => {
    const def = Entity('u', {
      id: Column.integer(),
      name: Column.varchar(20),
      rev: Column.integer().defaultOnUpdate(() => 3),
    }, { pk: ['id'] });
    const { update } = buildWriteGuardians(
      def.columns as unknown as Record<string, ColumnSpec>,
    );
    // Sparse payload validates; the update-slot default fills.
    asserts.assertEquals(update.parse({ name: 'n' }), { name: 'n', rev: 3 });
    asserts.assertEquals(update.parse({}), { rev: 3 });
  });
});

/** What each guard below was handed, by column. */
const seen: Record<string, unknown[]> = {};
const recorder = (name: string) => (v: unknown) => {
  (seen[name] ??= []).push(v);
  return true;
};
const atLeast10 = (name: string) =>
  Guardian.number().min(10).test(recorder(name)) as never;
const after2020 = (name: string) =>
  Guardian.date().min(new Date('2020-01-01T00:00:00Z'))
    .test(recorder(name)) as never;

const GuardOrder = Entity('guard_order', {
  id: Column.integer(),
  intFirst: Column.integer().guard(atLeast10('intFirst')).encrypt(),
  intLast: Column.integer().encrypt().guard(atLeast10('intLast')),
  tsFirst: Column.timestamp().guard(after2020('tsFirst')).encrypt(),
  tsLast: Column.timestamp().encrypt().guard(after2020('tsLast')),
}, { pk: ['id'] });
const GuardOrderApp = Schema('GuardOrder', { GuardOrder });

describe('norm: guard() on either side of encrypt() checks the plaintext (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof GuardOrderApp)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-guard-order-' }));
    return dirs[dirs.length - 1]!;
  };

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'guard-order-live-secret',
    });
    db = norm.use(GuardOrderApp);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('refuses a bad value and stores a good one as ciphertext, in both orders', async () => {
    const good = {
      intFirst: 42,
      intLast: 43,
      tsFirst: new Date('2026-01-02T03:04:05Z'),
      tsLast: new Date('2026-02-03T04:05:06Z'),
    };
    const bad = {
      intFirst: 1,
      intLast: 2,
      tsFirst: new Date('2001-01-01T00:00:00Z'),
      tsLast: new Date('2002-01-01T00:00:00Z'),
    };
    for (const col of Object.keys(good) as (keyof typeof good)[]) {
      const err = await asserts.assertRejects(
        () => db.repo('GuardOrder').insert({ id: 1, ...good, [col]: bad[col] }),
        NormValidationError,
      );
      asserts.assertEquals(err.context.issues.map((i) => i.path), [col]);
    }
    asserts.assertEquals((await db.repo('GuardOrder').count()).count, 0);

    await db.repo('GuardOrder').insert({ id: 2, ...good });
    const row = (await db.raw<Record<string, unknown>>(
      'SELECT intFirst, intLast, tsFirst, tsLast FROM guard_order',
    )).data[0]!;
    for (const [col, plain] of Object.entries(good)) {
      asserts.assertEquals(typeof row[col], 'string');
      asserts.assertNotEquals(row[col], String(plain));
    }
    asserts.assertEquals(
      (await db.repo('GuardOrder').getByPK({ id: 2 })).data,
      { id: 2, ...good },
    );

    // The guard saw the typed plaintext, never a ciphertext string.
    for (const col of ['intFirst', 'intLast']) {
      asserts.assert(seen[col]!.length > 0, col);
      asserts.assert(seen[col]!.every((v) => typeof v === 'number'), col);
    }
    for (const col of ['tsFirst', 'tsLast']) {
      asserts.assert(seen[col]!.length > 0, col);
      asserts.assert(seen[col]!.every((v) => v instanceof Date), col);
    }
  });

  it('after encrypt() the guard stays pinned to the plaintext type', () => {
    // @ts-expect-error a timestamp column takes a DateGuardian, not a StringGuardian
    Column.timestamp().encrypt().guard(Guardian.string());
  });
});
