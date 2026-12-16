/**
 * @fileoverview MariaDB / MySQL driver engine wrapping `npm:mariadb`.
 *
 * The MySQL/MariaDB wire protocol is messy enough (capability flags, multiple
 * auth plugins, version-dependent quirks) that we wrap a battle-tested package
 * rather than reimplement. We use `createConnection` (per-connection) and let
 * `BaseEngine`'s pool own the lifecycle — no double-pooling.
 *
 * Named parameters via `:name:` are rewritten to `:name` (single colon) by
 * `SQLEngine._standardizeQuery`; the underlying driver consumes that natively
 * because we pass `namedPlaceholders: true`.
 *
 * @module
 *
 * @example
 * ```typescript
 * import { MariaEngine } from '@tundralibs/drivers/maria';
 *
 * const engine = new MariaEngine('app', {
 *   host: '10.1.10.3',
 *   port: 3306,
 *   database: 'mysql',
 *   username: 'root',
 *   password: 'mysql',
 * });
 *
 * const result = await engine.execute({
 *   sql: 'SELECT * FROM users WHERE id = :id:',
 *   params: { id: 1 },
 * });
 * ```
 */

import { Buffer } from 'node:buffer';
import {
  type Connection,
  createConnection,
  type FieldInfo,
  type TypeCastFunction,
  type TypeCastNextFunction,
  type TypeCastResult,
} from '$maria';
import type { EventOptionKeys } from '@tundralibs/utils';
import { validateTLS } from '@tundralibs/compat/common';
import { type MariaFlavour, MariaTranslator } from '@tundralibs/oql/translator';
import type { Query } from '@tundralibs/oql/types';
import { SQLEngine } from '../../SQLEngine.ts';
import { CONNECT_TIMEOUT_MS } from '../../deadline.ts';
import { EngineError, type EngineErrorCode } from '../../errors/mod.ts';
import type {
  EngineQuery,
  EngineQueryResult,
  SQLEngineCapabilities,
  SQLEngineEvents,
} from '../../types/mod.ts';
import type { MariaEngineOptions } from './types/mod.ts';

const MARIA_DEFAULTS: Partial<MariaEngineOptions> = {
  port: 3306,
};

/** The codes a refused login or database keeps at connect. */
const LOGIN_CODES: ReadonlySet<string> = new Set([
  'INVALID_AUTH',
  'DATABASE_NOT_FOUND',
  'PERMISSION_DENIED',
]);

/** Column types the server returns as a day or a wall clock. */
const DATE_COLUMN_TYPES: ReadonlySet<string> = new Set([
  'DATE',
  'NEWDATE',
  'DATETIME',
  'TIMESTAMP',
]);

/**
 * What a read-back needs to know of a table: a row per column, with its
 * type, `AUTO_INCREMENT` and whether the server fills it with a value
 * other than NULL when an INSERT leaves it out; a row per part of each
 * unique key, whose column is NULL for an expression; and the session's
 * `sql_mode`.
 */
const TABLE_SQL = "SELECT 'c' AS kind, COLUMN_NAME AS name, " +
  'DATA_TYPE AS type, NUMERIC_PRECISION AS p, NUMERIC_SCALE AS s, ' +
  'DATETIME_PRECISION AS dp, CHARACTER_MAXIMUM_LENGTH AS len, ' +
  "EXTRA AS extra, (IS_NULLABLE = 'NO' OR COLUMN_DEFAULT IS NOT NULL " +
  "OR EXTRA LIKE '%GENERATED') AS filled, NULL AS idx, NULL AS seq, " +
  '@@SESSION.sql_mode AS mode FROM information_schema.COLUMNS ' +
  'WHERE TABLE_SCHEMA = COALESCE(:schema:, DATABASE()) ' +
  "AND TABLE_NAME = :table: UNION ALL SELECT 'k', COLUMN_NAME, NULL, " +
  'NULL, NULL, NULL, NULL, NULL, NULL, INDEX_NAME, SEQ_IN_INDEX, NULL ' +
  'FROM information_schema.STATISTICS ' +
  'WHERE TABLE_SCHEMA = COALESCE(:schema:, DATABASE()) ' +
  'AND TABLE_NAME = :table: AND NON_UNIQUE = 0';

/**
 * The `CAST` that turns a value into what a column of this type stores,
 * for the types whose stored value can differ from the one sent and then
 * no longer equal it: a time of day on a `DATE`, digits past a `DECIMAL`'s
 * scale, the zero bytes that pad a `BINARY(n)`.
 */
const storedAs = (c: Record<string, unknown>): string | undefined => {
  switch (c.type) {
    case 'date':
      return 'DATE';
    case 'datetime':
    case 'timestamp':
      return `DATETIME(${c.dp ?? 0})`;
    case 'time':
      return `TIME(${c.dp ?? 0})`;
    case 'decimal':
      return `DECIMAL(${c.p}, ${c.s})`;
    case 'binary':
      return `BINARY(${c.len})`;
  }
  return undefined;
};

/** An index of that name on the table. */
const INDEX_EXISTS_SQL =
  'SELECT 1 AS found FROM information_schema.STATISTICS ' +
  'WHERE TABLE_SCHEMA = COALESCE(:schema:, DATABASE()) ' +
  'AND TABLE_NAME = :table: AND INDEX_NAME = :index: LIMIT 1';

/** MySQL's `ER_CHECK_CONSTRAINT_VIOLATED`, which the connector has no name for. */
const MYSQL_CHECK_VIOLATED = 3819;

/** An OQL expression value, which the server computes. */
const isExpression = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && !(v instanceof Date) &&
  '$$_expression' in v;

/** The most rows one read-back statement finds; a longer one is slower per row. */
const READ_BACK_ROWS = 500;

/** A MySQL identifier, quoted. */
const quote = (name: string): string => `\`${name.replaceAll('`', '``')}\``;

/**
 * Values the server returned, as one string. Two reads of one stored row
 * give the same string; it is never compared with a value sent.
 */
function storedText(values: readonly unknown[]): string {
  return values.map((v) => {
    if (v === null || v === undefined) return '\u0000';
    if (v instanceof Date) return v.toISOString();
    if (v instanceof Uint8Array) {
      return [...v].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return String(v);
  }).join('\u0001');
}

/**
 * Read a `DATE` / `DATETIME` / `TIMESTAMP` value as UTC — the session runs
 * in UTC, so its wall clock is the UTC clock. `npm:mariadb` would read it
 * in the host's time zone. A value that is not a calendar date (MariaDB's
 * zero date) comes back as the server's text.
 */
function readUtc(
  field: FieldInfo,
  next: TypeCastNextFunction,
): TypeCastResult {
  if (!DATE_COLUMN_TYPES.has(field.type)) return next();
  const text = field.string();
  if (text === null) return null;
  const clock = text.length > 10 ? text.slice(11, 23) : '00:00:00';
  const date = new Date(`${text.slice(0, 10)}T${clock}Z`);
  return Number.isNaN(date.getTime()) ? text : date;
}

/**
 * MariaDB / MySQL engine.
 *
 * Capabilities: transactions, prepared statements, named parameters via
 * `:name:` (rewritten to driver-native `:name`).
 *
 * **TLS:** `ssl: true | { … }` enables TLS via the underlying
 * `npm:mariadb` driver. The engine-only `ssl.enforce` field is
 * **ignored** here — `npm:mariadb` has no plaintext auto-downgrade
 * shim, so a TLS failure always surfaces as `CONNECTION_FAILED`. If
 * you need a fallback path, do it at the deployment layer (separate
 * connect attempts with different `ssl` configs).
 */
export class MariaEngine extends SQLEngine<Connection, MariaEngineOptions> {
  // Typed `string` (not the literal) so wire-compatible alias engines
  // (e.g. PlanetScaleEngine) can override it with their own identity.
  /** `'MARIA'`; alias engines override it with their own identity. */
  public readonly Engine: string = 'MARIA';

  /**
   * Full relational feature set. `parameterReplacement` rewrites `:name:` to
   * the driver's native `:name` form.
   */
  public readonly Capabilities: SQLEngineCapabilities = {
    pooledConnections: true,
    transactions: true,
    preparedStatements: true,
    advisoryLock: true, // GET_LOCK
    inPlaceAlter: true, // MODIFY COLUMN
    referentialActions: true,
    parameterReplacement: { prefix: ':', suffix: '' },
  };

  /**
   * Emits MariaDB/MySQL-dialect SQL; replaced by the `mysql` flavour when
   * the first connection finds a MySQL server.
   */
  protected _translator: MariaTranslator = new MariaTranslator();

  /** Set by the first connection's handshake. */
  private __flavour: MariaFlavour | undefined;

  protected override readonly _timeoutIsQueryTimeout = true;

  /** Connections with a statement on the wire. */
  private readonly __inFlight: WeakSet<Connection> = new WeakSet();

  /**
   * Validates options and defaults `port` to 3306. No connection is opened here.
   *
   * @throws {EngineError} `MISSING_CONFIG_VALUE` if `host`, `database`, or `username` is missing.
   */
  constructor(
    name: string,
    options: EventOptionKeys<MariaEngineOptions, SQLEngineEvents>,
  ) {
    super(name, options, MARIA_DEFAULTS);
    this._requireOptions(['host', 'database', 'username']);
  }

  /**
   * The server this engine talks to: `'mariadb'`, or `'mysql'` for MySQL
   * and other MySQL-compatible servers. Read from the handshake of the
   * first connection the engine opens; `undefined` until then.
   */
  public get Flavour(): MariaFlavour | undefined {
    return this.__flavour;
  }

  //#region OQL surface — MySQL spellings

  // Each method below needs the server's flavour before it translates, so
  // the first call on an engine with no connection yet opens one. A query
  // the translator refuses still throws synchronously, as on every engine.

  /**
   * Run an `INSERT` Query. MySQL has no RETURNING: there the rows are read
   * back by a unique key, in one transaction with the INSERT (the
   * caller's, when `transactionId` is given). See
   * {@link MariaEngine.__writeAndReadBack}.
   *
   * @throws {EngineError} `UNSUPPORTED_OPERATION` on MySQL when a row sets
   *   no unique key and leaves one to the server some way other than
   *   `AUTO_INCREMENT`, before anything runs.
   * @throws {EngineError} `QUERY_EXECUTION_FAILED` on MySQL when a row
   *   written is not found again.
   */
  public override insert<
    R extends Record<string, unknown> = Record<string, unknown>,
  >(q: Query<'INSERT'>, transactionId?: string): Promise<EngineQueryResult<R>> {
    return this.__spelled(() => this._translator.insert(q), () => {
      if (this.__flavour !== 'mysql') return super.insert<R>(q, transactionId);
      this._translator.insert(q);
      return this.__writeAndReadBack<R>(q, transactionId);
    });
  }

  /**
   * Run an `UPSERT` Query. On MySQL each row is read back by every unique
   * key it sets, since `ON DUPLICATE KEY UPDATE` updates the row any of
   * them hits, as for {@link MariaEngine.insert}.
   *
   * @throws {EngineError} `UNSUPPORTED_OPERATION` on MySQL, before
   *   anything runs, when a row sets no unique key, or leaves part of one
   *   to the server some way other than `AUTO_INCREMENT`.
   * @throws {EngineError} `QUERY_EXECUTION_FAILED` on MySQL when a row is
   *   not found again, or matches two stored rows by different keys.
   */
  public override upsert<
    R extends Record<string, unknown> = Record<string, unknown>,
  >(q: Query<'UPSERT'>, transactionId?: string): Promise<EngineQueryResult<R>> {
    return this.__spelled(() => this._translator.upsert(q), () => {
      if (this.__flavour !== 'mysql') return super.upsert<R>(q, transactionId);
      this._translator.upsert(q);
      return this.__writeAndReadBack<R>(q, transactionId);
    });
  }

  /** Run a `CREATE_TABLE` Query, in the server's spelling. */
  public override createTable(
    q: Query<'CREATE_TABLE'>,
    transactionId?: string,
  ): Promise<EngineQueryResult[]> {
    return this.__spelled(
      () => this._translator.createTable(q),
      () => super.createTable(q, transactionId),
    );
  }

  /** Run an `ALTER_TABLE` Query, in the server's spelling. */
  public override alterTable(
    q: Query<'ALTER_TABLE'>,
    transactionId?: string,
  ): Promise<EngineQueryResult[]> {
    return this.__spelled(
      () => this._translator.alterTable(q),
      () => super.alterTable(q, transactionId),
    );
  }

  /**
   * Run a `CREATE_INDEX` Query. MySQL has no `CREATE INDEX IF NOT EXISTS`:
   * with `ifNotExists` the engine looks the index name up on the table
   * first, and creates nothing when it is there, as MariaDB does.
   */
  public override createIndex(
    q: Query<'CREATE_INDEX'>,
    transactionId?: string,
  ): Promise<EngineQueryResult> {
    return this.__spelled(() => this._translator.createIndex(q), () => {
      if (!q.ifNotExists || this.__flavour !== 'mysql') {
        return super.createIndex(q, transactionId);
      }
      const sql = this._translator.createIndex(q);
      return (async () => {
        const found = await this.execute({
          sql: INDEX_EXISTS_SQL,
          params: { schema: q.schema ?? null, table: q.table, index: q.index },
          transactionId,
        });
        if (found.data.length > 0) return { ...found, data: [], count: 0 };
        return await this.execute({ ...sql, transactionId });
      })();
    });
  }

  //#endregion OQL surface — MySQL spellings

  //#region BaseEngine hooks

  /**
   * Open one fresh `mariadb` connection.
   *
   * A connection the server closes while no statement is running on it
   * (`KILL`, `wait_timeout`, a restart) leaves the pool at once. The
   * connector reports that close as an `error` event, and throws it as an
   * uncaught exception when nothing listens.
   *
   * @throws {EngineError} `INVALID_AUTH`, `DATABASE_NOT_FOUND` or
   *   `PERMISSION_DENIED` when the server refuses the login or the
   *   database; `CONNECTION_FAILED` for any other failure.
   */
  protected async _createResource(): Promise<Connection> {
    try {
      const conn = await createConnection(
        this.__buildMariaConfig() as Parameters<typeof createConnection>[0],
      );
      conn.on('error', () => void this._destroy(conn));
      if (this.__flavour === undefined) {
        this.__flavour = conn.info?.isMariaDB() === false ? 'mysql' : 'mariadb';
        if (this.__flavour === 'mysql') {
          this._translator = new MariaTranslator({ flavour: 'mysql' });
        }
      }
      return conn;
    } catch (e) {
      const error = this._wrapDriverError(e, { sql: '' });
      if (LOGIN_CODES.has(error.code)) throw error;
      throw new EngineError('CONNECTION_FAILED', {
        instanceId: this.instanceId,
        reason: error.context.reason,
      }, e as Error);
    }
  }

  /**
   * Close one `mariadb` connection: gracefully (`COM_QUIT`) when it is
   * quiet. With a statement still running on it (a transaction timeout
   * fired under the statement) the graceful close would queue behind that
   * statement and leave its caller waiting, so the socket is torn down
   * instead: the connector rejects the statement and sends the server a
   * `KILL` for it over a short-lived second connection.
   */
  protected async _destroyResource(conn: Connection): Promise<void> {
    if (this.__inFlight.has(conn)) {
      conn.destroy();
      return;
    }
    try {
      await conn.end();
    } catch {
      // already closed — ignore
    }
  }

  /**
   * Liveness check on pool checkout. Prefers the driver's `isValid()` where
   * present and otherwise falls back to a `ping()` round trip; any failure
   * reports dead rather than throwing.
   */
  protected override async _validateResource(
    conn: Connection,
  ): Promise<boolean> {
    try {
      // mariadb's Connection has isValid() in newer versions
      const valid = (conn as { isValid?: () => unknown }).isValid?.();
      if (typeof valid === 'boolean') return valid;
      await conn.ping();
      return true;
    } catch {
      return false;
    }
  }

  /** Round-trips the driver's `ping()`; any failure reports dead. */
  protected async _ping(conn: Connection): Promise<boolean> {
    try {
      await conn.ping();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Build the config passed to `mariadb`'s `createConnection`. The package
   * accepts more options than its type definitions declare (e.g.
   * `supportBigInt`, `decimalAsNumber`), hence the typed-loose record.
   *
   * `program_name` joins the connect attributes the connector already sends
   * on every handshake, so the server shows it in
   * `performance_schema.session_connect_attrs`.
   *
   * `connectTimeout` bounds the connector's dial, TLS, handshake and
   * `initSql` together, as `connectTimeoutMs` promises.
   */
  private __buildMariaConfig(): Record<string, unknown> {
    return {
      host: this._getOption('host'),
      port: this._getOption('port'),
      database: String(this._getOption('database')),
      user: this._getOption('username'),
      password: this._getOption('password'),
      ssl: this.__buildMariaSsl(),
      connectTimeout: this._getOption('connectTimeoutMs') ?? CONNECT_TIMEOUT_MS,
      connectAttributes: {
        program_name: this._getOption('applicationName') ?? this.Name,
      },
      allowPublicKeyRetrieval: this._getOption('allowPublicKeyRetrieval') ??
        false,
      namedPlaceholders: true,
      supportBigInt: true,
      decimalAsNumber: true,
      // Dates travel as UTC both ways, whatever the host's time zone:
      // `_encodeValue` sends the UTC clock and `readUtc` reads it back.
      initSql: "SET time_zone = '+00:00'",
    };
  }

  /**
   * Build the `ssl` value passed to `mariadb`'s `createConnection`.
   *
   * The `mariadb` package's TLS config wants PEM **content**, not file
   * paths. `compat`'s {@link validateTLS} normalises either presentation
   * — inline PEM (`cert` / `key` / `ca`) or file paths (`certFile` /
   * `keyFile` / `caFile`), which are mutually exclusive — to PEM content,
   * which we combine with `rejectUnauthorized` and `servername` (mariadb
   * sends it as SNI and verifies the server as it) and hand to mariadb. The
   * engine-only `enforce` flag is dropped — mariadb has no auto
   * fallback path.
   */
  private __buildMariaSsl():
    | undefined
    | true
    | {
      rejectUnauthorized: boolean;
      cert?: string;
      key?: string;
      ca?: string[];
      servername?: string;
    } {
    const ssl = this._getOption('ssl');
    if (!ssl) return undefined;
    if (ssl === true) return true;

    const validated = validateTLS(ssl);
    return {
      rejectUnauthorized: ssl.rejectUnauthorized !== false,
      cert: validated.cert,
      key: validated.key,
      ca: validated.ca,
      ...(ssl.servername !== undefined && { servername: ssl.servername }),
    };
  }

  //#endregion BaseEngine hooks

  //#region SQLEngine hooks

  /**
   * A `Date` goes to the server as its UTC clock (`YYYY-MM-DD
   * HH:MM:SS.mmm`). The session runs in UTC, so a `TIMESTAMP` column stores
   * that instant and a `DATETIME` / `DATE` column its UTC clock or day.
   *
   * An array is encoded element by element, at any depth: the driver expands
   * it into a comma-separated list and would write a `Date` left inside it in
   * the host's time zone.
   *
   * A `Uint8Array` goes as a `Buffer` over the same bytes. The driver sends
   * only a `Buffer` as bytes, and any other object as its JSON text.
   *
   * @throws {EngineError} `OPERATION_FAILED` for an Invalid Date.
   */
  protected override _encodeValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this._encodeValue(v));
    if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
      return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    if (!(value instanceof Date)) return value;
    if (Number.isNaN(value.getTime())) {
      throw new EngineError('OPERATION_FAILED', {
        instanceId: this.instanceId,
        operation: 'encode Date parameter',
        reason: 'value is an Invalid Date',
      });
    }
    return value.toISOString().slice(0, 23).replace('T', ' ');
  }

  /**
   * Runs the query with named placeholders. A `SELECT` yields the row array
   * and its length; a modification yields no rows and the driver's
   * `affectedRows` as the count.
   *
   * The connector decodes each row inside its socket handler. Before
   * mariadb 3.5.6, a decoder that throws (`JSON.parse` on text that is not
   * JSON) escapes there as an uncaught exception and the statement never
   * settles; from 3.5.6 the connector fails the statement itself and hands
   * the cast that error as the value. Each value is read through a cast
   * that keeps the first such error either way; the connector reads the
   * rest of the result, which leaves the connection in step, and the
   * statement then fails naming the column.
   *
   * @throws {EngineError} `QUERY_EXECUTION_FAILED` when a value the server
   *   sent cannot be decoded, the decoder's error as `cause`: a
   *   `SyntaxError` before mariadb 3.5.6, the connector's `SqlError` from
   *   3.5.6.
   */
  protected async _execute<R extends Record<string, unknown>>(
    query: EngineQuery,
    client: Connection,
  ): Promise<{ data: R[]; count: number }> {
    let undecoded: { column: string; error: unknown } | undefined;
    const typeCast: TypeCastFunction = (field, next) => {
      try {
        const value = readUtc(field, next);
        if (value instanceof Error) {
          undecoded ??= { column: field.name(), error: value };
        }
        return value;
      } catch (error) {
        undecoded ??= { column: field.name(), error };
        return null;
      }
    };
    this.__inFlight.add(client);
    let result: unknown;
    try {
      result = await client.query(
        { sql: query.sql, namedPlaceholders: true, typeCast },
        query.params ?? {},
      );
    } catch (error) {
      if (undecoded === undefined || error !== undecoded.error) throw error;
    } finally {
      this.__inFlight.delete(client);
    }
    if (undecoded !== undefined) {
      const { column, error } = undecoded;
      throw new EngineError('QUERY_EXECUTION_FAILED', {
        instanceId: this.instanceId,
        reason: `column \`${column}\` could not be decoded: ${
          error instanceof Error ? error.message : String(error)
        }`,
        sql: query.sql,
      }, error as Error);
    }
    if (Array.isArray(result)) {
      // SELECT etc. returns Array<row>.
      return { data: result as R[], count: result.length };
    }
    // Modification query: result is OkPacket.
    const ok = result as { affectedRows?: number };
    return { data: [], count: ok.affectedRows ?? 0 };
  }

  /** Begins the transaction on its reserved connection. */
  protected async _beginTransaction(client: Connection): Promise<void> {
    await client.beginTransaction();
  }

  /** Commits the transaction on its reserved connection. */
  protected async _commitTransaction(client: Connection): Promise<void> {
    await client.commit();
  }

  /** Rolls back the transaction on its reserved connection. */
  protected async _rollbackTransaction(client: Connection): Promise<void> {
    await client.rollback();
  }

  /**
   * Maps a MariaDB/MySQL driver error onto the standard engine error codes,
   * retaining `driverCode`, `driverErrno` and `sqlState` in the metadata.
   */
  protected override _wrapDriverError(
    error: unknown,
    query: EngineQuery,
  ): EngineError {
    if (error instanceof EngineError) return error;
    const e = error as {
      code?: string;
      errno?: number;
      sqlState?: string;
      sqlMessage?: string;
      message?: string;
    } & Error;
    const message = e.message ?? String(error);
    const code = _mariaErrorToCode(e);
    const meta: Record<string, unknown> = {
      instanceId: this.instanceId,
      reason: message,
      sql: query.sql,
    };
    if (e.code) meta.driverCode = e.code;
    if (e.errno !== undefined) meta.driverErrno = e.errno;
    if (e.sqlState) meta.sqlState = e.sqlState;
    // The server names the key, constraint, column or table only in its
    // message text.
    const text = e.sqlMessage ?? message;
    if (code === 'DUPLICATE_KEY') {
      const key = /for key '([^']+)'/.exec(text)?.[1];
      if (key !== undefined) meta.constraint = key;
    } else if (code === 'FOREIGN_KEY_VIOLATION' || code === 'CHECK_VIOLATION') {
      // MySQL words a failed CHECK as `Check constraint 'name' is violated`.
      const constraint = /CONSTRAINT `([^`]+)`/.exec(text)?.[1] ??
        /Check constraint '([^']+)'/.exec(text)?.[1];
      if (constraint !== undefined) meta.constraint = constraint;
    } else if (code === 'COLUMN_NOT_FOUND') {
      const column = /Unknown column '([^']+)'/.exec(text)?.[1];
      if (column !== undefined) meta.column = column;
    } else if (code === 'NOT_NULL_VIOLATION') {
      const column = /(?:Column|Field) '([^']+)'/.exec(text)?.[1];
      if (column !== undefined) meta.column = column;
    } else if (code === 'TABLE_NOT_FOUND') {
      const table = /(?:Table|Unknown table) '([^']+)'/.exec(text)?.[1];
      if (table !== undefined) meta.table = table;
    }
    return new EngineError(code, meta as never, e);
  }

  //#endregion SQLEngine hooks

  //#region MySQL read-back

  /**
   * Call `run` once the server's flavour is known. Until then, `validate`
   * translates with the default flavour, so a query the translator refuses
   * throws synchronously, and a connection is opened to read the flavour.
   * When none can be opened, `run` goes ahead and its statement fails on
   * its own.
   */
  private __spelled<T>(
    validate: () => unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    if (this.__flavour !== undefined) return run();
    validate();
    return (async () => {
      if (this._status !== 'READY') await this.connect();
      if (this.__flavour === undefined) {
        // Opening a connection reads the flavour from its handshake, with
        // no round trip of its own, and leaves it idle for the statement.
        try {
          this._release(await this._acquire());
        } catch { /* the statement fails on its own */ }
      }
      return await run();
    })();
  }

  /**
   * MySQL's stand-in for `INSERT … RETURNING`: each row is read back by a
   * unique key it sets, and the server compares the values, with the
   * column's collation, after a `CAST` to what a column of a type in
   * {@link storedAs} stores. A key the server computes from an expression
   * (`UUID()`) is computed first, with {@link MariaTranslator.values}, and
   * written as that value; an `AUTO_INCREMENT` key an INSERT leaves to the
   * server is counted on from `LAST_INSERT_ID()`. The write and the
   * `SELECT … FOR SHARE` that reads the rows back run in one transaction,
   * and the read sees the latest committed rows, not the transaction's
   * snapshot.
   * `ON DUPLICATE KEY UPDATE` updates the row that any unique key hits, so
   * an UPSERT row is read back by every unique key it sets, and one that
   * finds two stored rows is refused: which of them the write changed is
   * unknown. A trigger that changes a key makes the read-back return the
   * row at the key sent.
   * An INSERT row with nothing to find it by, in a table with no unique
   * key or with NULL in each, leaves `data` empty: the INSERT runs as sent.
   *
   * @throws {EngineError} `UNSUPPORTED_OPERATION` before anything runs,
   *   when a row's key is left to the server some other way, or to
   *   `AUTO_INCREMENT` by an UPSERT, or when an UPSERT row leaves part of
   *   a unique key to the server, which could conflict on it.
   * @throws {EngineError} `QUERY_EXECUTION_FAILED` when a written row is
   *   not found again, or two rows are found for it; the write is rolled
   *   back unless the caller's transaction holds it.
   */
  private async __writeAndReadBack<R extends Record<string, unknown>>(
    q: Query<'INSERT'> | Query<'UPSERT'>,
    transactionId: string | undefined,
  ): Promise<EngineQueryResult<R>> {
    if (transactionId !== undefined) {
      return await this.__readBackIn<R>(q, transactionId);
    }
    const { transactionId: _, ...result } = await this.transaction((tx) =>
      this.__readBackIn<R>(q, tx.id)
    );
    return result;
  }

  /** {@link MariaEngine.__writeAndReadBack} inside transaction `tx`. */
  private async __readBackIn<R extends Record<string, unknown>>(
    q: Query<'INSERT'> | Query<'UPSERT'>,
    tx: string,
  ): Promise<EngineQueryResult<R>> {
    const write = (data: Array<Record<string, unknown>>) =>
      this.execute<R>({
        ...(q.type === 'UPSERT'
          ? this._translator.upsert({ ...q, data } as Query<'UPSERT'>)
          : this._translator.insert({ ...q, data } as Query<'INSERT'>)),
        transactionId: tx,
      });
    const rows = (Array.isArray(q.data) ? q.data : [q.data]).map((row) => ({
      ...(row as Record<string, unknown>),
    }));
    const table = await this.__table(q.table, q.schema, tx);
    // No such table: the write fails as it would anyway.
    if (table.columns.size === 0) return await write(rows);
    let time = table.time;
    let isSlow = table.isSlow;
    const spend = (r: EngineQueryResult<Record<string, unknown>>) => {
      time += r.time;
      isSlow ||= r.isSlow;
      return r;
    };
    const insert = q.type === 'INSERT';
    const auto = table.autoIncrement;

    // AUTO_INCREMENT draws a number for NULL, and for 0 or DEFAULT unless
    // sql_mode has NO_AUTO_VALUE_ON_ZERO, where they store 0. A row that
    // leaves the column out, while another row sets it, writes DEFAULT.
    const drawn = new Set<number>();
    if (auto !== undefined) {
      const listed = rows.some((row) => auto in row);
      rows.forEach((row, i) => {
        const v = row[auto];
        const zero = v === 0 || v === 0n || v === '0' ||
          (listed && !(auto in row));
        if (zero && !table.zeroIsAuto) row[auto] = 0;
        else if (zero || v === undefined || v === null) drawn.add(i);
      });
    }

    // The server computes an expression in a unique key once, here, and
    // the row writes the value computed.
    const keyCols = [
      ...new Set(table.unique.flat().filter((c): c is string => c !== null)),
    ];
    const sent: Record<string, unknown> = {};
    rows.forEach((row, i) =>
      keyCols.forEach((col, j) => {
        if (isExpression(row[col])) sent[`k${i}_${j}`] = row[col];
      })
    );
    if (Object.keys(sent).length > 0) {
      const computed = spend(
        await this.execute({
          ...this._translator.values(sent),
          transactionId: tx,
        }),
      ).data[0]!;
      rows.forEach((row, i) =>
        keyCols.forEach((col, j) => {
          if (`k${i}_${j}` in sent) row[col] = computed[`k${i}_${j}`];
        })
      );
    }

    // A unique key a row sets in full, holds NULL in (and so never
    // matches), leaves to a fresh AUTO_INCREMENT number, or leaves to the
    // server some other way: a column default, a generated column, an
    // expression part.
    type Hold = 'set' | 'null' | 'fresh' | 'server';
    const holdOf = (key: Array<string | null>, i: number): Hold => {
      const row = rows[i]!;
      let hold: Hold = 'set';
      for (const col of key) {
        const part: Hold = col === null
          ? 'server'
          : col === auto && drawn.has(i)
          ? (insert ? 'set' : 'fresh')
          : !(col in row)
          ? (table.columns.get(col)?.filled ? 'server' : 'null')
          : row[col] === null || row[col] === undefined
          ? 'null'
          : 'set';
        if (part === 'null') return 'null';
        if (part === 'fresh' || hold === 'fresh') hold = 'fresh';
        else if (part === 'server') hold = 'server';
      }
      return hold;
    };
    const refuse = (operation: string) =>
      new EngineError('UNSUPPORTED_OPERATION', {
        instanceId: this.instanceId,
        operation: `${q.type} into \`${q.table}\` on MySQL ${operation}: ` +
          'MySQL has no RETURNING, and a row is read back by its key',
      });
    const leftOut = (key: Array<string | null>, i: number) => {
      const col = key.find((c) => c === null || !(c in rows[i]!));
      return col === undefined || col === null ? 'an expression' : `\`${col}\``;
    };
    const keysOf = rows.map((_, i) => {
      const holds = table.unique.map((key) => holdOf(key, i));
      const set = table.unique.filter((_, k) => holds[k] === 'set');
      const server = table.unique.find((_, k) => holds[k] === 'server');
      if (server !== undefined && (!insert || set.length === 0)) {
        throw refuse(
          insert
            ? `with no value for key column ${leftOut(server, i)}`
            : `of a row that leaves ${leftOut(server, i)} of a unique key ` +
              'to the server, which could update a row by it',
        );
      }
      // An INSERT row is found by one key, best one it gave a value.
      if (!insert) return set as string[][];
      const given = set.find((key) => !drawn.has(i) || !key.includes(auto!));
      return [(given ?? set[0]) as string[]].filter(Boolean);
    });
    if (keysOf.some((keys) => keys.length === 0)) {
      if (insert) return await write(rows);
      throw refuse('of a row that sets no unique key');
    }

    const written = await write(rows);
    spend(written);

    if (
      insert && [...drawn].some((i) => keysOf[i]![0]!.includes(auto!))
    ) {
      // The first number the INSERT drew is LAST_INSERT_ID(). Each next one
      // follows the counter, which a given value at or past it moves on to
      // the next number of the series.
      const last = spend(
        await this.execute<Record<string, unknown>>({
          sql: 'SELECT LAST_INSERT_ID() AS id, ' +
            '@@auto_increment_increment AS step, ' +
            '@@auto_increment_offset AS start',
          transactionId: tx,
        }),
      ).data[0]!;
      const step = BigInt(last.step as bigint);
      const start = BigInt(last.start as bigint);
      let next = BigInt(last.id as bigint);
      rows.forEach((row, i) => {
        if (drawn.has(i)) {
          row[auto!] = next;
          next += step;
          return;
        }
        const given = String(row[auto!]);
        if (!/^-?\d+$/.test(given) || BigInt(given) < next) return;
        next = BigInt(given) < start
          ? start
          : start + ((BigInt(given) - start) / step + 1n) * step;
      });
    }

    // One SELECT per row and key, each a locking read of one index entry,
    // READ_BACK_ROWS rows to a statement.
    const returned = (q.projection as ReadonlyArray<string> | undefined) ??
      (q.columns as string[]);
    const selected = [...new Set([...returned, ...keyCols])];
    const from = `${selected.map(quote).join(', ')} FROM ${
      q.schema !== undefined ? `${quote(q.schema)}.` : ''
    }${quote(q.table)}`;
    const hits = rows.map(() => new Map<string, Record<string, unknown>>());
    for (let first = 0; first < rows.length; first += READ_BACK_ROWS) {
      const params: Record<string, unknown> = {};
      const reads = rows.slice(first, first + READ_BACK_ROWS).flatMap((
        row,
        at,
      ) =>
        keysOf[first + at]!.map((key) => {
          const where = key.map((col) => {
            const name = `r${at}_${keyCols.indexOf(col)}`;
            params[name] = row[col];
            const cast = table.columns.get(col)?.cast;
            return `${quote(col)} = ${
              cast !== undefined ? `CAST(:${name}: AS ${cast})` : `:${name}:`
            }`;
          });
          return `SELECT ${first + at} AS \`__tundra_row\`, ${from} WHERE ${
            where.join(' AND ')
          } FOR SHARE`;
        })
      );
      const found = spend(
        await this.execute({
          sql: reads.length === 1
            ? reads[0]!
            : reads.map((read) => `(${read})`).join(' UNION ALL '),
          params,
          transactionId: tx,
        }),
      );
      // A stored row read by two keys is one row.
      for (const hit of found.data) {
        hits[Number(hit.__tundra_row)]!.set(
          storedText(selected.map((c) => hit[c])),
          hit,
        );
      }
    }
    const data = rows.map((_, i) => {
      const [hit, ...more] = hits[i]!.values();
      if (hit === undefined || more.length > 0) {
        const keys = keysOf[i]!.map((key) => `(${key.join(', ')})`).join(
          ', ',
        );
        throw new EngineError('QUERY_EXECUTION_FAILED', {
          instanceId: this.instanceId,
          reason: hit === undefined
            ? `a row written to \`${q.table}\` was not found again by its ` +
              `key ${keys}`
            : `a row upserted into \`${q.table}\` matches ${
              more.length + 1
            } rows by its unique keys ${keys}, and MySQL does not say ` +
              'which one the write changed',
          sql: written.query.sql,
        });
      }
      return Object.fromEntries(returned.map((c) => [c, hit[c]])) as R;
    });
    return { ...written, data, count: data.length, time, isSlow };
  }

  /**
   * The table's columns and unique keys, `PRIMARY` first, as
   * {@link TABLE_SQL} reads them, and whether a 0 draws an
   * `AUTO_INCREMENT` number.
   */
  private async __table(
    table: string,
    schema: string | undefined,
    tx: string,
  ): Promise<{
    columns: Map<string, { cast: string | undefined; filled: boolean }>;
    unique: Array<Array<string | null>>;
    autoIncrement?: string;
    zeroIsAuto: boolean;
    time: number;
    isSlow: boolean;
  }> {
    const r = await this.execute<Record<string, unknown>>({
      sql: TABLE_SQL,
      params: { schema: schema ?? null, table },
      transactionId: tx,
    });
    const columns = new Map<
      string,
      { cast: string | undefined; filled: boolean }
    >();
    const keys = new Map<string, Array<string | null>>();
    let autoIncrement: string | undefined;
    let mode = '';
    for (const row of r.data) {
      if (row.kind === 'c') {
        const name = String(row.name);
        columns.set(name, {
          cast: storedAs(row),
          filled: Number(row.filled) === 1,
        });
        if (/auto_increment/i.test(String(row.extra))) autoIncrement = name;
        mode = String(row.mode);
        continue;
      }
      const parts = keys.get(String(row.idx)) ?? [];
      parts[Number(row.seq) - 1] = row.name === null ? null : String(row.name);
      keys.set(String(row.idx), parts);
    }
    return {
      columns,
      unique: [...keys]
        .sort(([a], [b]) => Number(b === 'PRIMARY') - Number(a === 'PRIMARY'))
        .map(([, parts]) => parts),
      ...(autoIncrement !== undefined ? { autoIncrement } : {}),
      zeroIsAuto: !mode.split(',').includes('NO_AUTO_VALUE_ON_ZERO'),
      time: r.time,
      isSlow: r.isSlow,
    };
  }

  //#endregion MySQL read-back
}

/**
 * Map a MariaDB / MySQL error to one of our standardized engine codes.
 *
 * References:
 * - https://mariadb.com/kb/en/mariadb-error-codes/
 * - https://dev.mysql.com/doc/mysql-errors/8.0/en/server-error-reference.html
 */
function _mariaErrorToCode(
  e: { code?: string; errno?: number },
): EngineErrorCode {
  if (e.errno === MYSQL_CHECK_VIOLATED) return 'CHECK_VIOLATION';
  switch (e.code) {
    case 'ER_ACCESS_DENIED_ERROR':
    case 'ER_PASSWORD_NOT_ALLOWED':
      return 'INVALID_AUTH';
    case 'ER_DBACCESS_DENIED_ERROR':
    case 'ER_SPECIFIC_ACCESS_DENIED_ERROR':
    case 'ER_TABLEACCESS_DENIED_ERROR':
    case 'ER_COLUMNACCESS_DENIED_ERROR':
      return 'PERMISSION_DENIED';
    case 'ER_BAD_DB_ERROR':
    case 'ER_NO_DB_ERROR':
      return 'DATABASE_NOT_FOUND';
    case 'ER_NO_SUCH_TABLE':
    case 'ER_UNKNOWN_TABLE':
      return 'TABLE_NOT_FOUND';
    case 'ER_BAD_FIELD_ERROR':
      return 'COLUMN_NOT_FOUND';
    case 'ER_DUP_ENTRY':
    case 'ER_DUP_KEY':
    case 'ER_DUP_UNIQUE':
      return 'DUPLICATE_KEY';
    case 'ER_NO_REFERENCED_ROW':
    case 'ER_NO_REFERENCED_ROW_2':
    case 'ER_ROW_IS_REFERENCED':
    case 'ER_ROW_IS_REFERENCED_2':
      return 'FOREIGN_KEY_VIOLATION';
    case 'ER_BAD_NULL_ERROR':
    case 'ER_NO_DEFAULT_FOR_FIELD':
      return 'NOT_NULL_VIOLATION';
    case 'ER_CHECK_CONSTRAINT_VIOLATED':
    case 'ER_CONSTRAINT_FAILED':
      return 'CHECK_VIOLATION';
    case 'ER_PARSE_ERROR':
    case 'ER_SYNTAX_ERROR':
      return 'SYNTAX_ERROR';
    case 'ER_LOCK_DEADLOCK':
      return 'DEADLOCK';
    case 'ER_LOCK_WAIT_TIMEOUT':
      return 'LOCK_TIMEOUT';
    case 'ER_QUERY_TIMEOUT':
    case 'ER_STATEMENT_TIMEOUT':
      return 'QUERY_TIMEOUT';
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'EPIPE':
    case 'ER_SERVER_SHUTDOWN':
    case 'ER_CONNECTION_KILLED':
    // The connector's: the socket closed under a statement, which may have
    // run, or a statement was refused on a closed connection, unsent.
    case 'ER_SOCKET_UNEXPECTED_CLOSE':
    case 'ER_CMD_CONNECTION_CLOSED':
      return 'CONNECTION_LOST';
    default:
      return 'QUERY_EXECUTION_FAILED';
  }
}
