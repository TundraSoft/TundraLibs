/**
 * Definition-layer tests: builder chains (validators, kind
 * preservation, local default generators), `Entity()` (TABLE/VIEW/
 * QUERY kinds, FK name emission, row-level hooks) — and the
 * TYPE-level assertions proving the inference payoff (RowOf /
 * InsertOf / UpdateOf / PrimaryKeyOf read builder phantoms; no
 * `as const`, no literal decoding).
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { assertDefinition } from '../asserts/mod.ts';
import { Guardian } from '@tundralibs/guardian';
import { NormDefinitionError } from '../errors/mod.ts';
import {
  type AnyColumnBuilder,
  Column,
  Entity,
  type EntityViewOptions,
  HashedColumnBuilder,
  type InsertOf,
  JsonColumnBuilder,
  type PrimaryKeyOf,
  type RowOf,
  Schema,
  type UpdateOf,
} from './mod.ts';

// ── Type-assertion helpers ───────────────────────────────────────────
type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends
  (<T>() => T extends Y ? 1 : 2) ? true : false;
type Expect<T extends true> = T;

// ── Fixtures ─────────────────────────────────────────────────────────

const Users = Entity('users', {
  id: Column.uuid().default({ $$_expression: 'UUID' }),
  email: Column.varchar(255).encrypt().hash()
    .beforeWrite((v) => v.trim().toLowerCase()),
  age: Column.integer().nullable(),
  role: Column.varchar(32).default('member'),
  passwordHash: Column.varchar(64).hidden(),
  meta: Column.json<{ tags: string[] }>().nullable(),
}, {
  pk: ['id'],
  index: { byRole: ['role'] },
});

const Posts = Entity('posts', {
  id: Column.integer(),
  userId: Column.uuid(),
  title: Column.varchar(120),
}, {
  pk: ['id'],
  fk: {
    // Entity KEY — resolved when schemas compose in use().
    Author: { model: 'Users', on: { userId: 'id' } },
  },
});

const Memberships = Entity('memberships', {
  orgId: Column.uuid(),
  userId: Column.uuid(),
  role: Column.varchar(32),
}, { pk: ['orgId', 'userId'] });

const ActiveUsers = Entity('active_users', {
  id: Column.uuid(),
  email: Column.varchar(255),
}, {
  type: 'VIEW',
  query: {
    type: 'SELECT',
    table: 'users',
    columns: ['id', 'email'],
    projection: { '@id': true, '@email': true },
  },
});

const RoleCounts = Entity('role_counts', {
  role: Column.varchar(32),
  total: Column.integer(),
}, {
  type: 'QUERY',
  query: {
    type: 'SELECT',
    table: 'users',
    columns: ['role'],
    projection: { '@role': true },
  },
});

describe('norm.definition (builders + Entity)', () => {
  it('extended column kinds: float/double/real/time/datetime/timestamptz/json/blob', () => {
    asserts.assertEquals(Column.float().spec.type, 'FLOAT');
    asserts.assertEquals(Column.double().spec.type, 'DOUBLE');
    asserts.assertEquals(Column.real().spec.type, 'REAL');
    asserts.assertEquals(Column.time().spec.type, 'TIME');
    asserts.assertEquals(Column.datetime().spec.type, 'DATETIME');
    asserts.assertEquals(Column.timestamptz().spec.type, 'TIMESTAMPTZ');
    // json() emits JSONB (never bare JSON — the Postgres default).
    asserts.assertEquals(Column.json().spec.type, 'JSONB');
    asserts.assertEquals(Column.blob().spec.type, 'BLOB');

    // Extended SQL types.
    asserts.assertEquals(Column.int().spec.type, 'INT');
    asserts.assertEquals(Column.tinyint().spec.type, 'TINYINT');
    asserts.assertEquals(Column.smallint().spec.type, 'SMALLINT');
    asserts.assertEquals(Column.numeric(10, 2).spec.type, 'NUMERIC');
    asserts.assertEquals(Column.numeric(10, 2).spec.precision, 10);
    asserts.assertEquals(Column.clob().spec.type, 'CLOB');
    asserts.assertEquals(Column.xml().spec.type, 'XML');
    asserts.assertEquals(Column.bit().spec.type, 'BIT');
    asserts.assertEquals(Column.binary(16).spec.type, 'BINARY');
    asserts.assertEquals(Column.binary(16).spec.length, 16);
    asserts.assertEquals(Column.varbinary(32).spec.type, 'VARBINARY');
    // password() is a digest column, identical to hash().
    asserts.assertEquals(Column.password().spec.type, 'VARCHAR');
    asserts.assertEquals(Column.password().spec.hashed, 'SHA-256');
    asserts.assertEquals(
      Column.password('SHA-512').spec,
      Column.hash('SHA-512').spec,
    );
    // Extended numerics keep .guard() (integer branch).
    asserts.assertEquals(
      Column.smallint().guard(Guardian.number().min(0).max(9)).spec.guard
        ?.metaData?.maximum,
      9,
    );
    // clob/xml keep .guard().
    asserts.assertEquals(
      Column.clob().guard(Guardian.string().maxLength(1000)).spec.guard
        ?.metaData?.maxLength,
      1000,
    );

    // Numeric/date kinds keep .guard() + crypto chains.
    asserts.assertEquals(
      Column.float().guard(Guardian.number().min(0)).encrypt().spec.encrypt,
      true,
    );
    asserts.assertEquals(
      Column.datetime().encrypt().nullable().spec.nullable,
      true,
    );

    // Binary columns cannot encrypt — the codec is text-canonical.
    asserts.assertThrows(
      () =>
        Entity('bin', {
          id: Column.integer(),
          raw: Column.blob().encrypt() as never,
        }, { pk: ['id'] }),
      Error,
      'binary columns cannot encrypt',
    );
  });

  it('VIEW logical fk: emitted + reverse rules; QUERY stays terminal', () => {
    const body = () => ({
      type: 'SELECT' as const,
      table: 'post_tags',
      columns: ['postId', 'tagId'],
      projection: { '@postId': true, '@tagId': true },
    });

    // Logical fk rides the emitted VIEW definition (join-only).
    const V = Entity('tags_of_posts', {
      postId: Column.integer(),
      name: Column.varchar(40),
    }, {
      type: 'VIEW',
      query: body(),
      fk: { Post: { model: 'Posts', on: { postId: 'id' }, reverseAs: 'Tags' } },
    });
    asserts.assertEquals(V.foreignKeys?.Post.model, 'Posts');
    asserts.assertEquals(V.foreignKeys?.Post.reverseAs, 'Tags');

    // FK rules apply to views: ghost local column is a loud error.
    asserts.assertThrows(
      () =>
        Entity('bad_view', { postId: Column.integer() }, {
          type: 'VIEW',
          query: body(),
          fk: { Post: { model: 'Posts', on: { ghost: 'id' } } },
        } as never),
      Error,
      "local column 'ghost' does not exist",
    );

    // Views have no pk — reverseProject demands an EXPLICIT hasOne.
    asserts.assertThrows(
      () =>
        Entity('bad_rp', { postId: Column.integer() }, {
          type: 'VIEW',
          query: body(),
          fk: {
            Post: {
              model: 'Posts',
              on: { postId: 'id' },
              reverseProject: true,
            },
          },
        } as never),
      Error,
      'views have no primary key',
    );

    // QUERY entities are terminal — hand-built fk is rejected.
    const forgedQuery = {
      ...Entity('q', { postId: Column.integer() }, {
        type: 'QUERY',
        query: body(),
      }),
      foreignKeys: { Post: { model: 'Posts', on: { postId: 'id' } } },
    };
    asserts.assertThrows(
      () => assertDefinition(forgedQuery as never),
      Error,
      'terminal',
    );
  });

  it('FK referential actions: emitted on TABLE, validated, rejected on VIEW', () => {
    // Emitted onto the TABLE definition's FK.
    const Profiles = Entity('profiles', {
      userId: Column.integer(),
      bio: Column.text().nullable(),
    }, {
      pk: ['userId'],
      fk: {
        User: {
          model: 'Users',
          on: { userId: 'id' },
          onDelete: 'CASCADE',
          onUpdate: 'RESTRICT',
        },
      },
    });
    asserts.assertEquals(Profiles.foreignKeys?.User.onDelete, 'CASCADE');
    asserts.assertEquals(Profiles.foreignKeys?.User.onUpdate, 'RESTRICT');

    // Invalid action → loud.
    asserts.assertThrows(
      () =>
        Entity('p2', { userId: Column.integer() }, {
          pk: ['userId'],
          fk: {
            User: { model: 'Users', on: { userId: 'id' }, onDelete: 'DELETE' },
          },
        } as never),
      Error,
      'not a valid referential action',
    );

    // On a VIEW's LOGICAL fk → rejected (no physical constraint).
    asserts.assertThrows(
      () =>
        Entity('v', { userId: Column.integer() }, {
          type: 'VIEW',
          query: {
            type: 'SELECT',
            table: 'profiles',
            columns: ['userId'],
            projection: { '@userId': true },
          },
          fk: {
            User: { model: 'Users', on: { userId: 'id' }, onDelete: 'CASCADE' },
          },
        } as never),
      Error,
      'meaningless on a VIEW',
    );
  });

  it('materialized views carry the flag onto the emitted definition', () => {
    const MV = Entity('daily', { day: Column.varchar(10) }, {
      type: 'VIEW',
      materialized: true,
      query: {
        type: 'SELECT',
        table: 'visits',
        columns: ['day'],
        projection: { '@day': true },
      },
    });
    asserts.assertEquals(MV.materialized, true);
    // Plain views stay unflagged.
    const V = Entity('plain', { day: Column.varchar(10) }, {
      type: 'VIEW',
      query: {
        type: 'SELECT',
        table: 'visits',
        columns: ['day'],
        projection: { '@day': true },
      },
    });
    asserts.assertEquals('materialized' in V, false);
  });

  // ── Builders emit plain data ──────────────────────────────────────

  it('chains emit plain specs (immutable — base builders are reusable)', () => {
    const base = Column.varchar(64);
    const modified = base.nullable().hidden();
    asserts.assertEquals(base.spec, { type: 'VARCHAR', length: 64 });
    asserts.assertEquals(modified.spec, {
      type: 'VARCHAR',
      length: 64,
      nullable: true,
      project: false,
    });
  });

  it('specs are serializable data (transform fns aside)', () => {
    const roundtrip = JSON.parse(JSON.stringify(Users.columns.id));
    asserts.assertEquals(roundtrip, {
      type: 'UUID',
      default: { insert: { $$_expression: 'UUID' } },
    });
  });

  it('encrypt().hash() sets both flags; beforeWrite is carried', () => {
    const spec = Users.columns.email;
    asserts.assertEquals(spec.encrypt, true);
    asserts.assertEquals(spec.hash, true);
    const fn = spec.transforms?.beforeWrite as (v: string) => string;
    asserts.assertEquals(fn('  MiXeD@X.com '), 'mixed@x.com');
  });

  // ── guard() (one Guardian, pinned to the concrete class) ──────────

  it('guard() sets spec.guard to the exact instance, composed however the caller ordered it', () => {
    const built = Guardian.string().trim().pattern(/^[a-z0-9-]+$/)
      .minLength(3).maxLength(80);
    const slug = Column.varchar(80).guard(built);
    asserts.assertEquals(slug.spec.guard, built);

    // Bigint/date guards are just Guardian instances too — no separate
    // spec-level canonicalization needed (the guardian owns its own state).
    const big = Column.bigint().guard(Guardian.bigint().min(0n));
    asserts.assertEquals(big.spec.guard?.metaData?.minimum, 0);

    const day = Column.date().guard(
      Guardian.date().min(new Date('2020-01-01')),
    );
    asserts.assertEquals(day.spec.guard instanceof Object, true);
  });

  it('guard() reaches built-in format validators, pins the concrete type, is one-shot', () => {
    const email = Column.varchar(255).guard(Guardian.string().email());
    asserts.assertEquals(email.spec.guard?.metaData?.format, 'email');

    const age = Column.integer().guard(Guardian.number().positive());
    asserts.assertEquals(age.spec.guard?.metaData?.exclusiveMinimum, true);

    const bornBefore = Column.date().guard(Guardian.date().past());
    asserts.assertEquals(bornBefore.spec.guard !== undefined, true);

    const bits = Column.bigint().guard(Guardian.bigint().min(0n));
    asserts.assertEquals(bits.spec.guard?.metaData?.minimum, 0);

    // One-shot: a second call throws rather than silently replacing
    // or stacking.
    asserts.assertThrows(
      () => email.guard(Guardian.string().url()),
      Error,
      'already set',
    );

    // @ts-expect-error — toBigInt() returns BigIntGuardian, not NumberGuardian.
    Column.integer().guard(Guardian.number().toBigInt());
    // @ts-expect-error — toISOString() returns BaseGuardian<string>, not DateGuardian.
    Column.date().guard(Guardian.date().toISOString());
    // @ts-expect-error — formatCurrency() returns BaseGuardian<string>, not NumberGuardian.
    Column.decimal(10, 2).guard(Guardian.number().formatCurrency());
  });

  it('guard() also reaches boolean/json/blob/bit — the base ColumnBuilder kinds', () => {
    const flag = Column.boolean().guard(Guardian.boolean().true());
    asserts.assertEquals(flag.spec.guard !== undefined, true);

    const settings = Column.json<{ tags: string[] }>().guard(
      Guardian.unknown<{ tags: string[] }>().refine(
        (v) => Array.isArray((v as { tags: unknown }).tags),
        'bad tags',
      ),
    );
    asserts.assertEquals(settings.spec.guard !== undefined, true);

    const payload = Column.blob().guard(
      Guardian.unknown<Uint8Array>().refine(
        (v) => (v as Uint8Array).length > 0,
        'must not be empty',
      ),
    );
    asserts.assertEquals(payload.spec.guard !== undefined, true);

    // BIT is physically validated as an integer (guardians.ts's BIT
    // branch) even though Column.bit() is a bare ColumnBuilder<number>
    // — .guard() resolves to NumberGuardian here too.
    const flags = Column.bit().guard(Guardian.number().min(0).max(1));
    asserts.assertEquals(flags.spec.guard !== undefined, true);

    // @ts-expect-error — toNumber() returns NumberGuardian, not BooleanGuardian.
    Column.boolean().guard(Guardian.boolean().toNumber());
  });

  it('guard() throws for async/nullable/optional guards; nullable/default stay column-only', () => {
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

  it('Column.enum(): narrows the TS type and derives the physical kind/width', () => {
    const status = Column.enum(['active', 'banned']);
    type _status = Expect<
      Equal<NonNullable<(typeof status)['spec']['$type']>, 'active' | 'banned'>
    >;
    asserts.assertEquals(status.spec.type, 'VARCHAR');
    asserts.assertEquals(status.spec.length, 6); // 'active'/'banned'

    const ints = Column.enum([1, 2, 3]);
    type _ints = Expect<
      Equal<NonNullable<(typeof ints)['spec']['$type']>, 1 | 2 | 3>
    >;
    asserts.assertEquals(ints.spec.type, 'INTEGER');

    const bigs = Column.enum([1n, 2n]);
    asserts.assertEquals(bigs.spec.type, 'BIGINT');

    // Mixed types: rejected — a column has one physical kind.
    asserts.assertThrows(
      () => Column.enum(['a', 1] as unknown as string[]),
      Error,
      'all-string, all-number, or all-bigint',
    );

    // .guard() is unavailable — the EnumGuardian is already generated
    // from the values, and ConcreteGuardianOf<T> would resolve to the
    // wrong class (StringGuard, not EnumGuardian) for it anyway.
    asserts.assertThrows(
      () => status.guard(),
      Error,
      'Guardian is generated from the values',
    );
  });

  it('Column.json(schema) infers Shape from a Guardian.object() and validates per-key', () => {
    const Preferences = Guardian.object({
      theme: Guardian.enum(['light', 'dark'] as const),
      notifications: Guardian.boolean(),
    });
    const prefs = Column.json(Preferences);
    // Shape is INFERRED off the schema's own output type — no <Shape> hand-kept.
    type Shape = NonNullable<(typeof prefs)['spec']['$type']>;
    type _keys = Expect<Equal<keyof Shape, 'theme' | 'notifications'>>;
    type _theme = Expect<Equal<Shape['theme'], 'light' | 'dark'>>;
    type _notifications = Expect<Equal<Shape['notifications'], boolean>>;
    asserts.assertEquals(prefs.spec.type, 'JSONB');
    asserts.assertEquals(prefs.spec.jsonSchema, Preferences);
    asserts.assertEquals(prefs instanceof JsonColumnBuilder, true);

    // Column.json<Shape>() (no arg) is untouched — bare ColumnBuilder,
    // no jsonSchema on the spec.
    const bare = Column.json<{ tags: string[] }>();
    asserts.assertEquals(bare instanceof JsonColumnBuilder, false);
    asserts.assertEquals(bare.spec.jsonSchema, undefined);

    // .guard() is unavailable on a schema-provided JSON column — the
    // schema itself is already the configurable ObjectGuardian; base
    // ColumnBuilder.guard()'s type (UnknownGuardian<T>) would not
    // match the REAL runtime guardian (the schema instance).
    asserts.assertThrows(
      () => prefs.guard(),
      Error,
      "Column.json(schema)'s Guardian is already yours to configure",
    );
  });

  it('JsonColumnBuilder preserves its class through .nullable()/.default() chains', () => {
    const Preferences = Guardian.object({ theme: Guardian.string() });
    const prefs = Column.json(Preferences).nullable();
    asserts.assertEquals(prefs instanceof JsonColumnBuilder, true);
    asserts.assertEquals(prefs.spec.nullable, true);
    asserts.assertEquals(prefs.spec.jsonSchema, Preferences);

    const withDefault = Column.json(Preferences).default({ theme: 'dark' });
    asserts.assertEquals(withDefault instanceof JsonColumnBuilder, true);
    asserts.assertEquals(withDefault.spec.default?.insert, { theme: 'dark' });
    asserts.assertEquals(withDefault.spec.jsonSchema, Preferences);
  });

  it('id-generator sugar: VARCHAR/BIGINT specs defaulted per row, never Column.uuid()', () => {
    const ulidCol = Column.ulid();
    asserts.assertEquals(ulidCol.spec.type, 'VARCHAR');
    asserts.assertEquals(ulidCol.spec.length, 26);
    const ulidGen = ulidCol.spec.default!.insert as () => string;
    const a = ulidGen();
    const b = ulidGen();
    asserts.assertMatch(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    asserts.assertNotEquals(a, b);

    const cuidCol = Column.cuid();
    asserts.assertEquals(cuidCol.spec.type, 'VARCHAR');
    asserts.assertEquals(cuidCol.spec.length, 25);

    const cuid2Col = Column.cuid2();
    asserts.assertEquals(cuid2Col.spec.length, 24);
    const cuid2Col16 = Column.cuid2(16);
    asserts.assertEquals(cuid2Col16.spec.length, 16);

    const nanoCol = Column.nanoId();
    asserts.assertEquals(nanoCol.spec.length, 21);
    const nanoCol8 = Column.nanoId(8);
    asserts.assertEquals(nanoCol8.spec.length, 8);

    const objectIdCol = Column.objectId();
    asserts.assertEquals(objectIdCol.spec.type, 'VARCHAR');
    const objIdGen = objectIdCol.spec.default!.insert as () => string;
    asserts.assertNotEquals(objIdGen(), objIdGen());

    // simpleId is BIGINT — a shared counter across calls to the SAME
    // column's generated default, never a string column.
    const simpleCol = Column.simpleId();
    asserts.assertEquals(simpleCol.spec.type, 'BIGINT');
    const simpleGen = simpleCol.spec.default!.insert as () => bigint;
    asserts.assertEquals(simpleGen() < simpleGen(), true);

    // Column.uuid() itself is untouched — still the native/format-
    // validated 'UUID' logical type, no default wired in.
    asserts.assertEquals(Column.uuid().spec, { type: 'UUID' });
  });

  it('Column.enum() narrows the TS type — no `as const` anywhere', () => {
    const status = Column.enum(['active', 'banned']);
    type _enum = Expect<
      Equal<
        NonNullable<(typeof status)['spec']['$type']>,
        'active' | 'banned'
      >
    >;

    // .nullable() chains after, preserving the narrowed union + null.
    const nullableStatus = Column.enum(['a', 'b']).nullable();
    type _n = Expect<
      Equal<
        (typeof nullableStatus)['spec']['$type'],
        'a' | 'b' | null | undefined
      >
    >;

    // Numeric enum narrows too (bigint literals).
    const bits = Column.enum([1n, 2n]);
    type _bits = Expect<
      Equal<NonNullable<(typeof bits)['spec']['$type']>, 1n | 2n>
    >;

    // default() is checked against the narrowed union.
    const ok = Column.enum(['a', 'b']).default('a');
    void ok;
    // @ts-expect-error — 'x' is not in the enum union.
    const bad = Column.enum(['a', 'b']).default('x');
    void bad;

    asserts.assertEquals(
      (status.spec.guard?.toOpenAPI().enum as unknown[] | undefined)?.length,
      2,
    );
  });

  it('Column.enum() of numbers stores a fraction: INTEGER only when every value is whole', () => {
    asserts.assertEquals(Column.enum([1, 2, 3]).spec.type, 'INTEGER');
    asserts.assertEquals(Column.enum([1.5, 2.5]).spec.type, 'DOUBLE');
    asserts.assertEquals(Column.enum([1, 2.5]).spec.type, 'DOUBLE');
  });

  it('chains preserve the builder kind (no decay to base)', () => {
    // nullable/default after encrypt/hash keep the branding…
    const sec = Column.varchar(64).encrypt().hash().nullable()
      .comment('secret');
    asserts.assertEquals(sec.spec.encrypt, true);
    asserts.assertEquals(sec.spec.hash, true);
    asserts.assertEquals(sec.spec.nullable, true);
    asserts.assertEquals(sec.spec.comment, 'secret');

    // …so the hash sibling is still synthesized, and follows
    // the source column's nullability.
    const Vault = Entity('vault', {
      id: Column.integer(),
      sec: Column.varchar(64).encrypt().hash().nullable(),
    }, { pk: ['id'] });
    const sibling = (Vault.columns as Record<string, { nullable?: true }>)
      .sec_hash;
    asserts.assertEquals(sibling.nullable, true);
    type _siblingType = Expect<
      Equal<RowOf<typeof Vault>['sec_hash'], string | null>
    >;

    // guard() before encrypt() — the plaintext constraint chain.
    const email = Column.varchar(255)
      .guard(Guardian.string().pattern(/@/).minLength(3))
      .encrypt().hash();
    asserts.assertEquals(email.spec.guard?.metaData?.pattern, '@');
    asserts.assertEquals(email.spec.encrypt, true);
    asserts.assertEquals(email.spec.hash, true);
  });

  it('local default generators work on BOTH insert and update slots', () => {
    const touched = Column.timestamp().default(() => new Date(0))
      .defaultOnUpdate(() => new Date(1));
    const ins = touched.spec.default?.insert as () => Date;
    const upd = touched.spec.default?.update as () => Date;
    asserts.assertEquals(ins().getTime(), 0);
    asserts.assertEquals(upd().getTime(), 1);
    // Function defaults are dropped by the JSON export (runtime-only).
    asserts.assertEquals(
      JSON.parse(JSON.stringify(touched.spec)).default,
      {},
    );
  });

  it('canonicalizes bigint and Date literals in defaults (JSON-safe)', () => {
    const big = Column.bigint().default(1n).defaultOnUpdate(2n);
    asserts.assertEquals(big.spec.default, { insert: '1', update: '2' });
    const when = Column.timestamp().default(new Date('2020-01-01'));
    asserts.assertEquals(
      when.spec.default?.insert,
      '2020-01-01T00:00:00.000Z',
    );
    // The whole entity stringifies — no bigint TypeError.
    const Big = Entity('bigt', { id: Column.integer(), n: big }, {
      pk: ['id'],
    });
    asserts.assertEquals(
      JSON.parse(JSON.stringify(Big)).columns.n.default,
      { insert: '1', update: '2' },
    );
  });

  it('fk on-mapping guards: empty and undefined-valued entries rejected', () => {
    asserts.assertThrows(
      () =>
        Entity('p', { id: Column.integer() }, {
          pk: ['id'],
          fk: { Author: { model: 'users', on: {} } },
        }),
      Error,
      'at least one column pair',
    );
    asserts.assertThrows(
      () =>
        Entity('p', { id: Column.integer() }, {
          pk: ['id'],
          fk: { Author: { model: 'users', on: { id: undefined } } },
        }),
      Error,
      'no target column given',
    );
  });

  it('pk cannot be a norm-owned synthesized sibling', () => {
    asserts.assertThrows(
      () =>
        Entity('bad', {
          id: Column.integer(),
          sec: Column.varchar(64).encrypt().hash(),
        }, { pk: ['sec_hash' as never] }),
      Error,
      'norm-owned',
    );
  });

  it('HashedColumnBuilder enforces its own brand at construction', () => {
    // The class IS the brand: a directly-constructed instance can
    // never carry hash-less runtime data under a hash-branded type.
    const direct = new HashedColumnBuilder({ type: 'VARCHAR', length: 64 });
    asserts.assertEquals(direct.spec.hash, true);
  });

  it('definitions are frozen and never alias caller inputs', () => {
    asserts.assertThrows(() => {
      (Users.columns as Record<string, { type: string }>).id.type = 'X';
    }, TypeError);
    asserts.assertThrows(() => {
      (Users.primaryKeys as unknown as string[]).push('email');
    }, TypeError);

    // Caller-held on/index objects are copied at emission.
    const onMap: Partial<Record<'id' | 'pid', string>> = { pid: 'id' };
    const cols: ('id' | 'pid')[] = ['pid'];
    const Iso = Entity('iso', {
      id: Column.integer(),
      pid: Column.integer(),
    }, {
      pk: ['id'],
      fk: { P: { model: 'Posts', on: onMap } },
      index: { byP: cols },
    });
    onMap.pid = 'ghost';
    cols.push('id');
    asserts.assertEquals(Iso.foreignKeys?.P.on, { pid: 'id' });
    asserts.assertEquals(Iso.indexes?.byP, ['pid']);
  });

  // ── Entity(TABLE) ─────────────────────────────────────────────────

  it('carries the pk tuple (composite supported)', () => {
    asserts.assertEquals(Memberships.primaryKeys, ['orgId', 'userId']);
    asserts.assertEquals(Users.primaryKeys, ['id']);
  });

  it('rejects unknown, nullable, and empty pk declarations', () => {
    asserts.assertThrows(
      () =>
        Entity('bad', { a: Column.integer() }, {
          pk: ['ghost' as unknown as 'a'],
        }),
      Error,
      "column 'ghost' does not exist",
    );
    asserts.assertThrows(
      () => Entity('bad', { a: Column.integer().nullable() }, { pk: ['a'] }),
      Error,
      'is nullable',
    );
    asserts.assertThrows(
      () =>
        Entity('nopk', { a: Column.integer() }, {
          pk: [] as unknown as ['a'],
        }),
      Error,
      'at least one column',
    );
    asserts.assertThrows(
      () => Entity('empty', {}, { pk: ['x' as never] }),
      Error,
      'at least one column',
    );
  });

  it('synthesizes the hash sibling (norm-owned VARCHAR(64))', () => {
    const sibling = (Users.columns as Record<string, unknown>)
      .email_hash as Record<string, unknown>;
    asserts.assertEquals(sibling.type, 'VARCHAR');
    asserts.assertEquals(sibling.length, 64);
    asserts.assertEquals(sibling.disableInsert, true);
    asserts.assertEquals(sibling.disableUpdate, true);
  });

  it('rejects a column colliding with a synthesized sibling', () => {
    asserts.assertThrows(
      () =>
        Entity('bad', {
          id: Column.integer(),
          ssn: Column.varchar(512).encrypt().hash(),
          ssn_hash: Column.varchar(64),
        }, { pk: ['id'] }),
      Error,
      'collides with the hash sibling',
    );
  });

  it('rejects two columns that claim the same renamedFrom', () => {
    asserts.assertThrows(
      () =>
        Entity('bad', {
          id: Column.integer(),
          first: Column.varchar(40).renamedFrom('name'),
          last: Column.varchar(40).renamedFrom('name'),
        }, { pk: ['id'] }),
      Error,
      "both claim renamedFrom 'name'",
    );
  });

  it('validates fk local columns and index columns', () => {
    asserts.assertThrows(
      () =>
        Entity('p', { id: Column.integer() }, {
          pk: ['id'],
          // Unknown LOCAL columns are already compile errors — cast
          // past them to prove the runtime guard too.
          fk: { Author: { model: 'Users', on: { nope: 'id' } as never } },
        }),
      Error,
      "local column 'nope'",
    );
    asserts.assertThrows(
      () =>
        Entity('p', { id: Column.integer() }, {
          pk: ['id'],
          index: { bad: ['ghost' as unknown as 'id'] },
        }),
      Error,
      "column 'ghost'",
    );
    asserts.assertEquals(Posts.foreignKeys?.Author.on, { userId: 'id' });
  });

  it('FK targets are entity KEYS — emitted verbatim, serializable', () => {
    asserts.assertEquals(Posts.foreignKeys?.Author.model, 'Users');
    type _literal = Expect<
      Equal<
        NonNullable<typeof Posts['foreignKeys']>['Author']['model'],
        'Users'
      >
    >;

    // The JSON export does NOT embed the target entity — the key is
    // resolved against the registry at use() time (target existence,
    // kind, and target columns are checked there).
    const json = JSON.stringify(Posts);
    asserts.assertEquals(json.includes('email_hash'), false);
    asserts.assertEquals(
      JSON.parse(json).foreignKeys.Author,
      { model: 'Users', on: { userId: 'id' } },
    );
  });

  it('insert/update pick-lists scope the payload types and flags', () => {
    // The clearremit pattern: CreateRequest = pick(...), UpdateRequest
    // = pick(...).partial() — declared ON the definition.
    const Bank = Entity('bank_master', {
      country: Column.varchar(2),
      bank: Column.varchar(100),
      routing: Column.varchar(30),
    }, {
      pk: ['country', 'bank'],
      insert: ['country', 'bank', 'routing'],
      update: ['routing'], // PKs not updatable
    });

    // Runtime: unlisted columns become norm-owned for that operation.
    asserts.assertEquals(Bank.columns.country.disableUpdate, true);
    asserts.assertEquals(Bank.columns.routing.disableUpdate, undefined);
    asserts.assertEquals(Bank.columns.routing.disableInsert, undefined);

    // Types: InsertOf keeps the pick-list; UpdateOf shrinks to it.
    type Ins = InsertOf<typeof Bank>;
    type _ins = Expect<
      Equal<Ins, { country: string; bank: string; routing: string }>
    >;
    type Upd = UpdateOf<typeof Bank>;
    type _upd = Expect<Equal<Upd, { routing?: string }>>;

    // Unknown columns in a scope list are rejected.
    asserts.assertThrows(
      () =>
        Entity('bad', { id: Column.integer() }, {
          pk: ['id'],
          update: ['ghost' as never],
        }),
      Error,
      "column 'ghost' does not exist",
    );
  });

  it('captures the entity NAME as a literal type', () => {
    type _n = Expect<Equal<typeof Users['name'], 'users'>>;
    asserts.assertEquals(Users.name, 'users');
  });

  it('carries entity comments (docs + DDL)', () => {
    const Commented = Entity('c', { id: Column.integer().comment('the id') }, {
      pk: ['id'],
      comment: 'a commented table',
    });
    asserts.assertEquals(Commented.comment, 'a commented table');
    asserts.assertEquals(Commented.columns.id.comment, 'the id');
  });

  // ── Row-level hooks ───────────────────────────────────────────────

  it('row hooks: typed payloads, carried on the definition, JSON-dropped', () => {
    const Audited = Entity('audited', {
      id: Column.integer(),
      email: Column.varchar(255).encrypt().hash(),
      note: Column.text().nullable(),
    }, {
      pk: ['id'],
      hooks: {
        beforeInsert: (row) => ({ ...row, note: row.note ?? 'via-hook' }),
        beforeUpdate: (row) => row,
        afterRead: (row) => row,
      },
    });

    // Pre-write hooks see the WRITE payload shapes (sibling excluded);
    // post-read sees the full row (sibling included).
    type BI = Parameters<
      NonNullable<NonNullable<typeof Audited['hooks']>['beforeInsert']>
    >[0];
    type _bi = Expect<
      Equal<BI, { id: number; email: string; note?: string | null }>
    >;
    type BU = Parameters<
      NonNullable<NonNullable<typeof Audited['hooks']>['beforeUpdate']>
    >[0];
    type _bu = Expect<
      Equal<BU, { id?: number; email?: string; note?: string | null }>
    >;
    type AR = Parameters<
      NonNullable<NonNullable<typeof Audited['hooks']>['afterRead']>
    >[0];
    type _ar = Expect<
      Equal<AR, {
        id: number;
        email: string;
        email_hash: string;
        note: string | null;
      }>
    >;

    // Carried at runtime…
    const hooked = Audited.hooks?.beforeInsert?.({ id: 1, email: 'a@b.c' });
    asserts.assertEquals(hooked, { id: 1, email: 'a@b.c', note: 'via-hook' });
    // …but dropped from the JSON export (runtime-only callbacks).
    asserts.assertEquals(JSON.parse(JSON.stringify(Audited)).hooks, {});
  });

  it('read-only kinds accept afterRead but reject write hooks', () => {
    const WithRead = Entity('v_read', { id: Column.uuid() }, {
      type: 'VIEW',
      query: {
        type: 'SELECT',
        table: 'users',
        columns: ['id'],
        projection: { '@id': true },
      },
      hooks: { afterRead: (row) => row },
    });
    asserts.assertEquals(typeof WithRead.hooks?.afterRead, 'function');

    asserts.assertThrows(
      () =>
        Entity('v_bad', { id: Column.uuid() }, {
          type: 'VIEW',
          query: {
            type: 'SELECT',
            table: 'users',
            columns: ['id'],
            projection: { '@id': true },
          },
          hooks: { beforeInsert: (row: never) => row } as never,
        }),
      Error,
      'write-side hooks',
    );
  });

  // ── Entity(VIEW) + Entity(QUERY) ──────────────────────────────────

  it('builds VIEW and QUERY kinds over stored SELECTs', () => {
    asserts.assertEquals(ActiveUsers.type, 'VIEW');
    asserts.assertEquals(ActiveUsers.query.table, 'users');
    asserts.assertEquals(RoleCounts.type, 'QUERY');
    asserts.assertEquals(Object.keys(RoleCounts.columns), ['role', 'total']);
  });

  it('rejects write-side declarations and non-SELECT queries on read-only kinds', () => {
    const select: EntityViewOptions['query'] = {
      type: 'SELECT',
      table: 't',
      columns: ['id'],
      projection: { '@id': true },
    };
    asserts.assertThrows(
      () =>
        Entity('v', { id: Column.uuid().default('x') }, {
          type: 'VIEW',
          query: select,
        }),
      Error,
      'write-side declarations',
    );
    asserts.assertThrows(
      () =>
        Entity('q', { id: Column.uuid().default('x') }, {
          type: 'QUERY',
          query: select,
        }),
      Error,
      'write-side declarations',
    );
    asserts.assertThrows(
      () =>
        Entity('v', { id: Column.uuid() }, {
          type: 'VIEW',
          query: { type: 'COUNT' } as unknown as typeof select,
        }),
      Error,
      'must be a SELECT',
    );
  });

  // ── The payoff: type inference off builder phantoms ───────────────

  it('type pins: RowOf / InsertOf / UpdateOf / PrimaryKeyOf', () => {
    type Row = RowOf<typeof Users>;
    type _rowExact = Expect<
      Equal<Row, {
        id: string;
        email: string;
        email_hash: string;
        age: number | null;
        role: string;
        passwordHash: string;
        meta: { tags: string[] } | null;
      }>
    >;

    type Ins = InsertOf<typeof Users>;
    type _insertShape = Expect<
      Equal<Ins, {
        // required: no default, not nullable
        email: string;
        passwordHash: string;
        // optional: defaulted or nullable — hash sibling EXCLUDED
        id?: string;
        age?: number | null;
        role?: string;
        meta?: { tags: string[] } | null;
      }>
    >;

    type Upd = UpdateOf<typeof Users>;
    type _updateExcludesSibling = Expect<
      Equal<'email_hash' extends keyof Upd ? true : false, false>
    >;

    type Pk = PrimaryKeyOf<typeof Users>;
    type _pk = Expect<Equal<Pk, { id: string }>>;
    type CompositePk = PrimaryKeyOf<typeof Memberships>;
    type _compositePk = Expect<
      Equal<CompositePk, { orgId: string; userId: string }>
    >;

    // QUERY results have row types too.
    type CountRow = RowOf<typeof RoleCounts>;
    type _countRow = Expect<Equal<CountRow, { role: string; total: number }>>;

    // Runtime anchor so the test body isn't empty at runtime.
    asserts.assertEquals(Users.primaryKeys.length, 1);
  });

  it('insertOnly() drops defaultOnUpdate(), in either order', () => {
    for (
      const [by, kept] of [
        [Column.varchar(9).insertOnly().defaultOnUpdate('x'), undefined],
        [Column.varchar(9).defaultOnUpdate('x').insertOnly(), undefined],
        [
          Column.varchar(9).default('i').insertOnly().defaultOnUpdate('x'),
          { insert: 'i' },
        ],
      ] as const
    ) {
      const def = Entity('t', { id: Column.integer(), by }, { pk: ['id'] });
      asserts.assertEquals(def.columns.by.default, kept);
      asserts.assertEquals(def.columns.by.disableUpdate, true);
    }
    // A column outside the update pick-list still auto-touches.
    const def = Entity('t', {
      id: Column.integer(),
      note: Column.varchar(9),
      at: Column.integer().defaultOnUpdate(1),
    }, { pk: ['id'], update: ['note'] });
    asserts.assertEquals(def.columns.at.default, { update: 1 });
  });
});

describe('Entity() refuses definitions that can never work', () => {
  const pk = { pk: ['id'] } as const;
  const id = Column.integer();
  const refused = (
    build: () => unknown,
    code: string,
    path: string,
    message: string,
  ) => {
    const err = asserts.assertThrows(build, NormDefinitionError, message);
    asserts.assertEquals(err.code, code);
    asserts.assertEquals(err.context.issues.map((i) => [i.path, i.code]), [[
      path,
      code,
    ]]);
  };

  it('an index or unique on an encrypted or salted column', () => {
    const plain = Column.varchar(50).encrypt();
    const hashed = Column.varchar(50).encrypt().hash();
    for (const kind of ['index', 'unique'] as const) {
      refused(
        () =>
          Entity('t', { id, email: plain }, {
            ...pk,
            [kind]: { e: ['email'] },
          }),
        'INVALID_INDEX',
        `${kind}.e`,
        `Entity('t').${kind}.e: column 'email' is encrypted`,
      );
      refused(
        () =>
          Entity('t', { id, email: hashed }, {
            ...pk,
            [kind]: { e: ['id', 'email'] },
          }),
        'INVALID_INDEX',
        `${kind}.e`,
        "Name 'email_hash' instead.",
      );
      for (const pw of [Column.password('PBKDF2'), Column.hash('PBKDF2')]) {
        refused(
          () => Entity('t', { id, pw }, { ...pk, [kind]: { e: ['pw'] } }),
          'INVALID_INDEX',
          `${kind}.e`,
          "column 'pw' is a salted PBKDF2 digest",
        );
      }
    }
  });

  it('keeps the hash sibling and a deterministic digest indexable', () => {
    const def = Entity('t', {
      id,
      email: Column.varchar(50).encrypt().hash(),
      token: Column.hash('SHA-256'),
      pw: Column.password(),
    }, {
      ...pk,
      unique: { e: ['email_hash'], t: ['token'] },
      index: { p: ['pw'] },
    });
    asserts.assertEquals(def.uniques, { e: ['email_hash'], t: ['token'] });
  });

  it('an index or unique that lists no column', () => {
    for (const kind of ['index', 'unique'] as const) {
      refused(
        () => Entity('t', { id }, { ...pk, [kind]: { e: [] } }),
        'INVALID_INDEX',
        `${kind}.e`,
        `Entity('t').${kind}.e: names no column`,
      );
    }
  });

  it('SET_NULL on a foreign key whose local column is NOT NULL', () => {
    for (const slot of ['onDelete', 'onUpdate'] as const) {
      refused(
        () =>
          Entity('t', { id, parent: Column.integer() }, {
            ...pk,
            fk: { P: { model: 'P', on: { parent: 'id' }, [slot]: 'SET_NULL' } },
          }),
        'INVALID_FK',
        `fk.P.${slot}`,
        `Entity('t').fk.P: ${slot} 'SET_NULL' cannot clear column 'parent'`,
      );
    }
    const def = Entity('t', { id, parent: Column.integer().nullable() }, {
      ...pk,
      fk: { P: { model: 'P', on: { parent: 'id' }, onDelete: 'SET_NULL' } },
    });
    asserts.assertEquals(def.foreignKeys?.P.onDelete, 'SET_NULL');
  });

  it('a size no database accepts', () => {
    const cases: Array<[string, () => AnyColumnBuilder, string, string]> = [
      ['varchar(0)', () => Column.varchar(0), 'length', 'got 0'],
      ['char(0)', () => Column.char(0), 'length', 'got 0'],
      ['varchar(-1)', () => Column.varchar(-1), 'length', 'got -1'],
      ['varchar(2.5)', () => Column.varchar(2.5), 'length', 'got 2.5'],
      ['binary(0)', () => Column.binary(0), 'length', 'got 0'],
      ['nanoId(0)', () => Column.nanoId(0), 'length', 'got 0'],
      ['decimal(0, 0)', () => Column.decimal(0, 0), 'precision', 'got 0'],
      ['decimal(5.5, 1)', () => Column.decimal(5.5, 1), 'precision', 'got 5.5'],
      ['decimal(2, 5)', () => Column.decimal(2, 5), 'scale', 'got 5'],
      ['numeric(5, -1)', () => Column.numeric(5, -1), 'scale', 'got -1'],
    ];
    for (const [label, v, field, got] of cases) {
      const err = asserts.assertThrows(
        () => Entity('t', { id, v: v() }, pk),
        NormDefinitionError,
        `Entity('t').columns.v: ${field} must be`,
        label,
      );
      asserts.assertStringIncludes(err.message, got, label);
      asserts.assertEquals(err.code, 'INVALID_COLUMN', label);
      asserts.assertEquals(err.context.issues[0]!.path, `columns.v.${field}`);
    }
  });

  it('leaves alone a size that never reaches the database', () => {
    // An encrypted column is TEXT at rest; a VIEW emits no column DDL.
    const def = Entity('t', { id, v: Column.decimal(2, 5).encrypt() }, pk);
    asserts.assertEquals(def.columns.v.scale, 5);
    const view = Entity('v', { v: Column.varchar(0) }, {
      type: 'VIEW',
      query: { type: 'SELECT', table: 't', columns: ['v'] } as never,
    });
    asserts.assertEquals(view.columns.v.length, 0);
  });

  it('a cuid2 length the generator does not support', () => {
    for (const length of [10, 23, 33]) {
      refused(
        () => Entity('t', { id: Column.cuid2(length) }, pk),
        'INVALID_COLUMN',
        'columns.id.default.insert',
        `Entity('t').columns.id: its generated default can never produce a value`,
      );
    }
    for (const length of [24, 32]) {
      const def = Entity('t', { id: Column.cuid2(length) }, pk);
      asserts.assertEquals(def.columns.id.length, length);
    }
    // Replacing the generator replaces the problem.
    const own = Entity('t', { id: Column.cuid2(10).default('abcdefghij') }, pk);
    asserts.assertEquals(own.columns.id.default, { insert: 'abcdefghij' });
  });

  it('cuid2 and objectId columns draw no random value until a row needs one', () => {
    // Cloudflare Workers refuse random values at global scope, where a
    // schema module defines its entities.
    const own = Object.getOwnPropertyDescriptor(crypto, 'getRandomValues');
    Object.defineProperty(crypto, 'getRandomValues', {
      configurable: true,
      value: () => {
        throw new Error('random values are not allowed here');
      },
    });
    let def;
    try {
      def = Entity('t', { id: Column.cuid2(), oid: Column.objectId() }, pk);
    } finally {
      if (own !== undefined) {
        Object.defineProperty(crypto, 'getRandomValues', own);
      } else delete (crypto as { getRandomValues?: unknown }).getRandomValues;
    }
    asserts.assertEquals(def.columns.id.length, 24);
    // Every row of the column shares one ObjectID sequence.
    const next = def.columns.oid.default!.insert as () => string;
    const [a, b] = [next(), next()];
    asserts.assertEquals([a.length, b.length], [26, 26]);
    asserts.assertEquals(a.slice(11, 20), b.slice(11, 20));
    asserts.assertEquals(Number(b.slice(20)), Number(a.slice(20)) + 1);
  });

  it('a unique on a temporal table, keeping the one norm generates', () => {
    const cols = {
      id: Column.ulid(),
      k: Column.integer(),
      email: Column.varchar(9),
    };
    const temporal = { key: ['k'] } as const;
    for (const e of [['email'], ['email', 'EffectiveFrom']]) {
      refused(
        () => Entity('t', cols, { ...pk, temporal, unique: { e: e as never } }),
        'INVALID_INDEX',
        'unique.e',
        `Entity('t').unique.e: a unique on (${e.join(', ')}) is not ` +
          `allowed on a temporal table`,
      );
    }
    const def = Entity('t', cols, { ...pk, temporal, index: { e: ['email'] } });
    asserts.assertEquals(def.uniques as unknown, {
      t_temporal_current: ['k', 'EffectiveTo'],
    });
    // With the end column, a unique holds one current version per value.
    // The types accept both temporal columns under their default or
    // declared names.
    const current = Entity('t', cols, {
      ...pk,
      temporal,
      unique: {
        e: ['email', 'EffectiveTo'],
        f: ['email', 'EffectiveFrom', 'EffectiveTo'],
      },
      index: { from: ['EffectiveFrom'], to: ['EffectiveTo'] },
    });
    asserts.assertEquals(current.uniques as unknown, {
      e: ['email', 'EffectiveTo'],
      f: ['email', 'EffectiveFrom', 'EffectiveTo'],
      t_temporal_current: ['k', 'EffectiveTo'],
    });
    const until = Entity('t', cols, {
      ...pk,
      temporal: {
        ...temporal,
        EffectiveFromColumn: 'Since',
        EffectiveToColumn: 'Until',
      },
      unique: { e: ['email', 'Until'] },
      index: { since: ['Since'] },
    });
    asserts.assertEquals(until.uniques as unknown, {
      e: ['email', 'Until'],
      t_temporal_current: ['k', 'Until'],
    });
    asserts.assertEquals(until.indexes as unknown, { since: ['Since'] });
    asserts.assertThrows(
      () =>
        // @ts-expect-error — the start column is named 'Since' here.
        Entity('t', cols, {
          ...pk,
          temporal: { ...temporal, EffectiveFromColumn: 'Since' },
          index: { from: ['EffectiveFrom'] },
        }),
      NormDefinitionError,
      "column 'EffectiveFrom' does not exist",
    );
    asserts.assertThrows(
      () =>
        // @ts-expect-error — the end column is named 'Until' here.
        Entity('t', cols, {
          ...pk,
          temporal: { ...temporal, EffectiveToColumn: 'Until' },
          unique: { e: ['email', 'EffectiveTo'] },
        }),
      NormDefinitionError,
      "column 'EffectiveTo' does not exist",
    );
    asserts.assertThrows(
      () =>
        // @ts-expect-error — only a temporal table has an end column.
        Entity('t', cols, {
          ...pk,
          index: { to: ['EffectiveTo'] },
        }),
      NormDefinitionError,
      "column 'EffectiveTo' does not exist",
    );
    // A salted key is named as the temporal key, not as the generated unique.
    refused(
      () =>
        Entity('t', { id: Column.ulid(), k: Column.hash('PBKDF2') }, {
          ...pk,
          temporal,
        }),
      'INVALID_INDEX',
      'temporal.key',
      "Entity('t').temporal.key: column 'k' is a salted PBKDF2 digest",
    );
    // An audit replica keeps its own generated unique too.
    const audited = Entity('a', { id, n: Column.integer() }, {
      ...pk,
      audit: { name: 'AAudit' },
    });
    asserts.assertEquals(audited.audit.definition.uniques, {
      a_audit_current: ['id', 'EffectiveTo'],
    });
  });

  it('builder and option misuse throws NormDefinitionError with its code', () => {
    const mask = () => Column.mask('id', (v) => v);
    const t = (key: string[], more: Record<string, unknown> = {}) =>
      Entity('t', { id, k: Column.varchar(9) }, {
        ...pk,
        temporal: { key, ...more } as never,
      });
    const a = (audit: Record<string, unknown>, pkCols: string[] = ['id']) =>
      Entity('t', { id }, { pk: pkCols as never, audit: audit as never });
    const audited = (name: string, auditName: string) =>
      Entity(name, { id }, { ...pk, audit: { name: auditName } });
    const cases: Array<[string, string, () => unknown]> = [
      [
        'INVALID_COLUMN',
        'guard',
        () =>
          Column.varchar(9).guard(Guardian.string()).guard(Guardian.string()),
      ],
      ['INVALID_COLUMN', 'guard', () =>
        Column.varchar(9).guard(
          Guardian.string().refine(async () => true, 'x') as never,
        )],
      [
        'INVALID_COLUMN',
        'guard',
        () => Column.varchar(9).guard(Guardian.string().nullable() as never),
      ],
      [
        'INVALID_COLUMN',
        'encrypt',
        () => Column.varchar(9).encrypt().encrypt(),
      ],
      ['INVALID_COLUMN', 'encrypt', () => Column.hash().encrypt()],
      ['INVALID_COLUMN', 'default', () => mask().default()],
      ['INVALID_COLUMN', 'defaultOnUpdate', () => mask().defaultOnUpdate()],
      ['INVALID_COLUMN', 'beforeWrite', () => mask().beforeWrite()],
      ['INVALID_COLUMN', 'afterRead', () => mask().afterRead()],
      ['INVALID_COLUMN', 'encrypt', () => mask().encrypt()],
      [
        'INVALID_COLUMN',
        'guard',
        () => Column.json(Guardian.object({ a: Guardian.string() })).guard(),
      ],
      ['INVALID_COLUMN', 'guard', () => Column.enum(['a']).guard()],
      [
        'INVALID_COLUMN',
        'enum',
        () => Column.enum(['a', 1] as unknown as string[]),
      ],
      ['INVALID_ENTITY', 'name', () => Entity(' ', { id }, pk)],
      ['INVALID_ENTITY', 'columns', () => Entity('t', {}, pk as never)],
      ['INVALID_COLUMN', 'columns.e_hash', () =>
        Entity('t', {
          id,
          e: Column.varchar(9).encrypt().hash(),
          e_hash: Column.varchar(9),
        }, pk)],
      [
        'INVALID_COLUMN',
        'update',
        () => Entity('t', { id }, { ...pk, update: ['nope' as never] }),
      ],
      [
        'INVALID_ENTITY',
        'temporal',
        () =>
          Entity('t', { id, k: Column.varchar(9) }, {
            ...pk,
            temporal: { key: ['k'] },
            audit: { name: 'TAudit' },
          }),
      ],
      ['INVALID_INDEX', 'temporal.key', () => t([])],
      ['INVALID_INDEX', 'temporal.key', () => t(['nope'])],
      [
        'INVALID_INDEX',
        'temporal.key',
        () =>
          Entity('t', { id, k: Column.varchar(9).encrypt() }, {
            ...pk,
            temporal: { key: ['k'] },
          }),
      ],
      [
        'INVALID_COLUMN',
        'temporal',
        () => t(['k'], { EffectiveFromColumn: 'X', EffectiveToColumn: 'X' }),
      ],
      ['INVALID_COLUMN', 'temporal', () => t(['k'], { asOfColumn: 'k' })],
      [
        'INVALID_COLUMN',
        'temporal.sentinel',
        () => t(['k'], { sentinel: 'never' }),
      ],
      ['INVALID_ENTITY', 'audit.name', () => a({ name: ' ' })],
      ['INVALID_ENTITY', 'audit', () => a({ name: 'TAudit' }, [])],
      [
        'INVALID_COLUMN',
        'audit',
        () => a({ name: 'TAudit', EffectiveFromColumn: 'X', asOfColumn: 'X' }),
      ],
      [
        'INVALID_COLUMN',
        'audit',
        () => a({ name: 'TAudit', EffectiveToColumn: 'id' }),
      ],
      [
        'INVALID_COLUMN',
        'audit.sentinel',
        () => a({ name: 'TAudit', sentinel: 'never' }),
      ],
      [
        'INVALID_COLUMN',
        'audit.AuditPK',
        () => a({ name: 'TAudit', AuditPK: Column.varchar(26) }),
      ],
      ['INVALID_ENTITY', 'name', () => Schema(' ', {})],
      [
        'DUPLICATE_ENTITY',
        'audit.name',
        () => Schema('S', { A: audited('a', 'B'), B: Entity('b', { id }, pk) }),
      ],
      [
        'DUPLICATE_ENTITY',
        'audit.name',
        () => Schema('S', { A: audited('a', 'X'), B: audited('b', 'X') }),
      ],
    ];
    for (const [code, path, build] of cases) {
      const err = asserts.assertThrows(build, NormDefinitionError);
      asserts.assertEquals(
        [err.code, err.context.issues[0]!.path],
        [code, path],
        err.message,
      );
    }
  });

  it('reports every finding at once, each with its code', () => {
    const err = asserts.assertThrows(
      () =>
        Entity('t', { id, v: Column.varchar(0), s: Column.text().encrypt() }, {
          ...pk,
          index: { s: ['s'] },
        }),
      NormDefinitionError,
    );
    asserts.assertEquals(err.code, 'INVALID_COLUMN');
    asserts.assertEquals(err.context.issues.map((i) => i.code), [
      'INVALID_COLUMN',
      'INVALID_INDEX',
    ]);
  });
});
