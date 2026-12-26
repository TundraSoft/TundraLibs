import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { Connection } from '@tundralibs/compat';
import { RedisConnection } from './RedisConnection.ts';
import { EngineError } from '../../errors/mod.ts';

/** A socket whose write or read rejects, or whose read ends, the way a dropped peer does. */
class FailingSocket implements Connection {
  closes = 0;
  constructor(private readonly __fails: 'write' | 'read' | 'eof') {}
  read(): Promise<Uint8Array | null> {
    if (this.__fails === 'eof') return Promise.resolve(null);
    return Promise.reject(new Error('read ECONNRESET'));
  }
  write(data: Uint8Array | string): Promise<number> {
    if (this.__fails === 'write') {
      return Promise.reject(
        new Error('This socket has been ended by the other party'),
      );
    }
    return Promise.resolve(data.length);
  }
  close(): void {
    this.closes++;
  }
}

describe('drivers.redis.RedisConnection on a dropped socket', () => {
  for (
    const [fails, cause] of [
      ['write', 'This socket has been ended by the other party'],
      ['read', 'read ECONNRESET'],
    ] as const
  ) {
    it(`a ${fails} that rejects is CONNECTION_LOST with the transport error as cause`, async () => {
      const conn = new RedisConnection(new FailingSocket(fails), 1024, 'R::t');
      conn.markReady();
      const e = await asserts.assertRejects(
        () => conn.send(['GET', 'k']),
        EngineError,
      );
      asserts.assertEquals(e.code, 'CONNECTION_LOST');
      asserts.assertEquals((e.cause as Error).message, cause);
      asserts.assertEquals(conn.closed, true);
    });

    it(`a ${fails} that rejects before the handshake is done stays the transport error`, async () => {
      const conn = new RedisConnection(new FailingSocket(fails), 1024, 'R::t');
      const e = await asserts.assertRejects(() => conn.send(['HELLO', '3']));
      asserts.assertFalse(e instanceof EngineError);
      asserts.assertEquals(conn.closed, true);
    });
  }

  for (const fails of ['write', 'read', 'eof'] as const) {
    it(`${fails === 'eof' ? 'end-of-stream' : `a ${fails} that rejects`} closes the socket at once, and close() does not close it again`, async () => {
      const socket = new FailingSocket(fails);
      const conn = new RedisConnection(socket, 1024, 'R::t');
      conn.markReady();
      await asserts.assertRejects(() => conn.send(['GET', 'k']), EngineError);
      asserts.assertEquals(socket.closes, 1);
      conn.close();
      asserts.assertEquals(socket.closes, 1);
    });
  }
});
