import { Buffer } from 'node:buffer';
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { envArgs } from '@tundralibs/utils';
import { MariaEngine } from './Engine.ts';
import { liveAvailable } from '../../tests/liveAvailable.ts';
import { fakeServer, until, within } from '../../tests/fakeServer.ts';
import { fakeMariaServer } from '../../tests/fakeMariaServer.ts';
import { EngineError } from '../../errors/mod.ts';
import type { EngineQuery, TransactionScope } from '../../types/mod.ts';
import type { Query } from '@tundralibs/oql/types';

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
  host: env.get('MARIA_HOST') || 'localhost',
  port: Number.parseInt(env.get('MARIA_PORT') || '3306', 10),
  // CI sets DB_SCHEMA to isolate this suite from NORM's, which runs in
  // parallel against the same container (Option A); local keeps MARIA_DB.
  database: env.get('DB_SCHEMA')
    ? `${env.get('DB_SCHEMA')}_drivers`
    : env.get('MARIA_DB') || 'mysql',
  username: env.get('MARIA_USER') || 'root',
  password: env.get('MARIA_PASSWORD') || undefined,
  // A MySQL 8 account logs in over plain TCP only with the server's RSA key.
  allowPublicKeyRetrieval: true,
};

/** The server's flavour; set when it is reachable. */
let flavour: string | undefined;

async function isMariaAvailable(): Promise<boolean> {
  const probe = new MariaEngine('maria-probe', TEST_CONFIG);
  try {
    await probe.connect();
    const ok = await probe.ping();
    flavour = probe.Flavour;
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

const mariaAvailable = liveAvailable('MariaDB', await isMariaAvailable());

let _t = 0;
const tableName = (label: string): string =>
  `tundra_maria_${label.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}_${++_t}`;

// ---------------------------------------------------------------------------
// Engine-specific behaviour.
// ---------------------------------------------------------------------------
describe('drivers.MariaEngine', () => {
  describe('configuration', () => {
    it('should expose Engine and Capabilities', () => {
      const engine = new MariaEngine('cfg-1', TEST_CONFIG);
      asserts.assertEquals(engine.Engine, 'MARIA');
      asserts.assertEquals(engine.Capabilities.transactions, true);
      asserts.assertEquals(engine.Capabilities.preparedStatements, true);
      asserts.assertEquals(engine.Capabilities.pooledConnections, true);
    });

    it('should default port to 3306', () => {
      const { port: _p, ...rest } = TEST_CONFIG;
      const engine = new MariaEngine('cfg-2', rest);
      asserts.assertEquals(readOption(engine, 'port'), 3306);
    });

    it('should require host / database / username', () => {
      asserts.assertThrows(
        () =>
          new MariaEngine(
            'cfg-host',
            // deno-lint-ignore no-explicit-any
            { database: 'd', username: 'u' } as any,
          ),
        EngineError,
        'host',
      );
      asserts.assertThrows(
        () =>
          new MariaEngine(
            'cfg-db',
            // deno-lint-ignore no-explicit-any
            { host: TEST_CONFIG.host, username: 'u' } as any,
          ),
        EngineError,
        'database',
      );
      asserts.assertThrows(
        () =>
          new MariaEngine(
            'cfg-user',
            // deno-lint-ignore no-explicit-any
            { host: TEST_CONFIG.host, database: 'd' } as any,
          ),
        EngineError,
        'username',
      );
    });

    it('passes ssl.servername to mariadb, and only when set', () => {
      // deno-lint-ignore no-explicit-any
      const mariaSsl = (ssl: unknown): any =>
        // deno-lint-ignore no-explicit-any
        (new MariaEngine('cfg-ssl', { ...TEST_CONFIG, ssl } as any) as any)
          .__buildMariaSsl();
      asserts.assertEquals(
        mariaSsl({ servername: 'db.internal' }).servername,
        'db.internal',
      );
      asserts.assertEquals('servername' in mariaSsl({}), false);
    });

    it('sends the engine name as the program_name connect attribute unless applicationName is set', () => {
      // deno-lint-ignore no-explicit-any
      const programName = (options: object): any =>
        // deno-lint-ignore no-explicit-any
        (new MariaEngine('cfg-app', { ...TEST_CONFIG, ...options }) as any)
          .__buildMariaConfig().connectAttributes.program_name;
      asserts.assertEquals(programName({}), 'cfg-app');
      asserts.assertEquals(
        programName({ applicationName: 'brevily-api' }),
        'brevily-api',
      );
    });

    it('passes allowPublicKeyRetrieval to mariadb, false unless set', () => {
      // deno-lint-ignore no-explicit-any
      const { allowPublicKeyRetrieval: _, ...base } = TEST_CONFIG;
      const retrieval = (options: object): any =>
        // deno-lint-ignore no-explicit-any
        (new MariaEngine('cfg-rsa', { ...base, ...options }) as any)
          .__buildMariaConfig().allowPublicKeyRetrieval;
      asserts.assertEquals(retrieval({}), false);
      asserts.assertEquals(retrieval({ allowPublicKeyRetrieval: true }), true);
    });
  });
});

// ---------------------------------------------------------------------------
// Error-code mapping (NO live DB). Feeds synthetic driver-native errors
// (`{ code, errno, message }`) through the protected `_wrapDriverError` and
// asserts the resulting `EngineError.code`, covering the `_mariaErrorToCode`
// branches the live suite rarely reaches (DEADLOCK, LOCK_TIMEOUT,
// QUERY_TIMEOUT, CONNECTION_LOST, PERMISSION_DENIED, INVALID_AUTH-by-code, …).
// ---------------------------------------------------------------------------
class ProbeMariaEngine extends MariaEngine {
  public wrapError(error: unknown, query: EngineQuery): EngineError {
    return this._wrapDriverError(error, query);
  }

  /** The parameter values `query` hands to the `mariadb` driver. */
  public async sentParams(query: EngineQuery): Promise<unknown> {
    let sent: unknown;
    const client = {
      query: (_options: unknown, values: unknown) => {
        sent = values;
        return Promise.resolve([]);
      },
    };
    await this._execute(this._standardizeQuery(query), client as never);
    return sent;
  }
}

describe('drivers.MariaEngine.error-mapping (no DB)', () => {
  const engine = new ProbeMariaEngine('maria-errmap', TEST_CONFIG);
  const q: EngineQuery = { sql: 'SELECT 1' };
  const codeFor = (driverCode: string): string =>
    engine.wrapError(
      { code: driverCode, message: `synthetic ${driverCode}` },
      q,
    ).code;

  it('maps driver error codes to EngineError codes', () => {
    const cases: Array<[string, string]> = [
      ['ER_ACCESS_DENIED_ERROR', 'INVALID_AUTH'],
      ['ER_PASSWORD_NOT_ALLOWED', 'INVALID_AUTH'],
      ['ER_TABLEACCESS_DENIED_ERROR', 'PERMISSION_DENIED'],
      ['ER_SPECIFIC_ACCESS_DENIED_ERROR', 'PERMISSION_DENIED'],
      ['ER_DBACCESS_DENIED_ERROR', 'PERMISSION_DENIED'],
      ['ER_BAD_DB_ERROR', 'DATABASE_NOT_FOUND'],
      ['ER_NO_SUCH_TABLE', 'TABLE_NOT_FOUND'],
      ['ER_BAD_FIELD_ERROR', 'COLUMN_NOT_FOUND'],
      ['ER_DUP_ENTRY', 'DUPLICATE_KEY'],
      ['ER_NO_REFERENCED_ROW_2', 'FOREIGN_KEY_VIOLATION'],
      ['ER_ROW_IS_REFERENCED', 'FOREIGN_KEY_VIOLATION'],
      ['ER_BAD_NULL_ERROR', 'NOT_NULL_VIOLATION'],
      ['ER_CHECK_CONSTRAINT_VIOLATED', 'CHECK_VIOLATION'],
      ['ER_CONSTRAINT_FAILED', 'CHECK_VIOLATION'],
      ['ER_PARSE_ERROR', 'SYNTAX_ERROR'],
      ['ER_LOCK_DEADLOCK', 'DEADLOCK'],
      ['ER_LOCK_WAIT_TIMEOUT', 'LOCK_TIMEOUT'],
      ['ER_STATEMENT_TIMEOUT', 'QUERY_TIMEOUT'],
      ['ECONNRESET', 'CONNECTION_LOST'],
      ['ECONNREFUSED', 'CONNECTION_LOST'],
      ['ER_SERVER_SHUTDOWN', 'CONNECTION_LOST'],
      ['EPIPE', 'CONNECTION_LOST'],
      ['ER_SOCKET_UNEXPECTED_CLOSE', 'CONNECTION_LOST'],
      ['ER_CMD_CONNECTION_CLOSED', 'CONNECTION_LOST'],
    ];
    for (const [driverCode, expected] of cases) {
      asserts.assertEquals(
        codeFor(driverCode),
        expected,
        `${driverCode} should map to ${expected}`,
      );
    }
  });

  it('names the key and the column the server message reports', () => {
    const wrap = (code: string, sqlMessage: string) =>
      engine.wrapError(
        { code, sqlMessage, message: `(conn) ${sqlMessage}` },
        q,
      );
    const dup = wrap(
      'ER_DUP_ENTRY',
      "Duplicate entry 'a' for key 'users_email'",
    );
    asserts.assertEquals(dup.context.constraint, 'users_email');
    asserts.assertEquals(
      dup.message,
      'Duplicate key violation on MARIA::maria-errmap: users_email',
    );
    const col = wrap(
      'ER_BAD_FIELD_ERROR',
      "Unknown column 'u.nosuch' in 'SELECT'",
    );
    asserts.assertEquals(
      col.message,
      'Column not found on MARIA::maria-errmap: u.nosuch',
    );
  });

  it('names the constraint, column and table the server message reports', () => {
    const cases: Array<[string, string, string, string]> = [
      [
        'ER_NO_REFERENCED_ROW_2',
        'Cannot add or update a child row: a foreign key constraint fails ' +
        '(`app`.`orders`, CONSTRAINT `orders_user_fk` FOREIGN KEY (`uid`) ' +
        'REFERENCES `users` (`id`))',
        'constraint',
        'orders_user_fk',
      ],
      [
        'ER_CONSTRAINT_FAILED',
        'CONSTRAINT `orders_qty_pos` failed for `app`.`orders`',
        'constraint',
        'orders_qty_pos',
      ],
      // MySQL's ER_CHECK_CONSTRAINT_VIOLATED has no name in the connector.
      [
        '',
        "Check constraint 'orders_qty_pos' is violated.",
        'constraint',
        'orders_qty_pos',
      ],
      ['ER_BAD_NULL_ERROR', "Column 'qty' cannot be null", 'column', 'qty'],
      [
        'ER_NO_DEFAULT_FOR_FIELD',
        "Field 'qty' doesn't have a default value",
        'column',
        'qty',
      ],
      [
        'ER_NO_SUCH_TABLE',
        "Table 'app.nosuch' doesn't exist",
        'table',
        'app.nosuch',
      ],
    ];
    for (const [code, sqlMessage, key, name] of cases) {
      const err = engine.wrapError(
        code === ''
          ? { errno: 3819, sqlMessage, message: `(conn) ${sqlMessage}` }
          : { code, sqlMessage, message: `(conn) ${sqlMessage}` },
        q,
      );
      asserts.assertEquals(err.context[key], name, code);
      asserts.assert(err.message.endsWith(`maria-errmap: ${name}`), code);
    }
  });

  it('maps an unknown driver code to QUERY_EXECUTION_FAILED', () => {
    asserts.assertEquals(codeFor('ER_SOMETHING_NEW'), 'QUERY_EXECUTION_FAILED');
  });

  it('carries driver metadata onto the wrapped error', () => {
    const err = engine.wrapError(
      {
        code: 'ER_LOCK_DEADLOCK',
        errno: 1213,
        sqlState: '40001',
        message: 'x',
      },
      q,
    );
    asserts.assertInstanceOf(err, EngineError);
    asserts.assertEquals(err.code, 'DEADLOCK');
    asserts.assertEquals(
      (err.context as Record<string, unknown>).driverErrno,
      1213,
    );
  });

  it('returns an EngineError argument unchanged', () => {
    const original = new EngineError('LOCK_TIMEOUT', {
      instanceId: 'MARIA::maria-errmap',
    });
    asserts.assertStrictEquals(engine.wrapError(original, q), original);
  });
});

describe('drivers.MariaEngine.parameter-encoding (no DB)', () => {
  const engine = new ProbeMariaEngine('maria-encode', TEST_CONFIG);
  const at = new Date('2026-01-15T20:00:00.000Z');
  const clock = '2026-01-15 20:00:00.000';

  it('sends a Date inside an array parameter as its UTC clock, at any depth', async () => {
    asserts.assertEquals(
      await engine.sentParams({
        sql: 'SELECT :at:, :list:, :nested:, :json:',
        params: {
          at,
          list: [at, 7, null],
          nested: [[at, 'x'], [at]],
          json: { at },
        },
      }),
      {
        at: clock,
        list: [clock, 7, null],
        nested: [[clock, 'x'], [clock]],
        json: { at },
      },
    );
  });

  it('rejects an Invalid Date inside an array parameter', async () => {
    await asserts.assertRejects(
      () =>
        engine.sentParams({
          sql: 'SELECT :list:',
          params: { list: [at, [new Date('nope')]] },
        }),
      EngineError,
      'Invalid Date',
    );
  });

  it('sends a Uint8Array as a Buffer over its bytes, alone and in a list', async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 255]).subarray(1, 4);
    const sent = await engine.sentParams({
      sql: 'SELECT :b:, :list:',
      params: { b: bytes, list: [bytes] },
    }) as { b: Uint8Array; list: Uint8Array[] };
    asserts.assert(Buffer.isBuffer(sent.b));
    asserts.assert(Buffer.isBuffer(sent.list[0]));
    asserts.assertEquals([...sent.b], [1, 2, 3]);
    asserts.assertEquals([...sent.list[0]!], [1, 2, 3]);
  });
});

describe('drivers.MariaEngine transaction timeout (no DB)', () => {
  it('rejects the running statement with QUERY_TIMEOUT, kills it on the server and drops the connection', async () => {
    const server = await fakeMariaServer(/SLEEP/);
    const engine = new MariaEngine('maria-timeout-busy', {
      host: '127.0.0.1',
      port: server.port,
      database: 'app',
      username: 'app',
    });
    try {
      const error = await asserts.assertRejects(
        () =>
          within(
            2000,
            engine.transaction(
              (tx) => tx.execute({ sql: 'SELECT SLEEP(3)' }),
              { timeout: 0.1 },
            ),
          ),
        EngineError,
      );
      asserts.assertEquals(error.code, 'QUERY_TIMEOUT');
      asserts.assertEquals(error.context.timeoutMs, 100);
      // The greeting's thread id is 1.
      asserts.assert(server.statements.includes('KILL 1'));
      await until(() => engine.poolStats.total === 0);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });
});

describe({
  name: 'drivers.MariaEngine.engine-specific',
  ignore: !mariaAvailable,
  fn: () => {
    describe('authentication', () => {
      it('rejects a bad password as INVALID_AUTH', async () => {
        const engine = new MariaEngine('auth-bad', {
          ...TEST_CONFIG,
          password: 'definitely-wrong-password',
          pool: { min: 1, acquireTimeoutSeconds: 5 },
        });
        const e = await asserts.assertRejects(() => engine.connect());
        asserts.assertInstanceOf(e, EngineError);
        asserts.assertEquals(e.code, 'INVALID_AUTH');
        await engine.disconnect();
      });

      it('rejects an unknown database as DATABASE_NOT_FOUND', async () => {
        const engine = new MariaEngine('auth-db', {
          ...TEST_CONFIG,
          database: 'no_such_database_here',
          pool: { min: 1, acquireTimeoutSeconds: 5 },
        });
        const e = await asserts.assertRejects(() => engine.connect());
        asserts.assertInstanceOf(e, EngineError);
        asserts.assertEquals(e.code, 'DATABASE_NOT_FOUND');
        await engine.disconnect();
      });

      it('reports a closed port as CONNECTION_FAILED with the reason', async () => {
        const engine = new MariaEngine('auth-port', {
          ...TEST_CONFIG,
          port: 1,
          pool: { min: 1, acquireTimeoutSeconds: 5 },
        });
        const e = await asserts.assertRejects(() => engine.connect());
        asserts.assertInstanceOf(e, EngineError);
        asserts.assertEquals(e.code, 'CONNECTION_FAILED');
        asserts.assert(
          e.message.length > 'Failed to connect to MARIA::auth-port'.length,
        );
        await engine.disconnect();
      });
    });

    describe('MariaDB-specific behaviour', () => {
      it('returns BIGINT counts as bigint with supportBigInt: true', async () => {
        const engine = new MariaEngine('big-1', TEST_CONFIG);
        const r = await engine.execute<{ n: bigint }>({
          sql: 'SELECT COUNT(*) AS n FROM information_schema.TABLES',
        });
        asserts.assertEquals(typeof r.data[0]?.n, 'bigint');
        await engine.disconnect();
      });

      it('stores a Uint8Array as its bytes in VARBINARY and BLOB, and finds the row by it', async () => {
        const engine = new MariaEngine('bytes', TEST_CONFIG);
        const t = tableName('bytes');
        const tag = new Uint8Array([1, 2, 3, 4]);
        const body = new Uint8Array([0, 255, 0x7b, 0x22]);
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY, ` +
              'tag VARBINARY(4) NOT NULL, body BLOB)',
          });
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (1, :tag:, :body:)`,
            params: { tag, body },
          });
          const r = await engine.execute<
            { id: number; tag: Uint8Array; body: Uint8Array; hex: string }
          >({
            sql: `SELECT id, tag, body, HEX(body) AS hex FROM ${t} ` +
              'WHERE tag = :tag:',
            params: { tag },
          });
          asserts.assertEquals(
            r.data.map((row) => [row.id, [...row.tag], [...row.body], row.hex]),
            [[1, [...tag], [...body], '00FF7B22']],
          );
          asserts.assertInstanceOf(r.data[0]!.body, Uint8Array);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('leaves a placeholder inside a string or comment as text', async () => {
        const engine = new MariaEngine('quoted', TEST_CONFIG);
        const r = await engine.execute({
          sql: `SELECT ':a:' AS t, :a: AS v, 'it\\'s :zz:' AS d, ` +
            `DATE_FORMAT(:ts:, '%H:%i:%s HH24:MI:SS') AS c # :zz:`,
          params: { a: 1, ts: new Date('2026-01-15T20:04:05Z') },
        });
        // MySQL types an integer literal BIGINT, which reads as a bigint.
        asserts.assertEquals(r.data, [{
          t: ':a:',
          v: flavour === 'mysql' ? 1n : 1,
          d: "it's :zz:",
          c: '20:04:05 HH24:MI:SS',
        }]);
        await engine.disconnect();
      });

      // MySQL's JSON_OBJECT writes a BIT value as valid JSON.
      it({
        name:
          'fails a statement whose value cannot be decoded, and keeps the connection',
        ignore: flavour === 'mysql',
        fn: async () => {
          const engine = new MariaEngine('undecodable', {
            ...TEST_CONFIG,
            pool: { min: 0, max: 1 },
          });
          const t = tableName('undecodable');
          const connectionId = async () =>
            (await engine.execute({ sql: 'SELECT CONNECTION_ID() AS id' }))
              .data[0]!.id;
          try {
            await engine.execute({ sql: `CREATE TABLE ${t} (v BIT)` });
            await engine.execute({ sql: `INSERT INTO ${t} VALUES (1)` });
            const before = await connectionId();
            // JSON_OBJECT writes a BIT value as its raw bits, which is not JSON.
            const e = await asserts.assertRejects(
              () =>
                engine.execute({
                  sql: `SELECT JSON_OBJECT('v', v) AS j FROM ${t}`,
                }),
              EngineError,
            );
            asserts.assertEquals(e.code, 'QUERY_EXECUTION_FAILED');
            asserts.assertStringIncludes(
              e.message,
              'column `j` could not be decoded',
            );
            // mariadb 3.5.6 fails it with its own SqlError, older a SyntaxError.
            asserts.assertInstanceOf(e.cause, Error);
            asserts.assertEquals(await connectionId(), before);
          } finally {
            await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
            await engine.disconnect();
          }
        },
      });
    });
  },
});

// ---------------------------------------------------------------------------
// SQL scenarios (same script as the other SQL engines, inlined per file).
// ---------------------------------------------------------------------------
describe({
  name: 'drivers.MariaEngine.sql',
  ignore: !mariaAvailable,
  fn: () => {
    describe('lifecycle', () => {
      it('should connect, ping, and disconnect', async () => {
        const engine = new MariaEngine('maria-life-1', TEST_CONFIG);
        await engine.connect();
        asserts.assertEquals(engine.status, 'READY');
        asserts.assertEquals(await engine.ping(), true);
        await engine.disconnect();
        asserts.assertEquals(engine.status, 'CLOSED');
      });

      it('should be idempotent on repeated connect/disconnect', async () => {
        const engine = new MariaEngine('maria-life-2', TEST_CONFIG);
        await engine.connect();
        await engine.connect();
        await engine.disconnect();
        await engine.disconnect();
        asserts.assertEquals(engine.status, 'CLOSED');
      });

      it('should auto-connect on first execute', async () => {
        const engine = new MariaEngine('maria-life-3', TEST_CONFIG);
        asserts.assertEquals(engine.status, 'CLOSED');
        const r = await engine.execute({ sql: 'SELECT 1 AS v' });
        asserts.assertEquals(engine.status, 'READY');
        asserts.assertEquals(r.data.length, 1);
        await engine.disconnect();
      });
    });

    describe('DDL', () => {
      it('should CREATE and DROP a table', async () => {
        const engine = new MariaEngine('maria-ddl-1', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-ddl-2', TEST_CONFIG);
        await engine.connect();
        await engine.execute({
          sql: `DROP TABLE IF EXISTS ${tableName('ddl_missing')}`,
        });
        await engine.disconnect();
      });
    });

    describe('CRUD on users table', () => {
      const seed = async (engine: MariaEngine, t: string): Promise<void> => {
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
        const engine = new MariaEngine('maria-crud-insert', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-select-all', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-where', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-orderby', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-limit', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-update', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-delete', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-crud-truncate', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-types-1', TEST_CONFIG);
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
          // Maria with supportBigInt:true may surface aggregates as bigint;
          // for INT columns it returns plain number — fall back to Number()
          // for safety.
          asserts.assertEquals(Number(row.num), 42);
          asserts.assertEquals(row.nullable_txt, null);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('dates are written and read as UTC, whatever the host zone', async () => {
        const engine = new MariaEngine('maria-types-utc', TEST_CONFIG);
        await engine.connect();
        const t = tableName('types_utc');
        try {
          await engine.execute({
            sql:
              `CREATE TABLE ${t} (id INT PRIMARY KEY, d DATE, dt DATETIME(3), ts TIMESTAMP(3) NULL)`,
          });
          const at = new Date('2026-01-15T23:30:00.250Z');
          await engine.execute({
            sql:
              `INSERT INTO ${t} (id, d, dt, ts) VALUES (1, :at:, :at:, :at:)`,
            params: { at },
          });
          const raw = await engine.execute<Record<string, unknown>>({
            sql:
              `SELECT @@session.time_zone AS zone, CAST(d AS CHAR) AS d, CAST(dt AS CHAR) AS dt, UNIX_TIMESTAMP(ts) * 1000 AS ms FROM ${t}`,
          });
          asserts.assertEquals(raw.data[0]!.zone, '+00:00');
          asserts.assertEquals(raw.data[0]!.d, '2026-01-15');
          asserts.assertEquals(raw.data[0]!.dt, '2026-01-15 23:30:00.250');
          asserts.assertEquals(Number(raw.data[0]!.ms), at.getTime());
          const r = await engine.execute<{ d: Date; dt: Date; ts: Date }>({
            sql: `SELECT d, dt, ts FROM ${t}`,
          });
          asserts.assertEquals(
            r.data[0]!.d.toISOString(),
            '2026-01-15T00:00:00.000Z',
          );
          asserts.assertEquals(r.data[0]!.dt.toISOString(), at.toISOString());
          asserts.assertEquals(r.data[0]!.ts.toISOString(), at.toISOString());
          const found = await engine.execute<{ id: number }>({
            sql: `SELECT id FROM ${t} WHERE dt IN (:list:)`,
            params: { list: [new Date(0), at] },
          });
          asserts.assertEquals(found.data, [{ id: 1 }]);
          const edge = await engine.execute<Record<string, unknown>>({
            sql:
              `SELECT CAST(NULL AS DATE) AS none, CAST('0000-00-00' AS DATE) AS zero`,
          });
          // MySQL's default sql_mode has NO_ZERO_DATE: the cast is NULL.
          asserts.assertEquals(edge.data[0], {
            none: null,
            zero: flavour === 'mysql' ? null : '0000-00-00',
          });
          await asserts.assertRejects(
            () =>
              engine.execute({
                sql: `SELECT :at: AS v`,
                params: { at: new Date('nope') },
              }),
            EngineError,
            'Invalid Date',
          );
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });

      it('utf-8 / multi-byte values round-trip', async () => {
        const engine = new MariaEngine('maria-types-utf8', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-err-table', TEST_CONFIG);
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

      it('COLUMN_NOT_FOUND on undefined column', async () => {
        const engine = new MariaEngine('maria-err-column', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-err-syntax', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-err-dup', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-err-nn', TEST_CONFIG);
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

      it('names the constraint, column and table in the message', async () => {
        const engine = new MariaEngine('maria-err-names', TEST_CONFIG);
        const parent = tableName('err_parent');
        const child = tableName('err_child');
        const failure = async (sql: string): Promise<EngineError> => {
          try {
            await engine.execute({ sql });
          } catch (e) {
            asserts.assertInstanceOf(e, EngineError);
            return e;
          }
          throw new Error(`expected ${sql} to fail`);
        };
        try {
          await engine.execute({
            sql: `CREATE TABLE ${parent} (id INT PRIMARY KEY)`,
          });
          await engine.execute({
            sql: `CREATE TABLE ${child} (id INT, pid INT, v INT NOT NULL, ` +
              `CONSTRAINT ${child}_fk FOREIGN KEY (pid) REFERENCES ${parent} (id), ` +
              `CONSTRAINT ${child}_pos CHECK (v > 0))`,
          });
          const cases: Array<[string, string, string]> = [
            [
              `INSERT INTO ${child} VALUES (1, 9, 1)`,
              'FOREIGN_KEY_VIOLATION',
              `${child}_fk`,
            ],
            [
              `INSERT INTO ${child} VALUES (1, NULL, -1)`,
              'CHECK_VIOLATION',
              `${child}_pos`,
            ],
            [
              `INSERT INTO ${child} VALUES (1, 1, NULL)`,
              'NOT_NULL_VIOLATION',
              'v',
            ],
            [
              `SELECT * FROM ${parent}_none`,
              'TABLE_NOT_FOUND',
              `${TEST_CONFIG.database}.${parent}_none`,
            ],
          ];
          for (const [sql, code, name] of cases) {
            const e = await failure(sql);
            asserts.assertEquals(
              [e.code, e.message.endsWith(`maria-err-names: ${name}`)],
              [code, true],
              e.message,
            );
          }
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${child}` });
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${parent}` });
          await engine.disconnect();
        }
      });

      it('MISSING_PARAMETERS when a placeholder lacks a param', async () => {
        const engine = new MariaEngine('maria-err-params', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-tx-commit', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-tx-rollback', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-tx-auto', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-tx-idem', TEST_CONFIG);
        await engine.connect();
        const tx = await engine.transaction();
        await tx.commit();
        await tx.commit();
        await tx.rollback();
        await engine.disconnect();
      });

      it('a timeout that fires under a running statement rejects it with QUERY_TIMEOUT and drops the connection', async () => {
        const engine = new MariaEngine('maria-tx-timeout-busy', TEST_CONFIG);
        try {
          const error = await asserts.assertRejects(
            () =>
              within(
                1500,
                engine.transaction(
                  (tx) => tx.execute({ sql: 'SELECT SLEEP(2)' }),
                  { timeout: 0.2 },
                ),
              ),
            EngineError,
          );
          asserts.assertEquals(error.code, 'QUERY_TIMEOUT');
          await until(() => engine.poolStats.total === 0);
          const r = await engine.execute({ sql: 'SELECT 1 AS v' });
          asserts.assertEquals(r.data.length, 1);
        } finally {
          await engine.disconnect();
        }
      });
    });

    describe('transaction API forms', () => {
      it('beginTransaction + execute(transactionId) + commitTransaction', async () => {
        const engine = new MariaEngine('maria-txform-1', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-txform-2', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-txform-3', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-txform-4', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-txform-5', TEST_CONFIG);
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
          await asserts.assertRejects(
            () =>
              engine.execute({
                sql: `INSERT INTO ${t} (id) VALUES (:id:)`,
                params: { id: 2 },
                transactionId: id,
              }),
            EngineError,
          );
          await asserts.assertRejects(
            () =>
              engine.execute({
                sql: 'SELECT 1',
                transactionId: id,
              }),
            EngineError,
          );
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
        const engine = new MariaEngine('maria-txform-6', {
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
        const engine = new MariaEngine('maria-txform-7', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_timeout');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          const id = await engine.beginTransaction({ timeout: 1 });
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (:id:)`,
            params: { id: 1 },
            transactionId: id,
          });
          await new Promise((r) => setTimeout(r, 1500));
          await engine.commitTransaction(id);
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
        const engine = new MariaEngine('maria-txform-8', TEST_CONFIG);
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

      it('a SELECT … INTO @var stays a read: the savepoint rollback keeps the variable', async () => {
        const engine = new MariaEngine('maria-txform-9', TEST_CONFIG);
        await engine.connect();
        const t = tableName('txform_sp_into');
        try {
          await engine.execute({
            sql: `CREATE TABLE ${t} (id INT PRIMARY KEY)`,
          });
          await engine.execute({ sql: `INSERT INTO ${t} VALUES (1)` });
          const v = await engine.transaction(async (tx) => {
            await tx.transaction(async (sp) => {
              await sp.execute({ sql: 'SELECT 5 INTO @drivers_sp_into' });
              await asserts.assertRejects(() =>
                sp.execute({ sql: `INSERT INTO ${t} VALUES (1)` })
              );
            });
            const r = await tx.execute({ sql: 'SELECT @drivers_sp_into AS v' });
            return Number((r.data[0] as { v: unknown }).v);
          });
          asserts.assertStrictEquals(v, 5);
        } finally {
          await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
          await engine.disconnect();
        }
      });
    });

    describe('stats and events', () => {
      it('query stats accumulate', async () => {
        const engine = new MariaEngine('maria-stat-1', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-stat-2', TEST_CONFIG);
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
        const engine = new MariaEngine('maria-evt-1', TEST_CONFIG);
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
  name: 'drivers.MariaEngine rows an INSERT or UPSERT returns',
  ignore: !mariaAvailable,
  fn: () => {
    // MariaDB returns them with RETURNING; MySQL has none, and the engine
    // reads them back by key.
    const withTable = async (
      ddl: string,
      fn: (engine: MariaEngine, t: string) => Promise<void>,
    ) => {
      const engine = new MariaEngine('maria-returned', TEST_CONFIG);
      const t = tableName('returned');
      try {
        await engine.execute({ sql: `CREATE TABLE ${t} ${ddl}` });
        await fn(engine, t);
      } finally {
        await engine.execute({ sql: `DROP TABLE IF EXISTS ${t}` });
        await engine.disconnect();
      }
    };

    it('INSERT returns each row as stored, AUTO_INCREMENT keys and column defaults filled in', async () => {
      await withTable(
        "(id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20), tag VARCHAR(10) DEFAULT 'new')",
        async (engine, t) => {
          const r = await engine.insert({
            type: 'INSERT',
            table: t,
            columns: ['id', 'name', 'tag'],
            data: [{ name: 'a' }, { id: 50, name: 'b' }, { name: 'c' }],
          });
          asserts.assertEquals(r.count, 3);
          asserts.assertEquals(r.data, [
            { id: 1, name: 'a', tag: 'new' },
            { id: 50, name: 'b', tag: 'new' },
            // The given 50 moved the counter on.
            { id: 51, name: 'c', tag: 'new' },
          ]);
          const narrow = await engine.insert({
            type: 'INSERT',
            table: t,
            columns: ['id', 'name', 'tag'],
            data: { name: 'd' },
            projection: ['name'],
          });
          asserts.assertEquals(narrow.data, [{ name: 'd' }]);
        },
      );
    });

    it('INSERT returns a key the server computes, as stored', async () => {
      await withTable(
        '(id CHAR(36) PRIMARY KEY, name VARCHAR(20))',
        async (engine, t) => {
          const uuid = { $$_expression: 'UUID' } as const;
          const r = await engine.insert<{ id: string; name: string }>({
            type: 'INSERT',
            table: t,
            columns: ['id', 'name'],
            data: [{ id: uuid, name: 'a' }, { id: uuid, name: 'b' }],
          });
          const stored = await engine.execute<{ id: string; name: string }>({
            sql: `SELECT id, name FROM ${t} ORDER BY name`,
          });
          asserts.assertEquals(r.data, stored.data);
          asserts.assertNotEquals(r.data[0]!.id, r.data[1]!.id);
        },
      );
    });

    it('INSERT returns rows of a composite key, in the order given', async () => {
      await withTable(
        '(a INT, b VARCHAR(5), v INT, PRIMARY KEY (a, b))',
        async (engine, t) => {
          const rows = [{ a: 2, b: 'y', v: 1 }, { a: 1, b: 'z', v: 2 }];
          const r = await engine.insert({
            type: 'INSERT',
            table: t,
            columns: ['a', 'b', 'v'],
            data: rows,
          });
          asserts.assertEquals(r.data, rows);
        },
      );
    });

    it('UPSERT returns each row as stored after the write, the stored key included', async () => {
      await withTable(
        '(code VARCHAR(10) PRIMARY KEY, hits INT)',
        async (engine, t) => {
          await engine.execute({ sql: `INSERT INTO ${t} VALUES ('x', 1)` });
          const r = await engine.upsert({
            type: 'UPSERT',
            table: t,
            columns: ['code', 'hits'],
            data: [{ code: 'X', hits: 5 }, { code: 'y', hits: 1 }],
            conflictKeys: ['@code'],
            updateSet: { hits: { $$_expression: 'ADD', args: ['@hits', 1] } },
          });
          asserts.assertEquals(r.data, [
            { code: 'x', hits: 2 },
            { code: 'y', hits: 1 },
          ]);
        },
      );
    });

    it('finds a row by a key the column stores in another form than sent', async () => {
      await withTable(
        '(day DATE, amount DECIMAL(6, 2), code BINARY(4), v INT, ' +
          'PRIMARY KEY (day, amount, code))',
        async (engine, t) => {
          const r = await engine.insert<Record<string, unknown>>({
            type: 'INSERT',
            table: t,
            columns: ['day', 'amount', 'code', 'v'],
            data: {
              day: new Date('2026-03-01T10:30:00Z'),
              amount: 1.555,
              code: new Uint8Array([1, 2]),
              v: 1,
            },
          });
          const stored = await engine.execute({ sql: `SELECT * FROM ${t}` });
          asserts.assertEquals(r.data, stored.data);
        },
      );
    });

    it('UPSERT returns a row whose conflict key is NULL, which never conflicts', async () => {
      await withTable(
        '(id INT PRIMARY KEY, tag VARCHAR(10) UNIQUE, v INT)',
        async (engine, t) => {
          await engine.execute({ sql: `INSERT INTO ${t} VALUES (1, 'a', 1)` });
          const r = await engine.upsert({
            type: 'UPSERT',
            table: t,
            columns: ['id', 'tag', 'v'],
            data: [
              { id: 2, tag: null, v: 2 },
              { id: 3, tag: 'a', v: 3 },
              { id: 4, tag: null, v: 4 },
            ],
            conflictKeys: ['@tag'],
            updateOnConflict: ['@v'],
          });
          asserts.assertEquals(r.data, [
            { id: 2, tag: null, v: 2 },
            { id: 1, tag: 'a', v: 3 },
            { id: 4, tag: null, v: 4 },
          ]);
        },
      );
    });

    it('a row with nothing to find it by: no primary key, or a key the column default fills', async () => {
      await withTable('(name VARCHAR(20))', async (engine, t) => {
        const r = await engine.insert({
          type: 'INSERT',
          table: t,
          columns: ['name'],
          data: { name: 'a' },
        });
        asserts.assertEquals(r.count, 1);
        asserts.assertEquals(
          r.data,
          flavour === 'mysql' ? [] : [{ name: 'a' }],
        );
      });
      await withTable(
        "(id VARCHAR(10) DEFAULT 'k' PRIMARY KEY, name VARCHAR(20))",
        async (engine, t) => {
          const insert = () =>
            engine.insert({
              type: 'INSERT',
              table: t,
              columns: ['id', 'name'],
              data: { name: 'a' },
            });
          if (flavour !== 'mysql') {
            asserts.assertEquals((await insert()).data, [
              { id: 'k', name: 'a' },
            ]);
            return;
          }
          const e = await asserts.assertRejects(insert, EngineError);
          asserts.assertEquals(e.code, 'UNSUPPORTED_OPERATION');
          const left = await engine.execute({ sql: `SELECT * FROM ${t}` });
          asserts.assertEquals(left.data, []);
        },
      );
      await withTable(
        '(id INT AUTO_INCREMENT PRIMARY KEY, tag VARCHAR(10) UNIQUE)',
        async (engine, t) => {
          // An UPSERT's AUTO_INCREMENT numbers skip, so none is counted.
          const upsert = () =>
            engine.upsert({
              type: 'UPSERT',
              table: t,
              columns: ['id', 'tag'],
              data: { tag: null },
              conflictKeys: ['@tag'],
            });
          if (flavour !== 'mysql') {
            asserts.assertEquals((await upsert()).data, [{ id: 1, tag: null }]);
            return;
          }
          const e = await asserts.assertRejects(upsert, EngineError);
          asserts.assertEquals(e.code, 'UNSUPPORTED_OPERATION');
        },
      );
    });

    it('UPSERT returns the row when engines write the same new key at once', async () => {
      await withTable(
        '(code VARCHAR(10) PRIMARY KEY, v INT)',
        async (_engine, t) => {
          const engines = Array.from(
            { length: 8 },
            (_, i) => new MariaEngine(`maria-race-${i}`, TEST_CONFIG),
          );
          try {
            for (let round = 0; round < 10; round++) {
              const code = `k${round}`;
              const results = await Promise.allSettled(
                engines.map((engine) =>
                  engine.upsert({
                    type: 'UPSERT',
                    table: t,
                    columns: ['code', 'v'],
                    data: { code, v: 1 },
                    conflictKeys: ['@code'],
                  })
                ),
              );
              for (const r of results) {
                if (r.status === 'rejected') throw r.reason;
                asserts.assertEquals(r.value.data, [{ code, v: 1 }]);
              }
            }
          } finally {
            await Promise.all(engines.map((engine) => engine.disconnect()));
          }
        },
      );
    });

    it({
      name:
        'UPSERT in a transaction returns a row written since the transaction read the table',
      // MariaDB 11.6+ refuses the write itself, under its default
      // innodb_snapshot_isolation; RETURNING needs no read-back there.
      ignore: flavour !== 'mysql',
      fn: async () => {
        await withTable(
          '(code VARCHAR(10) PRIMARY KEY, v INT)',
          async (engine, t) => {
            const other = new MariaEngine('maria-returned-other', TEST_CONFIG);
            try {
              const data = await engine.transaction(async (tx) => {
                await engine.execute({
                  sql: `SELECT * FROM ${t}`,
                  transactionId: tx.id,
                });
                await other.execute({
                  sql: `INSERT INTO ${t} VALUES ('k', 1)`,
                });
                const r = await engine.upsert({
                  type: 'UPSERT',
                  table: t,
                  columns: ['code', 'v'],
                  data: { code: 'k', v: 1 },
                  conflictKeys: ['@code'],
                }, tx.id);
                return r.data;
              });
              asserts.assertEquals(data, [{ code: 'k', v: 1 }]);
            } finally {
              await other.disconnect();
            }
          },
        );
      },
    });

    it('UPSERT that two rows match by different unique keys is refused on MySQL, not guessed', async () => {
      await withTable(
        '(id INT AUTO_INCREMENT PRIMARY KEY, u VARCHAR(5) UNIQUE, ' +
          'e VARCHAR(5) UNIQUE, n INT)',
        async (engine, t) => {
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES (1, 'a', 'x', 1), (2, 'b', 'y', 2)`,
          });
          const upsert = () =>
            engine.upsert({
              type: 'UPSERT',
              table: t,
              columns: ['id', 'u', 'e', 'n'],
              data: { u: 'b', e: 'x', n: 99 },
              conflictKeys: ['@e'],
              updateOnConflict: ['@n'],
            });
          if (flavour !== 'mysql') {
            // MariaDB returns the row it updated: the first unique key hit.
            asserts.assertEquals((await upsert()).data, [
              { id: 2, u: 'b', e: 'y', n: 99 },
            ]);
            return;
          }
          const e = await asserts.assertRejects(upsert, EngineError);
          asserts.assertEquals(e.code, 'QUERY_EXECUTION_FAILED');
          // The write is rolled back with the read-back.
          const left = await engine.execute({
            sql: `SELECT * FROM ${t} ORDER BY id`,
          });
          asserts.assertEquals(left.data, [
            { id: 1, u: 'a', e: 'x', n: 1 },
            { id: 2, u: 'b', e: 'y', n: 2 },
          ]);
        },
      );
    });

    it('UPSERT that hits the primary key returns that row, whatever the conflict keys', async () => {
      await withTable(
        '(id INT PRIMARY KEY, e VARCHAR(5) UNIQUE, n INT)',
        async (engine, t) => {
          await engine.execute({ sql: `INSERT INTO ${t} VALUES (1, 'x', 1)` });
          const r = await engine.upsert({
            type: 'UPSERT',
            table: t,
            columns: ['id', 'e', 'n'],
            data: { id: 1, e: 'z', n: 2 },
            conflictKeys: ['@e'],
            updateOnConflict: ['@n'],
          });
          asserts.assertEquals(r.data, [{ id: 1, e: 'x', n: 2 }]);
        },
      );
    });

    it('UPSERT is refused on MySQL before writing when a unique key the row leaves out can still conflict', async () => {
      await withTable(
        '(id INT AUTO_INCREMENT PRIMARY KEY, code VARCHAR(5) UNIQUE, ' +
          "slug VARCHAR(5) NOT NULL DEFAULT 's' UNIQUE)",
        async (engine, t) => {
          const upsert = () =>
            engine.upsert({
              type: 'UPSERT',
              table: t,
              columns: ['id', 'code', 'slug'],
              data: { code: 'a' },
              conflictKeys: ['@code'],
            });
          if (flavour !== 'mysql') {
            asserts.assertEquals((await upsert()).data, [
              { id: 1, code: 'a', slug: 's' },
            ]);
            return;
          }
          const e = await asserts.assertRejects(upsert, EngineError);
          asserts.assertEquals(e.code, 'UNSUPPORTED_OPERATION');
          const left = await engine.execute({ sql: `SELECT * FROM ${t}` });
          asserts.assertEquals(left.data, []);
        },
      );
    });

    it('UPSERT finds the row the column collation matched, accents aside', async () => {
      await withTable(
        '(code VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ' +
          'PRIMARY KEY, hits INT)',
        async (engine, t) => {
          await engine.execute({
            sql: `INSERT INTO ${t} VALUES ('résumé', 1)`,
          });
          const r = await engine.upsert({
            type: 'UPSERT',
            table: t,
            columns: ['code', 'hits'],
            data: { code: 'resume', hits: 5 },
            conflictKeys: ['@code'],
          });
          asserts.assertEquals(r.data, [{ code: 'résumé', hits: 5 }]);
        },
      );
    });

    it('INSERT numbers an AUTO_INCREMENT id of 0, unless sql_mode has NO_AUTO_VALUE_ON_ZERO', async () => {
      await withTable(
        '(id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(10))',
        async (engine, t) => {
          const insert = (data: Query<'INSERT'>['data'], tx?: string) =>
            engine.insert({
              type: 'INSERT',
              table: t,
              columns: ['id', 'name'],
              data,
            }, tx);
          asserts.assertEquals(
            (await insert([{ id: 0, name: 'a' }, { name: 'b' }])).data,
            [{ id: 1, name: 'a' }, { id: 2, name: 'b' }],
          );
          const kept = await engine.transaction(async (tx) => {
            const set = (sql: string) =>
              engine.execute({ sql, transactionId: tx.id });
            await set('SET @tundra_mode = @@SESSION.sql_mode');
            await set(
              "SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',NO_AUTO_VALUE_ON_ZERO')",
            );
            try {
              // Left out, the id would be DEFAULT: 0 in this mode.
              return (await insert([{ id: 0, name: 'c' }, {
                id: null,
                name: 'd',
              }], tx.id)).data;
            } finally {
              await set('SET SESSION sql_mode = @tundra_mode');
            }
          });
          asserts.assertEquals(kept, [
            { id: 0, name: 'c' },
            { id: 3, name: 'd' },
          ]);
        },
      );
    });
  },
});

describe({
  name: 'drivers.MariaEngine pool.maxIdle',
  ignore: !mariaAvailable,
  fn: () => {
    it('maxIdle 0 closes each connection on release and still serves the next query', async () => {
      const engine = new MariaEngine('maria-max-idle', {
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
  name: 'drivers.MariaEngine server-closed connection',
  ignore: !mariaAvailable,
  fn: () => {
    const connectionId = async (
      on: { execute: MariaEngine['execute'] },
    ): Promise<unknown> =>
      (await on.execute({ sql: 'SELECT CONNECTION_ID() AS id' })).data[0]!.id;

    it('KILL on an idle pooled connection removes it, and the next query runs on a new one', async () => {
      const engine = new MariaEngine('maria-killed-idle', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 2 },
      });
      const killer = new MariaEngine('maria-killer', TEST_CONFIG);
      try {
        const id = await connectionId(engine);
        await killer.execute({ sql: `KILL ${id}` });
        await until(() => engine.poolStats.total === 0);
        asserts.assertNotEquals(await connectionId(engine), id);
      } finally {
        await engine.disconnect();
        await killer.disconnect();
      }
    });

    it('KILL on a connection idle inside a transaction fails its next statement and frees the slot', async () => {
      const engine = new MariaEngine('maria-killed-tx', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 1 },
      });
      const killer = new MariaEngine('maria-killer', TEST_CONFIG);
      try {
        const tx = await engine.transaction();
        const id = await connectionId(tx);
        await killer.execute({ sql: `KILL ${id}` });
        await until(() => engine.poolStats.total === 0);
        const e = await asserts.assertRejects(
          () => tx.execute({ sql: 'SELECT 1' }),
          EngineError,
        );
        asserts.assertEquals(
          [e.code, e.context.driverCode],
          ['CONNECTION_LOST', 'ER_CMD_CONNECTION_CLOSED'],
        );
        await tx.rollback();
        asserts.assertNotEquals(await connectionId(engine), id);
      } finally {
        await engine.disconnect();
        await killer.disconnect();
      }
    });

    it('wait_timeout inside a transaction fails its next statement with CONNECTION_LOST, and the next query runs', async () => {
      const engine = new MariaEngine('maria-wait-timeout-tx', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 1 },
      });
      try {
        const tx = await engine.transaction();
        await tx.execute({ sql: 'SET SESSION wait_timeout = 1' });
        await new Promise((r) => setTimeout(r, 2500));
        const e = await asserts.assertRejects(
          () => tx.execute({ sql: 'SELECT 1' }),
          EngineError,
        );
        asserts.assertEquals(e.code, 'CONNECTION_LOST');
        await tx.rollback();
        const r = await engine.execute({ sql: 'SELECT 1 AS v' });
        asserts.assertEquals(r.data.length, 1);
      } finally {
        await engine.disconnect();
      }
    });

    it('KILL under a running statement fails it with CONNECTION_LOST, and the next query runs', async () => {
      const engine = new MariaEngine('maria-killed-busy', {
        ...TEST_CONFIG,
        pool: { min: 0, max: 1 },
      });
      const killer = new MariaEngine('maria-killer', TEST_CONFIG);
      try {
        const id = await connectionId(engine);
        const running = engine.execute({ sql: 'SELECT SLEEP(5)' });
        // The kill can reject `running` before the assertion awaits it.
        running.catch(() => {});
        await new Promise((r) => setTimeout(r, 300));
        await killer.execute({ sql: `KILL ${id}` });
        const e = await asserts.assertRejects(() => running, EngineError);
        asserts.assertEquals(
          [e.code, e.context.driverCode],
          ['CONNECTION_LOST', 'ER_SOCKET_UNEXPECTED_CLOSE'],
        );
        asserts.assertNotEquals(await connectionId(engine), id);
      } finally {
        await engine.disconnect();
        await killer.disconnect();
      }
    });
  },
});

describe('drivers.MariaEngine connectTimeoutMs (no DB)', () => {
  it('fails CONNECTION_FAILED at connectTimeoutMs when the server never sends its greeting', async () => {
    const server = await fakeServer();
    const engine = new MariaEngine('maria-silent', {
      host: '127.0.0.1',
      port: server.port,
      database: 'app',
      username: 'app',
      // Under the connector's own 1000 ms default, so only a passed-through
      // value can fail this fast.
      connectTimeoutMs: 100,
    });
    try {
      const start = Date.now();
      const error = await asserts.assertRejects(
        () => within(2000, engine.connect()),
        EngineError,
      );
      asserts.assertEquals(error.code, 'CONNECTION_FAILED');
      asserts.assert(Date.now() - start < 900, `${Date.now() - start}ms`);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });

  it('hands the connector a 10 s connectTimeout by default', () => {
    const engine = new MariaEngine('maria-default-timeout', {
      host: '127.0.0.1',
      database: 'app',
      username: 'app',
    });
    const config = (engine as unknown as {
      __buildMariaConfig(): Record<string, unknown>;
    }).__buildMariaConfig();
    asserts.assertEquals(config.connectTimeout, 10_000);
  });
});

describe('drivers.MariaEngine server-closed connection (no DB)', () => {
  const engineOn = (port: number) =>
    new MariaEngine('maria-dropped', {
      host: '127.0.0.1',
      port,
      database: 'app',
      username: 'app',
      pool: { min: 0, max: 1 },
    });
  const logins = (statements: string[]) =>
    statements.filter((sql) => sql.startsWith('SET time_zone')).length;

  it('removes an idle pooled connection the server closes, and runs the next query on a new one', async () => {
    const server = await fakeMariaServer();
    const engine = engineOn(server.port);
    try {
      await engine.execute({ sql: 'SELECT 1' });
      asserts.assertEquals(engine.poolStats.idle, 1);
      server.drop();
      await until(() => engine.poolStats.total === 0);
      await engine.execute({ sql: 'SELECT 2' });
      asserts.assertEquals(logins(server.statements), 2);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });

  it('frees the slot of a connection the server closes inside a transaction', async () => {
    const server = await fakeMariaServer();
    const engine = engineOn(server.port);
    try {
      const tx = await engine.transaction();
      server.drop();
      await until(() => engine.poolStats.total === 0);
      const e = await asserts.assertRejects(
        () => tx.execute({ sql: 'SELECT 1' }),
        EngineError,
      );
      asserts.assertEquals(e.code, 'CONNECTION_LOST');
      await tx.rollback();
      await engine.execute({ sql: 'SELECT 2' });
      asserts.assertEquals(logins(server.statements), 2);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });
});

describe('drivers.MariaEngine undecodable value (no DB)', () => {
  it('fails the statement and runs the next one on the same connection', async () => {
    const server = await fakeMariaServer(undefined, {
      'SELECT bad;': '[{"v": \\u0001}]',
      'SELECT good;': '[{"v": 1}]',
    });
    const engine = new MariaEngine('maria-undecodable', {
      host: '127.0.0.1',
      port: server.port,
      database: 'app',
      username: 'app',
      pool: { min: 0, max: 1 },
    });
    const logins = () =>
      server.statements.filter((sql) => sql.startsWith('SET time_zone'))
        .length;
    try {
      const e = await asserts.assertRejects(
        () => within(2000, engine.execute({ sql: 'SELECT bad' })),
        EngineError,
      );
      asserts.assertEquals(e.code, 'QUERY_EXECUTION_FAILED');
      asserts.assertStringIncludes(
        e.message,
        'column `j` could not be decoded',
      );
      // mariadb 3.5.6 fails it with its own SqlError, older a SyntaxError.
      asserts.assertInstanceOf(e.cause, Error);
      const r = await engine.execute({ sql: 'SELECT good' });
      asserts.assertEquals(r.data, [{ j: [{ v: 1 }] }]);
      asserts.assertEquals(logins(), 1);
    } finally {
      await engine.disconnect();
      server.close();
    }
  });
});

const COM_PING = 0x0e;

describe('drivers.MariaEngine server flavour (no DB)', () => {
  const users: Query<'INSERT'> = {
    type: 'INSERT',
    table: 'users',
    columns: ['id', 'name'],
    data: { id: 1, name: 'Ada' },
  };
  /** The statements the engine sends, the connector's own left out. */
  const statementsOf = async (version: string) => {
    const server = await fakeMariaServer(undefined, {}, version);
    const engine = new MariaEngine('maria-flavour', {
      host: '127.0.0.1',
      port: server.port,
      database: 'app',
      username: 'app',
      pool: { min: 0, max: 1 },
    });
    try {
      asserts.assertEquals(engine.Flavour, undefined);
      await engine.insert(users);
      await engine.createTable({
        type: 'CREATE_TABLE',
        table: 'tokens',
        columns: { id: { type: 'UUID' } },
      });
      await engine.createIndex({
        type: 'CREATE_INDEX',
        table: 'users',
        index: 'users_name',
        columns: ['@name'],
        ifNotExists: true,
      });
      return {
        flavour: engine.Flavour,
        statements: server.statements.filter((sql) =>
          !/^(SET |START TRANSACTION$)/.test(sql)
        ),
        pings: server.commands.filter((c) => c === COM_PING).length,
      };
    } finally {
      await engine.disconnect();
      server.close();
    }
  };

  it('writes MariaDB SQL to a MariaDB server', async () => {
    const { flavour, statements, pings } = await statementsOf(
      '5.5.5-11.8.0-MariaDB',
    );
    asserts.assertEquals(flavour, 'mariadb');
    // The flavour is read from the connection the INSERT opens.
    asserts.assertEquals(pings, 0);
    asserts.assertEquals(statements, [
      "INSERT INTO `users` (`id`, `name`) VALUES (1, 'Ada') RETURNING `id`, `name`;",
      'CREATE TABLE `tokens` (`id` UUID);',
      'CREATE INDEX IF NOT EXISTS `users_name` ON `users` (`name`);',
    ]);
  });

  it('writes MySQL SQL to a MySQL server, from its first statement', async () => {
    const { flavour, statements } = await statementsOf('8.4.0');
    asserts.assertEquals(flavour, 'mysql');
    // The INSERT's table is looked up first; the fake server reports no
    // such table, so no row is read back. The index name is looked up too.
    asserts.assertEquals(statements.map((sql) => sql.slice(0, 26)), [
      "SELECT 'c' AS kind, COLUMN",
      'INSERT INTO `users` (`id`,',
      'CREATE TABLE `tokens` (`id',
      'SELECT 1 AS found FROM inf',
      'CREATE INDEX `users_name` ',
    ]);
    asserts.assertEquals(
      statements[1],
      "INSERT INTO `users` (`id`, `name`) VALUES (1, 'Ada');",
    );
    asserts.assertEquals(
      statements[2],
      'CREATE TABLE `tokens` (`id` CHAR(36));',
    );
    asserts.assertEquals(
      statements[4],
      'CREATE INDEX `users_name` ON `users` (`name`);',
    );
  });
});
