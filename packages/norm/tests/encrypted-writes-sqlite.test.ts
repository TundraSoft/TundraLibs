/**
 * What a write to an encrypted column refuses, and what its error says.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { Guardian } from '@tundralibs/guardian';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  Entity,
  Norm,
  type NormDb,
  NormValidationError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const People = Entity('ew_people', {
  id: Column.integer(),
  age: Column.integer().nullable(),
  note: Column.text().nullable().encrypt(),
  mail: Column.varchar(80).nullable().encrypt().hash(),
  pin: Column.integer().guard(Guardian.number().max(100)).nullable().encrypt(),
  born: Column.timestamp().nullable().encrypt(),
  meta: Column.json(Guardian.object({ n: Guardian.number() })).nullable()
    .encrypt(),
}, { pk: ['id'] });
const App = Schema('EncryptedWrites', { People });

describe('norm: writes to an encrypted column (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof App)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-encrypted-writes-' }));
    return dirs[dirs.length - 1]!;
  };
  const failure = (row: Record<string, unknown>) =>
    asserts.assertRejects(
      () => db.repo('People').insert(row as never),
      NormValidationError,
    );

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'encrypted-writes-secret',
    });
    db = norm.use(App);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
    await db.repo('People').insert({ id: 1, note: 'plain', mail: 'a@b.c' });
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('refuses its own ciphertext on insert, update and upsert', async () => {
    const people = db.repo('People');
    const stored = (await people.find({ '@id': 1 }, { decrypt: false }))
      .data[0]!;
    const note = stored.note as string;
    asserts.assertMatch(note, /^k[12]\.[0-9a-f]{8}\./);

    const inserted = await asserts.assertRejects(
      () =>
        people.insert([
          { id: 2, note: 'fine' },
          { id: 3, note, mail: stored.mail as string },
        ]),
      NormValidationError,
    );
    asserts.assertEquals(
      inserted.context.issues.map((i) => i.path),
      ['[1].note', '[1].mail'],
    );
    asserts.assertStringIncludes(inserted.message, 'already encrypted');
    asserts.assertEquals(inserted.message.includes(note), false);
    await asserts.assertRejects(
      () => people.update({ note }, { '@id': 1 }),
      NormValidationError,
      'already encrypted',
    );
    await asserts.assertRejects(
      () => people.upsert({ id: 1, note }, { conflictKeys: ['id'] }),
      NormValidationError,
      'already encrypted',
    );

    const rows = await people.find();
    asserts.assertEquals(rows.data.map((r) => [r.id, r.note]), [[1, 'plain']]);
  });

  it('keeps text that only looks like ciphertext', async () => {
    const people = db.repo('People');
    const texts = ['k1.', 'k1.notes about it', 'k2.deadbeef.another key'];
    await people.insert(texts.map((note, i) => ({ id: 10 + i, note })));
    const rows = await people.find({ '@id': { $gte: 10 } }, {
      orderBy: { '@id': 'ASC' },
    });
    asserts.assertEquals(rows.data.map((r) => r.note), texts);
  });

  it('an error does not hold the value of an encrypted column', async () => {
    const VALUE = 'S3cretValue';
    for (
      const [row, text] of [
        [{ pin: VALUE }, 'Cannot coerce "[redacted string, length 11]"'],
        [{ born: VALUE }, 'Cannot coerce "[redacted string, length 11]"'],
        [{ meta: { n: VALUE } }, 'meta.n: Cannot coerce "[redacted string'],
        [{ pin: 777888 }, 'at most 100'],
      ] as const
    ) {
      const error = await failure({ id: 20, ...row });
      const value = 'pin' in row && row.pin !== VALUE ? '777888' : VALUE;
      asserts.assertStringIncludes(error.message, text);
      asserts.assertEquals(error.message.includes(value), false);
      asserts.assertEquals(JSON.stringify(error).includes(value), false);
      asserts.assertEquals(error.cause, undefined);
    }
  });

  it('an error on another column still quotes its value', async () => {
    const error = await failure({ id: 21, age: 'abc' });
    asserts.assertStringIncludes(error.message, 'Cannot coerce "abc"');
    asserts.assertInstanceOf(error.cause, Error);
  });
});
