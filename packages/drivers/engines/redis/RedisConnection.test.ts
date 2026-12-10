import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { Connection } from '@tundralibs/compat';
import { RedisConnection } from './RedisConnection.ts';
import { EngineError } from '../../errors/mod.ts';

/** A socket whose write or read rejects, the way a dropped peer does. */
class FailingSocket implements Connection {
  constructor(private readonly __fails: 'write' | 'read') {}
  read(): Promise<Uint8Array | null> {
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
  close(): void {}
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
});
