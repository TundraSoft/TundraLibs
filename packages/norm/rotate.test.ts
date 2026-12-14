/**
 * @fileoverview Key rotation (`rotateKey`) — a live SQLite run.
 * Encrypt real rows under key A, rotate to key B in place, and prove:
 * B reads them, A no longer can, the searchable hash still filters,
 * a second run is a no-op, a dry run writes nothing, a wrong old key is
 * a visible no-op (not corruption), and legacy un-stamped cells upgrade.
 * @module
 */

import { afterEach, beforeEach, describe, it } from '@tundralibs/compat/test';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import * as asserts from '@std/asserts';
import { SQLiteEngine } from '@tundralibs/drivers/sqlite';
import {
  Column,
  Entity,
  Norm,
  NormCryptoError,
  rotateKey,
  Schema,
  type SchemaValue,
} from './mod.ts';
import '@tundralibs/norm/engines/sqlite';
import { registerEngine, resolveEngineFactory } from './engines/mod.ts';
import { Migrator } from './migrations/mod.ts';
import { DEFAULT_ENCRYPT_ALGORITHM, defaultEncrypt } from './crypto.ts';

const KEY_A = 'rotate-old-key-aaaaaaaa';
const KEY_B = 'rotate-new-key-bbbbbbbb';

const Vaults = Entity('vaults', {
  id: Column.integer(),
  secret: Column.varchar(255).encrypt().hash(),
  label: Column.varchar(64),
}, { pk: ['id'] });

/** A composite primary key, for how the report names its rows. */
const Accounts = Entity('accounts', {
  tenant: Column.varchar(10),
  id: Column.integer(),
  secret: Column.varchar(255).encrypt(),
}, { pk: ['tenant', 'id'] });

let dir = '';
let migDir = '';
let sharedEngine: SQLiteEngine;

/**
 * A Norm over the shared db under a given key (default 'null' policy — a
 * cell that won't decrypt reads as null rather than throwing).
 *
 * Rotation reads and rewrites ONE physical database under several secrets,
 * so every handle in a test must bind to the SAME engine instance. `new
 * Norm({ engine })` is gone, so pin the sqlite dialect factory to
 * `sharedEngine` for the single synchronous `new Norm` call — there is no
 * `await` between the pin and its restore, so it can never bleed into
 * another test — then restore the stock factory.
 */
function norm(secret: string) {
  return bind(secret, Schema('App', { Vaults }));
}

/** {@link norm} over the given schema. */
function bind<const S extends SchemaValue>(secret: string, schema: S) {
  const stock = resolveEngineFactory('sqlite');
  registerEngine('sqlite', () => sharedEngine as never);
  try {
    return new Norm({ database: { dialect: 'sqlite', path: dir }, secret })
      .use(schema);
  } finally {
    registerEngine('sqlite', stock as never);
  }
}

describe('norm.rotateKey — in-place key rotation', () => {
  beforeEach(async () => {
    dir = await makeTempDir({ prefix: 'norm-rotate-db-' });
    migDir = await makeTempDir({ prefix: 'norm-rotate-mig-' });
    sharedEngine = new SQLiteEngine('rotate', { path: dir });
    await sharedEngine.connect();
    const db = norm(KEY_A);
    await new Migrator(db, { dir: migDir }).snapshot();
    await new Migrator(db, { dir: migDir }).apply();
    await db.repo('Vaults').insert([
      { id: 1, secret: 'alpha', label: 'a' },
      { id: 2, secret: 'beta', label: 'b' },
      { id: 3, secret: 'gamma', label: 'c' },
    ]);
  });
  afterEach(async () => {
    await sharedEngine.disconnect();
    await removeDir(dir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  it('rotates every encrypted cell A→B: B reads, A can no longer', async () => {
    const report = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
    });
    asserts.assertEquals(report.dryRun, false);
    asserts.assertEquals(report.rotatedCells, 3);
    asserts.assertEquals(report.skippedCells, 0);
    asserts.assertEquals(report.unknownCells, 0);
    asserts.assertEquals(report.entities.length, 1);
    asserts.assertEquals(report.entities[0]!.rotatedRows, 3);

    // The new key recovers every value.
    const asB = await norm(KEY_B).repo('Vaults').find(undefined, {
      orderBy: { '@id': 'ASC' },
    });
    asserts.assertEquals(asB.data.map((r) => r.secret), [
      'alpha',
      'beta',
      'gamma',
    ]);

    // The old key can no longer decrypt — every secret degrades to null,
    // but the non-encrypted columns are untouched.
    const asA = await norm(KEY_A).repo('Vaults').find(undefined, {
      orderBy: { '@id': 'ASC' },
    });
    asserts.assertEquals(
      asA.data.map((r) => r.secret) as Array<string | null>,
      [null, null, null],
    );
    asserts.assertEquals(asA.data.map((r) => r.label), ['a', 'b', 'c']);
  });

  it('is idempotent: a second A→B run rotates nothing', async () => {
    await rotateKey(norm(KEY_A), { oldKey: KEY_A, newKey: KEY_B });
    const again = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
    });
    asserts.assertEquals(again.rotatedCells, 0);
    asserts.assertEquals(again.skippedCells, 3); // all already under B
    asserts.assertEquals(again.unknownCells, 0);
    // Data still intact under B.
    const asB = await norm(KEY_B).repo('Vaults').find({ '@id': 2 });
    asserts.assertEquals(asB.data[0]!.secret, 'beta');
  });

  it('searchable hash survives rotation (plaintext-derived, untouched)', async () => {
    await rotateKey(norm(KEY_A), { oldKey: KEY_A, newKey: KEY_B });
    // The sibling digest never moved, so the hashed-equality filter still
    // finds the row — under the NEW key, with no reindex.
    const hit = await norm(KEY_B).repo('Vaults').find({ '@secret': 'beta' });
    asserts.assertEquals(hit.data.length, 1);
    asserts.assertEquals(hit.data[0]!.id, 2);
    asserts.assertEquals(hit.data[0]!.secret, 'beta');
  });

  it('dryRun previews the job and writes nothing', async () => {
    const preview = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      dryRun: true,
    });
    asserts.assertEquals(preview.dryRun, true);
    asserts.assertEquals(preview.rotatedCells, 3);
    asserts.assertEquals(preview.entities[0]!.rotatedRows, 3);
    // Nothing was actually rewritten — the OLD key still reads everything.
    const asA = await norm(KEY_A).repo('Vaults').find(undefined, {
      orderBy: { '@id': 'ASC' },
    });
    asserts.assertEquals(asA.data.map((r) => r.secret), [
      'alpha',
      'beta',
      'gamma',
    ]);
  });

  it('a wrong oldKey is a visible no-op, never corruption', async () => {
    const report = await rotateKey(norm(KEY_A), {
      oldKey: 'not-the-real-old-key',
      newKey: KEY_B,
    });
    // Cells are stamped under A, not the wrong key → all "unknown",
    // none rotated. The tally makes the mistake obvious.
    asserts.assertEquals(report.rotatedCells, 0);
    asserts.assertEquals(report.unknownCells, 3);
    // Data is untouched — the REAL old key still reads it.
    const asA = await norm(KEY_A).repo('Vaults').find({ '@id': 1 });
    asserts.assertEquals(asA.data[0]!.secret, 'alpha');
  });

  it('validates its keys; the same key on both sides moves only cells outside the current envelope', async () => {
    // Every cell is already k1 under KEY_A — a same-key run is a no-op.
    const same = await rotateKey(norm(KEY_A), { oldKey: KEY_A, newKey: KEY_A });
    asserts.assertEquals(same.rotatedCells, 0);
    asserts.assertEquals(same.skippedCells, 3);
    await asserts.assertRejects(
      () => rotateKey(norm(KEY_A), { oldKey: '', newKey: KEY_B }),
      Error,
      'required',
    );
  });

  it('validates chunkSize: a non-positive / non-integer value fails loudly', async () => {
    // A zero / negative / fractional chunkSize would otherwise silently
    // no-op (LIMIT 0 rotates nothing yet reports success) or loop
    // pathologically — reject it up front like the keys above.
    for (
      const bad of [0, -1, -100, 2.5, Number.NaN, Number.POSITIVE_INFINITY]
    ) {
      await asserts.assertRejects(
        () =>
          rotateKey(norm(KEY_A), {
            oldKey: KEY_A,
            newKey: KEY_B,
            chunkSize: bad,
          }),
        Error,
        'chunkSize must be a positive integer',
      );
    }
  });

  /** SQL that damages the body of each `table` cell `where` matches,
   * leaving its key stamp intact. */
  const damage = (table: string, where: string) =>
    `UPDATE "${table}" SET "secret" = substr("secret", 1, length("secret") - 6)
      || CASE WHEN substr("secret", -6) = 'AAAAAA' THEN 'BBBBBB'
      ELSE 'AAAAAA' END WHERE ${where}`;

  /** Row 2's ciphertext with its body damaged, the key stamp intact. */
  async function corruptRow2(): Promise<Record<string, unknown>> {
    const db = norm(KEY_A);
    const read = () =>
      db.raw('SELECT * FROM "vaults" WHERE "id" = 2').then((r) => r.data[0]!);
    const stored = String((await read()).secret);
    await db.raw('UPDATE "vaults" SET "secret" = :v: WHERE "id" = 2', {
      v: stored.slice(0, -6) +
        (stored.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA'),
    });
    return await read();
  }

  it('stops at a cell that will not decrypt unless told to skip it', async () => {
    await corruptRow2();
    const err = await asserts.assertRejects(
      () => rotateKey(norm(KEY_A), { oldKey: KEY_A, newKey: KEY_B }),
      NormCryptoError,
    );
    asserts.assertEquals(
      [err.context.entity, err.context.column, err.context.pk],
      ['Vaults', 'secret', 2],
    );
  });

  it('skipUndecryptable leaves the cell as stored, rotates the rest, and reports it', async () => {
    const before = await corruptRow2();
    const report = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      rehash: true,
      skipUndecryptable: true,
    });
    asserts.assertEquals(report.undecryptable, [
      { entity: 'Vaults', column: 'secret', key: 'oldKey', cells: 1, pks: [2] },
    ]);
    asserts.assertEquals(report.undecryptableCells, 1);
    asserts.assertEquals(report.entities[0]!.undecryptableCells, 1);
    // The skipped cell counts as neither rotated nor rehashed.
    asserts.assertEquals(report.rotatedCells, 2);
    asserts.assertEquals(report.rehashedCells, 2);
    asserts.assertEquals(report.entities[0]!.rotatedRows, 2);

    // Row 2 is byte-for-byte what it was, sibling digest included.
    const after = await norm(KEY_A).raw(
      'SELECT * FROM "vaults" WHERE "id" = 2',
    );
    asserts.assertEquals(after.data[0], before);
    // The other rows moved to the new key.
    const asB = await norm(KEY_B).repo('Vaults').find(undefined, {
      orderBy: { '@id': 'ASC' },
    });
    asserts.assertEquals(asB.data.map((r) => r.secret as string | null), [
      'alpha',
      null,
      'gamma',
    ]);

    // A second run has nothing left to rotate and reports the cell again.
    const again = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      skipUndecryptable: true,
    });
    asserts.assertEquals(again.rotatedCells, 0);
    asserts.assertEquals(again.undecryptableCells, 1);

    // A composite key names each row by an object of its columns.
    const both = bind(KEY_A, Schema('App', { Vaults, Accounts }));
    await new Migrator(both, { dir: migDir }).snapshot();
    await new Migrator(both, { dir: migDir }).apply();
    await both.repo('Accounts').insert([
      { tenant: 't1', id: 1, secret: 'x' },
      { tenant: 't1', id: 2, secret: 'y' },
    ]);
    await both.raw(damage('accounts', '"id" = 2'));
    const composite = await rotateKey(both, {
      oldKey: KEY_A,
      newKey: KEY_B,
      skipUndecryptable: true,
    });
    asserts.assertEquals(composite.undecryptable, [
      { entity: 'Vaults', column: 'secret', key: 'oldKey', cells: 1, pks: [2] },
      {
        entity: 'Accounts',
        column: 'secret',
        key: 'oldKey',
        cells: 1,
        pks: [{ tenant: 't1', id: 2 }],
      },
    ]);
  });

  it('skipUndecryptable lists the primary keys of the first 100 cells it leaves', async () => {
    const db = norm(KEY_A);
    await db.repo('Vaults').insert(
      Array.from({ length: 100 }, (_, i) => ({
        id: i + 4,
        secret: `s${i}`,
        label: 'x',
      })),
    );
    // Damage the body of every cell but row 1's, the key stamp intact.
    await db.raw(damage('vaults', '"id" >= 2'));
    const report = await rotateKey(db, {
      oldKey: KEY_A,
      newKey: KEY_B,
      skipUndecryptable: true,
    });
    asserts.assertEquals(report.rotatedCells, 1);
    asserts.assertEquals(report.undecryptable.length, 1);
    const [left] = report.undecryptable;
    asserts.assertEquals(left!.cells, 102);
    asserts.assertEquals(
      left!.pks,
      Array.from({ length: 100 }, (_, i) => i + 2),
    );
  });

  it('a dry run with skipUndecryptable reports what the real run leaves, writing nothing', async () => {
    await corruptRow2();
    const before = await norm(KEY_A).raw('SELECT * FROM "vaults"');
    const preview = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      rehash: true,
      dryRun: true,
      skipUndecryptable: true,
    });
    asserts.assertEquals(preview.undecryptable, [
      { entity: 'Vaults', column: 'secret', key: 'oldKey', cells: 1, pks: [2] },
    ]);
    asserts.assertEquals(
      (await norm(KEY_A).raw('SELECT * FROM "vaults"')).data,
      before.data,
    );
    const real = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      rehash: true,
      skipUndecryptable: true,
    });
    asserts.assertEquals({ ...preview, dryRun: false }, real);
  });

  it('upgrades a legacy (un-stamped) cell as it rotates', async () => {
    // Forge a pre-rotation ciphertext: encrypted under KEY_A with NO
    // key-id envelope, exactly what data written before rotation support
    // looks like. Overwrite row 1's ciphertext with it out-of-band.
    const legacy = await defaultEncrypt(
      'legacyval',
      KEY_A,
      DEFAULT_ENCRYPT_ALGORITHM,
    );
    asserts.assertEquals(legacy.startsWith('k1.'), false); // truly un-stamped
    await norm(KEY_A).raw(
      'UPDATE "vaults" SET "secret" = :v: WHERE "id" = :id:',
      {
        v: legacy,
        id: 1,
      },
    );
    // The old key reads legacy directly (no envelope to verify).
    const pre = await norm(KEY_A).repo('Vaults').find({ '@id': 1 });
    asserts.assertEquals(pre.data[0]!.secret, 'legacyval');

    const report = await rotateKey(norm(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
    });
    asserts.assertEquals(report.rotatedCells, 3); // legacy row rotates too

    // Now stamped under B and readable there; the old key cannot.
    const asB = await norm(KEY_B).repo('Vaults').find({ '@id': 1 });
    asserts.assertEquals(asB.data[0]!.secret, 'legacyval');
    const asA = await norm(KEY_A).repo('Vaults').find({ '@id': 1 });
    asserts.assertEquals(asA.data[0]!.secret as string | null, null);
  });
});

const PEPPER = 'rotate-pepper-0123456789abcdef0123456';

const Ledgers = Entity('ledgers', {
  id: Column.integer(),
  secret: Column.varchar(255).encrypt().hash(),
}, { pk: ['id'], audit: { name: 'LedgerAudit' } });

/** As {@link norm}, over an audited entity. */
function audited(secret: string, hashPepper?: string) {
  const stock = resolveEngineFactory('sqlite');
  registerEngine('sqlite', () => sharedEngine as never);
  try {
    return new Norm({
      database: { dialect: 'sqlite', path: dir },
      secret,
      ...(hashPepper !== undefined ? { hashPepper } : {}),
    }).use(Schema('App', { Ledgers }));
  } finally {
    registerEngine('sqlite', stock as never);
  }
}

/** The replica as stored, read past norm's decrypt, oldest version first. */
async function storedVersions() {
  const res = await audited(KEY_A).raw<Record<string, string>>(
    'SELECT * FROM "ledger_audit" ORDER BY "id", "EffectiveFrom"',
  );
  return res.data;
}

describe('norm.rotateKey — audit replicas', () => {
  beforeEach(async () => {
    dir = await makeTempDir({ prefix: 'norm-rotate-audit-db-' });
    migDir = await makeTempDir({ prefix: 'norm-rotate-audit-mig-' });
    sharedEngine = new SQLiteEngine('rotate-audit', { path: dir });
    await sharedEngine.connect();
    const db = audited(KEY_A);
    await new Migrator(db, { dir: migDir }).snapshot();
    await new Migrator(db, { dir: migDir }).apply();
    // Row 1 has two versions; row 2 has one, closed by its delete, so its
    // only ciphertext lives in the replica.
    await db.repo('Ledgers').insert([
      { id: 1, secret: 'first' },
      { id: 2, secret: 'gone' },
    ]);
    await db.repo('Ledgers').update({ secret: 'second' }, { '@id': 1 });
    await db.repo('Ledgers').delete({ '@id': 2 });
  });
  afterEach(async () => {
    await sharedEngine.disconnect();
    await removeDir(dir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  it('re-encrypts every stored version in place, opening no new one', async () => {
    const before = await storedVersions();
    asserts.assertEquals(before.length, 3);

    const report = await rotateKey(audited(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      chunkSize: 2, // three versions: the replica pages
    });
    const tally = report.entities.find((e) => e.entity === 'LedgerAudit');
    asserts.assertEquals(tally?.table, 'ledger_audit');
    asserts.assertEquals(tally?.rows, 3);
    asserts.assertEquals(tally?.rotatedCells, 3);
    asserts.assertEquals(report.rotatedCells, 4); // + the one live source row

    const after = await storedVersions();
    asserts.assertEquals(after.length, 3);
    for (const [i, row] of after.entries()) {
      asserts.assertNotEquals(row.secret, before[i]!.secret);
      asserts.assertEquals(
        { ...row, secret: '' },
        { ...before[i]!, secret: '' },
      );
    }

    const audit = audited(KEY_B).repo('LedgerAudit');
    const history = await audit.find(undefined, {
      orderBy: { '@id': 'ASC', '@EffectiveFrom': 'ASC' },
    });
    asserts.assertEquals(history.data.map((r) => r.secret), [
      'first',
      'second',
      'gone',
    ]);
    const asOf = await audit.find({
      '@id': 1,
      '@AsOf': new Date(before[0]!.EffectiveFrom!),
    });
    asserts.assertEquals(asOf.data.map((r) => r.secret), ['first']);
  });

  it('a dry run counts the replica and writes nothing', async () => {
    const before = await storedVersions();
    const preview = await rotateKey(audited(KEY_A), {
      oldKey: KEY_A,
      newKey: KEY_B,
      dryRun: true,
    });
    asserts.assertEquals(preview.rotatedCells, 4);
    asserts.assertEquals(await storedVersions(), before);
  });

  it('rehash re-digests the replica siblings: an old version is found under the pepper', async () => {
    const peppered = audited(KEY_A, PEPPER);
    const report = await rotateKey(peppered, {
      oldKey: KEY_A,
      newKey: KEY_A,
      rehash: true,
    });
    asserts.assertEquals(report.rehashedCells, 4);
    const hit = await peppered.repo('LedgerAudit').find({ '@secret': 'first' });
    asserts.assertEquals(hit.data.map((r) => r.secret), ['first']);
  });
});
