/**
 * @fileoverview `fingerprint` — equal text for equal content, different text
 * for anything a handler could tell apart.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { fingerprint } from './fingerprint.ts';

class User {
  constructor(public id: string) {}
}

describe('rapid.fingerprint', () => {
  it('data compares by content, inside collections and class instances too', () => {
    const of = (id: string): unknown[] => [
      id,
      [id],
      { a: { id } },
      new Map([['id', id]]),
      new Set([id]),
      new Date(id === 'a' ? 1 : 2),
      new RegExp(id),
      new TextEncoder().encode(id),
      new TextEncoder().encode(id).buffer,
      new User(id),
      { user: new User(id) },
    ];
    const [a, again, b] = [of('a'), of('a'), of('b')];
    a.forEach((value, i) => {
      asserts.assertEquals(fingerprint(value), fingerprint(again[i]));
      asserts.assertNotEquals(fingerprint(value), fingerprint(b[i]));
    });
    const kinds = ['1', 1, 1n, true, null, undefined, [], {}, ['1', '2'], [
      '1,2',
    ]];
    asserts.assertEquals(new Set(kinds.map((v) => fingerprint(v))).size, 10);
  });

  it('what cannot be copied as data compares by reference, or as its handle', () => {
    const pool = () => ({ query: () => 1 });
    const one = pool().query;
    asserts.assertEquals(fingerprint({ one }), fingerprint({ one }));
    asserts.assertNotEquals(
      fingerprint({ one }),
      fingerprint({ one: pool().query }),
    );
    asserts.assertEquals(
      fingerprint(one, 'app'),
      fingerprint(pool().query, 'app'),
    );
  });

  it('a value that holds itself ends', () => {
    const loop: Record<string, unknown> = { id: 1 };
    loop['self'] = loop;
    asserts.assertEquals(fingerprint(loop), '{"id":1,"self":#0}');
  });
});
