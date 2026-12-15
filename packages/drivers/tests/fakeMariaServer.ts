/**
 * A local server that speaks enough of the MySQL protocol for `npm:mariadb`
 * to log in and run statements: it accepts any login and answers every
 * command with an OK packet, so a `SELECT` yields no rows, unless the
 * server was given a row for it.
 *
 * @module
 */

import type { Connection } from '@tundralibs/compat/net';
import { fakeServer } from './fakeServer.ts';

/** A running {@link fakeMariaServer}. */
export type FakeMariaServer = {
  port: number;
  /** The text of every statement received, in order. */
  statements: string[];
  /** The command byte of every packet after the login, in order. */
  commands: number[];
  /** Close every open connection from the server side, as `KILL` does. */
  drop(): void;
  /** Close the listener and every connection. */
  close(): void;
};

const COM_QUERY = 0x03;

/** Frame `payload` as one protocol packet. */
function packet(sequence: number, payload: number[]): Uint8Array {
  const size = payload.length;
  return new Uint8Array([
    size & 0xff,
    (size >> 8) & 0xff,
    (size >> 16) & 0xff,
    sequence,
    ...payload,
  ]);
}

const text = (value: string): number[] => [...new TextEncoder().encode(value)];

/** Protocol 10 greeting offering `mysql_native_password`. */
const greeting = (version: string) =>
  packet(0, [
    10,
    ...text(version),
    0,
    ...[1, 0, 0, 0], // thread id
    ...text('12345678'), // scramble, first part
    0,
    ...[0x09, 0x82], // LONG_PASSWORD, CONNECT_WITH_DB, PROTOCOL_41, SECURE_CONNECTION
    33, // utf8
    ...[2, 0], // autocommit
    ...[0x18, 0x00], // PLUGIN_AUTH, CONNECT_ATTRS
    21,
    ...new Array(10).fill(0),
    ...text('123456789012'), // scramble, second part
    0,
    ...text('mysql_native_password'),
    0,
  ]);

/** OK: no rows affected, no insert id, autocommit, no warnings. */
const ok = (sequence: number) => packet(sequence, [0, 0, 0, 2, 0, 0, 0]);

/** A length-encoded string of under 251 bytes. */
const lenenc = (value: string): number[] => {
  const bytes = text(value);
  return [bytes.length, ...bytes];
};

/** EOF: no warnings, autocommit. */
const EOF = [0xfe, 0, 0, 2, 0];

/** A result set of one row whose one column, `j`, is typed `JSON`. */
function jsonRow(sequence: number, value: string): Uint8Array {
  return new Uint8Array([
    ...packet(sequence + 1, [1]),
    ...packet(sequence + 2, [
      ...lenenc('def'),
      ...lenenc(''),
      ...lenenc(''),
      ...lenenc(''),
      ...lenenc('j'),
      ...lenenc(''),
      0x0c,
      ...[33, 0], // utf8
      ...[0xff, 0xff, 0xff, 0xff], // length
      245, // JSON
      ...[0, 0], // flags
      0, // decimals
      ...[0, 0],
    ]),
    ...packet(sequence + 3, EOF),
    ...packet(sequence + 4, lenenc(value)),
    ...packet(sequence + 5, EOF),
  ]);
}

/**
 * Start the server on a free port. A statement matching `silent` is never
 * answered, like one the database is still running. A statement that is a
 * key of `json` returns one row whose `JSON` column `j` holds that key's
 * text, which need not be valid JSON. `version` is the server version the
 * greeting announces: a MariaDB one by default.
 */
export async function fakeMariaServer(
  silent?: RegExp,
  json: Record<string, string> = {},
  version = '5.5.5-10.11.0-MariaDB',
): Promise<FakeMariaServer> {
  const statements: string[] = [];
  const commands: number[] = [];
  const open = new Set<Connection>();
  const server = await fakeServer(async (conn) => {
    open.add(conn);
    try {
      await conn.write(greeting(version));
      let buffered = new Uint8Array(0);
      let loggedIn = false;
      for (;;) {
        const chunk = await conn.read();
        if (chunk === null) return;
        buffered = new Uint8Array([...buffered, ...chunk]);
        while (buffered.length >= 4) {
          const size = buffered[0]! | (buffered[1]! << 8) |
            (buffered[2]! << 16);
          if (buffered.length < 4 + size) break;
          const sequence = buffered[3]!;
          const payload = buffered.slice(4, 4 + size);
          buffered = buffered.slice(4 + size);
          if (loggedIn) commands.push(payload[0]!);
          if (loggedIn && payload[0] === COM_QUERY) {
            const sql = new TextDecoder().decode(payload.slice(1));
            statements.push(sql);
            if (silent?.test(sql)) continue;
            if (Object.hasOwn(json, sql)) {
              await conn.write(jsonRow(sequence, json[sql]!));
              continue;
            }
          }
          loggedIn = true;
          await conn.write(ok(sequence + 1));
        }
      }
    } finally {
      open.delete(conn);
    }
  });
  return {
    port: server.port,
    statements,
    commands,
    drop() {
      for (const conn of open) {
        try {
          conn.close();
        } catch { /* already closed */ }
      }
    },
    close: () => server.close(),
  };
}
