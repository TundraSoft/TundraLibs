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
import { MariaTranslator } from '@tundralibs/oql/translator';
import { SQLEngine } from '../../SQLEngine.ts';
import { CONNECT_TIMEOUT_MS } from '../../deadline.ts';
import { EngineError, type EngineErrorCode } from '../../errors/mod.ts';
import type {
  EngineQuery,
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

  /** Emits MariaDB/MySQL-dialect SQL. */
  protected readonly _translator: MariaTranslator = new MariaTranslator();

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
   * The connector decodes each row inside its socket handler, where a
   * decoder that throws (`JSON.parse` on text that is not JSON) escapes as
   * an uncaught exception and the statement never settles. Each value is
   * read through a cast that keeps the first such error instead; the
   * connector reads the rest of the result, which leaves the connection
   * in step, and the statement then fails.
   *
   * @throws {EngineError} `QUERY_EXECUTION_FAILED` when a value the server
   *   sent cannot be decoded, the decoder's error as `cause`.
   */
  protected async _execute<R extends Record<string, unknown>>(
    query: EngineQuery,
    client: Connection,
  ): Promise<{ data: R[]; count: number }> {
    let undecoded: { column: string; error: unknown } | undefined;
    const typeCast: TypeCastFunction = (field, next) => {
      try {
        return readUtc(field, next);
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
      const constraint = /CONSTRAINT `([^`]+)`/.exec(text)?.[1];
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
