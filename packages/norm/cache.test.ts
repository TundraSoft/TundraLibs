/**
 * Read-query cache: hit/miss, the type-preserving codec, per-call
 * `noCache`, write + manual invalidation, the never-cache rules
 * (joins/aggregates/transactions), transaction-deferred pruning,
 * VIEW/QUERY dependency invalidation, multi-connection isolation, and
 * the compose-time encryption guard. All in-process (MEMORY cacher +
 * a mock executor) — no database required.
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { AbstractEngine, Cacher } from '@tundralibs/cacher';
import type { CacheValue } from '@tundralibs/cacher';
import {
  MemCacher,
  MemoryCacher,
  RedisCacher,
} from '@tundralibs/cacher/engines';
import type {
  EngineQueryResult,
  EngineTransactionOptions,
} from '@tundralibs/drivers';
import {
  Column,
  compileRuntime,
  Entity,
  type Executor,
  type ExecutorQuery,
  NormDb,
  NormError,
  type NormEvents,
  Schema,
  type Session,
  use,
} from './mod.ts';
import {
  decodeFromCache,
  encodeForCache,
  type NormCacheConfig,
} from './cache.ts';
import type { AnyDefinition } from './definition/mod.ts';

type Row = Record<string, unknown>;

/** Executor that records every query and serves canned SELECT rows, with
 * a working callback-style transaction. */
class MockExec implements Executor {
  public calls: ExecutorQuery[] = [];
  public selectRows: Row[] = [];
  public countValue = 5;
  /** Rows an UPDATE/DELETE reports as affected. */
  public writeCount = 1;
  public committed = 0;
  public rolledBack = 0;

  public selects(): number {
    return this.calls.filter((c) => c.type === 'SELECT').length;
  }
  public counts(): number {
    return this.calls.filter((c) => c.type === 'COUNT').length;
  }

  public capabilities = {
    transactions: true,
    transactionalDdl: true,
    alterColumns: true,
    alterConstraints: true,
    advisoryLock: false,
    dialect: 'sqlite' as const,
  };

  execute<R extends Row>(
    q: ExecutorQuery,
    _txId?: string,
  ): Promise<EngineQueryResult<R>> {
    this.calls.push(q);
    const make = (data: Row[], count?: number) =>
      Promise.resolve(
        {
          type: q.type,
          data: data as R[],
          count: count ?? data.length,
          time: 1,
          isSlow: false,
        } as unknown as EngineQueryResult<R>,
      );
    switch (q.type) {
      case 'SELECT':
        return make(this.selectRows.map((r) => ({ ...r })));
      case 'COUNT':
        return make([{ Count: String(this.countValue) }]);
      case 'INSERT':
      case 'UPSERT': {
        const rows = (q as unknown as { data: Row | Row[] }).data;
        const arr = Array.isArray(rows) ? rows : [rows];
        return make(arr.map((r) => ({ ...r })));
      }
      case 'UPDATE':
      case 'DELETE':
        // `writeCount` as reported — `undefined` stays undefined (an
        // engine that cannot count), unlike make()'s length fallback.
        return Promise.resolve(
          {
            type: q.type,
            data: [] as R[],
            count: this.writeCount,
            time: 1,
            isSlow: false,
          } as unknown as EngineQueryResult<R>,
        );
      default:
        return make([]);
    }
  }
  async transaction<T>(
    run: (session: Session) => Promise<T>,
    _o?: EngineTransactionOptions,
  ): Promise<T> {
    const session: Session = {
      id: 'tx-1',
      savepoint: (fn) => fn(session),
    };
    try {
      const r = await run(session);
      this.committed++;
      return r;
    } catch (e) {
      this.rolledBack++;
      throw e;
    }
  }
  withAdvisoryLock<T>(
    _k: string,
    _t: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    return fn();
  }
  // deno-lint-ignore no-explicit-any
  raw(): Promise<any> {
    return Promise.resolve({ data: [], count: 0, time: 0, isSlow: false });
  }
  ddl(): Promise<void> {
    return Promise.resolve();
  }
  connect(): Promise<void> {
    return Promise.resolve();
  }
  disconnect(): Promise<void> {
    return Promise.resolve();
  }
}

// A cacher engine whose every operation fails at init — stands in for
// an unreachable Redis/Memcached so we can prove the cache degrades to
// the database instead of taking the query down with it.
class FailingCacher extends AbstractEngine {
  public readonly Engine = 'FAILING';
  public override init(): Promise<void> {
    return Promise.reject(new Error('backend down'));
  }
  protected _set(): Promise<void> {
    return Promise.reject(new Error('backend down'));
  }
  protected _get(): Promise<CacheValue | undefined> {
    return Promise.reject(new Error('backend down'));
  }
  protected _has(): Promise<boolean> {
    return Promise.reject(new Error('backend down'));
  }
  protected _delete(): Promise<void> {
    return Promise.reject(new Error('backend down'));
  }
  protected _clear(): Promise<void> {
    return Promise.reject(new Error('backend down'));
  }
}
try {
  // deno-lint-ignore no-explicit-any
  Cacher.addEngine('FAILING', FailingCacher as any);
} catch { /* already registered in this process */ }

// A fresh Norm name per test keeps the process-global MEMORY cacher
// namespaces isolated (Cacher instances live in a singleton registry).
let connSeq = 0;
const nextConn = () => `normcachetest${++connSeq}`;

type Events = Array<{ event: keyof NormEvents; args: unknown[] }>;

function setup<R extends Record<string, AnyDefinition>>(
  schema: R,
  cache: NormCacheConfig | undefined,
  opts: { secret?: string; name?: string } = {},
) {
  const exec = new MockExec();
  const events: Events = [];
  const runtime = compileRuntime(
    use(Schema('S', schema as Record<string, AnyDefinition>)),
    { name: opts.name ?? nextConn(), secret: opts.secret },
    exec,
    (event, ...args) => events.push({ event, args }),
    undefined,
    cache,
  );
  const db = new NormDb<R>(runtime, exec);
  return { exec, events, db };
}

/** Run `write` while `read` waits on its SELECT, which then answers
 * with the rows as they were before the write. */
async function readAcross(
  exec: MockExec,
  read: () => Promise<unknown>,
  write: () => Promise<unknown>,
): Promise<void> {
  const execute = exec.execute.bind(exec);
  let atSelect!: () => void;
  let written!: () => void;
  const reached = new Promise<void>((r) => atSelect = r);
  const released = new Promise<void>((r) => written = r);
  exec.execute = ((q, txId) => {
    const res = execute(q, txId);
    if (q.type !== 'SELECT') return res;
    exec.execute = execute;
    atSelect();
    return released.then(() => res);
  }) as typeof execute;
  const reading = read();
  await reached;
  await write();
  written();
  await reading;
}

type BackendOp = { op: string; ns: string; key?: string; opt?: unknown };

/** Stand in for a cache engine's store: one in-process store behind
 * every instance of `Engine`, with each call recorded. `ns` is the
 * instance name after the Norm's name; `opt` is a get's or set's
 * options. */
function fakeBackend(
  Engine: typeof RedisCacher | typeof MemCacher | typeof MemoryCacher,
) {
  const ops: BackendOp[] = [];
  const store = new Map<string, unknown>();
  const hooks: { beforeSet?: () => Promise<unknown>; fail?: string } = {};
  const proto = Engine.prototype as unknown as Record<string, unknown>;
  const patch = (
    op: string,
    run: (id: string, ...args: unknown[]) => unknown,
  ) => {
    proto[op] = async function (
      this: { name: string },
      key?: string,
      ...args: unknown[]
    ) {
      const ns = this.name.replace(/^normcachetest\d+/, '');
      ops.push({
        op,
        ns,
        key,
        ...(op === 'get' ? { opt: args[0] } : {}),
        ...(op === 'set' ? { opt: args[1] } : {}),
      });
      if (hooks.fail === ns) throw new Error('backend down');
      if (op === 'set') await hooks.beforeSet?.();
      return run(`${this.name}:${key}`, ...args);
    };
  };
  patch('get', (id) => store.get(id));
  patch('set', (id, value) => void store.set(id, value));
  patch('delete', (id) => void store.delete(id));
  proto.clear = function (this: { name: string }) {
    const ns = this.name.replace(/^normcachetest\d+/, '');
    ops.push({ op: 'clear', ns });
    if (hooks.fail === ns) return Promise.reject(new Error('backend down'));
    for (const id of [...store.keys()]) {
      if (id.startsWith(`${this.name}:`)) store.delete(id);
    }
    return Promise.resolve();
  };
  // The engines inherit these from AbstractEngine: deleting the patches
  // uncovers the real methods again.
  const restore = () => {
    for (const op of ['get', 'set', 'delete', 'clear']) delete proto[op];
  };
  return { ops, hooks, restore };
}

const Users = Entity('users', {
  id: Column.integer(),
  name: Column.varchar(40),
}, { pk: ['id'], cache: 5 });

const NoCacheUsers = Entity('users', {
  id: Column.integer(),
  name: Column.varchar(40),
}, { pk: ['id'] }); // no cache

/** `Users` with the object form of `cache`. */
const usersCaching = (cache: { minutes: number; sliding?: boolean }) =>
  Entity('users', {
    id: Column.integer(),
    name: Column.varchar(40),
  }, { pk: ['id'], cache });

describe('norm read cache', () => {
  describe('codec', () => {
    it('round-trips Date / bigint / Uint8Array and nested json', () => {
      const value = {
        s: 'x',
        n: 42,
        b: true,
        nul: null,
        when: new Date('2020-01-02T03:04:05.678Z'),
        big: 90071992547409910n,
        bytes: new Uint8Array([1, 2, 3, 255]),
        nested: { list: [new Date('2021-06-07T00:00:00.000Z'), 7n] },
      };
      // Mirror cacher's own JSON persistence round-trip.
      const revived = decodeFromCache(
        JSON.parse(JSON.stringify(encodeForCache(value))),
      ) as typeof value;
      asserts.assertInstanceOf(revived.when, Date);
      asserts.assertEquals(revived.when.getTime(), value.when.getTime());
      asserts.assertEquals(typeof revived.big, 'bigint');
      asserts.assertEquals(revived.big, value.big);
      asserts.assertInstanceOf(revived.bytes, Uint8Array);
      asserts.assertEquals([...revived.bytes], [1, 2, 3, 255]);
      asserts.assertInstanceOf(revived.nested.list[0], Date);
      asserts.assertEquals(revived.nested.list[1], 7n);
    });
  });

  describe('hit / miss', () => {
    it('serves a second identical read from cache and emits cacheHit', async () => {
      const { db, exec, events } = setup({ Users }, {
        engine: 'MEMORY',
      });
      const users = db.repo('Users');
      exec.selectRows = [{ id: 1, name: 'a' }];

      const r1 = await users.find();
      asserts.assertEquals(exec.selects(), 1);
      asserts.assertEquals(r1.data, [{ id: 1, name: 'a' }]);

      const r2 = await users.find();
      asserts.assertEquals(exec.selects(), 1, 'second read must hit the cache');
      asserts.assertEquals(r2.data, [{ id: 1, name: 'a' }]);
      asserts.assertEquals(
        events.filter((e) => e.event === 'cacheHit').length,
        1,
      );
      // A cache hit does NOT emit a `call` (nothing executed).
      asserts.assertEquals(events.filter((e) => e.event === 'call').length, 1);
    });

    it('preserves Date and bigint column values across a cache hit', async () => {
      const Events = Entity('events', {
        id: Column.integer(),
        at: Column.varchar(40),
        big: Column.integer(),
      }, { pk: ['id'], cache: 5 });
      const { db, exec } = setup({ Events }, {
        engine: 'MEMORY',
      });
      const at = new Date('2020-05-05T05:05:05.000Z');
      exec.selectRows = [{ id: 1, at, big: 123456789012345678n }];

      await db.repo('Events').find(); // miss → populate
      exec.selectRows = []; // the DB would now return nothing…
      const hit = await db.repo('Events').find(); // …so this MUST be a hit
      asserts.assertEquals(exec.selects(), 1, 'value came through the cache');
      const row = hit.data[0] as { at: unknown; big: unknown };
      asserts.assertInstanceOf(row.at, Date);
      asserts.assertEquals((row.at as Date).getTime(), at.getTime());
      asserts.assertEquals(row.big, 123456789012345678n);
    });

    it('does nothing when no cache is configured', async () => {
      const { db, exec } = setup({ Users: NoCacheUsers }, undefined);
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 2);
    });

    it('does nothing for an entity that did not opt in (cache: 0)', async () => {
      const { db, exec } = setup({ Users: NoCacheUsers }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 2);
    });

    it('caches distinct filters separately', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      const users = db.repo('Users');
      exec.selectRows = [{ id: 1, name: 'a' }];
      await users.find({ '@id': 1 });
      await users.find({ '@id': 2 });
      asserts.assertEquals(exec.selects(), 2, 'different filters → 2 misses');
      await users.find({ '@id': 1 });
      asserts.assertEquals(exec.selects(), 2, 'repeat of first filter → hit');
    });

    // Each pair is one text to JSON and two answers to a database:
    // MongoDB matches a Date but not its ISO string, and no engine
    // matches NaN against NULL. The Date pairs filter a text column: on
    // a timestamp column the string becomes the Date before the key.
    const AT = '2026-01-15T10:00:00.000Z';
    const JSON_TWINS: Array<[string, unknown, unknown]> = [
      ['a Date and its ISO string', { '@label': new Date(AT) }, {
        '@label': AT,
      }],
      ['a Date inside $in and its ISO string', {
        '@label': { $in: [new Date(AT)] },
      }, { '@label': { $in: [AT] } }],
      ['NaN and null', { '@value': NaN }, { '@value': null }],
      ['a bigint and a string spelling its tag', { '@label': 5n }, {
        '@label': '$$normEnc:bigint:5',
      }],
    ];
    for (const [pair, first, second] of JSON_TWINS) {
      it(`caches ${pair} separately`, async () => {
        const Readings = Entity('readings', {
          id: Column.integer(),
          value: Column.double().nullable(),
          label: Column.varchar(40).nullable(),
        }, { pk: ['id'], cache: 5 });
        const { db, exec } = setup({ Readings }, { engine: 'MEMORY' });
        const readings = db.repo('Readings');
        exec.selectRows = [{ id: 1 }];
        await readings.find(first as never);
        exec.selectRows = [];
        const other = await readings.find(second as never);
        asserts.assertEquals(exec.selects(), 2);
        asserts.assertEquals(other.data, []);
      });
    }

    it('caches a single-table aggregate (no join)', async () => {
      const Sales = Entity('sales', {
        id: Column.integer(),
        country: Column.varchar(2),
        amount: Column.integer(),
      }, { pk: ['id'], cache: 5 });
      const { db, exec, events } = setup({ Sales }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ country: 'BR', total: 10 }];
      await db.repo('Sales').find(undefined, {
        project: { '@country': true },
        aggregates: { total: { fn: 'SUM', column: '@amount' } },
      });
      await db.repo('Sales').find(undefined, {
        project: { '@country': true },
        aggregates: { total: { fn: 'SUM', column: '@amount' } },
      });
      asserts.assertEquals(exec.selects(), 1, 'join-free aggregate is cached');
      asserts.assertEquals(
        events.filter((e) => e.event === 'warning').length,
        0,
        'no cache-skip for a join-free aggregate',
      );
    });
  });

  describe('noCache', () => {
    it('bypasses the read and does not populate', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      const users = db.repo('Users');
      exec.selectRows = [{ id: 1, name: 'a' }];
      await users.find(undefined, { noCache: true }); // execute, no populate
      asserts.assertEquals(exec.selects(), 1);
      await users.find(); // still a miss (nothing was populated)
      asserts.assertEquals(exec.selects(), 2);
      await users.find(); // now cached
      asserts.assertEquals(exec.selects(), 2);
    });
  });

  describe('write invalidation', () => {
    for (
      const w of ['insert', 'update', 'delete', 'upsert', 'truncate'] as const
    ) {
      it(`${w} prunes the entity's cache`, async () => {
        const { db, exec } = setup({ Users }, {
          engine: 'MEMORY',
        });
        const users = db.repo('Users');
        exec.selectRows = [{ id: 1, name: 'a' }];
        await users.find();
        await users.find();
        asserts.assertEquals(exec.selects(), 1, 'cached before write');

        if (w === 'insert') await users.insert({ id: 2, name: 'b' });
        else if (w === 'update') {
          await users.update({ name: 'z' }, { '@id': 1 });
        } else if (w === 'delete') await users.delete({ '@id': 1 });
        else if (w === 'upsert') {
          await users.upsert({ id: 2, name: 'b' }, { conflictKeys: ['id'] });
        } else await users.truncate();

        await users.find();
        asserts.assertEquals(exec.selects(), 2, `${w} should have pruned`);
      });
    }

    for (const w of ['update', 'delete'] as const) {
      it(`${w} matching no rows leaves the cache alone; an unreported count still prunes`, async () => {
        const { db, exec } = setup({ Users }, { engine: 'MEMORY' });
        const users = db.repo('Users');
        exec.selectRows = [{ id: 1, name: 'a' }];
        await users.find();
        exec.writeCount = 0;
        if (w === 'update') await users.update({ name: 'z' }, { '@id': 9 });
        else await users.delete({ '@id': 9 });
        await users.find();
        asserts.assertEquals(
          exec.selects(),
          1,
          `${w} of 0 rows must not prune`,
        );
        exec.writeCount = undefined as unknown as number; // an engine that cannot say
        if (w === 'update') await users.update({ name: 'z' }, { '@id': 9 });
        else await users.delete({ '@id': 9 });
        await users.find();
        asserts.assertEquals(exec.selects(), 2, 'unknown count prunes');
      });
    }
  });

  describe('projections', () => {
    it('adds no unprojected BIGINT/BOOLEAN keys, on a miss or a hit', async () => {
      const Links = Entity('links', {
        id: Column.integer(),
        slug: Column.varchar(40),
        clicks: Column.bigint(),
        active: Column.boolean(),
      }, { pk: ['id'], cache: 5 });
      const { db, exec } = setup({ Links }, { engine: 'MEMORY' });
      exec.selectRows = [{ id: 1, slug: 'a' }]; // what the projection selects
      const read = () =>
        db.repo('Links').findOne({ '@id': 1 }, {
          project: { '@id': true, '@slug': true },
        });
      const miss = await read();
      const hit = await read();
      asserts.assertEquals(exec.selects(), 1, 'second read is a cache hit');
      for (const r of [miss, hit]) {
        asserts.assertEquals(Object.keys(r.data!).sort(), ['id', 'slug']);
      }
    });
  });

  describe('masks', () => {
    const Cards = Entity('cards', {
      id: Column.integer(),
      card: Column.varchar(20),
      display: Column.mask('card', (v: string) => '****' + v.slice(-4)),
    }, { pk: ['id'], cache: 5 });
    const full = { project: { '@id': true, '@card': true } } as const;
    const masked = { project: { '@id': true, '@display': true } } as const;

    it('a masked read after an unmasked one is masked', async () => {
      const { db, exec } = setup({ Cards }, { engine: 'MEMORY' });
      exec.selectRows = [{ id: 1, card: '4111111111111111' }];
      await db.repo('Cards').findOne({ '@id': 1 }, full);
      const hit = await db.repo('Cards').findOne({ '@id': 1 }, masked);
      asserts.assertEquals(exec.selects(), 1, 'second read is a cache hit');
      asserts.assertEquals(hit.data, { id: 1, display: '****1111' });
    });

    it('an unmasked read after a masked one has the full value', async () => {
      const { db, exec } = setup({ Cards }, { engine: 'MEMORY' });
      exec.selectRows = [{ id: 1, card: '4111111111111111' }];
      await db.repo('Cards').findOne({ '@id': 1 }, masked);
      const hit = await db.repo('Cards').findOne({ '@id': 1 }, full);
      asserts.assertEquals(exec.selects(), 1, 'second read is a cache hit');
      asserts.assertEquals(hit.data, { id: 1, card: '4111111111111111' });
    });
  });

  describe('never cached', () => {
    const Items = Entity('items', {
      id: Column.integer(),
      ownerId: Column.integer(),
      label: Column.varchar(40),
    }, {
      pk: ['id'],
      cache: 5,
      fk: { Owner: { model: 'Owners', on: { ownerId: 'id' } } },
    });
    const Owners = Entity('owners', {
      id: Column.integer(),
      name: Column.varchar(40),
    }, { pk: ['id'] });

    it('does not cache a joined (projected relation) read and warns', async () => {
      const { db, exec, events } = setup({ Items, Owners }, {
        engine: 'MEMORY',
      });
      const items = db.repo('Items');
      exec.selectRows = [];
      await items.find(undefined, { project: { '@id': true, '@Owner': true } });
      await items.find(undefined, { project: { '@id': true, '@Owner': true } });
      asserts.assertEquals(exec.selects(), 2, 'joined reads are never cached');
      const skips = events.filter((e) =>
        e.event === 'warning' && e.args[2] === 'cache-skip'
      );
      asserts.assertEquals(skips.length, 2);
    });

    it('bypasses the cache inside a transaction (read + write)', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      // Prime the cache outside the transaction.
      await db.repo('Users').find();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 1);

      await db.transaction(async (tx) => {
        // In-tx read must not be served from (or poison) the cache.
        await tx.repo('Users').find();
        asserts.assertEquals(exec.selects(), 2, 'in-tx read bypasses cache');
        await tx.repo('Users').find();
        asserts.assertEquals(exec.selects(), 3, 'in-tx reads never populate');
      });
    });

    it('findAndLock neither reads, fills nor prunes the cache', async () => {
      const { db, exec } = setup({ Users }, { engine: 'MEMORY' });
      exec.selectRows = [{ id: 1, name: 'old' }];
      const read = () =>
        db.repo('Users').find({ '@id': 1 }, {
          orderBy: { '@id': 'ASC' },
          limit: 5,
        });
      await read();
      exec.selectRows = [{ id: 1, name: 'new' }];
      const locked = await db.transaction((tx) =>
        tx.repo('Users').findAndLock({ '@id': 1 }, { limit: 5 })
      );
      asserts.assertEquals(locked.data, [{ id: 1, name: 'new' }]);
      asserts.assertEquals((await read()).data, [{ id: 1, name: 'old' }]);
    });
  });

  describe('transaction pruning', () => {
    it('prunes on commit, not before', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find(); // populate
      await db.transaction(async (tx) => {
        await tx.repo('Users').insert({ id: 2, name: 'b' });
      });
      // Committed → the outside cache is now pruned.
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 2, 'commit pruned the cache');
    });

    it('does NOT prune on rollback', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find(); // populate
      await asserts.assertRejects(() =>
        db.transaction(async (tx) => {
          await tx.repo('Users').insert({ id: 2, name: 'b' });
          throw new Error('boom');
        })
      );
      // Rolled back → nothing changed → the cache is still valid.
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 1, 'rollback left the cache intact');
    });
  });

  describe('a read in flight during a write', () => {
    const fresh = [{ id: 1, name: 'new' }];
    it('find stores nothing, so the next read is not stale', async () => {
      const { db, exec } = setup({ Users }, { engine: 'MEMORY' });
      const users = db.repo('Users');
      exec.selectRows = [{ id: 1, name: 'old' }];
      await readAcross(exec, () => users.find(), async () => {
        await users.update({ name: 'new' }, { '@id': 1 });
        exec.selectRows = fresh;
      });
      asserts.assertEquals((await users.find()).data, fresh);
      await users.find();
      asserts.assertEquals(exec.selects(), 2, 'and that read is cached');
    });

    it('a write committed by a transaction counts at commit', async () => {
      const { db, exec } = setup({ Users }, { engine: 'MEMORY' });
      const users = db.repo('Users');
      exec.selectRows = [{ id: 1, name: 'old' }];
      await readAcross(exec, () => users.find(), async () => {
        await db.transaction((tx) =>
          tx.repo('Users').update({ name: 'new' }, { '@id': 1 })
        );
        exec.selectRows = fresh;
      });
      asserts.assertEquals((await users.find()).data, fresh);
    });

    it('a read with no write in between is stored', async () => {
      const { db, exec } = setup({ Users }, { engine: 'MEMORY' });
      exec.selectRows = fresh;
      await readAcross(
        exec,
        () => db.repo('Users').find(),
        () => Promise.resolve(),
      );
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 1);
    });
  });

  describe('foreign-key actions', () => {
    const Parents = Entity('parents', {
      id: Column.integer(),
      code: Column.varchar(10),
      name: Column.varchar(40),
    }, { pk: ['id'], unique: { code: ['code'] } });
    const kids = (
      onDelete: 'CASCADE' | 'SET_NULL' | 'RESTRICT',
      onUpdate = onDelete,
    ) =>
      Entity('kids', {
        id: Column.integer(),
        parentCode: Column.varchar(10).nullable(),
      }, {
        pk: ['id'],
        cache: 5,
        fk: {
          Parent: {
            model: 'Parents',
            on: { parentCode: 'code' },
            onDelete,
            onUpdate,
          },
        },
      });
    /** Prime the Kids cache, run `write`, and report whether it pruned. */
    const prunes = async (
      Kids: ReturnType<typeof kids>,
      write: (db: NormDb<{ Parents: typeof Parents }>) => Promise<unknown>,
    ) => {
      const { db, exec } = setup({ Parents, Kids }, { engine: 'MEMORY' });
      exec.selectRows = [{ id: 1, parentCode: 'a' }];
      await db.repo('Kids').find();
      await write(db as unknown as NormDb<{ Parents: typeof Parents }>);
      await db.repo('Kids').find();
      return exec.selects() === 2;
    };

    for (const action of ['CASCADE', 'SET_NULL'] as const) {
      it(`a parent delete prunes a child with onDelete ${action}`, async () => {
        asserts.assert(
          await prunes(
            kids(action),
            (db) => db.repo('Parents').delete({ '@id': 1 }),
          ),
        );
      });
      it(`an update of the referenced column prunes a child with onUpdate ${action}`, async () => {
        asserts.assert(
          await prunes(
            kids(action),
            (db) => db.repo('Parents').update({ code: 'b' }, { '@id': 1 }),
          ),
        );
      });
    }

    it('an upsert that sets the referenced column prunes the child', async () => {
      asserts.assert(
        await prunes(
          kids('CASCADE'),
          (db) =>
            db.repo('Parents').upsert({ id: 1, code: 'b', name: 'n' }, {
              conflictKeys: ['id'],
            }),
        ),
      );
    });

    it('an update inside a transaction prunes the child at commit', async () => {
      asserts.assert(
        await prunes(
          kids('CASCADE'),
          (db) =>
            db.transaction((tx) =>
              tx.repo('Parents').update({ code: 'b' }, { '@id': 1 })
            ),
        ),
      );
    });

    it('leaves the child alone when the write cannot reach it', async () => {
      asserts.assertFalse(
        await prunes(
          kids('CASCADE'),
          (db) => db.repo('Parents').update({ name: 'z' }, { '@id': 1 }),
        ),
        'an update of an unreferenced column',
      );
      asserts.assertFalse(
        await prunes(
          kids('RESTRICT'),
          (db) => db.repo('Parents').update({ code: 'b' }, { '@id': 1 }),
        ),
        'a foreign key with no action',
      );
    });

    it('follows the chain: a cascading delete nulls a grandchild key', async () => {
      const Kids = Entity('kids', {
        id: Column.integer(),
        parentId: Column.integer(),
      }, {
        pk: ['id'],
        fk: {
          Parent: {
            model: 'Parents',
            on: { parentId: 'id' },
            onDelete: 'CASCADE',
          },
        },
      });
      const Toys = Entity('toys', {
        id: Column.integer(),
        kidId: Column.integer().nullable(),
      }, {
        pk: ['id'],
        cache: 5,
        fk: {
          Kid: { model: 'Kids', on: { kidId: 'id' }, onDelete: 'SET_NULL' },
        },
      });
      const { db, exec } = setup({ Parents, Kids, Toys }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, kidId: 1 }];
      await db.repo('Toys').find();
      await db.repo('Parents').delete({ '@id': 1 });
      await db.repo('Toys').find();
      asserts.assertEquals(exec.selects(), 2);
    });
  });

  describe('count / getByPK', () => {
    it('caches count and invalidates it on write', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      const users = db.repo('Users');
      exec.countValue = 7;
      const c1 = await users.count();
      const c2 = await users.count();
      asserts.assertEquals(c1.count, 7);
      asserts.assertEquals(c2.count, 7);
      asserts.assertEquals(exec.counts(), 1, 'second count is a cache hit');
      await users.insert({ id: 1, name: 'a' });
      await users.count();
      asserts.assertEquals(exec.counts(), 2, 'write pruned the count');
    });

    it('caches getByPK (rides find)', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      const users = db.repo('Users');
      exec.selectRows = [{ id: 1, name: 'a' }];
      await users.getByPK({ id: 1 });
      await users.getByPK({ id: 1 });
      asserts.assertEquals(exec.selects(), 1, 'second getByPK is a hit');
    });
  });

  describe('view / query dependency invalidation', () => {
    const Owners = Entity('owners', {
      id: Column.integer(),
      name: Column.varchar(40),
    }, { pk: ['id'] });
    const VOwners = Entity('v_owners', {
      id: Column.integer(),
      name: Column.varchar(40),
    }, {
      type: 'VIEW',
      cache: 5,
      query: {
        type: 'SELECT',
        table: 'owners',
        columns: ['id', 'name'],
        projection: { '@id': true, '@name': true },
      },
    });
    const QOwners = Entity('q_owners', {
      name: Column.varchar(40),
    }, {
      type: 'QUERY',
      cache: 5,
      query: {
        type: 'SELECT',
        table: 'v_owners',
        columns: ['name'],
        projection: { '@name': true },
      },
    });

    it('prunes a VIEW and a QUERY when their source table is written', async () => {
      const { db, exec } = setup({ Owners, VOwners, QOwners }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('VOwners').find();
      await db.repo('VOwners').find();
      await db.repo('QOwners').find();
      await db.repo('QOwners').find();
      asserts.assertEquals(exec.selects(), 2, 'view + query cached');

      // Write the base table: both the view and the (transitively
      // dependent) query caches must drop.
      await db.repo('Owners').insert({ id: 2, name: 'b' });
      await db.repo('VOwners').find();
      await db.repo('QOwners').find();
      asserts.assertEquals(exec.selects(), 4, 'base write pruned view + query');
    });

    for (const key of ['VOwners', 'QOwners'] as const) {
      it(`a ${key} read in flight during a source-table write stores nothing`, async () => {
        const { db, exec } = setup({ Owners, VOwners, QOwners }, {
          engine: 'MEMORY',
        });
        exec.selectRows = [{ id: 1, name: 'old' }];
        const find = () =>
          key === 'VOwners'
            ? db.repo('VOwners').find()
            : db.repo('QOwners').find();
        await readAcross(exec, find, async () => {
          await db.repo('Owners').update({ name: 'new' }, { '@id': 1 });
          exec.selectRows = [{ id: 1, name: 'new' }];
        });
        asserts.assertEquals((await find()).data[0]!.name, 'new');
      });
    }
  });

  describe('manual clear', () => {
    it('repo.clearCache() drops one entity (and its dependents)', async () => {
      const { db, exec } = setup({ Users }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 1);
      await db.repo('Users').clearCache();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 2);
    });

    it('db.clearCache() drops every entity', async () => {
      const Other = Entity('other', {
        id: Column.integer(),
      }, { pk: ['id'], cache: 5 });
      const { db, exec } = setup({ Users, Other }, {
        engine: 'MEMORY',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      await db.repo('Other').find();
      await db.repo('Users').find();
      await db.repo('Other').find();
      asserts.assertEquals(exec.selects(), 2, 'both cached');
      await db.clearCache();
      await db.repo('Users').find();
      await db.repo('Other').find();
      asserts.assertEquals(exec.selects(), 4, 'all dropped');
    });
  });

  describe('disconnect', () => {
    it('closes the cacher instances it opened; a later read opens them again', async () => {
      const name = nextConn();
      const { db, exec } = setup({ Users }, { engine: 'MEMORY' }, { name });
      const kept = setup({ Users }, { engine: 'MEMORY' });
      exec.selectRows = kept.exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      await kept.db.repo('Users').find();
      asserts.assert(Cacher.hasInstance(`${name}__Users`));

      await db.disconnect();
      asserts.assertFalse(Cacher.hasInstance(`${name}__Users`));
      await kept.db.repo('Users').find();
      asserts.assertEquals(kept.exec.selects(), 1, 'another Norm still hits');

      await db.connect();
      await db.repo('Users').find();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 2, 'one miss, then cached again');
    });

    it('a failing engine disconnect still closes the cache', async () => {
      const name = nextConn();
      const { db, exec } = setup({ Users }, { engine: 'MEMORY' }, { name });
      await db.repo('Users').find();
      exec.disconnect = () => Promise.reject(new Error('pool stuck'));
      await asserts.assertRejects(() => db.disconnect(), Error, 'pool stuck');
      asserts.assertFalse(Cacher.hasInstance(`${name}__Users`));
    });
  });

  describe('multi-connection isolation', () => {
    it('two Norms sharing MEMORY do not cross-populate or cross-prune', async () => {
      const a = setup({ Users }, { engine: 'MEMORY' });
      const b = setup({ Users }, { engine: 'MEMORY' });
      a.exec.selectRows = [{ id: 1, name: 'a' }];
      b.exec.selectRows = [{ id: 9, name: 'b' }];

      await a.db.repo('Users').find();
      await b.db.repo('Users').find();
      // Each connection has its OWN entry; neither is a hit off the other.
      const ra = await a.db.repo('Users').find();
      const rb = await b.db.repo('Users').find();
      asserts.assertEquals(a.exec.selects(), 1);
      asserts.assertEquals(b.exec.selects(), 1);
      asserts.assertEquals(ra.data, [{ id: 1, name: 'a' }]);
      asserts.assertEquals(rb.data, [{ id: 9, name: 'b' }]);

      // A write on A must not prune B.
      await a.db.repo('Users').insert({ id: 2, name: 'c' });
      await b.db.repo('Users').find();
      asserts.assertEquals(b.exec.selects(), 1, 'B untouched by A write');
    });
  });

  describe('encryption guard (compose time)', () => {
    const Secretive = Entity('secretive', {
      id: Column.integer(),
      ssn: Column.varchar(64).encrypt(),
    }, { pk: ['id'], cache: 5 });

    const build = (cache: NormCacheConfig) =>
      compileRuntime(
        use(Schema('S', { Secretive })),
        { name: nextConn(), secret: 'test-secret' },
        new MockExec(),
        () => {},
        undefined,
        cache,
      );

    it('rejects encrypted + cache on a non-MEMORY engine', () => {
      const err = asserts.assertThrows(
        () => build({ engine: 'REDIS' }),
        NormError,
      );
      asserts.assertEquals(
        (err as NormError).code,
        'INVALID_CACHE_CONFIG',
      );
    });

    it('allows encrypted + cache on MEMORY', () => {
      build({ engine: 'MEMORY' }); // must not throw
    });
  });

  describe('graceful degradation', () => {
    it('serves from the database and warns when the backend fails', async () => {
      const { db, exec, events } = setup({ Users }, {
        engine: 'FAILING',
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      const r1 = await db.repo('Users').find(); // get fails → miss → DB
      const r2 = await db.repo('Users').find(); // set failed → still DB
      asserts.assertEquals(exec.selects(), 2, 'both reads fell back to the DB');
      asserts.assertEquals(r1.data, [{ id: 1, name: 'a' }]);
      asserts.assertEquals(r2.data, [{ id: 1, name: 'a' }]);
      // A write whose prune fails must still succeed.
      await db.repo('Users').insert({ id: 2, name: 'b' });
      const errs = events.filter((e) =>
        e.event === 'warning' && e.args[2] === 'cache-error'
      );
      asserts.assert(errs.length > 0, 'surfaced cache-error warnings');
    });
  });

  describe('config validation', () => {
    it('rejects a Norm without a name', () => {
      asserts.assertThrows(
        () => setup({ Users }, { engine: 'MEMORY' }, { name: '' }),
        NormError,
      );
    });
    it('rejects a Norm name containing the reserved separators', () => {
      asserts.assertThrows(
        () => setup({ Users }, { engine: 'MEMORY' }, { name: 'a__b' }),
        NormError,
      );
      asserts.assertThrows(
        () => setup({ Users }, { engine: 'MEMORY' }, { name: 'a:b' }),
        NormError,
      );
    });
    it("rejects a cached entity under the write stamps' key", () => {
      asserts.assertThrows(
        () => setup({ '.writes': Users }, { engine: 'MEMORY' }),
        NormError,
        'cannot be cached',
      );
    });
    it('rejects a non-integer / out-of-range per-entity cache TTL', () => {
      const Bad = Entity('bad', { id: Column.integer() }, {
        pk: ['id'],
        cache: 1.5,
      });
      asserts.assertThrows(
        () => setup({ Bad }, { engine: 'MEMORY' }),
        NormError,
      );
      const TooLong = Entity('toolong', { id: Column.integer() }, {
        pk: ['id'],
        cache: 60 * 24 * 31, // > 30 days
      });
      asserts.assertThrows(
        () => setup({ TooLong }, { engine: 'MEMORY' }),
        NormError,
      );
    });
    it('rejects a bad minutes or a non-boolean sliding in the object form', () => {
      for (
        const cache of [
          { minutes: 1.5 },
          { minutes: -1 },
          { minutes: '5' },
          { minutes: 5, sliding: 'no' },
          { sliding: false },
        ]
      ) {
        const Bad = usersCaching(cache as { minutes: number });
        const err = asserts.assertThrows(
          () => setup({ Bad }, { engine: 'MEMORY' }),
          NormError,
        );
        asserts.assertEquals(
          (err as NormError).code,
          'INVALID_CACHE_CONFIG',
          JSON.stringify(cache),
        );
      }
    });
    it('rejects a non-boolean sliding on the Norm', () => {
      const err = asserts.assertThrows(
        () =>
          setup({ Users }, {
            engine: 'MEMORY',
            sliding: 'no' as unknown as boolean,
          }),
        NormError,
      );
      asserts.assertEquals((err as NormError).code, 'INVALID_CACHE_CONFIG');
    });
  });
});

describe('norm read cache with a fixed TTL', () => {
  /** The options of every `set` and `get` on the Users entry over a miss
   * and a hit, through a stand-in for `Engine`. */
  const entryOps = async (
    [engine, Engine]: readonly [
      string,
      typeof RedisCacher | typeof MemCacher | typeof MemoryCacher,
    ],
    users: typeof Users,
    sliding?: boolean,
  ) => {
    const { ops, restore } = fakeBackend(Engine);
    try {
      const { db, exec } = setup({ Users: users }, {
        engine,
        ...(engine !== 'MEMORY' ? { options: { host: 'cache.test' } } : {}),
        ...(sliding !== undefined ? { sliding } : {}),
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 1, 'second read must hit');
      const entry = ops.filter((o) => o.ns === '__Users');
      return {
        set: entry.filter((o) => o.op === 'set').map((o) => o.opt),
        get: entry.filter((o) => o.op === 'get').map((o) => o.opt),
      };
    } finally {
      restore();
    }
  };
  const fixed = { set: [{ expiry: 300, window: false }], get: [{}, {}] };

  for (
    const backend of [
      ['REDIS', RedisCacher],
      ['MEMCACHED', MemCacher],
      ['MEMORY', MemoryCacher],
    ] as const
  ) {
    // MEMORY renews a windowed entry itself; Redis and Memcached are asked
    // to in the read (GETEX / gat).
    const renew = backend[0] === 'MEMORY' ? {} : { expiry: 300 };

    it(`${backend[0]}: sliding: false stores without a window and reads without renewing`, async () => {
      asserts.assertEquals(await entryOps(backend, Users, false), fixed);
    });

    it(`${backend[0]}: by default an entry slides`, async () => {
      asserts.assertEquals(await entryOps(backend, Users), {
        set: [{ expiry: 300, window: true }],
        get: [renew, renew],
      });
    });
  }

  it("an entity's sliding overrides the Norm's; without one it follows the Norm", async () => {
    const redis = ['REDIS', RedisCacher] as const;
    const slides = {
      set: [{ expiry: 300, window: true }],
      get: [{ expiry: 300 }, { expiry: 300 }],
    };
    for (
      const [users, sliding, want] of [
        [usersCaching({ minutes: 5, sliding: true }), false, slides],
        [usersCaching({ minutes: 5, sliding: false }), undefined, fixed],
        [usersCaching({ minutes: 5 }), false, fixed],
      ] as const
    ) {
      asserts.assertEquals(
        await entryOps(redis, users as typeof Users, sliding),
        want,
      );
    }
  });

  it('a fixed Norm misses the entries of a sliding Norm with the same name', async () => {
    const name = nextConn();
    const sliding = setup({ Users }, { engine: 'MEMORY' }, { name });
    const fixed = setup({ Users }, { engine: 'MEMORY', sliding: false }, {
      name,
    });
    sliding.exec.selectRows = fixed.exec.selectRows = [{ id: 1, name: 'a' }];
    await sliding.db.repo('Users').find();
    await fixed.db.repo('Users').find();
    await fixed.db.repo('Users').find();
    await sliding.db.repo('Users').find();
    asserts.assertEquals(fixed.exec.selects(), 1, 'one miss, then its own');
    asserts.assertEquals(sliding.exec.selects(), 1, 'its entry is still there');
  });
});

describe('norm read cache on Redis and Memcached', () => {
  for (
    const [engine, Engine] of [
      ['REDIS', RedisCacher],
      ['MEMCACHED', MemCacher],
    ] as const
  ) {
    const open = () => {
      const backend = fakeBackend(Engine);
      const made = setup({ Users }, {
        engine,
        options: { host: 'cache.test' },
      });
      made.exec.selectRows = [{ id: 1, name: 'old' }];
      return { ...made, ...backend, users: made.db.repo('Users') };
    };

    it(`${engine}: a hit renews the entity TTL in the read itself`, async () => {
      const { users, exec, ops, restore } = open();
      try {
        await users.find();
        await users.find();
        asserts.assertEquals(exec.selects(), 1, 'second read must hit');
        asserts.assertEquals(
          ops.filter((o) => o.op === 'get' && o.ns === '__Users').map((o) =>
            o.opt
          ),
          [{ expiry: 300 }, { expiry: 300 }],
        );
      } finally {
        restore();
      }
    });

    it(`${engine}: the write stamp lives in the backend; a hit never reads it`, async () => {
      const { users, ops, restore } = open();
      const calls = () => ops.splice(0).map((o) => `${o.op} ${o.ns}`);
      try {
        await users.find();
        asserts.assertEquals(calls(), [
          'get __Users',
          'get __.writes',
          'get __.writes',
          'set __Users',
          'get __.writes',
        ], 'a miss');
        await users.find();
        asserts.assertEquals(calls(), ['get __Users'], 'a hit');
        await users.update({ name: 'new' }, { '@id': 1 });
        asserts.assertEquals(
          calls(),
          ['set __.writes', 'clear __Users'],
          'a write',
        );
      } finally {
        restore();
      }
    });

    it(`${engine}: a read in flight during a write stores nothing`, async () => {
      const { users, exec, ops, restore } = open();
      try {
        await readAcross(exec, () => users.find(), async () => {
          await users.update({ name: 'new' }, { '@id': 1 });
          exec.selectRows = [{ id: 1, name: 'new' }];
        });
        asserts.assertEquals(
          ops.filter((o) => o.op === 'set' && o.ns === '__Users'),
          [],
        );
        asserts.assertEquals((await users.find()).data[0]!.name, 'new');
      } finally {
        restore();
      }
    });

    it(`${engine}: a write between the check and the store removes the entry`, async () => {
      const { users, exec, hooks, restore } = open();
      try {
        hooks.beforeSet = () => { // the read's store: the only set so far
          hooks.beforeSet = undefined;
          exec.selectRows = [{ id: 1, name: 'new' }];
          return users.update({ name: 'new' }, { '@id': 1 });
        };
        await users.find();
        asserts.assertEquals((await users.find()).data[0]!.name, 'new');
      } finally {
        restore();
      }
    });

    it(`${engine}: with the stamp unreachable, reads come from the database uncached`, async () => {
      const { users, exec, events, ops, hooks, restore } = open();
      try {
        hooks.fail = '__.writes';
        await users.find();
        const again = await users.find();
        asserts.assertEquals(again.data, [{ id: 1, name: 'old' }]);
        asserts.assertEquals(exec.selects(), 2);
        asserts.assertEquals(ops.filter((o) => o.op === 'set'), []);
        await users.update({ name: 'new' }, { '@id': 1 }); // still prunes
        asserts.assertEquals(ops.at(-1), { op: 'clear', ns: '__Users' });
        asserts.assert(
          events.some((e) =>
            e.event === 'warning' && e.args[2] === 'cache-error'
          ),
        );
      } finally {
        restore();
      }
    });
  }

  it('the stand-in leaves the real engines as they were', () => {
    for (const Engine of [RedisCacher, MemCacher, MemoryCacher]) {
      asserts.assertEquals(
        ['get', 'set', 'delete', 'clear'].filter((op) =>
          Object.hasOwn(Engine.prototype, op)
        ),
        [],
        Engine.name,
      );
    }
  });
});

describe('norm read cache on Workers KV', () => {
  /** An in-process KV binding that records each put's TTL. */
  const kv = () => {
    const store = new Map<string, string>();
    const ttls: (number | undefined)[] = [];
    const binding = {
      get: (k: string) => Promise.resolve(store.get(k) ?? null),
      put: (k: string, v: string, o?: { expirationTtl?: number }) => {
        ttls.push(o?.expirationTtl);
        store.set(k, v);
        return Promise.resolve();
      },
      delete: (k: string) => Promise.resolve(void store.delete(k)),
    };
    return { binding, ttls };
  };

  for (
    const [label, users] of [
      ['', Users],
      [
        ', ignoring an entity sliding: true',
        usersCaching({
          minutes: 5,
          sliding: true,
        }),
      ],
    ] as const
  ) {
    it(`caches with a fixed TTL, since KV cannot slide one${label}`, async () => {
      const { binding, ttls } = kv();
      const { db, exec, events } = setup({ Users: users as typeof Users }, {
        engine: 'WORKERS_KV',
        options: { binding },
      });
      exec.selectRows = [{ id: 1, name: 'a' }];
      await db.repo('Users').find();
      const r2 = await db.repo('Users').find();
      asserts.assertEquals(exec.selects(), 1, 'second read must hit KV');
      asserts.assertEquals(r2.data, [{ id: 1, name: 'a' }]);
      asserts.assertEquals(ttls, [300], 'the entity TTL, as a fixed expiry');
      asserts.assertEquals(
        events.filter((e) => e.event === 'warning').length,
        0,
      );
    });
  }

  it('rejects sliding: true on the Norm', () => {
    const { binding } = kv();
    const err = asserts.assertThrows(
      () =>
        setup({ Users }, {
          engine: 'WORKERS_KV',
          options: { binding },
          sliding: true,
        }),
      NormError,
    );
    asserts.assertEquals((err as NormError).code, 'INVALID_CACHE_CONFIG');
    setup({ Users }, {
      engine: 'WORKERS_KV',
      options: { binding },
      sliding: false,
    }); // what KV does anyway: accepted
  });
});
