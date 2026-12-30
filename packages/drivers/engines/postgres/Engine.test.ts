import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { listen } from '@tundralibs/compat/net';
import { envArgs, getFreePort } from '@tundralibs/utils';
import { PostgresEngine } from './Engine.ts';
import { liveAvailable } from '../../tests/liveAvailable.ts';
import { fakeServer, until, within } from '../../tests/fakeServer.ts';
import { halfClosingServer } from '../../tests/halfClosingServer.ts';
import type { PgConnection } from './PgConnection.ts';
import { PgServerError } from './PgServerError.ts';
import { EngineError } from '../../errors/mod.ts';
import type { EngineQuery, TransactionScope } from '../../types/mod.ts';

// Wave-note: emission/option accessors are protected now — tests reach
// them through deliberate casts.
// deno-lint-ignore no-explicit-any
const readOption = (t: unknown, k: string): any =>
  // deno-lint-ignore no-explicit-any
  (t as any)._getOption(k);
// deno-lint-ignore no-explicit-any
const readOptions = (t: unknown): any =>
  // deno-lint-ignore no-explicit-any
  (t as any)._getOptions();
// deno-lint-ignore no-explicit-any
const fireEvent = (t: unknown, e: string, ...a: unknown[]): any =>
  // deno-lint-ignore no-explicit-any
  (t as any)._emitRaw(e, ...a);

const env = envArgs('./packages/drivers/');

const TEST_CONFIG = {
  host: env.get('POSTGRES_HOST') || 'localhost',
  port: Number.parseInt(env.get('POSTGRES_PORT') || '5432', 10),
  // CI sets DB_SCHEMA to isolate this suite from NORM's, which runs in
  // parallel against the same container (Option A); local keeps POSTGRES_DB.
  database: env.get('DB_SCHEMA')
    ? `${env.get('DB_SCHEMA')}_drivers`
    : env.get('POSTGRES_DB') || 'postgres',
  username: env.get('POSTGRES_USER') || 'postgres',
  password: env.get('POSTGRES_PASSWORD') || undefined,
};

async function isPgAvailable(): Promise<boolean> {
  const probe = new PostgresEngine('pg-probe', TEST_CONFIG);
  try {
    await probe.connect();
    const ok = await probe.ping();
    await probe.disconnect();
    return ok;
  } catch {
    try {
      await probe.disconnect();
    } catch {
      /* ignore */
    }
    return false;
  }
}

const pgAvailable = liveAvailable('Postgres', await isPgAvailable());

let _t = 0;
const tableName = (label: string): string =>
  `tundra_pg_${label.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}_${++_t}`;

// ---------------------------------------------------------------------------
// Engine-specific behaviour: configuration, SCRAM auth, type decoding for PG
// types that other engines don't have (jsonb, bigint→bigint, timestamp→Date).
// ---------------------------------------------------------------------------
describe('drivers.PostgresEngine', () => {
  describe('configuration', () => {
    it('should expose Engine and Capabilities', () => {
      const engine = new PostgresEngine('cfg-1', TEST_CONFIG);
      asserts.assertEquals(engine.Engine, 'POSTGRES');
      asserts.assertEquals(engine.Capabilities.transactions, true);
      asserts.assertEquals(engine.Capabilities.preparedStatements, true);
      asserts.assertEquals(engine.Capabilities.pooledConnections, true);
    });

    it('should default port to 5432', () => {
      const { port: _p, ...rest } = TEST_CONFIG;
      const engine = new PostgresEngine('cfg-2', rest);
      asserts.assertEquals(readOption(engine, 'port'), 5432);
    });

    it('should require host / database / username', () => {
      for (const missing of ['host', 'database', 'username'] as const) {
        const { [missing]: _, ...rest } = TEST_CONFIG;
        asserts.assertThrows(
          // deno-lint-ignore no-explicit-any
          () => new PostgresEngine(`cfg-${missing}`, rest as any),
          EngineError,
          missing,
        );
      }
    });

    it('hands ssl.servername to upgradeTls with the rest of ssl', () => {
      const engine = new PostgresEngine('cfg-ssl', {
        ...TEST_CONFIG,
        ssl: { ca: [], servername: 'db.internal', enforce: true },
      });
      asserts.assertEquals(
        // deno-lint-ignore no-explicit-any
        (engine as any).__buildTlsOptions(readOption(engine, 'ssl')),
        { ca: [], servername: 'db.internal' },
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Error-code mapping (NO live DB). Feeds synthetic `PgServerError`s (and a
// transport-style error) through the protected `_wrapDriverError` and asserts
// the resulting `EngineError.code`, covering the `_pgSqlStateToCode` branches
// the live suite rarely reaches (DEADLOCK, LOCK_TIMEOUT, SERIALIZATION_FAILURE,
// CONNECTION_LOST, PERMISSION_DENIED, INVALID_AUTH-by-code, QUERY_TIMEOUT, …).
// ---------------------------------------------------------------------------
class ProbePgEngine extends PostgresEngine {
  public wrapError(error: unknown, query: EngineQuery): EngineError {
    return this._wrapDriverError(error, query);
  }
}

describe('drivers.PostgresEngine.error-mapping (no DB)', () => {
  const engine = new ProbePgEngine('pg-errmap', TEST_CONFIG);
  const q: EngineQuery = { sql: 'SELECT 1' };
  const codeFor = (sqlState: string): string =>
    engine.wrapError(
      new PgServerError(sqlState, new Map([['M', `synthetic ${sqlState}`]])),
      q,
    ).code;

  it('maps SQLSTATE codes to EngineError codes', () => {
    const cases: Array<[string, string]> = [
      ['28P01', 'INVALID_AUTH'],
      ['28000', 'INVALID_AUTH'],
      ['42501', 'PERMISSION_DENIED'],
      ['3D000', 'DATABASE_NOT_FOUND'],
      ['42P01', 'TABLE_NOT_FOUND'],
      ['42703', 'COLUMN_NOT_FOUND'],
      ['23505', 'DUPLICATE_KEY'],
      ['23503', 'FOREIGN_KEY_VIOLATION'],
      ['23502', 'NOT_NULL_VIOLATION'],
      ['23514', 'CHECK_VIOLATION'],
      ['42601', 'SYNTAX_ERROR'],
      ['40P01', 'DEADLOCK'],
      ['55P03', 'LOCK_TIMEOUT'],
      ['57014', 'QUERY_TIMEOUT'],
      ['40001', 'SERIALIZATION_FAILURE'],
      ['08000', 'CONNECTION_LOST'],
      ['08006', 'CONNECTION_LOST'],
      ['57P01', 'CONNECTION_LOST'],
      ['57P04', 'CONNECTION_LOST'],
      ['57P05', 'CONNECTION_LOST'],
      ['25P03', 'CONNECTION_LOST'],
    ];
    for (const [sqlState, expected] of cases) {
      asserts.assertEquals(
        codeFor(sqlState),
        expected,
        `SQLSTATE ${sqlState} should map to ${expected}`,
      );
    }
  });

  it('names the column an undefined_column message reports', () => {
    const cases: Array<[string, string]> = [
      ['column "nosuch" does not exist', 'nosuch'],
      ['column u.nosuch does not exist', 'u.nosuch'],
      ['column "nosuch" of relation "users" does not exist', 'nosuch'],
    ];
    for (const [text, column] of cases) {
      const err = engine.wrapError(
        new PgServerError('42703', new Map([['M', text]])),
        q,
      );
      asserts.assertEquals(
        err.message,
        `Column not found on POSTGRES::pg-errmap: ${column}`,
      );
    }
  });

  it('names the table an undefined_table message reports', () => {
    const cases: Array<[string, string]> = [
      ['relation "nosuch" does not exist', 'nosuch'],
      ['relation "app.nosuch" does not exist', 'app.nosuch'],
      ['table "nosuch" does not exist', 'nosuch'],
      ['materialized view "nosuch" does not exist', 'nosuch'],
      ['missing FROM-clause entry for table "u"', 'u'],
    ];
    for (const [text, table] of cases) {
      const err = engine.wrapError(
        new PgServerError('42P01', new Map([['M', text]])),
        q,
      );
      asserts.assertEquals(
        err.message,
        `Table not found on POSTGRES::pg-errmap: ${table}`,
      );
    }
  });

  it('maps unknown SQLSTATE to QUERY_EXECUTION_FAILED', () => {
    asserts.assertEquals(codeFor('XX000'), 'QUERY_EXECUTION_FAILED');
  });

  it('maps a non-server (transport) error to QUERY_EXECUTION_FAILED', () => {
    const err = engine.wrapError(new Error('socket hang up'), q);
    asserts.assertInstanceOf(err, EngineError);
    asserts.assertEquals(err.code, 'QUERY_EXECUTION_FAILED');
  });

  it('returns an EngineError argument unchanged', () => {
    const original = new EngineError('DEADLOCK', {
      instanceId: 'POSTGRES::pg-errmap',
    });
    asserts.assertStrictEquals(engine.wrapError(original, q), original);
  });
});

/** One backend message, for the servers below. */
const frame = (type: string, body: string): Uint8Array => {
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(5 + payload.length);
  out[0] = type.charCodeAt(0);
  new DataView(out.buffer).setUint32(1, payload.length + 4);
  out.set(payload, 5);
  return out;
};

describe('drivers.PostgresEngine session time zone (no DB)', () => {
  // Connects to a server that reports `zone` whatever the startup message
  // asked for, as a pooler that drops the parameter would.
  const connectTo = async (zone: string, options: Record<string, unknown>) => {
    const port = await getFreePort();
    const listener = await listen({ port, hostname: '127.0.0.1' });
    const served = listener.accept().then(async (conn) => {
      const startup = new TextDecoder().decode((await conn.read())!);
      // AuthenticationOk, ParameterStatus, ReadyForQuery.
      await conn.write(frame('R', '\0\0\0\0'));
      await conn.write(frame('S', `TimeZone\0${zone}\0`));
      await conn.write(frame('Z', 'I'));
      return { conn, startup };
    });
    const engine = new PostgresEngine('tz-fake', {
      host: '127.0.0.1',
      port,
      database: 'app',
      username: 'app',
      ...options,
    });
    let error: unknown;
    await engine.connect().catch((e: unknown) => {
      error = e;
    });
    const { conn, startup } = await served;
    await engine.disconnect();
    conn.close();
    listener.close();
    return { startup, error };
  };

  it('asks for UTC at startup, and connects whatever zone the server reports', async () => {
    const { startup, error } = await connectTo('Asia/Kolkata', {});
    asserts.assertStringIncludes(startup, 'TimeZone\0UTC\0');
    asserts.assertStrictEquals(error, undefined);
  });

  it('allowNonUtcTimeZone asks for no zone and accepts the one reported', async () => {
    const { startup, error } = await connectTo('Asia/Kolkata', {
      allowNonUtcTimeZone: true,
    });
    asserts.assert(!startup.includes('TimeZone'));
    asserts.assertStrictEquals(error, undefined);
  });
});

describe('drivers.PostgresEngine startup refusal (no DB)', () => {
  // Connects to a server that answers the startup message with an
  // ErrorResponse, as PgBouncer does for a login it will not take.
  const refusedWith = async (sqlState: string, message: string) => {
    const body = new TextEncoder().encode(
      `SFATAL\0C${sqlState}\0M${message}\0\0`,
    );
    const reply = new Uint8Array(5 + body.length);
    reply[0] = 'E'.charCodeAt(0);
    new DataView(reply.buffer).setUint32(1, body.length + 4);
    reply.set(body, 5);
    const port = await getFreePort();
    const listener = await listen({ port, hostname: '127.0.0.1' });
    const served = listener.accept().then(async (conn) => {
      await conn.read();
      await conn.write(reply);
      return conn;
    });
    const engine = new PostgresEngine('refused-fake', {
      host: '127.0.0.1',
      port,
      database: 'app',
      username: 'app',
    });
    const error = await asserts.assertRejects(
      () => engine.connect(),
      EngineError,
    );
    (await served).close();
    await engine.disconnect();
    listener.close();
    return error;
  };

  it('a refused startup parameter is CONNECTION_FAILED, and the message names it and what to do', async () => {
    const timeout = await refusedWith(
      '08P01',
      'unsupported startup parameter: statement_timeout',
    );
    asserts.assertEquals(timeout.code, 'CONNECTION_FAILED');
    asserts.assertEquals(timeout.context.parameter, 'statement_timeout');
    asserts.assertEquals(
      timeout.message,
      'Failed to connect to POSTGRES::refused-fake: the server refused the ' +
        `startup parameter statement_timeout; add it to the pooler's ` +
        'ignore_startup_parameters, or leave statementTimeoutMs unset behind ' +
        'a pooler',
    );
    // application_name is always sent, so there is no option to leave out.
    const appName = await refusedWith(
      '08P01',
      'unsupported startup parameter: application_name',
    );
    asserts.assertEquals(appName.context.parameter, 'application_name');
    asserts.assertEquals(
      appName.message,
      'Failed to connect to POSTGRES::refused-fake: the server refused the ' +
        `startup parameter application_name; add it to the pooler's ` +
        'ignore_startup_parameters',
    );
  });

  it('a startup error with no code of its own is CONNECTION_FAILED with the reason the server gave', async () => {
    const error = await refusedWith('08P01', 'no such database: app');
    asserts.assertEquals(error.code, 'CONNECTION_FAILED');
    asserts.assertEquals(
      error.message,
      'Failed to connect to POSTGRES::refused-fake: no such database: app',
    );
    asserts.assertEquals(error.context.sqlState, '08P01');
    asserts.assertFalse('parameter' in error.context);
  });

  it('a startup error keeps the code its SQLSTATE maps to', async () => {
    const error = await refusedWith('28P01', 'password authentication failed');
    asserts.assertEquals(error.code, 'INVALID_AUTH');
  });
});

// A pooler in front of Postgres, PgBouncer in CI. The engine never talks to
// it unless these are set.
const POOLER_CONFIG = {
  host: env.get('PGBOUNCER_HOST'),
  port: Number.parseInt(env.get('PGBOUNCER_PORT') || '6432', 10),
  database: env.get('PGBOUNCER_DB'),
  username: env.get('PGBOUNCER_USER'),
  password: env.get('PGBOUNCER_PASSWORD') || undefined,
};
const poolerConfigured = !!POOLER_CONFIG.host;
if (!poolerConfigured) {
  console.warn(
    '[postgres.Engine pooler] skipped: set PGBOUNCER_HOST, PGBOUNCER_PORT, ' +
      'PGBOUNCER_USER, PGBOUNCER_PASSWORD and PGBOUNCER_DB to run it',
  );
}

describe({
  name: 'drivers.PostgresEngine behind a pooler',
  ignore: !poolerConfigured,
  fn: () => {
    it('logs in with the startup parameters it always sends, and they reach the session', async () => {
      const engine = new PostgresEngine('pooler-pg', {
        ...POOLER_CONFIG,
        applicationName: 'drivers pooler test',
      });
      await engine.connect();
      try {
        const r = await engine.execute<Record<string, string>>({
          sql: `SELECT current_setting('application_name') AS app, ` +
            `current_setting('TimeZone') AS tz, ` +
            `current_setting('client_encoding') AS enc`,
        });
        asserts.assertEquals(r.data[0], {
          app: 'drivers pooler test',
          tz: 'UTC',
          enc: 'UTF8',
        });
      } finally {
        await engine.disconnect();
      }
    });

    it('statementTimeoutMs is refused at login as CONNECTION_FAILED naming statement_timeout', async () => {
      const engine = new PostgresEngine('pooler-pg', {
        ...POOLER_CONFIG,
        statementTimeoutMs: 5000,
      });
      const error = await asserts.assertRejects(
        () => engine.connect(),
        EngineError,
      );
      await engine.disconnect();
      asserts.assertEquals(error.code, 'CONNECTION_FAILED');
      asserts.assertEquals(error.context.parameter, 'statement_timeout');
      asserts.assertStringIncludes(error.message, 'ignore_startup_parameters');
      asserts.assertStringIncludes(error.message, 'statementTimeoutMs');
    });
  },
});

describe({
  name: 'drivers.PostgresEngine.engine-specific',
  ignore: !pgAvailable,
  fn: () => {
    describe('authentication', () => {
      it('should reject bad password as INVALID_AUTH (or CONNECTION_FAILED)', async () => {
        const engine = new PostgresEngine('auth-bad', {
          ...TEST_CONFIG,
          password: 'definitely-wrong-password',
          pool: { min: 1, acquireTimeoutSeconds: 5 },
        });
        try {
          await engine.connect();
          asserts.fail('expected auth failure');
        } catch (e) {
          asserts.assertInstanceOf(e, EngineError);
          asserts.assert(
            (e as EngineError).code === 'INVALID_AUTH' ||
              (e as EngineError).code === 'CONNECTION_FAILED',
            `unexpected code: ${(e as EngineError).code}`,
          );
        }
        await engine.disconnect();
      });
    });

    it('reports the engine name as application_name unless applicationName is set', async () => {
      const appName = async (options: Record<string, unknown>) => {
        const engine = new PostgresEngine('app-pg', {
          ...TEST_CONFIG,
          ...options,
        });
        await engine.connect();
        try {
          const r = await engine.execute<{ name: string }>({
            sql: `SELECT current_setting('application_name') AS name`,
          });
          return r.data[0]!.name;
        } finally {
          await engine.disconnect();
        }
      };
      asserts.assertEquals(await appName({}), 'app-pg');
      asserts.assertEquals(
        await appName({ applicationName: 'brevily-api' }),
        'brevily-api',
      );
    });

    describe('session time zone', () => {
      it('runs a role whose zone is not UTC in UTC, unless allowNonUtcTimeZone is set', async () => {
        const admin = new PostgresEngine('tz-admin', TEST_CONFIG);
        await admin.connect();
        const role = `tz_probe_${crypto.randomUUID().slice(0, 8)}`;
        await admin.execute({
          sql: `CREATE ROLE ${role} LOGIN PASSWORD 'tz-probe'`,
        });
        await admin.execute({
          sql: `ALTER ROLE ${role} SET timezone TO 'Asia/Kolkata'`,
        });
        const zoneAs = async (options: Record<string, unknown>) => {
          const engine = new PostgresEngine('tz-pg', {
            ...TEST_CONFIG,
            username: role,
            password: 'tz-probe',
            ...options,
          });
          try {
            await engine.connect();
            const r = await engine.execute<{ z: string }>({
              sql: `SELECT current_setting('TimeZone') AS z`,
            });
            return r.data[0]!.z;
          } finally {
            await engine.disconnect();
          }
        };
        try {
          asserts.assertEquals(await zoneAs({}), 'UTC');
          asserts.assertEquals(
            await zoneAs({ allowNonUtcTimeZone: true }),
            'Asia/Kolkata',
          );
        } finally {
          await admin.execute({ sql: `DROP ROLE ${role}` });
          await admin.disconnect();
        }
      });
    });

    describe('Postgres-specific type decoding', () => {
      it('decodes int8 (BIGINT), float8, jsonb, timestamp, bool, null', async () => {
        const engine = new PostgresEngine('types-pg', TEST_CONFIG);
        await engine.connect();
        const r = await engine.execute<Record<string, unknown>>({
          sql: `
            SELECT
              42::int AS i,
              42::bigint AS bi,
              3.14::float8 AS f,
              true AS b,
              'hello'::text AS t,
              NULL::int AS n,
              '2026-04-28 00:00:00'::timestamp AS ts,
              '{"a":1}'::jsonb AS j
          `,
        });
        const row = r.data[0]!;
        asserts.assertEquals(row.i, 42);
        asserts.assertEquals(row.bi, 42n);
        asserts.assert(typeof row.f === 'number');
        asserts.assertEquals(row.b, true);
        asserts.assertEquals(row.t, 'hello');
        asserts.assertEquals(row.n, null);
        asserts.assertInstanceOf(row.ts, Date);
        asserts.assertEquals(row.j, { a: 1 });
        await engine.disconnect();
      });
    });

    describe('fractional numbers', () => {
      const VALUES = [
        1234567890.123456,
        0.1,
        0.30000000000000004,
        -99999999999999.98,
      ];

      it('stores every digit in a numeric column and the same double or real elsewhere', async () => {
        const engine = new PostgresEngine('pg-fractions', TEST_CONFIG);
        const t = tableName('fractions');
        try {
          await engine.execute({
            sql:
              `CREATE TABLE ${t} (id INT, d NUMERIC(20,6), n NUMERIC, f FLOAT8, r REAL)`,
          });
          for (const [id, v] of VALUES.entries()) {
            await engine.execute({
              sql:
                `INSERT INTO ${t} (id, d, n, f, r) VALUES (:id:, :d:, :n:, :f:, :r:)`,
              params: { id, d: v, n: v, f: v, r: v },
            });
          }
          const r = await engine.execute<Record<string, unknown>>({
            sql:
              `SELECT d::text AS d, n::text AS n, f, r::float8 AS r FROM ${t} ORDER BY id`,
          });
          asserts.assertEquals(r.data, [
            {
              d: '1234567890.123456',
              n: '1234567890.123456',
              f: VALUES[0],
              r: Math.fround(VALUES[0]!),
            },
            { d: '0.100000', n: '0.1', f: 0.1, r: Math.fround(0.1) },
            {
              d: '0.300000',
              n: '0.30000000000000004',
              f: VALUES[2],
              r: Math.fround(VALUES[2]!),
            },
            {
              d: '-99999999999999.980000',
              n: '-99999999999999.98',
              f: VALUES[3],
              r: Math.fround(VALUES[3]!),
            },
          ]);

          const ids = async (where: string, params: Record<string, unknown>) =>
            (await engine.execute<{ id: number }>({
              sql: `SELECT id FROM ${t} WHERE ${where} ORDER BY id`,
              params,
            })).data.map((row) => row.id);
          for (const [id, v] of VALUES.entries()) {
            asserts.assertEquals(await ids('n = :v:', { v }), [id], `n ${v}`);
            asserts.assertEquals(await ids('f = :v:', { v }), [id], `f ${v}`);
          }
          asserts.assertEquals(await ids('d = :v:', { v: VALUES[0] }), [0]);
          asserts.assertEquals(
            await ids('n IN (:a:, :b:)', { a: VALUES[0], b: VALUES[2] }),
            [0, 2],
          );
          asserts.assertEquals(
            await ids('n >= :v:', { v: VALUES[0] }),
            [0],
          );
          const updated = await engine.execute({
            sql: `UPDATE ${t} SET f = 0 WHERE d = :v:`,
            params: { v: VALUES[3] },
          });
          asserts.assertEquals(updated.count, 1);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      // 1 + 2^-24 lies halfway between two reals; a real column rounds it
      // to even.
      it('stores a number halfway between two reals as the even real', async () => {
        const engine = new PostgresEngine('pg-real-tie', TEST_CONFIG);
        const r = await engine.execute<{ r: number }>({
          sql: 'SELECT CAST(:v: AS REAL)::float8 AS r',
          params: { v: 1 + 2 ** -24 },
        });
        asserts.assertEquals(r.data, [{ r: 1 }]);
        await engine.disconnect();
      });
    });

    describe('Postgres-specific events', () => {
      it('should emit notice for server NOTICE', async () => {
        const notices: string[] = [];
        const engine = new PostgresEngine('evt-notice', {
          ...TEST_CONFIG,
          _onnotice: (_id: string, msg: string) => notices.push(msg),
        });
        await engine.execute({
          sql: `DO $$ BEGIN RAISE NOTICE 'tundra-test-notice'; END $$`,
        });
        await new Promise((r) => setTimeout(r, 50));
        asserts.assert(
          notices.some((n) => n.includes('tundra-test-notice')),
          `notices: ${JSON.stringify(notices)}`,
        );
        await engine.disconnect();
      });
    });

    describe('repeated placeholders', () => {
      it('same name maps to same $N index', async () => {
        const engine = new PostgresEngine('placeholders', TEST_CONFIG);
        const r = await engine.execute<{ a: string; a2: string }>({
          sql: 'SELECT :a: AS a, :a: AS a2',
          params: { a: 'hello' },
        });
        asserts.assertEquals(r.data, [{ a: 'hello', a2: 'hello' }]);
        await engine.disconnect();
      });

      it('runs a cast chain and binds a parameter that is cast twice', async () => {
        const engine = new PostgresEngine('casts', TEST_CONFIG);
        const r = await engine.execute<{ d: string; n: string }>({
          sql:
            `SELECT '2026-01-15 20:00:00+00'::timestamptz::date::text AS d, :n:::int::text AS n`,
          params: { n: '7' },
        });
        asserts.assertEquals(r.data, [{ d: '2026-01-15', n: '7' }]);
        await engine.disconnect();
      });

      it('leaves a placeholder inside a string, dollar quote or comment as text', async () => {
        const engine = new PostgresEngine('quoted', TEST_CONFIG);
        const r = await engine.execute({
          sql: `SELECT ':a:' AS t, :a:::int AS v, $$:zz:$$ AS d, ` +
            `to_char(:ts:::timestamptz AT TIME ZONE 'UTC', 'HH24:MI:SS') AS c -- :zz:`,
          params: { a: 1, ts: new Date('2026-01-15T20:04:05Z') },
        });
        asserts.assertEquals(r.data, [
          { t: ':a:', v: 1, d: ':zz:', c: '20:04:05' },
        ]);
        await engine.disconnect();
      });

      it('ends a nested block comment where Postgres does', async () => {
        const engine = new PostgresEngine('nested', TEST_CONFIG);
        const r = await engine.execute({
          sql: `SELECT /* a /* b */ :zz: ' */ :a:::int AS v`,
          params: { a: 1 },
        });
        asserts.assertEquals(r.data, [{ v: 1 }]);
        await engine.disconnect();
      });
    });
  },
});

// ---------------------------------------------------------------------------
// SQL scenarios (inlined — the same script runs against every SQL engine).
// ---------------------------------------------------------------------------
describe({
  name: 'drivers.PostgresEngine.sql',
  ignore: !pgAvailable,
  fn: () => {
    describe('lifecycle', () => {
      it('should connect, ping, and disconnect', async () => {
        const engine = new PostgresEngine('pg-life-1', TEST_CONFIG);
        await engine.connect();
        asserts.assertEquals(engine.status, 'READY');
        asserts.assertEquals(await engine.ping(), true);
        await engine.disconnect();
        asserts.assertEquals(engine.status, 'CLOSED');
      });

      it('should be idempotent on repeated connect/disconnect', async () => {
        const engine = new PostgresEngine('pg-life-2', TEST_CONFIG);
        await engine.connect();
        await engine.connect();
        await engine.disconnect();
        await engine.disconnect();
        asserts.assertEquals(engine.status, 'CLOSED');
      });

      it('should auto-connect on first execute', async () => {
        const engine = new PostgresEngine('pg-life-3', TEST_CONFIG);
        asserts.assertEquals(engine.status, 'CLOSED');
        const r = await engine.execute({ sql: 'SELECT 1 AS v' });
        asserts.assertEquals(engine.status, 'READY');
        asserts.assertEquals(r.data.length, 1);
        await engine.disconnect();
      });
    });

    describe('DDL', () => {
      it('should CREATE and DROP a table', async () => {
        const engine = new PostgresEngine('pg-ddl-1', TEST_CONFIG);
        await engine.connect();
        const t = tableName('ddl_basic');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100))`,
          });
          await engine.execute({
            sql: `INSERT INTO ${t} (id, name) VALUES (:id:, :n:)`,
            params: { id: 1, n: 'Alice' },
          });
          const r = await engine.execute({ sql: `SELECT * FROM ${t}` });
          asserts.assertEquals(r.data.length, 1);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('DROP TABLE IF EXISTS should not error on missing table', async () => {
        const engine = new PostgresEngine('pg-ddl-2', TEST_CONFIG);
        await engine.connect();
        await engine.execute({
          sql: `DROP TABLE IF EXISTS ${tableName('ddl_missing')}`,
        });
        await engine.disconnect();
      });
    });

    describe('CRUD on users table', () => {
      const seed = async (
        engine: PostgresEngine,
        t: string,
      ): Promise<void> => {
        await engine.execute({
          sql: `CREATE TABLE ${t} (
            id INT PRIMARY KEY,
            name VARCHAR(100) NOT NULL,
            email VARCHAR(255),
            age INT,
            active INT
          )`,
        });
        for (
          const row of [
            { id: 1, n: 'Alice', e: 'alice@example.com', a: 30, ac: 1 },
            { id: 2, n: 'Bob', e: 'bob@example.com', a: 25, ac: 1 },
            { id: 3, n: 'Charlie', e: 'charlie@example.com', a: 35, ac: 0 },
          ]
        ) {
          await engine.execute({
            sql:
              `INSERT INTO ${t} (id, name, email, age, active) VALUES (:id:, :n:, :e:, :a:, :ac:)`,
            params: row,
          });
        }
      };

      it('INSERT should report affected row count', async () => {
        const engine = new PostgresEngine('pg-crud-insert', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_insert');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100))`,
          });
          const r = await engine.execute({
            sql: `INSERT INTO ${t} (id, name) VALUES (:id:, :n:)`,
            params: { id: 1, n: 'Alice' },
          });
          asserts.assertEquals(r.count, 1);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('SELECT * should return all rows', async () => {
        const engine = new PostgresEngine('pg-crud-select-all', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_select');
        try {
          await seed(engine, t);
          const r = await engine.execute({
            sql: `SELECT * FROM ${t} ORDER BY id`,
          });
          asserts.assertEquals(r.data.length, 3);
          asserts.assertEquals(
            r.data.map((row) => row.name as string),
            ['Alice', 'Bob', 'Charlie'],
          );
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('SELECT with WHERE filters by named param', async () => {
        const engine = new PostgresEngine('pg-crud-where', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_where');
        try {
          await seed(engine, t);
          const r = await engine.execute({
            sql: `SELECT name FROM ${t} WHERE active = :ac:`,
            params: { ac: 1 },
          });
          asserts.assertEquals(r.data.length, 2);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('SELECT with ORDER BY DESC', async () => {
        const engine = new PostgresEngine('pg-crud-orderby', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_order');
        try {
          await seed(engine, t);
          const r = await engine.execute({
            sql: `SELECT name FROM ${t} ORDER BY age DESC`,
          });
          asserts.assertEquals(
            r.data.map((row) => row.name as string),
            ['Charlie', 'Alice', 'Bob'],
          );
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('SELECT with LIMIT', async () => {
        const engine = new PostgresEngine('pg-crud-limit', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_limit');
        try {
          await seed(engine, t);
          const r = await engine.execute({
            sql: `SELECT * FROM ${t} ORDER BY id LIMIT 2`,
          });
          asserts.assertEquals(r.data.length, 2);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('UPDATE should report rows affected', async () => {
        const engine = new PostgresEngine('pg-crud-update', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_update');
        try {
          await seed(engine, t);
          const r = await engine.execute({
            sql: `UPDATE ${t} SET email = :e: WHERE active = :ac:`,
            params: { e: 'updated@example.com', ac: 1 },
          });
          asserts.assertEquals(r.count, 2);
          const verify = await engine.execute<{ email: string }>({
            sql: `SELECT email FROM ${t} WHERE id = :id:`,
            params: { id: 1 },
          });
          asserts.assertEquals(verify.data[0]?.email, 'updated@example.com');
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('DELETE should remove matching rows', async () => {
        const engine = new PostgresEngine('pg-crud-delete', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_delete');
        try {
          await seed(engine, t);
          const r = await engine.execute({
            sql: `DELETE FROM ${t} WHERE active = :ac:`,
            params: { ac: 0 },
          });
          asserts.assertEquals(r.count, 1);
          const remaining = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(
            Number((remaining.data[0] as { n: unknown }).n),
            2,
          );
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('TRUNCATE should empty the table', async () => {
        const engine = new PostgresEngine('pg-crud-truncate', TEST_CONFIG);
        await engine.connect();
        const t = tableName('users_truncate');
        try {
          await seed(engine, t);
          await engine.execute({ sql: `TRUNCATE TABLE ${t}` });
          const remaining = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(
            Number((remaining.data[0] as { n: unknown }).n),
            0,
          );
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });
    });

    describe('type round-trips', () => {
      it('string / integer / null', async () => {
        const engine = new PostgresEngine('pg-types-1', TEST_CONFIG);
        await engine.connect();
        const t = tableName('types_basic');
        try {
          await engine.execute({
            sql:
              `CREATE TABLE ${t} (id INT PRIMARY KEY, txt VARCHAR(100), num INT, nullable_txt VARCHAR(50))`,
          });
          await engine.execute({
            sql:
              `INSERT INTO ${t} (id, txt, num, nullable_txt) VALUES (:id:, :t:, :n:, :nt:)`,
            params: { id: 1, t: 'hello world', n: 42, nt: null },
          });
          const r = await engine.execute<
            { txt: string; num: number; nullable_txt: string | null }
          >({
            sql: `SELECT txt, num, nullable_txt FROM ${t} WHERE id = 1`,
          });
          const row = r.data[0]!;
          asserts.assertEquals(row.txt, 'hello world');
          asserts.assertEquals(row.num, 42);
          asserts.assertEquals(row.nullable_txt, null);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('utf-8 / multi-byte values round-trip', async () => {
        const engine = new PostgresEngine('pg-types-utf8', TEST_CONFIG);
        await engine.connect();
        const t = tableName('types_utf8');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY, val VARCHAR(255))`,
          });
          const value = '日本語 🚀 émoji éàü ñ';
          await engine.execute({
            sql: `INSERT INTO ${t} (id, val) VALUES (:id:, :v:)`,
            params: { id: 1, v: value },
          });
          const r = await engine.execute<{ val: string }>({
            sql: `SELECT val FROM ${t} WHERE id = 1`,
          });
          asserts.assertEquals(r.data[0]?.val, value);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });
    });

    describe('error mapping', () => {
      it('TABLE_NOT_FOUND on undefined table', async () => {
        const engine = new PostgresEngine('pg-err-table', TEST_CONFIG);
        await engine.connect();
        try {
          await engine.execute({
            sql: `SELECT * FROM tundra_does_not_exist_${Date.now()}`,
          });
          asserts.fail('expected TABLE_NOT_FOUND');
        } catch (e) {
          asserts.assertInstanceOf(e, EngineError);
          asserts.assertEquals((e as EngineError).code, 'TABLE_NOT_FOUND');
        }
        await engine.disconnect();
      });

      it('names the missing table in the message', async () => {
        const engine = new PostgresEngine('pg-err-table-name', TEST_CONFIG);
        for (
          const sql of [
            'SELECT * FROM public.tundra_none',
            'DROP TABLE tundra_none',
          ]
        ) {
          const e = await asserts.assertRejects(
            () => engine.execute({ sql }),
            EngineError,
          );
          asserts.assertEquals(
            [e.code, e.context.table],
            [
              'TABLE_NOT_FOUND',
              sql.startsWith('SELECT') ? 'public.tundra_none' : 'tundra_none',
            ],
          );
        }
        await engine.disconnect();
      });

      it('COLUMN_NOT_FOUND on undefined column', async () => {
        const engine = new PostgresEngine('pg-err-column', TEST_CONFIG);
        await engine.connect();
        const t = tableName('err_column');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          try {
            await engine.execute({
              sql: `SELECT no_such_column FROM ${t}`,
            });
            asserts.fail('expected COLUMN_NOT_FOUND');
          } catch (e) {
            asserts.assertInstanceOf(e, EngineError);
            asserts.assertEquals((e as EngineError).code, 'COLUMN_NOT_FOUND');
          }
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('SYNTAX_ERROR on bad SQL', async () => {
        const engine = new PostgresEngine('pg-err-syntax', TEST_CONFIG);
        await engine.connect();
        try {
          await engine.execute({ sql: 'SELEKT 1' });
          asserts.fail('expected SYNTAX_ERROR');
        } catch (e) {
          asserts.assertInstanceOf(e, EngineError);
          asserts.assertEquals((e as EngineError).code, 'SYNTAX_ERROR');
        }
        await engine.disconnect();
      });

      it('DUPLICATE_KEY on PK violation', async () => {
        const engine = new PostgresEngine('pg-err-dup', TEST_CONFIG);
        await engine.connect();
        const t = tableName('err_dup');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100))`,
          });
          await engine.execute({ sql: `INSERT INTO ${t} VALUES (1, 'A')` });
          try {
            await engine.execute({ sql: `INSERT INTO ${t} VALUES (1, 'B')` });
            asserts.fail('expected DUPLICATE_KEY');
          } catch (e) {
            asserts.assertInstanceOf(e, EngineError);
            asserts.assertEquals((e as EngineError).code, 'DUPLICATE_KEY');
          }
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('NOT_NULL_VIOLATION on missing required column', async () => {
        const engine = new PostgresEngine('pg-err-nn', TEST_CONFIG);
        await engine.connect();
        const t = tableName('err_nn');
        try {
          await engine.execute({
            sql:
              `CREATE TABLE ${t} (id INT NOT NULL PRIMARY KEY, name VARCHAR(100) NOT NULL)`,
          });
          try {
            await engine.execute({ sql: `INSERT INTO ${t} (id) VALUES (1)` });
            asserts.fail('expected NOT_NULL_VIOLATION');
          } catch (e) {
            asserts.assertInstanceOf(e, EngineError);
            asserts.assertEquals(
              (e as EngineError).code,
              'NOT_NULL_VIOLATION',
            );
          }
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('MISSING_PARAMETERS when a placeholder lacks a param', async () => {
        const engine = new PostgresEngine('pg-err-params', TEST_CONFIG);
        await engine.connect();
        try {
          await engine.execute({ sql: 'SELECT :foo: AS v', params: {} });
          asserts.fail('expected MISSING_PARAMETERS');
        } catch (e) {
          asserts.assertInstanceOf(e, EngineError);
          asserts.assertEquals((e as EngineError).code, 'MISSING_PARAMETERS');
        }
        await engine.disconnect();
      });
    });

    describe('transactions', () => {
      it('commit persists changes', async () => {
        const engine = new PostgresEngine('pg-tx-commit', TEST_CONFIG);
        await engine.connect();
        const t = tableName('tx_commit');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          const tx = await engine.transaction();
          await tx.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 1 },
          });
          await tx.commit();
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 1);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('rollback discards changes', async () => {
        const engine = new PostgresEngine('pg-tx-rollback', TEST_CONFIG);
        await engine.connect();
        const t = tableName('tx_rollback');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          const tx = await engine.transaction();
          await tx.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 1 },
          });
          await tx.rollback();
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 0);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('auto-rollback on query failure inside transaction', async () => {
        const engine = new PostgresEngine('pg-tx-auto', TEST_CONFIG);
        await engine.connect();
        const t = tableName('tx_auto');
        try {
          await engine.execute({
            sql:
              `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL)`,
          });
          const tx = await engine.transaction();
          await tx.execute({ sql: `INSERT INTO ${t} VALUES (1, 'A')` });
          await asserts.assertRejects(
            () => tx.execute({ sql: `INSERT INTO ${t} VALUES (1, 'B')` }),
            EngineError,
          );
          await tx.rollback();
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 0);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('idempotent commit/rollback after end', async () => {
        const engine = new PostgresEngine('pg-tx-idem', TEST_CONFIG);
        await engine.connect();
        const tx = await engine.transaction();
        await tx.commit();
        await tx.commit();
        await tx.rollback();
        await engine.disconnect();
      });
    });

    describe('transaction API forms', () => {
      it('beginTransaction + execute(transactionId) + commitTransaction', async () => {
        const engine = new PostgresEngine('pg-txform-1', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_commit');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          const id = await engine.beginTransaction();
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 1 },
            transactionId: id,
          });
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 2 },
            transactionId: id,
          });
          await engine.commitTransaction(id);
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 2);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('beginTransaction + execute(transactionId) + rollbackTransaction', async () => {
        const engine = new PostgresEngine('pg-txform-2', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_rollback');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          const id = await engine.beginTransaction();
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 1 },
            transactionId: id,
          });
          await engine.rollbackTransaction(id);
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 0);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('named transactions: beginTransaction({name}) reuses the supplied id', async () => {
        const engine = new PostgresEngine('pg-txform-3', TEST_CONFIG);
        await engine.connect();
        try {
          const id = await engine.beginTransaction({ name: 'my-named-tx' });
          asserts.assertEquals(id, 'my-named-tx');
          await engine.execute({ sql: 'SELECT 1', transactionId: id });
          await engine.commitTransaction(id);
        } finally {
          await engine.disconnect();
        }
      });

      it('TRANSACTION_NOT_FOUND when execute references an unknown transactionId', async () => {
        const engine = new PostgresEngine('pg-txform-4', TEST_CONFIG);
        await engine.connect();
        try {
          await engine.execute({
            sql: 'SELECT 1',
            transactionId: 'nonexistent-tx-id',
          });
          asserts.fail('expected TRANSACTION_NOT_FOUND');
        } catch (e) {
          asserts.assertInstanceOf(e, EngineError);
          asserts.assertEquals(
            (e as EngineError).code,
            'TRANSACTION_NOT_FOUND',
          );
        }
        await engine.disconnect();
      });

      it('autoRollbackOnFailure rolls back the txn when a query fails inside it', async () => {
        const engine = new PostgresEngine('pg-txform-5', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_autoroll');
        try {
          await engine.execute({
            sql:
              `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL)`,
          });
          const id = await engine.beginTransaction();
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (:id:, :n:)`,
            params: { id: 1, n: 'A' },
            transactionId: id,
          });
          // NOT NULL violation — should auto-rollback the transaction.
          await asserts.assertRejects(
            () =>
              engine.execute({
                sql: `INSERT INTO ${t} (id) VALUES (:id:)`,
                params: { id: 2 },
                transactionId: id,
              }),
            EngineError,
          );
          // Subsequent execute on the same id must error — txn is gone.
          await asserts.assertRejects(
            () =>
              engine.execute({
                sql: 'SELECT 1',
                transactionId: id,
              }),
            EngineError,
          );
          // Original row should not have persisted.
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 0);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('rollbackAllTransactions clears every active transaction', async () => {
        // Two simultaneous transactions need at least two pool connections.
        const engine = new PostgresEngine('pg-txform-6', {
          ...TEST_CONFIG,
          pool: { min: 2, max: 4 },
        });
        await engine.connect();
        try {
          const a = await engine.beginTransaction();
          const b = await engine.beginTransaction();
          await engine.execute({ sql: 'SELECT 1', transactionId: a });
          await engine.execute({ sql: 'SELECT 1', transactionId: b });
          await engine.rollbackAllTransactions();
          // Both ids must now be unknown.
          await asserts.assertRejects(
            () => engine.execute({ sql: 'SELECT 1', transactionId: a }),
            EngineError,
          );
          await asserts.assertRejects(
            () => engine.execute({ sql: 'SELECT 1', transactionId: b }),
            EngineError,
          );
        } finally {
          await engine.disconnect();
        }
      });

      it('transactionTimeout auto-rolls back a stale transaction', async () => {
        const engine = new PostgresEngine('pg-txform-7', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_timeout');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          // Override the default 120s timeout for this txn — 1 second is
          // long enough to BEGIN + INSERT, short enough to expire before
          // we attempt to commit.
          const id = await engine.beginTransaction({ timeout: 1 });
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 1 },
            transactionId: id,
          });
          // Wait past the timeout.
          await new Promise((r) => setTimeout(r, 1500));
          // Commit must error — transaction was timed-out and rolled back.
          await engine.commitTransaction(id);
          // Insert must not have persisted.
          const r = await engine.execute({
            sql: `SELECT COUNT(*) AS n FROM ${t}`,
          });
          asserts.assertEquals(Number((r.data[0] as { n: unknown }).n), 0);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('a nested block that swallows a statement failure cannot lose its earlier writes silently', async () => {
        const engine = new PostgresEngine('pg-txform-sp', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_sp_undone');
        const insert = (tx: TransactionScope, id: number) =>
          tx.execute({ sql: `INSERT INTO ${t} VALUES (:id:)`, params: { id } });
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          await engine.execute({ sql: `INSERT INTO ${t} VALUES (1)` });
          await engine.transaction(async (tx) => {
            await insert(tx, 3);
            const err = await asserts.assertRejects(
              () =>
                tx.transaction(async (sp) => {
                  await insert(sp, 5);
                  // Fails, and the engine rolls row 5 back with it.
                  await asserts.assertRejects(() => insert(sp, 1));
                  await insert(sp, 7);
                }),
              EngineError,
            );
            asserts.assertEquals(err.code, 'SAVEPOINT_ROLLED_BACK');
            asserts.assertEquals(
              (err.cause as EngineError).code,
              'DUPLICATE_KEY',
            );
            // The outer transaction is still usable.
            await insert(tx, 9);
            // Nothing ran before this failure, so nothing is lost.
            await tx.transaction(async (sp) => {
              await asserts.assertRejects(() => insert(sp, 1));
              await insert(sp, 11);
            });
          });
          const r = await engine.execute<{ id: number }>({
            sql: `SELECT id FROM ${t} ORDER BY id`,
          });
          asserts.assertEquals(r.data.map((row) => Number(row.id)), [
            1,
            3,
            9,
            11,
          ]);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('a SELECT … INTO creates a table, so a swallowed failure cannot lose it silently', async () => {
        const engine = new PostgresEngine('pg-txform-sp-into', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_sp_into');
        const copy = `${t}_copy`;
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          await engine.execute({ sql: `INSERT INTO ${t} VALUES (1)` });
          await engine.transaction(async (tx) => {
            const err = await asserts.assertRejects(
              () =>
                tx.transaction(async (sp) => {
                  await sp.execute({ sql: `SELECT id INTO ${copy} FROM ${t}` });
                  // Fails, and the engine rolls the new table back with it.
                  await asserts.assertRejects(() =>
                    sp.execute({ sql: `INSERT INTO ${t} VALUES (1)` })
                  );
                }),
              EngineError,
            );
            asserts.assertEquals(err.code, 'SAVEPOINT_ROLLED_BACK');
          });
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${copy}` });
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });
    });

    describe('stats and events', () => {
      it('query stats accumulate', async () => {
        const engine = new PostgresEngine('pg-stat-1', TEST_CONFIG);
        await engine.execute({ sql: 'SELECT 1 AS v' });
        await engine.execute({ sql: 'SELECT 2 AS v' });
        await engine.execute({ sql: 'SELECT 3 AS v' });
        const s = engine.stats;
        asserts.assert(s.query.totalQueries >= 3);
        asserts.assert(s.query.successfulQueries >= 3);
        asserts.assertEquals(s.query.failedQueries, 0);
        await engine.disconnect();
      });

      it('failed queries are counted', async () => {
        const engine = new PostgresEngine('pg-stat-2', TEST_CONFIG);
        try {
          await engine.execute({ sql: 'SELEKT 1' });
        } catch {
          /* expected */
        }
        asserts.assert(engine.stats.query.failedQueries >= 1);
        await engine.disconnect();
      });

      it('query event fires for every execute', async () => {
        const events: number[] = [];
        const engine = new PostgresEngine('pg-evt-1', TEST_CONFIG);
        // deno-lint-ignore no-explicit-any
        (engine as any).on('query', () => events.push(1));
        await engine.execute({ sql: 'SELECT 1' });
        await engine.execute({ sql: 'SELECT 2' });
        await engine.disconnect();
        asserts.assertEquals(events.length, 2);
      });
    });
  },
});

describe({
  name: 'drivers.PostgresEngine pool.maxIdle',
  ignore: !pgAvailable,
  fn: () => {
    it('maxIdle 0 closes each connection on release and still serves the next query', async () => {
      const engine = new PostgresEngine('pg-max-idle', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 2, maxIdle: 0 },
      });
      await engine.connect();
      try {
        for (let i = 0; i < 2; i++) {
          const r = await engine.execute({ sql: 'SELECT 1 AS v' });
          asserts.assertEquals(r.data.length, 1);
          asserts.assertEquals(engine.poolStats.total, 0);
        }
      } finally {
        await engine.disconnect();
      }
    });
  },
});

describe({
  name: 'drivers.PostgresEngine session ended by a server timeout',
  ignore: !pgAvailable,
  fn: () => {
    it('idle_session_timeout closes an idle connection and the next statement runs on a new one', async () => {
      const engine = new PostgresEngine('pg-idle-session', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 1 },
      });
      const backend = async () => {
        const r = await engine.execute<{ pid: number }>({
          sql: 'SELECT pg_backend_pid() AS pid',
        });
        return r.data[0]!.pid;
      };
      try {
        await engine.execute({ sql: `SET idle_session_timeout = '1s'` });
        const first = await backend();
        await new Promise((r) => setTimeout(r, 2000));
        asserts.assertNotEquals(await backend(), first);
      } finally {
        await engine.disconnect();
      }
    });

    it('idle_in_transaction_session_timeout fails the transaction with CONNECTION_LOST and the next statement runs', async () => {
      const engine = new PostgresEngine('pg-idle-in-tx', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 1 },
      });
      try {
        const tx = await engine.transaction();
        await tx.execute({
          sql: `SET LOCAL idle_in_transaction_session_timeout = '1s'`,
        });
        await new Promise((r) => setTimeout(r, 2000));
        const e = await asserts.assertRejects(
          () => tx.execute({ sql: 'SELECT 1 AS v' }),
          EngineError,
        );
        asserts.assertEquals(
          [e.code, e.context.sqlState],
          ['CONNECTION_LOST', '25P03'],
        );
        const r = await engine.execute({ sql: 'SELECT 1 AS v' });
        asserts.assertEquals(r.data.length, 1);
      } finally {
        await engine.disconnect();
      }
    });
  },
});

describe('drivers.PostgresEngine connectTimeoutMs (no DB)', () => {
  it('fails CONNECTION_FAILED when the server never answers the startup, closes the socket, and frees the pool slot', async () => {
    const server = await fakeServer();
    const engine = new PostgresEngine('pg-silent', {
      host: '127.0.0.1',
      port: server.port,
      database: 'app',
      username: 'app',
      connectTimeoutMs: 100,
      pool: { min: 0, max: 1 },
    });
    const acquire = () =>
      (engine as unknown as { _acquire(): Promise<unknown> })._acquire();
    try {
      await engine.connect();
      // A second attempt reaching the server proves the first freed its slot
      // in a pool of one.
      for (const attempt of [1, 2]) {
        const error = await asserts.assertRejects(
          () => within(2000, acquire()),
          EngineError,
        );
        asserts.assertEquals(error.code, 'CONNECTION_FAILED');
        asserts.assertEquals(error.context.timeoutMs, 100);
        asserts.assertEquals(server.accepted(), attempt);
      }
      await until(() => server.hungUp() === 2);
      asserts.assertEquals(engine.poolStats.total, 0);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });

  it('rejects a negative connectTimeoutMs', () => {
    const error = asserts.assertThrows(
      () =>
        new PostgresEngine('pg-bad-timeout', {
          host: '127.0.0.1',
          database: 'app',
          username: 'app',
          connectTimeoutMs: -1,
        }),
      EngineError,
    );
    asserts.assertEquals(error.code, 'INVALID_CONFIG_VALUE');
  });
});

describe('drivers.PostgresEngine releases a socket the server closed (no DB)', () => {
  /** AuthenticationOk, then ReadyForQuery. */
  const loggedIn = new Uint8Array([
    ...[0x52, 0, 0, 0, 8, 0, 0, 0, 0],
    ...[0x5a, 0, 0, 0, 5, 0x49],
  ]);
  const connectTo = (port: number) =>
    new PostgresEngine('pg-eof', {
      host: '127.0.0.1',
      port,
      database: 'app',
      username: 'app',
      pool: { min: 0, max: 1 },
    });
  /** Accepts a login, then ends its side on the first query. */
  const serverThatCloses = () => {
    let first = true;
    return halfClosingServer(() => {
      if (!first) return null;
      first = false;
      return loggedIn;
    });
  };

  it('when the pool discards the connection', async () => {
    const server = await serverThatCloses();
    const engine = connectTo(server.port);
    try {
      const error = await asserts.assertRejects(
        () => within(2000, engine.execute({ sql: 'SELECT 1' })),
        EngineError,
      );
      asserts.assertEquals(error.code, 'CONNECTION_LOST');
      asserts.assertEquals(engine.poolStats.total, 0);
      asserts.assertEquals(server.ended(), 1);
      await until(() => server.released() === 1);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });

  it('when a failed ping returned it to the pool and the engine disconnects', async () => {
    const server = await serverThatCloses();
    const engine = connectTo(server.port);
    try {
      await engine.connect();
      asserts.assertEquals(await within(2000, engine.ping()), false);
      asserts.assertEquals(engine.poolStats.idle, 1);
      await engine.disconnect();
      asserts.assertEquals(server.ended(), 1);
      await until(() => server.released() === 1);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });

  it('when the server closes during the login', async () => {
    const server = await halfClosingServer(() => null);
    const engine = connectTo(server.port);
    try {
      await asserts.assertRejects(
        () => within(2000, engine.execute({ sql: 'SELECT 1' })),
        EngineError,
      );
      await until(() => server.released() === 1);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });
});

describe('drivers.PostgresEngine on a connection the server closed (no DB)', () => {
  const killed = frame(
    'E',
    'SFATAL\0VFATAL\0C57P01\0Mterminating connection due to administrator ' +
      'command\0\0',
  );

  /** Keeps every connection it opens, so a test can wait for one to end. */
  class WatchedPgEngine extends PostgresEngine {
    public readonly opened: PgConnection[] = [];
    protected override async _createResource(): Promise<PgConnection> {
      const conn = await super._createResource();
      this.opened.push(conn);
      return conn;
    }
  }

  /**
   * Accepts every login, answers every statement but `DIE`, on which it
   * closes, and lists the statements it received.
   */
  const withServer = async (
    test: (
      engine: WatchedPgEngine,
      statements: string[],
      kill: () => Promise<void>,
    ) => Promise<void>,
  ) => {
    const statements: string[] = [];
    const server = await fakeServer(async (conn) => {
      await conn.read(); // the startup message
      // AuthenticationOk, ReadyForQuery.
      await conn.write(frame('R', '\0\0\0\0'));
      await conn.write(frame('Z', 'I'));
      for (let chunk; (chunk = await conn.read()) !== null;) {
        // The SQL is the first text of a Query or, after its empty
        // statement name, of a Parse. A Terminate has none.
        const sql = new TextDecoder().decode(chunk).slice(5).split('\0')
          .find((part) => part !== '');
        if (sql === undefined) continue;
        statements.push(sql);
        if (sql.includes('DIE')) return conn.close();
        await conn.write(frame('C', 'SELECT 0\0'));
        await conn.write(frame('Z', 'I'));
      }
    });
    const engine = new WatchedPgEngine('pg-closed', {
      host: '127.0.0.1',
      port: server.port,
      database: 'app',
      username: 'app',
      pool: { min: 0, max: 3 },
    });
    try {
      await within(
        5000,
        test(engine, statements, async () => {
          await server.hangUp(killed);
          await until(() => engine.opened.every((conn) => conn.ended));
        }),
      );
    } finally {
      await engine.disconnect();
      server.close();
    }
  };

  it('closed while idle, it is replaced and no statement fails', async () => {
    await withServer(async (engine, statements, kill) => {
      const run = () => engine.execute({ sql: 'SELECT 1' });
      await Promise.all([run(), run(), run()]);
      asserts.assertEquals(engine.poolStats.idle, 3);
      await kill();
      for (let i = 0; i < 4; i++) await run();
      asserts.assertEquals(statements.length, 7);
      asserts.assertEquals(engine.poolStats.total, 1);
    });
  });

  it('closed after a statement was sent, the statement fails with CONNECTION_LOST and is not sent again', async () => {
    await withServer(async (engine, statements) => {
      const error = await asserts.assertRejects(
        () => engine.execute({ sql: 'DIE' }),
        EngineError,
      );
      asserts.assertEquals(error.code, 'CONNECTION_LOST');
      await engine.execute({ sql: 'SELECT 1' });
      asserts.assertEquals(statements, ['DIE;', 'SELECT 1;']);
    });
  });

  it('closed between two statements of a transaction, the transaction fails with the reason the server gave', async () => {
    await withServer(async (engine, statements, kill) => {
      const error = await asserts.assertRejects(
        () =>
          engine.transaction(async (tx) => {
            await tx.execute({ sql: 'SELECT 1' });
            await kill();
            await tx.execute({ sql: 'SELECT 2' });
          }),
        EngineError,
      );
      asserts.assertEquals(
        [error.code, error.context.sqlState],
        ['CONNECTION_LOST', '57P01'],
      );
      asserts.assertEquals(statements, ['BEGIN', 'SELECT 1;']);
      asserts.assertEquals(engine.poolStats.total, 0);
    });
  });
});
