/**
 * @fileoverview Tests for the connection wrapper that reads ahead.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { Connection } from '@tundralibs/compat/net';
import { ReadAheadConnection } from './ReadAheadConnection.ts';

type Item = Uint8Array | Error | null;

/** A socket the test feeds: a `read()` takes the next item, or waits for it. */
class FakeSocket implements Connection {
  /** `ref` and `unref` calls, in order. */
  public readonly refs: string[] = [];
  /** Items read so far. */
  public taken = 0;
  private readonly __items: Item[] = [];
  private __reader: PromiseWithResolvers<void> | undefined;

  public feed(...items: Item[]): void {
    this.__items.push(...items);
    this.__reader?.resolve();
  }

  public async read(): Promise<Uint8Array | null> {
    if (this.__reader) throw new Error('two reads at once');
    if (this.__items.length === 0) {
      this.__reader = Promise.withResolvers();
      await this.__reader.promise;
      this.__reader = undefined;
    }
    this.taken++;
    const item = this.__items.shift()!;
    if (item instanceof Error) throw item;
    return item;
  }

  public write(data: Uint8Array | string): Promise<number> {
    return Promise.resolve(data.length);
  }

  public close(): void {}

  public ref(): void {
    this.refs.push('ref');
  }

  public unref(): void {
    this.refs.push('unref');
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);
/** One macrotask, so every read that can finish has. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('drivers.ReadAheadConnection', () => {
  for (
    const [name, end] of [['a close', null], [
      'an error',
      new Error('reset'),
    ]] as const
  ) {
    it(`reports ${name} nobody was reading for, and still delivers what came before it`, async () => {
      const socket = new FakeSocket();
      const conn = new ReadAheadConnection(socket);
      await settle();
      asserts.assertStrictEquals(conn.ended, false);

      socket.feed(bytes('FATAL'), bytes('bye'), end);
      await settle();
      asserts.assertStrictEquals(conn.ended, true);
      asserts.assertEquals(await conn.read(), bytes('FATAL'));
      asserts.assertEquals(await conn.read(), bytes('bye'));
      for (const _again of [1, 2]) {
        const outcome = await conn.read().catch((e: unknown) => e);
        asserts.assertStrictEquals(outcome, end);
      }
    });

    it(`a waiting read gets the next chunk, then ${name}`, async () => {
      const socket = new FakeSocket();
      const conn = new ReadAheadConnection(socket);
      const first = conn.read();
      await settle();
      socket.feed(bytes('reply'));
      asserts.assertEquals(await first, bytes('reply'));

      const last = conn.read().catch((e: unknown) => e);
      await settle();
      socket.feed(end);
      asserts.assertStrictEquals(await last, end);
    });
  }

  it('stops reading at 64 KiB unread, and goes on once a chunk is taken', async () => {
    const chunk = new Uint8Array(32 * 1024);
    const socket = new FakeSocket();
    const conn = new ReadAheadConnection(socket);
    socket.feed(chunk, chunk, chunk, null);
    await settle();
    asserts.assertStrictEquals(socket.taken, 2);

    await conn.read();
    await settle();
    asserts.assertStrictEquals(socket.taken, 3);
    asserts.assertStrictEquals(conn.ended, false);

    await conn.read();
    await settle();
    asserts.assertStrictEquals(conn.ended, true);
    asserts.assertStrictEquals(await conn.read(), chunk);
    asserts.assertStrictEquals(await conn.read(), null);
  });

  /** The `ref` and `unref` calls through one wait and one read with no wait. */
  const refsOf = async () => {
    const socket = new FakeSocket();
    const conn = new ReadAheadConnection(socket);
    const seen = [[...socket.refs]];
    const waiting = conn.read();
    seen.push([...socket.refs]);
    socket.feed(bytes('a'), bytes('b'));
    await waiting;
    seen.push([...socket.refs]);
    await conn.read();
    seen.push([...socket.refs]);
    return seen;
  };

  it({
    name: 'keeps a Deno process running only while a read waits',
    bun: false,
    node: false,
    fn: async () => {
      asserts.assertEquals(await refsOf(), [
        ['unref'],
        ['unref', 'ref'],
        ['unref', 'ref', 'unref'],
        ['unref', 'ref', 'unref'],
      ]);
    },
  });

  it({
    name: 'leaves ref and unref alone on Bun and Node',
    deno: false,
    fn: async () => {
      asserts.assertEquals(await refsOf(), [[], [], [], []]);
    },
  });
});
