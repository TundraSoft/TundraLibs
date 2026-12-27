/**
 * @fileoverview Tests for the Pact engine: definition validation, id-based
 * authorization, opt-in caching, register/API-key sugar, login/sessions,
 * the credential seam, the six authenticate schemes, public-key signing
 * keys, OAuth access tokens, the owner limit, JWT refresh rotation, events,
 * MFA, and content signing.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Cacher } from '@tundralibs/cacher';
import { pbkdf2Hash, pbkdf2Verify, sha256 } from '@tundralibs/crypt/digest';
import {
  generateECDSAKeys,
  generateEd25519Keys,
  generateRSASigningKeys,
} from '@tundralibs/crypt/generators';
import { decodeJWT, issueJWT, verifyJWT } from '@tundralibs/crypt/JWT';
import { generateTOTP } from '@tundralibs/crypt/OTP';
import { signEC, signEd25519, signHMAC, signRSA } from '@tundralibs/crypt/sign';
import { Pact } from './mod.ts';
import { PactError } from './errors/mod.ts';
import { deserializeGrants, serializeGrants } from './grants.ts';
import type {
  PactOptions,
  PactPasskeyAlgorithm,
  PactPasskeyConfig,
  PactPrincipal,
  PactRequestSigningAlgorithm,
  PactStoredAccessToken,
  PactStoredApiKey,
  PactStoredMagicLink,
  PactStoredPasskey,
  PactStoredResetToken,
  PactStoredSession,
  PactStoredSigningKey,
  PactStoredUser,
} from './types/mod.ts';
import { createAuthenticator } from './passkeys/fixtures/authenticator.ts';

const HASH = await pbkdf2Hash('secret123');

const BASE = {
  bits: { READ: 1n, EDIT: 2n, DELETE: 4n },
  modulePermissions: {
    Post: ['READ', 'EDIT', 'DELETE'],
    Billing: ['READ'],
  },
} as const;

async function expectCode(
  p: Promise<unknown>,
  code: string,
): Promise<PactError> {
  const error = await asserts.assertRejects(() => p, PactError);
  asserts.assertStrictEquals(error.code, code);
  return error;
}

function expectThrowCode(fn: () => unknown, code: string): PactError {
  const error = asserts.assertThrows(fn, PactError);
  asserts.assertStrictEquals(error.code, code);
  return error;
}

/**
 * A well-formed code verifyMFA refuses for `seed`. verifyMFA accepts the
 * current step and the one either side, so the code avoids all three, and
 * the step after them in case the clock crosses a step before the verify.
 */
async function wrongCode(seed: string): Promise<string> {
  const now = Date.now();
  const live = new Set<string>();
  for (const offset of [-1, 0, 1, 2]) {
    live.add(await generateTOTP(seed, { epoch: now + offset * 30_000 }));
  }
  return ['111111', '222222', '333333', '444444', '555555']
    .find((code) => !live.has(code))!;
}

/** An in-memory user/session/key/reset store wired into pact hooks. */
function makeStore() {
  const byId = new Map<string, PactStoredUser>();
  const byIdentifier = new Map<string, string>();
  const sessions = new Map<string, PactStoredSession>();
  const keys = new Map<string, PactStoredApiKey>();
  const resets = new Map<string, PactStoredResetToken>();
  const store = {
    byId,
    byIdentifier,
    sessions,
    keys,
    resets,
    lastSetPassword: undefined as { userId: string; hash: string } | undefined,
    seed(id: string, identifier: string, extra: Partial<PactStoredUser> = {}) {
      byId.set(id, {
        id,
        status: 'ACTIVE',
        passwordHash: HASH,
        grants: serializeGrants({ Post: 1n }),
        ...extra,
      });
      byIdentifier.set(identifier, id);
    },
    hooks: {
      getUser: (q: { by: string; id?: string; identifier?: string }) => {
        if (q.by === 'ID') return byId.get(q.id!) ?? null;
        if (q.by === 'IDENTIFIER') {
          const id = byIdentifier.get(q.identifier!);
          return id === undefined ? null : byId.get(id) ?? null;
        }
        return null;
      },
      saveSession: (s: PactStoredSession) => {
        sessions.set(s.id, s);
      },
      getSession: (id: string) => sessions.get(id) ?? null,
      deleteSession: (id: string) => {
        sessions.delete(id);
      },
      deleteSessions: (userId: string) => {
        for (const [k, s] of sessions) {
          if (s.userId === userId) sessions.delete(k);
        }
      },
      saveApiKey: (k: PactStoredApiKey) => {
        keys.set(k.id, k);
      },
      getApiKey: (id: string) => keys.get(id) ?? null,
      revokeApiKey: (id: string) => {
        keys.delete(id);
      },
      setPassword: (userId: string, hash: string) => {
        store.lastSetPassword = { userId, hash };
        const user = byId.get(userId)!;
        byId.set(userId, { ...user, passwordHash: hash });
      },
      saveResetToken: (
        r: PactStoredResetToken,
        opts?: { readonly ifAbsent?: boolean },
      ) => {
        if (opts?.ifAbsent && resets.has(r.id)) return;
        resets.set(r.id, r);
      },
      consumeResetToken: (id: string) => {
        const r = resets.get(id) ?? null;
        resets.delete(id);
        return r;
      },
    },
  };
  return store;
}

// =============================================================================
// Definition
// =============================================================================

describe('Pact definition', () => {
  it('should reject empty or junk activeStatuses', () => {
    expectThrowCode(
      () => Pact.create({ ...BASE, activeStatuses: [] }),
      'INVALID_STATUSES',
    );
    expectThrowCode(
      () => Pact.create({ ...BASE, activeStatuses: [' '] }),
      'INVALID_STATUSES',
    );
  });

  it('should reject malformed instance names', () => {
    for (const bad of ['', ' padded', 'a:b', 'a__b']) {
      expectThrowCode(
        () => Pact.create({ ...BASE, name: bad }),
        'INVALID_OPTION',
      );
    }
  });

  it('should auto-name unnamed instances uniquely', () => {
    const a = Pact.create({ ...BASE });
    const b = Pact.create({ ...BASE });
    asserts.assertMatch(a.name, /^pact-\d+$/);
    asserts.assertNotStrictEquals(a.name, b.name);
  });

  it('should require an explicit name to cache on a shared engine', () => {
    const error = expectThrowCode(
      () =>
        Pact.create({
          ...BASE,
          options: { cache: { engine: 'REDIS', ttl: { principal: 5 } } },
        }),
      'INVALID_OPTION',
    );
    asserts.assertStringIncludes(error.message, 'name');
    // MEMORY stays name-optional: per-process, collisions impossible.
    Pact.create({ ...BASE, options: { cache: { ttl: { principal: 5 } } } });
  });

  it('should surface a bad cache engine as CACHE_INIT_FAILED', () => {
    expectThrowCode(
      () =>
        Pact.create({
          ...BASE,
          name: 'pact-test-bad-engine',
          options: { cache: { engine: 'NOPE', ttl: { principal: 1 } } },
        }),
      'CACHE_INIT_FAILED',
    );
  });

  it('should construct the subclass when a subclass calls create()', async () => {
    class SubPact extends Pact<{ READ: 1n }, 'Post'> {}
    const sub = SubPact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: { getPrincipal: () => null },
    });
    asserts.assert(
      sub instanceof SubPact,
      'create() must construct the subclass',
    );
    asserts.assertFalse(await sub.hasPermission('ghost', 'Post', 'READ'));
  });
});

// =============================================================================
// Authorization
// =============================================================================

describe('Pact authorization', () => {
  const PRINCIPALS: Record<string, PactPrincipal<'Post' | 'Billing'>> = {
    u1: { kind: 'USER', id: 'u1', grants: { Post: 3n } },
    ak_1: { kind: 'APIKEY', id: 'ak_1', userId: 'u1', grants: { Billing: 1n } },
    neg: { kind: 'USER', id: 'neg', grants: { Post: -1n } },
    // deno-lint-ignore no-explicit-any
    junk: { kind: 'USER', id: 'junk', grants: { Post: 5 as any } },
  };
  const pact = Pact.create({
    ...BASE,
    hooks: { getPrincipal: (id) => PRINCIPALS[id] ?? null },
  });

  it('should evaluate grants by id and fail closed on the unknown', async () => {
    asserts.assert(await pact.hasPermission('u1', 'Post', 'READ'));
    asserts.assertFalse(await pact.hasPermission('u1', 'Post', 'DELETE'));
    asserts.assertFalse(
      await pact.hasPermission('u1', 'Billing', 'READ'),
      'module absent from grants',
    );
    asserts.assertFalse(await pact.hasPermission('ghost', 'Post', 'READ'));
  });

  it('should throw PERMISSION_DENIED from assert with actor context', async () => {
    await pact.assert('ak_1', 'Billing', 'READ');
    const denied = await expectCode(
      pact.assert('ak_1', 'Post', 'READ'),
      'PERMISSION_DENIED',
    );
    asserts.assertStringIncludes(denied.message, "APIKEY 'ak_1'");
    const ghost = await expectCode(
      pact.assert('ghost', 'Post', 'READ'),
      'PERMISSION_DENIED',
    );
    asserts.assertStringIncludes(ghost.message, "PRINCIPAL 'ghost'");
  });

  it('should keep definition misuse loud, never a boolean', async () => {
    await expectCode(
      pact.hasPermission('u1', 'Billing', 'EDIT'),
      'PERMISSION_NOT_IN_MODULE',
    );
    await expectCode(
      pact.hasPermission('u1', 'constructor' as never, 'READ'),
      'UNKNOWN_MODULE',
    );
    await expectCode(
      pact.hasPermission('u1', 'Post', 'toString' as never),
      'UNKNOWN_PERMISSION',
    );
  });

  it('should clamp hostile grants to no access', async () => {
    asserts.assertFalse(
      await pact.hasPermission('neg', 'Post', 'READ'),
      '-1n mask must never grant',
    );
    asserts.assertFalse(
      await pact.hasPermission('junk', 'Post', 'READ'),
      'non-bigint mask must never grant',
    );
  });

  it('should fail closed on padded or empty principal ids', async () => {
    asserts.assertFalse(await pact.hasPermission(' u1', 'Post', 'READ'));
    asserts.assertFalse(await pact.hasPermission('', 'Post', 'READ'));
  });

  it('should throw MISSING_HOOK when no resolution hook exists', async () => {
    const bare = Pact.create({ ...BASE });
    await expectCode(bare.hasPermission('u1', 'Post', 'READ'), 'MISSING_HOOK');
  });

  it('principalsOf resolves each distinct id once, null for the unknown', async () => {
    const many = await pact.principalsOf(['u1', 'ghost', 'u1', ' u1']);
    asserts.assertEquals([...many.keys()], ['u1', 'ghost', ' u1']);
    asserts.assert(await many.get('u1')!.hasPermission('Post', 'EDIT'));
    asserts.assertStrictEquals(many.get('ghost'), null);
    asserts.assertStrictEquals(many.get(' u1'), null);
  });

  it('principalsOf sends cache misses to getPrincipals in one call, ignores stray rows, and still tries the rest as API keys', async () => {
    const calls: (readonly string[])[] = [];
    const batched = Pact.create({
      ...BASE,
      hooks: {
        getPrincipal: (id) => PRINCIPALS[id] ?? null,
        getPrincipals: (ids) => {
          calls.push(ids);
          // 'neg' was not asked for: its row must not replace the cache.
          return [PRINCIPALS['u1']!, {
            ...PRINCIPALS['neg']!,
            grants: { Post: 3n },
          }];
        },
        getApiKey: (id) =>
          id === 'key_9'
            ? { id, status: 'ACTIVE', secret: 's', grants: '{"Billing":"1"}' }
            : null,
      },
      options: { cache: { ttl: { principal: 1 } } },
    });
    await batched.principalOf('neg'); // warms the cache for 'neg'
    const many = await batched.principalsOf(['u1', 'neg', 'key_9', 'ghost']);
    asserts.assertEquals(calls, [['u1', 'key_9', 'ghost']]);
    asserts.assertStrictEquals(many.get('u1')?.id, 'u1');
    asserts.assertFalse(await many.get('neg')!.hasPermission('Post', 'READ'));
    asserts.assertFalse(await batched.hasPermission('neg', 'Post', 'READ'));
    asserts.assertStrictEquals(many.get('key_9')?.kind, 'APIKEY');
    asserts.assertStrictEquals(many.get('ghost'), null);
    // What resolved is cached: a second call asks the hook for nothing.
    await batched.principalsOf(['u1', 'key_9']);
    asserts.assertEquals(calls.length, 1);
  });

  it('getPrincipals without getPrincipal is a construction error', () => {
    expectThrowCode(
      () => Pact.create({ ...BASE, hooks: { getPrincipals: () => [] } }),
      'MISSING_HOOK',
    );
  });
});

describe('Pact tenant-scoped grants', () => {
  const PRINCIPALS: Record<string, PactPrincipal<'Post' | 'Billing'>> = {
    admin: { kind: 'USER', id: 'admin', grants: { Post: 1n } },
    colonAdmin: { kind: 'USER', id: 'colonAdmin', grants: { '::Post': 1n } },
    alice: { kind: 'USER', id: 'alice', grants: { 'acme::Post': 3n } },
    mixed: {
      kind: 'USER',
      id: 'mixed',
      grants: { Post: 1n, 'acme::Post': 2n },
    },
    nested: { kind: 'USER', id: 'nested', grants: { 'a::b::Post': 1n } },
    neg: { kind: 'USER', id: 'neg', grants: { 'acme::Post': -1n } },
  };
  const pact = Pact.create({
    ...BASE,
    hooks: { getPrincipal: (id) => PRINCIPALS[id] ?? null },
  });

  it('confines a tenant grant to its tenant', async () => {
    asserts.assert(await pact.hasPermission('alice', 'acme::Post', 'EDIT'));
    asserts.assertFalse(
      await pact.hasPermission('alice', 'globex::Post', 'READ'),
    );
    asserts.assertFalse(await pact.hasPermission('alice', 'Post', 'READ'));
    asserts.assertFalse(await pact.hasPermission('alice', '::Post', 'READ'));
  });

  it('lets a global grant apply in every tenant', async () => {
    for (
      const key of ['Post', '::Post', 'acme::Post', 'globex::Post'] as const
    ) {
      asserts.assert(await pact.hasPermission('admin', key, 'READ'), key);
      asserts.assert(await pact.hasPermission('colonAdmin', key, 'READ'), key);
    }
    asserts.assertFalse(
      await pact.hasPermission('admin', 'acme::Post', 'EDIT'),
    );
  });

  it('combines the tenant mask with the global one', async () => {
    asserts.assert(await pact.hasPermission('mixed', 'acme::Post', 'READ'));
    asserts.assert(await pact.hasPermission('mixed', 'acme::Post', 'EDIT'));
    asserts.assertFalse(
      await pact.hasPermission('mixed', 'globex::Post', 'EDIT'),
    );
  });

  it('denies, never throws, on a tenant containing the separator', async () => {
    asserts.assertFalse(
      await pact.hasPermission('nested', 'a::b::Post', 'READ'),
    );
    asserts.assertFalse(
      await pact.hasPermission('alice', 'acme::x::Post', 'READ'),
    );
  });

  it('clamps a hostile tenant mask to no access', async () => {
    asserts.assertFalse(await pact.hasPermission('neg', 'acme::Post', 'READ'));
  });

  it('keeps an unknown module loud behind a tenant', async () => {
    await expectCode(
      pact.hasPermission('alice', 'acme::constructor' as never, 'READ'),
      'UNKNOWN_MODULE',
    );
    const undeclared = 'acme::Nope';
    await expectCode(
      // @ts-expect-error: the module half must be a declared module
      pact.hasPermission('alice', undeclared, 'READ'),
      'UNKNOWN_MODULE',
    );
  });

  it('names the tenant-scoped key in PERMISSION_DENIED', async () => {
    const denied = await expectCode(
      pact.assert('alice', 'globex::Post', 'READ'),
      'PERMISSION_DENIED',
    );
    asserts.assertStringIncludes(denied.message, "'globex::Post'");
  });

  it('checks tenant keys on a bound principal', async () => {
    const bound = (await pact.principalOf('alice'))!;
    asserts.assert(await bound.hasPermission('acme::Post', 'EDIT'));
    asserts.assertFalse(await bound.hasPermission('globex::Post', 'READ'));
  });

  it('rejects a module name containing the separator', () => {
    expectThrowCode(
      () =>
        Pact.create({
          bits: { READ: 1n },
          modulePermissions: { 'acme::Post': ['READ'] },
        }),
      'INVALID_OPTION',
    );
  });
});

describe('Pact MFA hardening', () => {
  async function enrolled(
    options: { maxAttempts?: number; window?: number } = {},
    hooks: Record<string, unknown> = {},
  ) {
    const store = makeStore();
    const pact = Pact.create({
      ...BASE,
      hooks: { ...store.hooks, ...hooks },
      options: { mfa: options },
    });
    const seed = pact.generateMFASecret();
    store.seed('m1', 'm1@example.dev', { mfaSecret: seed });
    const wrong = () => wrongCode(seed);
    return { pact, seed, wrong };
  }

  it('refuses a code already used', async () => {
    const { pact, seed } = await enrolled();
    const code = await generateTOTP(seed);
    asserts.assert(await pact.verifyMFA('m1', code));
    asserts.assertFalse(await pact.verifyMFA('m1', code), 'replay');
  });

  it('refuses an earlier step once a later one is accepted', async () => {
    const now = Date.now();
    const codeAt = (seed: string, offset: number) =>
      generateTOTP(seed, { epoch: now + offset * 30_000 });
    // A seed can give the previous step the code of a later one. Sharing the
    // current step's, it is refused as that step and not as an earlier one;
    // sharing a later step's, it is accepted as that step. Draw another seed
    // then. Two steps ahead covers the clock crossing a step, as in wrongCode.
    const reused = async (seed: string) => {
      const previous = await codeAt(seed, -1);
      for (const offset of [0, 1, 2]) {
        if (await codeAt(seed, offset) === previous) return true;
      }
      return false;
    };
    let user = await enrolled();
    for (let draw = 0; draw < 5 && await reused(user.seed); draw++) {
      user = await enrolled();
    }
    const { pact, seed } = user;
    asserts.assert(await pact.verifyMFA('m1', await codeAt(seed, 0)));
    asserts.assertFalse(await pact.verifyMFA('m1', await codeAt(seed, -1)));
  });

  it('delegates the step claim to claimTotpStep', async () => {
    const claims: [string, number][] = [];
    const { pact, seed } = await enrolled({}, {
      claimTotpStep: (userId: string, step: number) => {
        claims.push([userId, step]);
        return false;
      },
    });
    const before = Math.floor(Date.now() / 30_000);
    asserts.assertFalse(await pact.verifyMFA('m1', await generateTOTP(seed)));
    asserts.assertEquals(claims.length, 1);
    asserts.assertEquals(claims[0]![0], 'm1');
    asserts.assert(Math.abs(claims[0]![1] - before) <= 1);
  });

  it('locks after maxAttempts, even for a correct code', async () => {
    const { pact, seed, wrong } = await enrolled({ maxAttempts: 3 });
    for (let i = 0; i < 3; i++) {
      asserts.assertFalse(await pact.verifyMFA('m1', await wrong()));
    }
    const locked = await expectCode(
      pact.verifyMFA('m1', await generateTOTP(seed)),
      'MFA_LOCKED',
    );
    asserts.assertStringIncludes(locked.message, '15 minutes');
  });

  it('attemptMFA returns the lockout instead of throwing, without checking the code', async () => {
    const claims: number[] = [];
    const { pact, seed, wrong } = await enrolled(
      { maxAttempts: 2, window: 5 },
      {
        claimTotpStep: (_userId: string, step: number) => {
          claims.push(step);
          return true;
        },
      },
    );
    asserts.assertEquals(await pact.attemptMFA('m1', await wrong()), {
      ok: false,
      reason: 'INVALID_CODE',
    });
    await pact.attemptMFA('m1', await wrong());
    asserts.assertEquals(
      await pact.attemptMFA('m1', await generateTOTP(seed)),
      { ok: false, reason: 'LOCKED', window: 5 },
    );
    asserts.assertEquals(claims, []);
  });

  it('attemptMFA reports a correct code as ok', async () => {
    const { pact, seed } = await enrolled();
    asserts.assertEquals(
      await pact.attemptMFA('m1', await generateTOTP(seed)),
      { ok: true },
    );
  });

  it('resets the attempt count on success', async () => {
    const { pact, seed, wrong } = await enrolled({ maxAttempts: 3 });
    await pact.verifyMFA('m1', await wrong());
    await pact.verifyMFA('m1', await wrong());
    asserts.assert(await pact.verifyMFA('m1', await generateTOTP(seed)));
    for (let i = 0; i < 3; i++) {
      asserts.assertFalse(await pact.verifyMFA('m1', await wrong()));
    }
    await expectCode(pact.verifyMFA('m1', await wrong()), 'MFA_LOCKED');
  });

  it('turns the limit off with maxAttempts 0', async () => {
    const { pact, wrong } = await enrolled({ maxAttempts: 0 });
    for (let i = 0; i < 10; i++) {
      asserts.assertFalse(await pact.verifyMFA('m1', await wrong()));
    }
  });

  it('counts through countMfaAttempt with the window in seconds', async () => {
    const calls: [string, number][] = [];
    const { pact, wrong } = await enrolled({ maxAttempts: 2, window: 10 }, {
      countMfaAttempt: (userId: string, window: number) => {
        calls.push([userId, window]);
        return calls.length;
      },
    });
    await pact.verifyMFA('m1', await wrong());
    await pact.verifyMFA('m1', await wrong());
    await expectCode(pact.verifyMFA('m1', await wrong()), 'MFA_LOCKED');
    asserts.assertEquals(calls[0], ['m1', 600]);
  });

  it('validates the mfa option', () => {
    for (
      const mfa of [{ maxAttempts: -1 }, { window: 0 }, { maxAttempts: 1.5 }]
    ) {
      expectThrowCode(
        () => Pact.create({ ...BASE, options: { mfa } }),
        'INVALID_OPTION',
      );
    }
  });
});

// =============================================================================
// Caching
// =============================================================================

describe('Pact caching', () => {
  function counting(options?: Parameters<typeof Pact.create>[0]['options']) {
    let fetches = 0;
    const pact = Pact.create({
      ...BASE,
      hooks: {
        getPrincipal: (id) => {
          fetches++;
          return { kind: 'USER', id, grants: { Post: 1n } };
        },
      },
      ...(options === undefined ? {} : { options }),
    });
    return { pact, fetches: () => fetches };
  }

  it('should hit the hook every time when caching is not configured', async () => {
    const { pact, fetches } = counting();
    await pact.hasPermission('a', 'Post', 'READ');
    await pact.hasPermission('a', 'Post', 'READ');
    asserts.assertStrictEquals(fetches(), 2);
    await pact.invalidatePrincipal('a'); // safe no-op
    await pact.hasPermission('a', 'Post', 'READ');
    asserts.assertStrictEquals(fetches(), 3);
  });

  it('should cache under a configured TTL and evict on invalidate', async () => {
    const { pact, fetches } = counting({ cache: { ttl: { principal: 1 } } });
    await pact.hasPermission('b', 'Post', 'READ');
    await pact.hasPermission('b', 'Post', 'EDIT');
    asserts.assertStrictEquals(fetches(), 1);
    await pact.invalidatePrincipal('b');
    await pact.hasPermission('b', 'Post', 'READ');
    asserts.assertStrictEquals(fetches(), 2);
  });

  it('should treat ttl 0 as the explicit opt-out', async () => {
    const { pact, fetches } = counting({ cache: { ttl: { principal: 0 } } });
    await pact.hasPermission('c', 'Post', 'READ');
    await pact.hasPermission('c', 'Post', 'READ');
    asserts.assertStrictEquals(fetches(), 2);
  });

  it('should namespace per-type caches by instance name and round-trip values', async () => {
    class TestPact extends Pact<typeof BASE.bits, 'Post' | 'Billing'> {
      constructor() {
        super(
          BASE.bits,
          BASE.modulePermissions,
          ['ACTIVE'],
          {},
          { cache: { ttl: { principal: 5 } } },
          'pact-test',
        );
      }
      put(key: string, value: unknown): Promise<void> {
        return this._cacheSet('principal', key, value);
      }
      take<T>(key: string): Promise<T | undefined> {
        return this._cacheGet<T>('principal', key);
      }
      putSession(key: string, value: unknown): Promise<void> {
        return this._cacheSet('session', key, value);
      }
      takeSession<T>(key: string): Promise<T | undefined> {
        return this._cacheGet<T>('session', key);
      }
    }
    const p = new TestPact();
    asserts.assert(Cacher.hasInstance('pact-test__principal'));
    asserts.assertFalse(
      Cacher.hasInstance('pact-test__session'),
      'a type without a TTL gets no cache instance',
    );
    const seen = new Date('2026-01-01T00:00:00Z');
    await p.put('u1', { id: 'u1', grants: 6n, seen });
    const got = await p.take<{ grants: bigint; seen: Date }>('u1');
    asserts.assertStrictEquals(got?.grants, 6n);
    asserts.assert(got?.seen instanceof Date);
    await p.clearCache();
    asserts.assertStrictEquals(await p.take('u1'), undefined);
    // A type without a TTL never caches.
    await p.putSession('s1', { x: 1 });
    asserts.assertStrictEquals(await p.takeSession('s1'), undefined);
  });
});

// =============================================================================
// Register and API keys
// =============================================================================

describe('Pact register and API keys', () => {
  const store = makeStore();
  const pact = Pact.create({
    ...BASE,
    activeStatuses: ['ACTIVE', 'TRIAL'],
    hooks: {
      ...store.hooks,
      createUser: (input) => {
        const user: PactStoredUser = {
          id: `fu${store.byId.size + 1}`,
          status: input.status,
          passwordHash: input.passwordHash,
          grants: input.grants,
          metadata: input.metadata,
        };
        store.byId.set(user.id, user);
        store.byIdentifier.set(input.identifier, user.id);
        return user;
      },
    },
  });

  it('should hash the password, default the status, and reject duplicates', async () => {
    const user = await pact.register({
      identifier: 'ada@example.dev',
      password: 'correct horse',
      grants: { Post: 3n },
    });
    // crypt's recommended default, unchanged by the `password` option.
    asserts.assert(user.passwordHash?.startsWith('pbkdf2-sha256$600000$'));
    asserts.assertStrictEquals(user.status, 'ACTIVE');
    await expectCode(
      pact.register({ identifier: 'ada@example.dev', password: 'x' }),
      'USER_EXISTS',
    );
  });

  it('should authorize any active status and fail closed on others', async () => {
    const trial = await pact.register({
      identifier: 'trial@example.dev',
      password: 'x',
      grants: { Post: 1n },
      status: 'TRIAL',
    });
    asserts.assert(await pact.hasPermission(trial.id, 'Post', 'READ'));
    const pending = await pact.register({
      identifier: 'pending@example.dev',
      password: 'x',
      grants: { Post: 1n },
      status: 'PENDING',
    });
    asserts.assertFalse(await pact.hasPermission(pending.id, 'Post', 'READ'));
  });

  it('should issue prefixed key pairs with serialized grants and revoke via hook', async () => {
    const pair = await pact.issueApiKey({
      userId: 'fu1',
      grants: { Post: 1n },
    });
    const saved = store.keys.get(pair.key);
    asserts.assertExists(saved);
    asserts.assertStrictEquals(saved.secret, pair.secret);
    asserts.assert(pair.key.startsWith('pact_ak_'));
    asserts.assert(pair.secret.startsWith('pact_as_'));
    asserts.assertStrictEquals(deserializeGrants(saved.grants).Post, 1n);
    await pact.revokeApiKey(pair.key);
    asserts.assertFalse(store.keys.has(pair.key));
  });

  it('should suspend keys whose owner can no longer authorize', async () => {
    store.seed('own-ok', 'own-ok@example.dev');
    store.seed('own-bad', 'own-bad@example.dev', { status: 'LOCKED' });
    const set = (id: string, userId?: string) =>
      store.keys.set(id, {
        id,
        userId,
        status: 'ACTIVE',
        secret: `s-${id}`,
        grants: serializeGrants({ Post: 1n }),
      });
    set('k-ok', 'own-ok');
    set('k-bad', 'own-bad');
    set('k-ghost', 'gone');
    set('k-free');
    const ok = await pact.authenticate({
      scheme: 'APIKEY',
      keyId: 'k-ok',
      secret: 's-k-ok',
    });
    asserts.assertStrictEquals(ok.principal.id, 'k-ok');
    const notActive = await expectCode(
      pact.authenticate({
        scheme: 'APIKEY',
        keyId: 'k-bad',
        secret: 's-k-bad',
      }),
      'NOT_ACTIVE',
    );
    asserts.assertStringIncludes(notActive.message, "'LOCKED'");
    await expectCode(
      pact.authenticate({
        scheme: 'APIKEY',
        keyId: 'k-ghost',
        secret: 's-k-ghost',
      }),
      'INVALID_CREDENTIALS',
    );
    const free = await pact.authenticate({
      scheme: 'APIKEY',
      keyId: 'k-free',
      secret: 's-k-free',
    });
    asserts.assertStrictEquals(free.via, 'APIKEY');
    // Id-based authz honors the same owner gate.
    asserts.assertFalse(await pact.hasPermission('k-bad', 'Post', 'READ'));
    asserts.assert(await pact.hasPermission('k-ok', 'Post', 'READ'));
  });

  it('should skip the owner gate when no user hooks can verify it', async () => {
    const keyOnly = Pact.create({
      ...BASE,
      hooks: { getApiKey: (id) => store.keys.get(id) ?? null },
    });
    const ctx = await keyOnly.authenticate({
      scheme: 'APIKEY',
      keyId: 'k-bad',
      secret: 's-k-bad',
    });
    asserts.assertStrictEquals(ctx.via, 'APIKEY');
  });
});

// =============================================================================
// Login, sessions, reset
// =============================================================================

describe('Pact login and sessions', () => {
  const store = makeStore();
  store.seed('lu1', 'ada@example.dev');
  store.seed('lu2', 'pending@example.dev', { status: 'PENDING' });
  const pact = Pact.create({ ...BASE, hooks: store.hooks });

  it('should mint an opaque session stored by sha-256 and delete on logout', async () => {
    const result = await pact.login({
      identifier: 'ada@example.dev',
      password: 'secret123',
    });
    asserts.assert(result.session.token.startsWith('pact_st_'));
    asserts.assertStrictEquals(result.principal.id, 'lu1');
    asserts.assert(result.session.expiresAt.getTime() > Date.now());
    const id = await sha256(result.session.token);
    asserts.assertStrictEquals(store.sessions.get(id)?.userId, 'lu1');
    await pact.logout(result.session.token);
    asserts.assertFalse(store.sessions.has(id));
  });

  it('should collapse failures and order NOT_ACTIVE after verification', async () => {
    await expectCode(
      pact.login({ identifier: 'ada@example.dev', password: 'wrong' }),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      pact.login({ identifier: 'ghost@example.dev', password: 'secret123' }),
      'INVALID_CREDENTIALS',
    );
    // Wrong password on an inactive account must not reveal the status.
    await expectCode(
      pact.login({ identifier: 'pending@example.dev', password: 'wrong' }),
      'INVALID_CREDENTIALS',
    );
    const notActive = await expectCode(
      pact.login({ identifier: 'pending@example.dev', password: 'secret123' }),
      'NOT_ACTIVE',
    );
    asserts.assertStringIncludes(notActive.message, "'PENDING'");
  });

  it('should run the password reset end to end, single-use and windowed', async () => {
    asserts.assertStrictEquals(
      await pact.requestPasswordReset('ghost@example.dev'),
      null,
    );
    const reset = await pact.requestPasswordReset('ada@example.dev');
    asserts.assertExists(reset);
    asserts.assert(reset.token.startsWith('pact_pr_'));
    asserts.assert(await pact.resetPassword(reset.token, 'newpass456'));
    asserts.assert(store.lastSetPassword?.hash.startsWith('pbkdf2-'));
    asserts.assertFalse(
      await pact.resetPassword(reset.token, 'again'),
      'token must be single-use',
    );
    await pact.login({ identifier: 'ada@example.dev', password: 'newpass456' });
    const expired = await pact.requestPasswordReset('ada@example.dev');
    const rec = store.resets.get(await sha256(expired!.token))!;
    store.resets.set(rec.id, {
      ...rec,
      expiresAt: new Date(Date.now() - 1000),
    });
    asserts.assertFalse(await pact.resetPassword(expired!.token, 'x'));
  });

  it('should run email verification end to end, and burn a token presented to the wrong flow', async () => {
    asserts.assertStrictEquals(
      await pact.requestEmailVerification('ghost@example.dev'),
      null,
    );
    const verify = await pact.requestEmailVerification('ada@example.dev');
    asserts.assertExists(verify);
    asserts.assert(verify.token.startsWith('pact_ev_'));
    const rec = store.resets.get(await sha256(verify.token))!;
    asserts.assertEquals(rec.purpose, 'EMAIL_VERIFICATION');
    asserts.assertEquals(
      rec.expiresAt.getTime() - Date.now() > 1439 * 60_000,
      true,
    );
    asserts.assertStrictEquals(await pact.verifyEmail(verify.token), 'lu1');
    asserts.assertStrictEquals(
      await pact.verifyEmail(verify.token),
      null,
      'token must be single-use',
    );

    // Cross-purpose: each flow rejects the other's token AND consumes it.
    const before = store.lastSetPassword;
    const crossed = await pact.requestEmailVerification('ada@example.dev');
    asserts.assertFalse(await pact.resetPassword(crossed!.token, 'pwned123'));
    asserts.assertStrictEquals(store.lastSetPassword, before);
    asserts.assertStrictEquals(await pact.verifyEmail(crossed!.token), null);
    const reset = await pact.requestPasswordReset('ada@example.dev');
    asserts.assertStrictEquals(await pact.verifyEmail(reset!.token), null);
    asserts.assertFalse(await pact.resetPassword(reset!.token, 'again'));

    const expired = await pact.requestEmailVerification('ada@example.dev');
    const late = store.resets.get(await sha256(expired!.token))!;
    store.resets.set(late.id, { ...late, expiresAt: new Date(Date.now() - 1) });
    asserts.assertStrictEquals(await pact.verifyEmail(expired!.token), null);
  });

  it('should verify an email by a six-digit code: one live code per user, single use, five wrong guesses', async () => {
    asserts.assertStrictEquals(
      await pact.requestEmailVerification('ghost@example.dev', {
        kind: 'CODE',
      }),
      null,
    );
    const first = await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
      ttl: 10,
    });
    asserts.assertMatch(first!.token, /^\d{6}$/);
    const ms = first!.expiresAt.getTime() - Date.now();
    asserts.assert(ms > 9 * 60_000 && ms <= 10 * 60_000);
    // A new code replaces the old one.
    const code = (await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
    }))!.token;
    if (first!.token !== code) {
      asserts.assertStrictEquals(
        await pact.verifyEmailCode('ada@example.dev', first!.token),
        null,
      );
    }
    asserts.assertStrictEquals(
      await pact.verifyEmailCode('ada@example.dev', code),
      'lu1',
    );
    asserts.assertStrictEquals(
      await pact.verifyEmailCode('ada@example.dev', code),
      null,
      'a code is single-use',
    );

    const fresh = (await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
    }))!.token;
    const miss = fresh === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i++) {
      asserts.assertStrictEquals(
        await pact.verifyEmailCode('ada@example.dev', miss),
        null,
      );
    }
    asserts.assertStrictEquals(
      await pact.verifyEmailCode('ada@example.dev', fresh),
      'lu1',
      'four wrong guesses leave the code live',
    );
    const burned = (await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
    }))!.token;
    const off = burned === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) {
      await pact.verifyEmailCode('ada@example.dev', off);
    }
    asserts.assertStrictEquals(
      await pact.verifyEmailCode('ada@example.dev', burned),
      null,
      'the fifth wrong guess burns the code',
    );

    // Non-link inputs — including the code record's deterministic key
    // preimage — must neither satisfy verifyEmail nor burn a live code
    // through verifyEmail or resetPassword.
    const live = (await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
    }))!.token;
    asserts.assertStrictEquals(
      await pact.verifyEmail('email-verification-code:lu1'),
      null,
    );
    asserts.assertFalse(
      await pact.resetPassword('email-verification-code:lu1', 'hijacked'),
    );
    asserts.assertStrictEquals(
      await pact.verifyEmailCode('ada@example.dev', live),
      'lu1',
      'a live code must survive bogus verifyEmail/resetPassword attempts',
    );

    await expectCode(
      pact.requestEmailVerification('ada@example.dev', { ttl: 0 }),
      'INVALID_OPTION',
    );
  });

  it('should use the session cache as the store in cache-only mode', async () => {
    const cacheOnly = Pact.create({
      ...BASE,
      name: 'login-cache-only',
      hooks: { getUser: store.hooks.getUser },
      options: { cache: { ttl: { session: 5 } } },
    });
    const result = await cacheOnly.login({
      identifier: 'ada@example.dev',
      password: 'newpass456',
    });
    const id = await sha256(result.session.token);
    const engine = Cacher.getInstance('login-cache-only__session');
    asserts.assert(await engine?.has(id));
    await cacheOnly.logout(result.session.token);
    asserts.assertFalse(await engine?.has(id));
  });

  it('should throw MISSING_HOOK when no session store exists at all', async () => {
    const storeless = Pact.create({
      ...BASE,
      hooks: { getUser: store.hooks.getUser },
    });
    await expectCode(
      storeless.login({
        identifier: 'ada@example.dev',
        password: 'newpass456',
      }),
      'MISSING_HOOK',
    );
  });
});

// =============================================================================
// The credential seam (verifyCredentials / createSession)
// =============================================================================

describe('Pact credential seam', () => {
  const store = makeStore();
  store.seed('ada', 'ada@example.dev');
  store.seed('mia', 'mia@example.dev', { mfaSecret: 'JBSWY3DPEHPK3PXPJBSW' });
  store.seed('sam', 'sam@example.dev', { status: 'LOCKED' });
  store.keys.set('k1', {
    id: 'k1',
    status: 'ACTIVE',
    secret: 's1',
    grants: serializeGrants({ Post: 1n }),
  });
  const events: { event: string; detail: unknown[] }[] = [];
  const pact = Pact.create({
    ...BASE,
    name: 'seam-check',
    hooks: { getUser: store.hooks.getUser, getApiKey: store.hooks.getApiKey },
    options: { cache: { ttl: { session: 5 } } },
  });
  pact.on('login', (principal, method) => {
    events.push({ event: 'login', detail: [principal.id, method] });
  });
  pact.on('loginFailed', (identifier, code) => {
    events.push({ event: 'loginFailed', detail: [identifier, code] });
  });

  it('should prove identity without minting and flag MFA enrollment', async () => {
    const plain = await pact.verifyCredentials('ada@example.dev', 'secret123');
    asserts.assertFalse(plain.mfaRequired);
    asserts.assertStrictEquals(
      typeof plain.principal.hasPermission,
      'function',
    );
    asserts.assert(await plain.principal.hasPermission('Post', 'READ'));
    const mfa = await pact.verifyCredentials('mia@example.dev', 'secret123');
    asserts.assert(mfa.mfaRequired);
  });

  it('should keep login failure semantics and emit the audit events', async () => {
    events.length = 0;
    await expectCode(
      pact.verifyCredentials('ada@example.dev', 'wrong'),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      pact.verifyCredentials('sam@example.dev', 'secret123'),
      'NOT_ACTIVE',
    );
    const failed = events.filter((e) => e.event === 'loginFailed');
    asserts.assertStrictEquals(failed.length, 2);
    asserts.assertStrictEquals(failed[0]!.detail[1], 'INVALID_CREDENTIALS');
    asserts.assertStrictEquals(failed[1]!.detail[1], 'NOT_ACTIVE');
  });

  it('should mint a working session by id with metadata and event label', async () => {
    events.length = 0;
    const result = await pact.createSession('ada', {
      method: 'MAGIC_LINK',
      metadata: { device: 'probe' },
    });
    const ctx = await pact.authenticate({
      scheme: 'BEARER',
      token: result.session.token,
    });
    asserts.assertStrictEquals(ctx.principal.id, 'ada');
    const engine = Cacher.getInstance('seam-check__session');
    const raw = JSON.stringify(
      await engine?.get(await sha256(result.session.token)),
    );
    asserts.assertStringIncludes(raw, '"device"');
    asserts.assertStringIncludes(raw, '"probe"');
    const login = events.find((e) => e.event === 'login');
    asserts.assertEquals(login?.detail, ['ada', 'MAGIC_LINK']);
  });

  it('should honour a per-session ttl and refuse a malformed one', async () => {
    const before = Date.now();
    const short = await pact.createSession('ada', { ttl: 5 });
    const ms = short.session.expiresAt.getTime() - before;
    asserts.assert(ms >= 5 * 60_000 && ms < 6 * 60_000, String(ms));
    for (const ttl of [0, 1.5, 43_201]) {
      await expectCode(pact.createSession('ada', { ttl }), 'INVALID_OPTION');
    }
  });

  it('should refuse unknown ids, API keys, and inactive users', async () => {
    await expectCode(pact.createSession('nobody'), 'INVALID_CREDENTIALS');
    await expectCode(pact.createSession('k1'), 'INVALID_CREDENTIALS');
    await expectCode(pact.createSession('sam'), 'INVALID_CREDENTIALS');
  });

  it('should compose the MFA-gated flow end to end', async () => {
    const { principal, mfaRequired } = await pact.verifyCredentials(
      'mia@example.dev',
      'secret123',
    );
    asserts.assert(mfaRequired);
    const result = await pact.createSession(principal.id, { method: 'MFA' });
    const ctx = await pact.authenticate({
      scheme: 'BEARER',
      token: result.session.token,
    });
    asserts.assertStrictEquals(ctx.principal.id, 'mia');
  });
});

// =============================================================================
// Authenticate schemes
// =============================================================================

describe('Pact authenticate', () => {
  const store = makeStore();
  store.seed('va1', 'val@example.dev');
  store.seed('va2', 'valpending@example.dev', { status: 'PENDING' });
  const pact = Pact.create({ ...BASE, hooks: store.hooks });

  it('should validate a bearer session into the envelope', async () => {
    const { session } = await pact.login({
      identifier: 'val@example.dev',
      password: 'secret123',
    });
    const ctx = await pact.authenticate({
      scheme: 'BEARER',
      token: session.token,
    });
    asserts.assertStrictEquals(ctx.via, 'SESSION');
    asserts.assertStrictEquals(ctx.principal.id, 'va1');
    asserts.assertStrictEquals(ctx.sessionId, await sha256(session.token));
    await expectCode(
      pact.authenticate({ scheme: 'BEARER', token: 'pact_st_garbage' }),
      'INVALID_CREDENTIALS',
    );
  });

  it('should expose the loaded session record, read through the cache', async () => {
    const cached = Pact.create({
      ...BASE,
      name: 'auth-session-record',
      hooks: store.hooks,
      options: { cache: { ttl: { session: 5 } } },
    });
    const result = await cached.createSession('va1', {
      metadata: { device: 'cli' },
    });
    const ctx = await cached.authenticate({
      scheme: 'BEARER',
      token: result.session.token,
    });
    asserts.assertEquals(ctx.session, store.sessions.get(ctx.sessionId!));
    asserts.assertInstanceOf(ctx.session?.expiresAt, Date);
    asserts.assertEquals(ctx.session?.metadata, { device: 'cli' });
  });

  it('should expire a stale session with best-effort cleanup', async () => {
    const { session } = await pact.login({
      identifier: 'val@example.dev',
      password: 'secret123',
    });
    const id = await sha256(session.token);
    store.sessions.set(id, {
      ...store.sessions.get(id)!,
      expiresAt: new Date(Date.now() - 1),
    });
    await expectCode(
      pact.authenticate({ scheme: 'BEARER', token: session.token }),
      'SESSION_EXPIRED',
    );
    asserts.assertFalse(store.sessions.has(id));
  });

  it('should verify BASIC per request without minting', async () => {
    const before = store.sessions.size;
    const ctx = await pact.authenticate({
      scheme: 'BASIC',
      identifier: 'val@example.dev',
      password: 'secret123',
    });
    asserts.assertStrictEquals(ctx.via, 'BASIC');
    asserts.assertStrictEquals(ctx.sessionId, undefined);
    asserts.assertStrictEquals(ctx.session, undefined);
    asserts.assertStrictEquals(store.sessions.size, before);
    await expectCode(
      pact.authenticate({
        scheme: 'BASIC',
        identifier: 'val@example.dev',
        password: 'nope',
      }),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      pact.authenticate({
        scheme: 'BASIC',
        identifier: 'valpending@example.dev',
        password: 'secret123',
      }),
      'NOT_ACTIVE',
    );
  });

  it('should verify APIKEY and HMAC against the stored raw secret', async () => {
    const pair = await pact.issueApiKey({
      userId: 'va1',
      grants: { Post: 1n },
    });
    const ctx = await pact.authenticate({
      scheme: 'APIKEY',
      keyId: pair.key,
      secret: pair.secret,
    });
    asserts.assertStrictEquals(ctx.principal.kind, 'APIKEY');
    asserts.assertStrictEquals(
      ctx.principal.kind === 'APIKEY' ? ctx.principal.userId : undefined,
      'va1',
    );
    asserts.assertStrictEquals(ctx.session, undefined);
    await expectCode(
      pact.authenticate({ scheme: 'APIKEY', keyId: pair.key, secret: 'wrong' }),
      'INVALID_CREDENTIALS',
    );
    const payload = 'POST /billing 1725450000 {"amount":1}';
    const signature = await signHMAC(payload, pair.secret);
    const hctx = await pact.authenticate({
      scheme: 'HMAC',
      keyId: pair.key,
      signature,
      payload,
    });
    asserts.assertStrictEquals(hctx.via, 'HMAC');
    asserts.assertStrictEquals(hctx.session, undefined);
    await expectCode(
      pact.authenticate({
        scheme: 'HMAC',
        keyId: pair.key,
        signature,
        payload: payload + 'tampered',
      }),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      pact.authenticate({
        scheme: 'HMAC',
        keyId: pair.key,
        signature: 'zz-not-hex',
        payload,
      }),
      'INVALID_CREDENTIALS',
    );
    // A status flip surfaces post-verification.
    store.keys.set(pair.key, {
      ...store.keys.get(pair.key)!,
      status: 'REVOKED',
    });
    await expectCode(
      pact.authenticate({
        scheme: 'APIKEY',
        keyId: pair.key,
        secret: pair.secret,
      }),
      'NOT_ACTIVE',
    );
  });

  it('should collapse junk credentials to 401s, never TypeErrors', async () => {
    const cases = [
      null,
      { scheme: 'MAGIC' },
      { scheme: 'BEARER', token: 123 },
      { scheme: 'APIKEY', keyId: 'k' },
      { scheme: 'APIKEY', keyId: 'k', secret: '' },
      { scheme: 'HMAC', keyId: 'k', signature: 'ab', payload: '' },
    ];
    for (const credential of cases) {
      await expectCode(
        // deno-lint-ignore no-explicit-any
        pact.authenticate(credential as any),
        'INVALID_CREDENTIALS',
      );
    }
  });
});

// =============================================================================
// JWT strategy and refresh rotation
// =============================================================================

describe('Pact JWT and refresh', () => {
  const store = makeStore();
  store.seed('rf1', 'rf@example.dev');
  const pact = Pact.create({
    ...BASE,
    hooks: store.hooks,
    options: {
      session: {
        ttl: 60,
        strategy: 'JWT',
        secret: 'unit-test-signing-secret-32-chars-ok',
        refresh: { ttl: 60, grace: 30 },
      },
    },
  });

  it('should mint a JWT pair and pin tokens to their use claim', async () => {
    const result = await pact.login({
      identifier: 'rf@example.dev',
      password: 'secret123',
    });
    asserts.assertExists(result.session.refreshToken);
    const ctx = await pact.authenticate({
      scheme: 'BEARER',
      token: result.session.token,
    });
    asserts.assertStrictEquals(ctx.principal.id, 'rf1');
    await expectCode(
      pact.authenticate({
        scheme: 'BEARER',
        token: result.session.refreshToken,
      }),
      'INVALID_CREDENTIALS',
    );
    await expectCode(pact.refresh(result.session.token), 'INVALID_CREDENTIALS');
  });

  it('should expose the refresh-family record on an access token', async () => {
    const result = await pact.createSession('rf1', {
      metadata: { device: 'cli' },
    });
    const ctx = await pact.authenticate({
      scheme: 'BEARER',
      token: result.session.token,
    });
    asserts.assertEquals(ctx.session, store.sessions.get(ctx.sessionId!));
    asserts.assertEquals(ctx.session?.metadata, { device: 'cli' });
  });

  it('a per-session ttl sets the refresh family lifetime, not the access token', async () => {
    const before = Date.now();
    const result = await pact.createSession('rf1', { ttl: 600 });
    const family = [...store.sessions.values()].at(-1)!;
    const familyMs = family.expiresAt.getTime() - before;
    asserts.assert(familyMs >= 600 * 60_000 && familyMs < 601 * 60_000);
    const accessMs = result.session.expiresAt.getTime() - before;
    asserts.assert(accessMs >= 60 * 60_000 && accessMs < 61 * 60_000);
    // The refresh JWT's own `exp` must match the family lifetime (600m),
    // not the shorter default session.refresh.ttl (60m), both on mint
    // and after rotation.
    const expectedExp = Math.floor(family.expiresAt.getTime() / 1000);
    asserts.assertStrictEquals(
      decodeJWT(result.session.refreshToken!).payload.exp,
      expectedExp,
    );
    const rotated = await pact.refresh(result.session.refreshToken!);
    asserts.assertStrictEquals(
      decodeJWT(rotated.session.refreshToken!).payload.exp,
      expectedExp,
    );
  });

  it('grace 0 rejects immediate same-millisecond refresh reuse', async () => {
    const strictStore = makeStore();
    strictStore.seed('rf0', 'rf0@example.dev');
    const strict = Pact.create({
      ...BASE,
      hooks: strictStore.hooks,
      options: {
        session: {
          ttl: 60,
          strategy: 'JWT',
          secret: 'unit-test-signing-secret-32-chars-ok',
          refresh: { ttl: 60, grace: 0 },
        },
      },
    });
    const login = await strict.login({
      identifier: 'rf0@example.dev',
      password: 'secret123',
    });
    const r0 = login.session.refreshToken!;
    await strict.refresh(r0);
    await expectCode(strict.refresh(r0), 'REFRESH_REUSED');
  });

  it('should rotate on refresh, absorb races in grace, kill the family on reuse', async () => {
    const login = await pact.login({
      identifier: 'rf@example.dev',
      password: 'secret123',
    });
    const r0 = login.session.refreshToken!;
    const rot1 = await pact.refresh(r0);
    const grace = await pact.refresh(r0); // previous generation, in grace
    asserts.assertExists(grace.session.refreshToken);
    await pact.refresh(rot1.session.refreshToken!);
    let reused = false;
    pact.on('refreshReused', () => {
      reused = true;
    });
    await expectCode(pact.refresh(r0), 'REFRESH_REUSED');
    await new Promise((resolve) => setTimeout(resolve, 10));
    asserts.assert(reused, 'refreshReused event must fire');
    await expectCode(
      pact.refresh(grace.session.refreshToken),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      pact.authenticate({ scheme: 'BEARER', token: login.session.token }),
      'INVALID_CREDENTIALS',
    );
  });

  it('should reject refresh outside the JWT strategy', async () => {
    const opaque = Pact.create({ ...BASE, hooks: { getUser: () => null } });
    await expectCode(opaque.refresh('anything'), 'INVALID_OPTION');
  });

  it('should require a secret for the JWT strategy at construction', () => {
    expectThrowCode(
      () =>
        Pact.create({
          ...BASE,
          options: { session: { strategy: 'JWT' } },
        }),
      'INVALID_OPTION',
    );
  });
});

// =============================================================================
// Asymmetric session signing (session.signing) and jwks()
// =============================================================================

describe('Pact asymmetric session signing', () => {
  const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'];
  // RFC 7638 §3.1's example key; its thumbprint is given in the RFC.
  const RFC7638_KEY: JsonWebKey = {
    kty: 'RSA',
    n: '0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw',
    e: 'AQAB',
  };
  const RFC7638_THUMBPRINT = 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs';

  const ec = generateECDSAKeys('P-256');
  const ed = generateEd25519Keys('JWK');
  const rsa = generateRSASigningKeys(2048, 'PEM');

  /** One key per input form: CryptoKey (ES256), JWK (EdDSA), PEM (RS256). */
  async function keys() {
    const [e, d, r] = await Promise.all([ec, ed, rsa]);
    return {
      ES256: { privateKey: e.privateKey, publicKey: e.publicKey },
      EdDSA: {
        privateKey: d.privateKeyExported as JsonWebKey,
        publicKey: d.publicKeyExported as JsonWebKey,
      },
      RS256: {
        privateKey: r.privateKeyExported as string,
        publicKey: r.publicKeyExported as string,
      },
    } as const;
  }

  function signed(
    store: ReturnType<typeof makeStore>,
    session: Record<string, unknown>,
  ) {
    return Pact.create({
      ...BASE,
      hooks: store.hooks,
      options: { session: { strategy: 'JWT', ttl: 60, ...session } },
    });
  }

  for (const algorithm of ['ES256', 'EdDSA', 'RS256'] as const) {
    it(`${algorithm}: login, bearer, refresh and an external validator`, async () => {
      const pair = (await keys())[algorithm];
      const store = makeStore();
      store.seed('as1', 'as@example.dev');
      const pact = signed(store, { signing: { algorithm, ...pair } });
      const login = await pact.login({
        identifier: 'as@example.dev',
        password: 'secret123',
      });
      const { keys: published } = await pact.jwks();
      const header = decodeJWT(login.session.token).header;
      asserts.assertStrictEquals(header.alg, algorithm);
      asserts.assertStrictEquals(header.kid, published[0].kid);
      const ctx = await pact.authenticate({
        scheme: 'BEARER',
        token: login.session.token,
      });
      asserts.assertStrictEquals(ctx.principal.id, 'as1');
      // The use claim stays pinned under asymmetric signing too.
      await expectCode(
        pact.refresh(login.session.token),
        'INVALID_CREDENTIALS',
      );
      const rotated = await pact.refresh(login.session.refreshToken!);
      await pact.authenticate({
        scheme: 'BEARER',
        token: rotated.session.token,
      });
      // A service holding only the JWKS verifies the access token.
      const claims = await verifyJWT(rotated.session.token, published[0], {
        algorithm,
      });
      asserts.assertStrictEquals(claims.sub, 'as1');
      for (const key of published) {
        asserts.assertStrictEquals(key.use, 'sig');
        asserts.assertStrictEquals(key.alg, algorithm);
        for (const member of PRIVATE_MEMBERS) {
          asserts.assertFalse(member in key, `jwks() leaked '${member}'`);
        }
      }
    });
  }

  it('without signing, tokens stay HS256 with no kid and jwks() refuses', async () => {
    const store = makeStore();
    store.seed('hs1', 'hs@example.dev');
    const pact = signed(store, {
      secret: 'unit-test-signing-secret-32-chars-ok',
    });
    const login = await pact.login({
      identifier: 'hs@example.dev',
      password: 'secret123',
    });
    asserts.assertEquals(decodeJWT(login.session.token).header, {
      alg: 'HS256',
      typ: 'JWT',
    });
    await expectCode(pact.jwks(), 'INVALID_OPTION');
    await expectCode(
      Pact.create({ ...BASE, hooks: store.hooks }).jwks(),
      'INVALID_OPTION',
    );
  });

  it('verifies tokens under a key moved to previous; refuses unknown or missing kids and HS256 tokens', async () => {
    const { ES256, EdDSA } = await keys();
    const store = makeStore();
    store.seed('rot1', 'rot@example.dev');
    const before = signed(store, {
      signing: { algorithm: 'ES256', ...ES256 },
    });
    const old = await before.login({
      identifier: 'rot@example.dev',
      password: 'secret123',
    });
    // Rotated to EdDSA: the ES256 token verifies under its own algorithm.
    const after = signed(store, {
      signing: {
        algorithm: 'EdDSA',
        ...EdDSA,
        previous: [{ algorithm: 'ES256', publicKey: ES256.publicKey }],
      },
    });
    const ctx = await after.authenticate({
      scheme: 'BEARER',
      token: old.session.token,
    });
    asserts.assertStrictEquals(ctx.principal.id, 'rot1');
    asserts.assertEquals(
      (await after.jwks()).keys.map((key) => key.alg),
      ['EdDSA', 'ES256'],
    );
    // Signed by the current key over a live family, so only the kid
    // lookup can refuse the unknown-kid and no-kid variants.
    const currentKid = (await after.jwks()).keys[0].kid;
    const claims = {
      sub: 'rot1',
      sid: decodeJWT(old.session.token).payload.sid,
      use: 'ACCESS',
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    const crafted = (options: { kid?: string }) =>
      issueJWT('EdDSA', claims, EdDSA.privateKey, options);
    await after.authenticate({
      scheme: 'BEARER',
      token: await crafted({ kid: currentKid }),
    });
    for (const options of [{ kid: 'not-configured' }, {}]) {
      await expectCode(
        after.authenticate({ scheme: 'BEARER', token: await crafted(options) }),
        'INVALID_CREDENTIALS',
      );
    }
    // Expiry keeps its own code under asymmetric signing.
    await expectCode(
      after.authenticate({
        scheme: 'BEARER',
        token: await issueJWT(
          'EdDSA',
          {
            ...claims,
            exp: Math.floor(Date.now() / 1000) - 60,
          },
          EdDSA.privateKey,
          { kid: currentKid },
        ),
      }),
      'SESSION_EXPIRED',
    );
    const hs = signed(store, {
      secret: 'unit-test-signing-secret-32-chars-ok',
    });
    const hsLogin = await hs.login({
      identifier: 'rot@example.dev',
      password: 'secret123',
    });
    const withSecret = signed(store, {
      secret: 'unit-test-signing-secret-32-chars-ok',
      signing: { algorithm: 'EdDSA', ...EdDSA },
    });
    await expectCode(
      withSecret.authenticate({
        scheme: 'BEARER',
        token: hsLogin.session.token,
      }),
      'INVALID_CREDENTIALS',
    );
  });

  it('defaults kid to the RFC 7638 thumbprint; an explicit kid wins', async () => {
    const { ES256 } = await keys();
    const pact = signed(makeStore(), {
      signing: {
        algorithm: 'ES256',
        ...ES256,
        kid: 'current-2026',
        previous: [{ algorithm: 'RS256', publicKey: RFC7638_KEY }],
      },
    });
    asserts.assertEquals(
      (await pact.jwks()).keys.map((key) => key.kid),
      ['current-2026', RFC7638_THUMBPRINT],
    );
  });

  it('does not require secret when signing is set; content signing still does', async () => {
    const { ES256 } = await keys();
    const pact = signed(makeStore(), {
      signing: { algorithm: 'ES256', ...ES256 },
    });
    const error = await expectCode(pact.sign('payload'), 'INVALID_OPTION');
    asserts.assertStrictEquals(error.context.option, 'session.secret');
  });

  it('rejects a malformed signing option at construction', async () => {
    const { ES256 } = await keys();
    const cases: [Record<string, unknown>, string][] = [
      [
        { strategy: 'OPAQUE', signing: { algorithm: 'ES256', ...ES256 } },
        'session.signing',
      ],
      [
        { signing: { algorithm: 'HS256', ...ES256 } },
        'session.signing.algorithm',
      ],
      [
        { signing: { algorithm: 'ES256', publicKey: ES256.publicKey } },
        'session.signing.privateKey',
      ],
      [
        { signing: { algorithm: 'ES256', ...ES256, kid: '' } },
        'session.signing.kid',
      ],
      [
        { signing: { algorithm: 'ES256', ...ES256, previous: {} } },
        'session.signing.previous',
      ],
      [
        {
          signing: {
            algorithm: 'ES256',
            ...ES256,
            previous: [{ algorithm: 'ES256' }],
          },
        },
        'session.signing.previous[0].publicKey',
      ],
      [
        { signing: { algorithm: 'ES256', ...ES256 }, secret: '' },
        'session.secret',
      ],
      [
        { signing: { algorithm: 'ES256', ...ES256 }, secret: 'x'.repeat(31) },
        'session.secret',
      ],
    ];
    for (const [session, option] of cases) {
      const error = expectThrowCode(
        () => signed(makeStore(), session),
        'INVALID_OPTION',
      );
      asserts.assertStrictEquals(error.context.option, option);
    }
    signed(makeStore(), {
      signing: { algorithm: 'ES256', ...ES256 },
      secret: 'x'.repeat(32),
    });
  });

  it('throws INVALID_OPTION on first use for a duplicate kid or a bad key', async () => {
    const { ES256, EdDSA } = await keys();
    const other = await generateECDSAKeys('P-256');
    const cases: [Record<string, unknown>, string][] = [
      [{
        algorithm: 'ES256',
        ...ES256,
        kid: 'k1',
        previous: [{
          algorithm: 'EdDSA',
          publicKey: EdDSA.publicKey,
          kid: 'k1',
        }],
      }, 'session.signing.previous[0].kid'],
      [{
        algorithm: 'ES256',
        ...ES256,
        previous: [{ algorithm: 'ES256', publicKey: ES256.publicKey }],
      }, 'session.signing.previous[0].kid'],
      [
        {
          algorithm: 'ES256',
          privateKey: ES256.privateKey,
          publicKey: EdDSA.publicKey,
        },
        'session.signing.publicKey',
      ],
      [
        {
          algorithm: 'ES256',
          privateKey: ES256.privateKey,
          publicKey: 'not a key',
        },
        'session.signing.publicKey',
      ],
      [
        {
          algorithm: 'ES256',
          privateKey: ES256.privateKey,
          publicKey: ES256.privateKey,
        },
        'session.signing.publicKey',
      ],
      [
        {
          algorithm: 'EdDSA',
          privateKey: EdDSA.privateKey,
          publicKey: EdDSA.privateKey,
        },
        'session.signing.publicKey',
      ],
      [
        {
          algorithm: 'ES256',
          privateKey: other.privateKey,
          publicKey: ES256.publicKey,
        },
        'session.signing.privateKey',
      ],
      [{
        algorithm: 'ES256',
        ...ES256,
        previous: [{ algorithm: 'RS256', publicKey: EdDSA.publicKey }],
      }, 'session.signing.previous[0].publicKey'],
      [{
        algorithm: 'ES256',
        ...ES256,
        previous: [{ algorithm: 'ES256', publicKey: (await ed).publicKey }],
      }, 'session.signing.previous[0].publicKey'],
    ];
    for (const [signing, option] of cases) {
      const store = makeStore();
      store.seed('bad1', 'bad@example.dev');
      const pact = signed(store, { signing });
      // First use on the verify path must not pass as a bad token.
      const error = await expectCode(
        pact.authenticate({ scheme: 'BEARER', token: 'a.b.c' }),
        'INVALID_OPTION',
      );
      asserts.assertStrictEquals(error.context.option, option);
      await expectCode(
        pact.login({ identifier: 'bad@example.dev', password: 'secret123' }),
        'INVALID_OPTION',
      );
      await expectCode(pact.logout('a.b.c'), 'INVALID_OPTION');
    }
  });
});

// =============================================================================
// Events and MFA
// =============================================================================

describe('Pact events and MFA', () => {
  const store = makeStore();
  const events: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => {
    events.push([name, ...args]);
  };
  const pact = Pact.create({
    ...BASE,
    hooks: { getUser: store.hooks.getUser },
    options: {
      // Listener registration via the option-key form.
      _onloginFailed: record('loginFailed'),
      cache: { ttl: { session: 5 } },
    },
  });
  pact.on('login', record('login'));
  pact.on('logout', record('logout'));
  pact.on('authenticateFailed', record('authenticateFailed'));

  it('should fire events across the auth lifecycle', async () => {
    store.seed('ev1', 'eve@example.dev');
    const { principal, session } = await pact.login({
      identifier: 'eve@example.dev',
      password: 'secret123',
    });
    await pact.logout(session.token);
    await expectCode(
      pact.login({ identifier: 'eve@example.dev', password: 'nope' }),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      pact.authenticate({ scheme: 'BEARER', token: 'pact_st_junk' }),
      'INVALID_CREDENTIALS',
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const login = events.find((e) => e[0] === 'login');
    asserts.assertStrictEquals((login?.[1] as { id: string }).id, principal.id);
    asserts.assertStrictEquals(login?.[2], 'PASSWORD');
    asserts.assertExists(events.find((e) => e[0] === 'logout'));
    const failed = events.find((e) => e[0] === 'loginFailed');
    asserts.assertEquals(failed?.slice(1), [
      'eve@example.dev',
      'INVALID_CREDENTIALS',
    ]);
    const authFailed = events.find((e) => e[0] === 'authenticateFailed');
    asserts.assertEquals(authFailed?.slice(1), [
      'BEARER',
      'INVALID_CREDENTIALS',
    ]);
  });

  it('should verify TOTP against the enrolled seed only', async () => {
    const seed = pact.generateMFASecret();
    store.seed('ev2', 'mfa@example.dev', { mfaSecret: seed });
    store.seed('ev3', 'nomfa@example.dev');
    const code = await generateTOTP(seed);
    asserts.assert(await pact.verifyMFA('ev2', code));
    asserts.assertFalse(await pact.verifyMFA('ev2', await wrongCode(seed)));
    asserts.assertFalse(await pact.verifyMFA('ev3', code), 'unenrolled');
    asserts.assertFalse(await pact.verifyMFA('ghost', code), 'unknown user');
  });

  it('should honor the boolean contract for a corrupt MFA seed', async () => {
    store.seed('ev4', 'badseed@example.dev', { mfaSecret: 'short' });
    asserts.assertFalse(await pact.verifyMFA('ev4', '123456'));
  });

  it('should build an otpauth enrollment URL', () => {
    const seed = pact.generateMFASecret();
    const url = pact.generateMFAAuthURL(seed, 'mfa@example.dev', 'PactApp');
    asserts.assert(url.startsWith('otpauth://totp/'));
    asserts.assertStringIncludes(url, seed);
  });
});

// =============================================================================
// Content signing
// =============================================================================

describe('Pact content signing', () => {
  it('should round-trip with a key derived from the session secret', async () => {
    const SECRET = 'content-signing-secret-32-chars-min!!';
    const signer = Pact.create({
      ...BASE,
      options: { session: { strategy: 'JWT', secret: SECRET } },
    });
    const sig = await signer.sign('payload-1');
    asserts.assert(await signer.verifySignature('payload-1', sig));
    asserts.assertFalse(await signer.verifySignature('payload-2', sig));
    asserts.assertFalse(
      await signer.verifySignature('payload-1', 'zz-not-hex'),
      'garbage signatures are false, not thrown',
    );
    // Domain separation from the raw session secret.
    asserts.assertNotStrictEquals(await signHMAC('payload-1', SECRET), sig);
  });

  it('should sign with an explicit key and demand one otherwise', async () => {
    const bare = Pact.create({ ...BASE });
    const sig = await bare.sign('x', 'explicit-key');
    asserts.assert(await bare.verifySignature('x', sig, 'explicit-key'));
    await expectCode(bare.sign('x'), 'INVALID_OPTION');
  });
});

describe('Pact key-bound seams', () => {
  const store = makeStore();
  const pact = Pact.create({ ...BASE, hooks: store.hooks });
  store.seed('u1', 'ada@example.dev');

  it('should sign, encrypt, and decrypt with an API key the caller never sees', async () => {
    const { key, secret } = await pact.issueApiKey({
      userId: 'u1',
      grants: { Post: 1n },
    });
    const signature = await pact.signFor(key, 'GET /x', {
      algorithm: 'SHA-512',
    });
    asserts.assertStrictEquals(
      signature,
      await signHMAC('GET /x', secret, { hashAlgorithm: 'SHA-512' }),
    );
    const jwe = await pact.encryptFor(key, 'hello', { enc: 'A128GCM' });
    asserts.assertStringIncludes(jwe, '..');
    asserts.assertEquals(
      new TextDecoder().decode(await pact.decryptFor(key, jwe)),
      'hello',
    );
    await expectCode(
      pact.decryptFor(key, jwe, { enc: ['A256GCM'] }),
      'ENCRYPTION_INVALID',
    );
    // Unknown, revoked-owner, and inactive keys fail loudly.
    await expectCode(pact.signFor('nope', 'x'), 'INVALID_CREDENTIALS');
    store.byId.set('u1', { ...store.byId.get('u1')!, status: 'SUSPENDED' });
    await expectCode(pact.encryptFor(key, 'x'), 'NOT_ACTIVE');
    store.byId.set('u1', { ...store.byId.get('u1')!, status: 'ACTIVE' });
    store.keys.set(key, { ...store.keys.get(key)!, status: 'REVOKED' });
    await expectCode(pact.decryptFor(key, jwe), 'NOT_ACTIVE');
  });

  it('should verify an HMAC credential under the algorithm it names', async () => {
    const { key, secret } = await pact.issueApiKey({
      userId: 'u1',
      grants: { Post: 1n },
    });
    const payload = 'POST /orders';
    const sha512 = await signHMAC(payload, secret, {
      hashAlgorithm: 'SHA-512',
    });
    const auth = await pact.authenticate({
      scheme: 'HMAC',
      keyId: key,
      signature: sha512,
      payload,
      algorithm: 'SHA-512',
    });
    asserts.assertStrictEquals(auth.via, 'HMAC');
    await expectCode(
      pact.authenticate({
        scheme: 'HMAC',
        keyId: key,
        signature: sha512,
        payload,
      }),
      'INVALID_CREDENTIALS',
    );
  });

  it('should claim a nonce once per key until its ttl runs out', async () => {
    asserts.assert(await pact.claimNonce('k1', 'n', 60));
    asserts.assertFalse(await pact.claimNonce('k1', 'n', 60));
    asserts.assert(await pact.claimNonce('k2', 'n', 60));
    asserts.assert(await pact.claimNonce('k1', 'gone', 0));
    asserts.assert(await pact.claimNonce('k1', 'gone', 60));
  });
});

// =============================================================================
// Signing keys (SIGNATURE scheme)
// =============================================================================

/**
 * A fresh key pair for `algorithm` as JWKs. `alg` is dropped so one RSA
 * pair can sign under either RSA scheme.
 */
async function signingPair(
  algorithm: PactRequestSigningAlgorithm,
  modulusLength = 2048,
): Promise<{ publicKey: JsonWebKey; privateKey: JsonWebKey }> {
  const curves = { ES256: 'P-256', ES384: 'P-384', ES512: 'P-521' } as const;
  const params = algorithm === 'EdDSA'
    ? { name: 'Ed25519' }
    : algorithm === 'RS256' || algorithm === 'PS256'
    ? {
      name: algorithm === 'RS256' ? 'RSASSA-PKCS1-v1_5' : 'RSA-PSS',
      modulusLength,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    }
    : { name: 'ECDSA', namedCurve: curves[algorithm] };
  const pair = await crypto.subtle.generateKey(params, true, [
    'sign',
    'verify',
  ]) as CryptoKeyPair;
  const jwk = async (key: CryptoKey): Promise<JsonWebKey> => {
    const { alg: _alg, ...rest } = await crypto.subtle.exportKey('jwk', key);
    return rest;
  };
  return {
    publicKey: await jwk(pair.publicKey),
    privateKey: await jwk(pair.privateKey),
  };
}

/** Sign `payload` with crypt as a SIGNATURE client does under `algorithm`. */
function signAs(
  algorithm: PactRequestSigningAlgorithm,
  payload: string,
  privateKey: JsonWebKey,
): Promise<string> {
  switch (algorithm) {
    case 'EdDSA':
      return signEd25519(payload, privateKey);
    case 'RS256':
      return signRSA(payload, privateKey, { scheme: 'PKCS1' });
    case 'PS256':
      return signRSA(payload, privateKey, { scheme: 'PSS' });
    default:
      return signEC(payload, privateKey);
  }
}

describe('Pact signing keys', () => {
  const PAYLOAD = 'POST\n/orders\n1725450000\nsha-256=:abc=:';
  const store = makeStore();
  store.seed('sk-owner', 'sk-owner@example.dev');
  store.seed('sk-locked', 'sk-locked@example.dev', { status: 'LOCKED' });
  const signingKeys = new Map<string, PactStoredSigningKey>();
  let lookups = 0;
  const hooks = {
    ...store.hooks,
    saveSigningKey: (key: PactStoredSigningKey) => {
      signingKeys.set(key.id, key);
    },
    getSigningKey: (id: string) => {
      lookups++;
      return signingKeys.get(id) ?? null;
    },
    revokeSigningKey: (id: string) => {
      signingKeys.delete(id);
    },
  };
  const pact = Pact.create({ ...BASE, hooks });
  const pairs = new Map<
    PactRequestSigningAlgorithm,
    Promise<{ publicKey: JsonWebKey; privateKey: JsonWebKey }>
  >();
  /** One key pair per algorithm for the whole block. */
  const pairFor = (algorithm: PactRequestSigningAlgorithm) => {
    if (!pairs.has(algorithm)) pairs.set(algorithm, signingPair(algorithm));
    return pairs.get(algorithm)!;
  };
  const register = async (
    algorithm: PactRequestSigningAlgorithm,
    extra: { userId?: string; status?: string } = {},
  ) => {
    const pair = await pairFor(algorithm);
    const { keyId } = await pact.registerSigningKey({
      publicKey: pair.publicKey,
      algorithm,
      grants: { Post: 3n },
      ...extra,
    });
    return { keyId, privateKey: pair.privateKey };
  };

  it('verifies a request signed under each algorithm into the key principal', async () => {
    const members = {
      EdDSA: ['kty', 'crv', 'x'],
      ES256: ['kty', 'crv', 'x', 'y'],
      ES384: ['kty', 'crv', 'x', 'y'],
      ES512: ['kty', 'crv', 'x', 'y'],
      RS256: ['kty', 'n', 'e'],
      PS256: ['kty', 'n', 'e'],
    } as const;
    for (const algorithm of Object.keys(members) as (keyof typeof members)[]) {
      const { keyId, privateKey } = await register(algorithm, {
        userId: 'sk-owner',
      });
      asserts.assert(keyId.startsWith('pact_sk_'), keyId);
      const stored = signingKeys.get(keyId)!;
      asserts.assertStrictEquals(stored.algorithm, algorithm);
      asserts.assertEquals(
        Object.keys(JSON.parse(stored.publicKey)),
        [...members[algorithm]],
        'only the key members are stored',
      );
      const ctx = await pact.authenticate({
        scheme: 'SIGNATURE',
        keyId,
        payload: PAYLOAD,
        signature: await signAs(algorithm, PAYLOAD, privateKey),
      });
      asserts.assertStrictEquals(ctx.via, 'SIGNATURE', algorithm);
      asserts.assertStrictEquals(ctx.principal.kind, 'APIKEY');
      asserts.assertStrictEquals(ctx.principal.id, keyId);
      asserts.assertStrictEquals(ctx.principal.userId, 'sk-owner');
      asserts.assertEquals(ctx.principal.grants, { Post: 3n });
      asserts.assert(await ctx.principal.hasPermission('Post', 'EDIT'));
      asserts.assertFalse(await ctx.principal.hasPermission('Post', 'DELETE'));
    }
  });

  it('refuses a padded key id even when the trimmed id is warm in the cache', async () => {
    const cached = Pact.create({
      ...BASE,
      hooks,
      options: { cache: { ttl: { signingKey: 60 } } },
    });
    const pair = await pairFor('ES256');
    const { keyId } = await cached.registerSigningKey({
      publicKey: pair.publicKey,
      algorithm: 'ES256',
    });
    const signature = await signEC(PAYLOAD, pair.privateKey);
    await cached.authenticate({
      scheme: 'SIGNATURE',
      keyId,
      payload: PAYLOAD,
      signature,
    });
    for (const padded of [`${keyId}\u00A0`, `\u00A0${keyId}`, ` ${keyId}`]) {
      await expectCode(
        cached.authenticate({
          scheme: 'SIGNATURE',
          keyId: padded,
          payload: PAYLOAD,
          signature,
        }),
        'INVALID_CREDENTIALS',
      );
    }
  });

  it('accepts the public key as JWK JSON', async () => {
    const pair = await pairFor('ES256');
    const { keyId } = await pact.registerSigningKey({
      publicKey: JSON.stringify(pair.publicKey),
      algorithm: 'ES256',
    });
    const ctx = await pact.authenticate({
      scheme: 'SIGNATURE',
      keyId,
      payload: PAYLOAD,
      signature: await signEC(PAYLOAD, pair.privateKey),
    });
    asserts.assertStrictEquals(ctx.principal.id, keyId);
  });

  it('refuses a tampered payload, another key, an unknown key id, and malformed signatures', async () => {
    const { keyId, privateKey } = await register('EdDSA');
    const signature = await signEd25519(PAYLOAD, privateKey);
    const other = await signingPair('EdDSA');
    const cases = [
      { keyId, payload: `${PAYLOAD}x`, signature },
      {
        keyId,
        payload: PAYLOAD,
        signature: await signEd25519(PAYLOAD, other.privateKey),
      },
      { keyId: 'pact_sk_unknown', payload: PAYLOAD, signature },
      { keyId, payload: PAYLOAD, signature: 'not base64!' },
      { keyId, payload: PAYLOAD, signature: btoa('short') },
      { keyId, payload: PAYLOAD, signature: '' },
    ];
    for (const fields of cases) {
      await expectCode(
        pact.authenticate({ scheme: 'SIGNATURE', ...fields }),
        'INVALID_CREDENTIALS',
      );
    }
  });

  it('verifies under the stored algorithm only: a signature made under another one is refused', async () => {
    const rsa = await pairFor('RS256');
    const pkcs1 = await pact.registerSigningKey({
      publicKey: rsa.publicKey,
      algorithm: 'RS256',
    });
    const pss = await pact.registerSigningKey({
      publicKey: rsa.publicKey,
      algorithm: 'PS256',
    });
    const ec = await register('ES256');
    const cases = [
      {
        keyId: pkcs1.keyId,
        signature: await signRSA(PAYLOAD, rsa.privateKey, { scheme: 'PSS' }),
      },
      {
        keyId: pss.keyId,
        signature: await signRSA(PAYLOAD, rsa.privateKey, { scheme: 'PKCS1' }),
      },
      {
        keyId: ec.keyId,
        signature: await signEC(PAYLOAD, ec.privateKey, {
          hashAlgorithm: 'SHA-384',
        }),
      },
    ];
    for (const fields of cases) {
      await expectCode(
        pact.authenticate({ scheme: 'SIGNATURE', payload: PAYLOAD, ...fields }),
        'INVALID_CREDENTIALS',
      );
    }
  });

  it('gates on key status and the owner after verification, like HMAC', async () => {
    const suspended = await register('EdDSA', { status: 'SUSPENDED' });
    const signature = await signEd25519(PAYLOAD, suspended.privateKey);
    const notActive = await expectCode(
      pact.authenticate({
        scheme: 'SIGNATURE',
        keyId: suspended.keyId,
        payload: PAYLOAD,
        signature,
      }),
      'NOT_ACTIVE',
    );
    asserts.assertStringIncludes(notActive.message, "'SUSPENDED'");
    // Not an oracle: an unproven request learns nothing about the status.
    await expectCode(
      pact.authenticate({
        scheme: 'SIGNATURE',
        keyId: suspended.keyId,
        payload: `${PAYLOAD}x`,
        signature,
      }),
      'INVALID_CREDENTIALS',
    );
    const locked = await register('EdDSA', { userId: 'sk-locked' });
    const ownerLocked = await expectCode(
      pact.authenticate({
        scheme: 'SIGNATURE',
        keyId: locked.keyId,
        payload: PAYLOAD,
        signature: await signEd25519(PAYLOAD, locked.privateKey),
      }),
      'NOT_ACTIVE',
    );
    asserts.assertStringIncludes(ownerLocked.message, "'LOCKED'");
  });

  it('resolves signing keys by id, and revocation reaches a held principal', async () => {
    const { keyId, privateKey } = await register('ES384', {
      userId: 'sk-owner',
    });
    const ctx = await pact.authenticate({
      scheme: 'SIGNATURE',
      keyId,
      payload: PAYLOAD,
      signature: await signEC(PAYLOAD, privateKey),
    });
    asserts.assert(await pact.hasPermission(keyId, 'Post', 'READ'));
    await pact.revokeSigningKey(keyId);
    asserts.assertFalse(signingKeys.has(keyId));
    asserts.assertFalse(await ctx.principal.hasPermission('Post', 'READ'));
    asserts.assertFalse(await pact.hasPermission(keyId, 'Post', 'READ'));
    await expectCode(
      pact.authenticate({
        scheme: 'SIGNATURE',
        keyId,
        payload: PAYLOAD,
        signature: await signEC(PAYLOAD, privateKey),
      }),
      'INVALID_CREDENTIALS',
    );
  });

  it('caches key records under the signingKey TTL and evicts them on revoke', async () => {
    const cached = Pact.create({
      ...BASE,
      hooks,
      options: { cache: { ttl: { signingKey: 5 } } },
    });
    const pair = await pairFor('EdDSA');
    const { keyId } = await cached.registerSigningKey({
      publicKey: pair.publicKey,
      algorithm: 'EdDSA',
    });
    const credential = {
      scheme: 'SIGNATURE',
      keyId,
      payload: PAYLOAD,
      signature: await signEd25519(PAYLOAD, pair.privateKey),
    } as const;
    const before = lookups;
    await cached.authenticate(credential);
    await cached.authenticate(credential);
    asserts.assertStrictEquals(lookups - before, 1);
    await cached.revokeSigningKey(keyId);
    await expectCode(cached.authenticate(credential), 'INVALID_CREDENTIALS');
  });

  it('collapses a corrupt stored key to INVALID_CREDENTIALS', async () => {
    const { keyId, privateKey } = await register('EdDSA');
    const signature = await signEd25519(PAYLOAD, privateKey);
    const good = signingKeys.get(keyId)!;
    for (
      const corrupt of [
        { ...good, publicKey: 'not json' },
        { ...good, publicKey: 'null' },
        { ...good, algorithm: 'HS256' as PactRequestSigningAlgorithm },
        { ...good, algorithm: 'ES256' as const },
      ]
    ) {
      signingKeys.set(keyId, corrupt);
      await expectCode(
        pact.authenticate({
          scheme: 'SIGNATURE',
          keyId,
          payload: PAYLOAD,
          signature,
        }),
        'INVALID_CREDENTIALS',
      );
    }
  });

  it('registerSigningKey refuses private members, mismatched keys, small RSA keys, and garbage', async () => {
    const ed = await pairFor('EdDSA');
    const p256 = await pairFor('ES256');
    const p384 = await pairFor('ES384');
    const rsa = await pairFor('RS256');
    const small = await signingPair('RS256', 1024);
    const cases: [
      JsonWebKey | string,
      PactRequestSigningAlgorithm,
      string,
    ][] = [
      [ed.privateKey, 'EdDSA', "private member 'd'"],
      [rsa.privateKey, 'RS256', "private member 'd'"],
      [{ ...rsa.publicKey, qi: 'AQAB' }, 'RS256', "private member 'qi'"],
      [{ kty: 'oct', k: 'c2VjcmV0' }, 'EdDSA', "private member 'k'"],
      [p384.publicKey, 'ES256', 'ES256 needs an EC P-256 key'],
      [p256.publicKey, 'ES384', 'ES384 needs an EC P-384 key'],
      [ed.publicKey, 'ES256', 'ES256 needs an EC P-256 key'],
      [p256.publicKey, 'RS256', 'RS256 needs an RSA key'],
      [rsa.publicKey, 'EdDSA', 'EdDSA needs an Ed25519 key'],
      [small.publicKey, 'RS256', 'at least 2048 bits, got 1024'],
      [small.publicKey, 'PS256', 'at least 2048 bits, got 1024'],
      [{ ...rsa.publicKey, alg: 'RS256' }, 'PS256', 'crypt cannot import'],
      [{ kty: 'EC', crv: 'P-256' }, 'ES256', 'crypt cannot import'],
      [{ kty: 'OKP', crv: 'Ed25519', x: '!!' }, 'EdDSA', 'crypt cannot import'],
      ['not json', 'EdDSA', 'not JWK JSON'],
      ['[1]', 'EdDSA', 'not a JWK'],
      ['null', 'EdDSA', 'not a JWK'],
      [{ kty: 'XYZ' }, 'EdDSA', 'EdDSA needs an Ed25519 key'],
      [ed.publicKey, 'HS256' as PactRequestSigningAlgorithm, "'HS256'"],
    ];
    const saved = signingKeys.size;
    for (const [publicKey, algorithm, reason] of cases) {
      const error = await expectCode(
        pact.registerSigningKey({ publicKey, algorithm }),
        'INVALID_OPTION',
      );
      asserts.assertStringIncludes(error.message, reason);
    }
    asserts.assertStrictEquals(signingKeys.size, saved, 'nothing was saved');
  });

  it('throws MISSING_HOOK for each signing-key call without its hook', async () => {
    const bare = Pact.create({ ...BASE, hooks: store.hooks });
    const pair = await pairFor('EdDSA');
    await expectCode(
      bare.registerSigningKey({
        publicKey: pair.publicKey,
        algorithm: 'EdDSA',
      }),
      'MISSING_HOOK',
    );
    await expectCode(bare.revokeSigningKey('pact_sk_x'), 'MISSING_HOOK');
    await expectCode(
      bare.authenticate({
        scheme: 'SIGNATURE',
        keyId: 'pact_sk_x',
        payload: PAYLOAD,
        signature: 'AA==',
      }),
      'MISSING_HOOK',
    );
  });
});

// =============================================================================
// OAuth access tokens
// =============================================================================

describe('Pact access tokens', () => {
  const RESOURCE = 'https://api.example.dev/mcp';
  const store = makeStore();
  store.seed('at-owner', 'at-owner@example.dev');
  store.seed('at-editor', 'at-editor@example.dev', {
    grants: serializeGrants({ Post: 3n }),
  });
  store.seed('at-locked', 'at-locked@example.dev', { status: 'LOCKED' });
  const tokens = new Map<string, PactStoredAccessToken>();
  const asked: string[] = [];
  const hooks = {
    ...store.hooks,
    getAccessToken: (id: string) => {
      asked.push(id);
      return tokens.get(id) ?? null;
    },
  };
  const pact = Pact.create({ ...BASE, hooks });
  /** Every cache on: nothing about a token may come from one. */
  const cached = Pact.create({
    ...BASE,
    hooks,
    options: {
      cache: { ttl: { principal: 60, apiKey: 60, session: 60 } },
    },
  });
  /** Store a live token for `at-owner`, whose own grant is `{ Post: 1n }`. */
  const issue = async (
    token: string,
    extra: Partial<PactStoredAccessToken> = {},
  ): Promise<PactStoredAccessToken> => {
    const id = await sha256(token);
    const record: PactStoredAccessToken = {
      id,
      connectionId: 'connection-1',
      userId: 'at-owner',
      clientId: 'client-1',
      resource: RESOURCE,
      scopes: ['posts:read'],
      expiresAt: new Date(Date.now() + 60_000),
      grants: serializeGrants({ Post: 1n }),
      ...extra,
    };
    tokens.set(id, record);
    return record;
  };
  const present = (token: string, resource = RESOURCE, on = pact) =>
    on.authenticate({ scheme: 'OAUTH', token, resource });

  it('finds a token by its sha-256 and acts as the token, with the grants the hook gave it', async () => {
    const record = await issue('at-hash', {
      userId: 'at-editor',
      grants: serializeGrants({ Post: 2n }),
      metadata: { label: 'laptop' },
    });
    asked.length = 0;
    const ctx = await present('at-hash');
    asserts.assertEquals(asked, [await sha256('at-hash')]);
    asserts.assertStrictEquals(ctx.via, 'OAUTH');
    asserts.assertEquals(ctx.token, record);
    asserts.assertStrictEquals(ctx.session, undefined);
    asserts.assertStrictEquals(ctx.principal.kind, 'TOKEN');
    asserts.assertStrictEquals(ctx.principal.id, record.id);
    asserts.assertStrictEquals(ctx.principal.userId, 'at-editor');
    asserts.assertEquals(ctx.principal.metadata, { label: 'laptop' });
    asserts.assert(await ctx.principal.hasPermission('Post', 'EDIT'));
    asserts.assertFalse(await ctx.principal.hasPermission('Post', 'READ'));
  });

  it('refuses a token for any address but its own, compared exactly', async () => {
    await issue('at-address');
    asserts.assertStrictEquals((await present('at-address')).via, 'OAUTH');
    for (
      const resource of [
        'https://api.example.dev/mcp/',
        'https://api.example.dev/MCP',
        'https://API.example.dev/mcp',
        'https://api.example.dev',
        'https://other.example.dev/mcp',
        '',
      ]
    ) {
      await expectCode(present('at-address', resource), 'INVALID_CREDENTIALS');
    }
  });

  it('reports an expired token as SESSION_EXPIRED and refuses an unreadable expiry', async () => {
    await issue('at-expired', { expiresAt: new Date(Date.now() - 1) });
    await expectCode(present('at-expired'), 'SESSION_EXPIRED');
    for (const junk of [new Date(NaN), '2099-01-01 00:00:00', undefined]) {
      await issue('at-junk', { expiresAt: junk as Date });
      await expectCode(present('at-junk'), 'INVALID_CREDENTIALS');
    }
    // A record that went through JSON still reads.
    await issue('at-iso', { expiresAt: '2099-01-01T00:00:00Z' as never });
    asserts.assertStrictEquals((await present('at-iso')).via, 'OAUTH');
  });

  it('allows nothing when the record has no grants, and fails loudly on malformed ones', async () => {
    for (const grants of [undefined, '', null]) {
      await issue('at-none', { grants: grants as string | undefined });
      const { principal } = await present('at-none');
      asserts.assertEquals(principal.grants, {});
      asserts.assertFalse(await principal.hasPermission('Post', 'READ'));
    }
    await issue('at-corrupt', { grants: '{"Post":-1}' });
    const error = await expectCode(present('at-corrupt'), 'INVALID_GRANTS');
    asserts.assertStringIncludes(error.message, 'access token');
  });

  it('refuses a token whose person is inactive or gone', async () => {
    await issue('at-locked', { userId: 'at-locked' });
    const locked = await expectCode(present('at-locked'), 'NOT_ACTIVE');
    asserts.assertStringIncludes(locked.message, "'LOCKED'");
    await issue('at-orphan', { userId: 'nobody' });
    await expectCode(present('at-orphan'), 'INVALID_CREDENTIALS');
  });

  it('asks the hook on every request, so a revoked token fails on the next one whatever is cached', async () => {
    const { id } = await issue('at-revoked');
    asked.length = 0;
    await present('at-revoked', RESOURCE, cached);
    await present('at-revoked', RESOURCE, cached);
    asserts.assertEquals(asked, [id, id]);
    tokens.delete(id);
    await expectCode(
      present('at-revoked', RESOURCE, cached),
      'INVALID_CREDENTIALS',
    );
  });

  it('never takes a session token for an access token, nor the reverse', async () => {
    await issue('at-crossed');
    const { session } = await cached.createSession('at-owner');
    // Both warm in whatever cache could confuse them.
    await present('at-crossed', RESOURCE, cached);
    await cached.authenticate({ scheme: 'BEARER', token: session.token });
    await expectCode(
      present(session.token, RESOURCE, cached),
      'INVALID_CREDENTIALS',
    );
    await expectCode(
      cached.authenticate({ scheme: 'BEARER', token: 'at-crossed' }),
      'INVALID_CREDENTIALS',
    );
  });

  it('refuses a record the hook returned for another id', async () => {
    // Its principal would re-resolve by that id: here, as the person.
    const record = await issue('at-mixed-up');
    const wrong = Pact.create({
      ...BASE,
      hooks: {
        ...store.hooks,
        getAccessToken: () => ({ ...record, id: 'at-owner' }),
      },
    });
    await expectCode(
      present('at-mixed-up', RESOURCE, wrong),
      'INVALID_CREDENTIALS',
    );
  });

  it('needs the hook, refuses an empty token or address, and reports a refusal as OAUTH', async () => {
    const bare = Pact.create({ ...BASE, hooks: store.hooks });
    await expectCode(present('at-x', RESOURCE, bare), 'MISSING_HOOK');
    const refused: string[][] = [];
    const watched = Pact.create({
      ...BASE,
      hooks,
      options: {
        _onauthenticateFailed: (scheme: string, code: string) => {
          refused.push([scheme, code]);
        },
      },
    });
    await issue('at-no-address', { resource: '' });
    const cases = [['', RESOURCE], ['at-no-address', ''], ['at-x', RESOURCE]];
    for (const [token, resource] of cases) {
      await expectCode(
        present(token!, resource, watched),
        'INVALID_CREDENTIALS',
      );
    }
    asserts.assertEquals(refused, [
      ['OAUTH', 'INVALID_CREDENTIALS'],
      ['OAUTH', 'INVALID_CREDENTIALS'],
      ['OAUTH', 'INVALID_CREDENTIALS'],
    ]);
  });

  it('resolves a token by id through the hook each time, never from the principal cache', async () => {
    const batched = Pact.create({
      ...BASE,
      hooks: {
        ...hooks,
        getPrincipal: (id: string): PactPrincipal<'Post'> | null =>
          id === 'at-owner' ? { kind: 'USER', id, grants: {} } : null,
        getPrincipals: () => [],
      },
      options: { cache: { ttl: { principal: 60 } } },
    });
    const { id } = await issue('at-by-id');
    const batch = async () => (await batched.principalsOf([id])).get(id);
    asserts.assertStrictEquals((await cached.principalOf(id))?.kind, 'TOKEN');
    asserts.assertStrictEquals((await batch())?.kind, 'TOKEN');
    asserts.assert(await cached.hasPermission(id, 'Post', 'READ'));
    tokens.delete(id);
    asserts.assertStrictEquals(await cached.principalOf(id), null);
    asserts.assertStrictEquals(await batch(), null);
    asserts.assertFalse(await cached.hasPermission(id, 'Post', 'READ'));
  });
});

// =============================================================================
// Owner limit
// =============================================================================

describe('Pact owner limit', () => {
  type Mods = 'Post' | 'Billing';
  type Grants = Record<string, bigint>;
  const RESOURCE = 'https://api.example.dev/mcp';
  const ALL_CACHES = { principal: 60, apiKey: 60, signingKey: 60 };

  /**
   * One store behind every hook a key or token goes through. `kl` (an API
   * key), `sl` (a signing key) and the token `tl` belong to `owner` and
   * carry READ, EDIT and DELETE on Post; `owner` holds READ.
   */
  const makeWorld = async () => {
    const people = new Map<string, Grants>([['owner', { Post: 1n }]]);
    const own = { Post: 7n };
    const { publicKey, privateKey } = await signingPair('ES256');
    const keys = new Map<string, PactStoredApiKey>();
    const signingKeys = new Map<string, PactStoredSigningKey>();
    const tokenId = await sha256('tl');
    const base = { userId: 'owner', status: 'ACTIVE' };
    const grants = serializeGrants(own);
    keys.set('kl', { ...base, id: 'kl', secret: 'shh', grants });
    signingKeys.set('sl', {
      ...base,
      id: 'sl',
      publicKey: JSON.stringify(publicKey),
      algorithm: 'ES256',
      grants,
    });
    const token: PactStoredAccessToken = {
      id: tokenId,
      connectionId: 'c1',
      userId: 'owner',
      clientId: 'app',
      resource: RESOURCE,
      scopes: [],
      expiresAt: new Date(Date.now() + 3_600_000),
      grants,
    };
    const calls: string[] = [];
    const count =
      <A extends unknown[], R>(name: string, fn: (...a: A) => R) =>
      (...args: A): R => {
        calls.push(`${name} ${JSON.stringify(args)}`);
        return fn(...args);
      };
    const hooks = {
      getUser: count('getUser', (q: { by: string; id?: string }) => {
        const held = people.get(q.id ?? '');
        return held === undefined
          ? null
          : { id: q.id!, status: 'ACTIVE', grants: serializeGrants(held) };
      }),
      getApiKey: count('getApiKey', (id: string) => keys.get(id) ?? null),
      saveApiKey: (key: PactStoredApiKey) => {
        keys.set(key.id, key);
      },
      getSigningKey: count(
        'getSigningKey',
        (id: string) => signingKeys.get(id) ?? null,
      ),
      saveSigningKey: (key: PactStoredSigningKey) => {
        signingKeys.set(key.id, key);
      },
      getAccessToken: count(
        'getAccessToken',
        (id: string) => id === tokenId ? token : null,
      ),
    };
    const make = (
      ownerLimit: PactOptions['ownerLimit'],
      ttl: Record<string, number> = {},
    ) =>
      Pact.create({ ...BASE, hooks, options: { ownerLimit, cache: { ttl } } });
    const signature = await signAs('ES256', 'body', privateKey);
    const schemes = {
      APIKEY: { scheme: 'APIKEY', keyId: 'kl', secret: 'shh' },
      HMAC: {
        scheme: 'HMAC',
        keyId: 'kl',
        payload: 'body',
        signature: await signHMAC('body', 'shh'),
      },
      SIGNATURE: {
        scheme: 'SIGNATURE',
        keyId: 'sl',
        payload: 'body',
        signature,
      },
      OAUTH: { scheme: 'OAUTH', token: 'tl', resource: RESOURCE },
    } as const;
    return { people, keys, signingKeys, token, calls, hooks, make, schemes };
  };
  const ON = { keys: true, tokens: true };
  const OFF = { keys: false, tokens: false };

  it('answers exactly when the key alone and its owner alone both would', async () => {
    let seed = 20261227;
    const random = (n: number): number => {
      // Numerical Recipes' LCG: the same pairs on every run and runtime.
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const pool = [
      'Post',
      '::Post',
      'acme::Post',
      'beta::Post',
      'Billing',
      '::Billing',
      'acme::Billing',
      'a::b::Post',
      'acme::Undeclared',
      'constructor',
    ];
    const generate = (): Grants => {
      const grants: Grants = {};
      for (const key of pool) {
        // Bits 8 and 16 are not in the catalog.
        if (random(2) === 0) grants[key] = BigInt(random(32) - 6);
      }
      return grants;
    };
    let held: Record<string, PactPrincipal<Mods>> = {};
    const hooks = { getPrincipal: (id: string) => held[id] ?? null };
    const alone = Pact.create({ ...BASE, hooks });
    const limited = Pact.create({
      ...BASE,
      hooks,
      options: { ownerLimit: { keys: true } },
    });
    const checks: [string, 'READ' | 'EDIT' | 'DELETE'][] = [];
    for (const tenant of ['', '::', 'acme::', 'beta::', 'other::', 'a::b::']) {
      checks.push([`${tenant}Billing`, 'READ']);
      for (const permission of ['READ', 'EDIT', 'DELETE'] as const) {
        checks.push([`${tenant}Post`, permission]);
      }
    }
    const seen = { both: 0, keyOnly: 0, ownerOnly: 0 };
    for (let i = 0; i < 400; i++) {
      held = {
        owner: { kind: 'USER', id: 'owner', grants: generate() },
        key: { kind: 'APIKEY', id: 'key', userId: 'owner', grants: generate() },
      };
      const key = (await alone.principalOf('key'))!;
      const owner = (await alone.principalOf('owner'))!;
      const actual = (await limited.principalOf('key'))!;
      for (const [module, permission] of checks) {
        const at = module as Mods;
        const byKey = await key.hasPermission(at, permission);
        const byOwner = await owner.hasPermission(at, permission);
        if (byKey && byOwner) seen.both++;
        else if (byKey) seen.keyOnly++;
        else if (byOwner) seen.ownerOnly++;
        asserts.assertStrictEquals(
          await actual.hasPermission(at, permission),
          byKey && byOwner,
          `pair ${i}: ${permission} in ${module}`,
        );
      }
    }
    // Every outcome came up often, so agreement means something.
    for (const [outcome, times] of Object.entries(seen)) {
      asserts.assert(times > 500, `${outcome}: ${times}`);
    }
  });

  it('shows what is left once per module and tenant', async () => {
    const rows: Record<string, PactPrincipal<Mods>> = {
      owner: {
        kind: 'USER',
        id: 'owner',
        grants: { Post: 1n, 'acme::Post': 4n, 'beta::Post': 2n, Billing: 1n },
      },
      key: {
        kind: 'APIKEY',
        id: 'key',
        userId: 'owner',
        grants: { '::Post': 3n, 'acme::Post': 4n, 'a::b::Post': 7n },
        metadata: { label: 'ci' },
      },
    };
    const pact = Pact.create({
      ...BASE,
      hooks: { getPrincipal: (id: string) => rows[id] ?? null },
      options: { ownerLimit: { keys: true } },
    });
    const key = (await pact.principalOf('key'))!;
    asserts.assertEquals(key.grants, {
      Post: 1n,
      'acme::Post': 5n,
      'beta::Post': 3n,
    });
    asserts.assertEquals(key.metadata, { label: 'ci' });
  });

  it('limits every way a key or token principal is handed out, cold and warm', async () => {
    for (const ttl of [{}, ALL_CACHES]) {
      const { make, schemes, token, keys } = await makeWorld();
      const pact = make(ON, ttl);
      const limited = { Post: 1n };
      for (const credential of Object.values(schemes)) {
        for (const pass of ['cold', 'warm']) {
          const at = `${credential.scheme} ${pass}`;
          const ctx = await pact.authenticate(credential);
          asserts.assertEquals(ctx.principal.grants, limited, at);
          const { id } = ctx.principal;
          asserts.assertEquals(
            (await pact.principalOf(id))?.grants,
            limited,
            at,
          );
          const listed = await pact.principalsOf([id, 'owner']);
          asserts.assertEquals(listed.get(id)?.grants, limited, at);
          asserts.assert(await pact.hasPermission(id, 'Post', 'READ'), at);
          asserts.assertFalse(await pact.hasPermission(id, 'Post', 'EDIT'), at);
          await pact.assert(id, 'Post', 'READ');
          await expectCode(
            pact.assert(id, 'Post', 'EDIT'),
            'PERMISSION_DENIED',
          );
        }
      }
      // The records keep what the hooks returned.
      const oauth = await pact.authenticate(schemes.OAUTH);
      asserts.assertStrictEquals(oauth.token, token);
      asserts.assertStrictEquals(token.grants, serializeGrants({ Post: 7n }));
      asserts.assertStrictEquals(keys.get('kl')!.grants, token.grants);
    }
  });

  it('limits the getPrincipals path, and keys and tokens the app answers itself', async () => {
    for (const ttl of [{}, ALL_CACHES]) {
      const { hooks, token } = await makeWorld();
      const rows: Record<string, PactPrincipal<Mods>> = {
        owner: { kind: 'USER', id: 'owner', grants: { Post: 1n } },
        app: {
          kind: 'APIKEY',
          id: 'app',
          userId: 'owner',
          grants: { Post: 7n },
        },
        tok: {
          kind: 'TOKEN',
          id: 'tok',
          userId: 'owner',
          grants: { Post: 7n },
        },
        service: { kind: 'APIKEY', id: 'service', grants: { Post: 7n } },
      };
      const batched = Pact.create({
        ...BASE,
        hooks: {
          ...hooks,
          getPrincipal: (id: string) => rows[id] ?? null,
          getPrincipals: (ids: readonly string[]) =>
            ids.flatMap((id) => rows[id] ?? []),
        },
        options: { ownerLimit: ON, cache: { ttl } },
      });
      const ids = ['kl', 'sl', token.id, 'app', 'tok', 'owner', 'service'];
      for (const pass of ['cold', 'warm']) {
        const list = await batched.principalsOf(ids);
        for (const id of ids) {
          const expected = { Post: id === 'service' ? 7n : 1n };
          asserts.assertEquals(list.get(id)?.grants, expected, `${id} ${pass}`);
          asserts.assertEquals(
            (await batched.principalOf(id))?.grants,
            expected,
            `${id} ${pass} alone`,
          );
        }
      }
    }
  });

  it('asks the hooks for nothing more than without the limit', async () => {
    for (const ttl of [{}, ALL_CACHES]) {
      const { make, calls, schemes } = await makeWorld();
      const on = make(ON, ttl);
      const off = make(OFF, ttl);
      for (const credential of Object.values(schemes)) {
        const run = async (pact: typeof on): Promise<string[]> => {
          await pact.clearCache();
          calls.length = 0;
          for (let i = 0; i < 2; i++) {
            const { principal } = await pact.authenticate(credential);
            await pact.hasPermission(principal.id, 'Post', 'READ');
            await pact.principalsOf([principal.id]);
          }
          return calls.toSorted();
        };
        const without = await run(off);
        asserts.assert(without.length > 0);
        asserts.assertEquals(await run(on), without, credential.scheme);
      }
    }
  });

  it('finds the owner of a listed key in the same getPrincipals answer', async () => {
    const { hooks, calls } = await makeWorld();
    const pact = Pact.create({
      ...BASE,
      hooks: {
        ...hooks,
        getPrincipal: (id: string) => {
          calls.push(`getPrincipal ${id}`);
          return id === 'owner'
            ? { kind: 'USER' as const, id, grants: { Post: 1n } }
            : null;
        },
        getPrincipals: (ids: readonly string[]) => {
          calls.push(`getPrincipals ${ids}`);
          return ids.includes('owner')
            ? [{ kind: 'USER' as const, id: 'owner', grants: { Post: 1n } }]
            : [];
        },
      },
      options: { ownerLimit: ON, cache: { ttl: ALL_CACHES } },
    });
    const list = async () => {
      calls.length = 0;
      const found = await pact.principalsOf(['kl', 'owner']);
      asserts.assertEquals(found.get('kl')?.grants, { Post: 1n });
      return calls.map((call) => call.split(' ')[0]);
    };
    asserts.assertEquals(await list(), ['getPrincipals', 'getApiKey']);
    asserts.assertEquals(await list(), []);
    // The key's entry is warm, its owner's is not.
    await pact.invalidatePrincipal('owner');
    asserts.assertEquals(await list(), ['getPrincipals']);
  });

  it('follows the owner: a loss reaches the next request, a gain adds nothing', async () => {
    const { make, people, schemes } = await makeWorld();
    const pact = make(ON);
    for (const credential of Object.values(schemes)) {
      const grants = async () =>
        (await pact.authenticate(credential)).principal.grants;
      people.set('owner', { Post: 3n });
      asserts.assertEquals(await grants(), { Post: 3n });
      people.set('owner', { Billing: 1n });
      asserts.assertEquals(await grants(), {});
      people.set('owner', { Post: 15n, Billing: 1n });
      asserts.assertEquals(await grants(), { Post: 7n });
    }
  });

  it('reaches a warm key entry and a held principal through invalidatePrincipal(owner)', async () => {
    const { make, people, calls, schemes } = await makeWorld();
    const pact = make(ON, ALL_CACHES);
    for (const credential of Object.values(schemes)) {
      // Resolved first while the owner holds less than the key: were that
      // result cached, the owner's gain would never reach it.
      people.set('owner', { Post: 1n });
      await pact.clearCache();
      const { principal: held } = await pact.authenticate(credential);
      const can = async () => [
        await held.hasPermission('Post', 'EDIT'),
        await pact.hasPermission(held.id, 'Post', 'EDIT'),
      ];
      asserts.assertEquals(await can(), [false, false]);
      const changes = [[7n, true], [1n, false], [7n, true]] as const;
      for (const [mask, expected] of changes) {
        people.set('owner', { Post: mask });
        await pact.invalidatePrincipal('owner');
        calls.length = 0;
        asserts.assertEquals(
          await can(),
          [expected, expected],
          `${credential.scheme} ${mask}`,
        );
        if (credential.scheme !== 'OAUTH') {
          // The key itself came from the cache, unlimited.
          asserts.assertEquals(calls, ['getUser [{"by":"ID","id":"owner"}]']);
        }
      }
    }
  });

  it('leaves service keys alone, and changes nothing where it is off', async () => {
    const { make, keys, schemes } = await makeWorld();
    const { userId: _, ...service } = keys.get('kl')!;
    keys.set('ks', { ...service, id: 'ks' });
    const asService = { scheme: 'APIKEY', keyId: 'ks', secret: 'shh' } as const;
    const grants = async (
      limits: PactOptions['ownerLimit'],
      credential: Parameters<Pact<typeof BASE.bits, Mods>['authenticate']>[0],
    ) => (await make(limits).authenticate(credential)).principal.grants;
    asserts.assertEquals(await grants(ON, asService), { Post: 7n });
    // Tokens are limited unless switched off, keys only when switched on.
    const { APIKEY, SIGNATURE, OAUTH } = schemes;
    for (const limits of [undefined, {}, { tokens: undefined }]) {
      asserts.assertEquals(await grants(limits, APIKEY), { Post: 7n });
      asserts.assertEquals(await grants(limits, SIGNATURE), { Post: 7n });
      asserts.assertEquals(await grants(limits, OAUTH), { Post: 1n });
    }
    asserts.assertEquals(await grants({ tokens: false }, OAUTH), { Post: 7n });
    asserts.assertEquals(
      await grants({ keys: true, tokens: false }, OAUTH),
      { Post: 7n },
    );
    // A key the app's own getPrincipal answers was never checked for an owner.
    const answered = {
      kind: 'APIKEY' as const,
      id: 'app',
      userId: 'gone',
      grants: { Post: 7n },
    };
    for (const [ownerKeys, expected] of [[false, 7n], [true, undefined]]) {
      const pact = Pact.create({
        ...BASE,
        hooks: { getPrincipal: (id: string) => id === 'app' ? answered : null },
        options: { ownerLimit: { keys: ownerKeys as boolean } },
      });
      asserts.assertStrictEquals(
        (await pact.principalOf('app'))?.grants.Post,
        expected,
      );
    }
  });

  it('refuses a token record that names no person', async () => {
    const { make, token, schemes } = await makeWorld();
    for (const limits of [ON, OFF]) {
      const pact = make(limits);
      for (const userId of [undefined, null, '']) {
        // A row whose user column the hook forgot to map.
        Object.assign(token, { userId });
        await expectCode(
          pact.authenticate(schemes.OAUTH),
          'INVALID_CREDENTIALS',
        );
        asserts.assertStrictEquals(await pact.principalOf(token.id), null);
      }
    }
  });

  it('takes only a person for an owner', async () => {
    // Its own owner is not consulted, so a key cannot vouch for another.
    const rows: Record<string, PactPrincipal<Mods>> = {
      wide: {
        kind: 'APIKEY',
        id: 'wide',
        userId: 'nobody',
        grants: { Post: 7n },
      },
      loop: {
        kind: 'APIKEY',
        id: 'loop',
        userId: 'loop',
        grants: { Post: 7n },
      },
      key: { kind: 'APIKEY', id: 'key', userId: 'wide', grants: { Post: 7n } },
    };
    for (const ttl of [{}, { principal: 60 }]) {
      const pact = Pact.create({
        ...BASE,
        hooks: { getPrincipal: (id: string) => rows[id] ?? null },
        options: { ownerLimit: ON, cache: { ttl } },
      });
      for (const id of ['wide', 'loop', 'key', 'key']) {
        asserts.assertStrictEquals(await pact.principalOf(id), null, id);
      }
      await expectCode(
        pact.assertWithinOwner('wide', { Post: 1n }),
        'GRANTS_EXCEED_OWNER',
      );
    }
  });

  it('refuses at construction a limit that cannot read the owner, and a value that is not a boolean', () => {
    const getAccessToken = () => null;
    const refused = [
      { options: { ownerLimit: { keys: true } } },
      { hooks: { getAccessToken } },
      { hooks: { getAccessToken }, options: { ownerLimit: { tokens: true } } },
      {
        hooks: { getAccessToken },
        options: { ownerLimit: { tokens: undefined } },
      },
    ];
    for (const definition of refused) {
      const error = expectThrowCode(
        () => Pact.create({ ...BASE, ...definition }),
        'MISSING_HOOK',
      );
      asserts.assertStringIncludes(error.message, 'ownerLimit');
    }
    for (
      const definition of [
        { hooks: { getAccessToken }, options: { ownerLimit: OFF } },
        { hooks: { getAccessToken, getUser: () => null } },
        { hooks: { getPrincipal: () => null }, options: { ownerLimit: ON } },
        { hooks: { getApiKey: () => null } },
      ]
    ) {
      Pact.create({ ...BASE, ...definition });
    }
    for (const junk of [null, true, [], { keys: 'false' }, { tokens: 0 }]) {
      expectThrowCode(
        () =>
          Pact.create({
            ...BASE,
            hooks: { getUser: () => null },
            options: { ownerLimit: junk as never },
          }),
        'INVALID_OPTION',
      );
    }
  });

  it('assertWithinOwner names each grant the owner does not cover', async () => {
    const { make, people } = await makeWorld();
    // It works whatever the limit says, and never from the cache.
    const pact = make(OFF, ALL_CACHES);
    people.set('owner', { '::Post': 1n, 'acme::Post': 2n, Billing: 8n });
    await pact.principalOf('owner');
    const excess = async (
      grants: Record<string, bigint>,
      userId = 'owner',
    ): Promise<unknown> => {
      try {
        await pact.assertWithinOwner(userId, grants as Record<Mods, bigint>);
        return null;
      } catch (error) {
        asserts.assert(error instanceof PactError);
        asserts.assertStrictEquals(error.code, 'GRANTS_EXCEED_OWNER');
        asserts.assertStrictEquals(error.context.userId, userId);
        return error.context.excess;
      }
    };
    const cases: [Record<string, bigint>, unknown][] = [
      [{}, null],
      [{ Post: 1n, '::Post': 1n, 'other::Post': 1n }, null],
      [{ 'acme::Post': 3n }, null],
      // A tenant grant covers neither the global one nor another tenant.
      [{ Post: 3n }, { Post: ['EDIT'] }],
      [{ '::Post': 2n }, { '::Post': ['EDIT'] }],
      [{ 'other::Post': 7n }, { 'other::Post': ['EDIT', 'DELETE'] }],
      // Bits no permission names.
      [{ Billing: 8n }, null],
      [{ Billing: 25n, Post: 1n }, { Billing: ['READ', '0x10'] }],
      // Nothing is held in a module that is not declared, or not a key.
      [{ Undeclared: 1n }, { Undeclared: ['READ'] }],
      [{ constructor: 4n }, { constructor: ['DELETE'] }],
      [{ 'a::b::Post': 3n }, { 'a::b::Post': ['EDIT'] }],
      [JSON.parse('{"__proto__":1}', (k, v) => k === '' ? v : 1n), {
        ['__proto__']: ['READ'],
      }],
      // As in a check, a negative mask is nothing.
      [{ Post: -1n }, null],
    ];
    for (const [grants, expected] of cases) {
      asserts.assertEquals(
        await excess(grants),
        expected,
        Object.keys(grants).join(),
      );
    }
    // A person who is gone holds nothing, and so does an id that is none.
    asserts.assertEquals(await excess({ Post: 1n }, 'gone'), {
      Post: ['READ'],
    });
    asserts.assertEquals(await excess({}, 'gone'), null);
    people.set(' owner', { Post: 1n });
    asserts.assertEquals(await excess({ Post: 1n }, ' owner'), {
      Post: ['READ'],
    });
    // Read again: nothing here came from the warm entry.
    people.set('owner', {});
    asserts.assertEquals(await excess({ Post: 1n }), { Post: ['READ'] });
    const error = await expectCode(
      pact.assertWithinOwner('owner', { Post: 3n, 'acme::Billing': 1n }),
      'GRANTS_EXCEED_OWNER',
    );
    asserts.assertStringIncludes(error.message, "'owner'");
    asserts.assertStringIncludes(error.message, '"acme::Billing":["READ"]');
    await expectCode(
      Pact.create({ ...BASE }).assertWithinOwner('owner', {}),
      'MISSING_HOOK',
    );
  });

  it('assertWithinOwner gives an inactive person nothing', async () => {
    const pact = Pact.create({
      ...BASE,
      hooks: {
        getUser: () => ({
          id: 'owner',
          status: 'LOCKED',
          grants: serializeGrants({ Post: 7n }),
        }),
      },
    });
    await expectCode(
      pact.assertWithinOwner('owner', { Post: 1n }),
      'GRANTS_EXCEED_OWNER',
    );
  });

  it('refuses to create either kind of key beyond its owner, saving nothing', async () => {
    const { make, keys, signingKeys } = await makeWorld();
    const { publicKey } = await signingPair('ES256');
    const create = {
      api: (pact: ReturnType<typeof make>, userId?: string, mask = 3n) =>
        pact.issueApiKey({ userId, grants: { Post: mask } }),
      signing: (pact: ReturnType<typeof make>, userId?: string, mask = 3n) =>
        pact.registerSigningKey({
          publicKey,
          algorithm: 'ES256',
          userId,
          grants: { Post: mask },
        }),
    };
    const saved = () => keys.size + signingKeys.size;
    for (const issue of [create.api, create.signing]) {
      const on = make({ keys: true });
      const before = saved();
      const error = await expectCode(issue(on, 'owner'), 'GRANTS_EXCEED_OWNER');
      asserts.assertEquals(error.context.excess, { Post: ['EDIT'] });
      await expectCode(issue(on, 'gone', 1n), 'GRANTS_EXCEED_OWNER');
      asserts.assertStrictEquals(saved(), before);
      await issue(on, 'owner', 1n);
      await issue(on);
      await issue(make(undefined), 'owner');
      asserts.assertStrictEquals(saved(), before + 3);
    }
  });
});

// =============================================================================
// Passkeys
// =============================================================================

describe('Pact passkeys', () => {
  const RP_ID = 'example.dev';
  const ORIGIN = 'https://app.example.dev';
  const store = makeStore();
  store.seed('ada', 'ada@example.dev');
  store.seed('sam', 'sam@example.dev', { status: 'LOCKED' });
  const passkeys = new Map<string, PactStoredPasskey>();
  const counters: [string, number][] = [];
  const events: { event: string; detail: unknown[] }[] = [];
  const pact = Pact.create({
    ...BASE,
    hooks: {
      getUser: store.hooks.getUser,
      getPasskey: (id) => passkeys.get(id) ?? null,
      getPasskeys: (userId) =>
        [...passkeys.values()].filter((p) => p.userId === userId),
      savePasskey: (record) => {
        passkeys.set(record.id, record);
      },
      updatePasskeyCounter: (id, signCount) => {
        counters.push([id, signCount]);
        const existing = passkeys.get(id)!;
        passkeys.set(id, { ...existing, signCount });
      },
    },
    options: {
      cache: { ttl: { session: 5 } }, // cache-only session store
      passkeys: { rpId: RP_ID, rpName: 'Example', origins: [ORIGIN] },
    },
  });
  pact.on('login', (principal, method) => {
    events.push({ event: 'login', detail: [principal.id, method] });
  });
  pact.on('loginFailed', (identifier, code) => {
    events.push({ event: 'loginFailed', detail: [identifier, code] });
  });
  pact.on('passkeyCloneSuspected', (credentialId, userId) => {
    events.push({
      event: 'passkeyCloneSuspected',
      detail: [credentialId, userId],
    });
  });

  it('should gate the feature at construction, loudly', async () => {
    // Config without hooks: MISSING_HOOK at boot, not mid-request.
    const boot = asserts.assertThrows(
      () =>
        Pact.create({
          ...BASE,
          hooks: { getUser: store.hooks.getUser },
          options: {
            passkeys: { rpId: RP_ID, rpName: 'Example', origins: [ORIGIN] },
          },
        }),
      PactError,
    );
    asserts.assertStrictEquals(boot.code, 'MISSING_HOOK');
    // Ceremonies without config: INVALID_OPTION.
    const off = Pact.create({
      ...BASE,
      hooks: { getUser: store.hooks.getUser },
    });
    await asserts.assertRejects(
      () => off.beginPasskeyLogin(),
      PactError,
      'passkeys option block',
    );
  });

  it('should run registration end to end and refuse duplicates', async () => {
    const begin = await pact.beginPasskeyRegistration('ada', 'Ada L.');
    asserts.assertStrictEquals(begin.options.rp.id, RP_ID);
    asserts.assertStrictEquals(begin.options.user.displayName, 'Ada L.');
    asserts.assertStrictEquals(begin.options.attestation, 'none');
    asserts.assertEquals(
      begin.options.pubKeyCredParams.map((p) => p.alg).sort((a, b) => a - b),
      [-257, -7],
    );
    asserts.assertStrictEquals(begin.options.challenge, begin.challenge);
    const authenticator = await createAuthenticator(RP_ID);
    const record = await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
      }),
      { challenge: begin.challenge },
    );
    asserts.assertStrictEquals(record.userId, 'ada');
    asserts.assert(passkeys.has(record.id), 'savePasskey must persist');
    // The same credential cannot register twice.
    const again = await pact.beginPasskeyRegistration('ada');
    asserts.assertStrictEquals(again.options.excludeCredentials.length, 1);
    const dup = await asserts.assertRejects(
      async () =>
        await pact.finishPasskeyRegistration(
          'ada',
          await authenticator.registrationResponse({
            challenge: again.challenge,
            origin: ORIGIN,
          }),
          { challenge: again.challenge },
        ),
      PactError,
    );
    asserts.assertStrictEquals(dup.code, 'PASSKEY_REGISTRATION_FAILED');
  });

  it('should offer the configured algorithms in their order', async () => {
    const ordered = Pact.create({
      ...BASE,
      hooks: {
        getUser: store.hooks.getUser,
        getPasskey: () => null,
        getPasskeys: () => [],
        savePasskey: () => {},
        updatePasskeyCounter: () => {},
      },
      options: {
        cache: { ttl: { session: 5 } },
        passkeys: {
          rpId: RP_ID,
          rpName: 'Example',
          origins: [ORIGIN],
          algorithms: ['ES512', 'RS384'],
        },
      },
    });
    const begin = await ordered.beginPasskeyRegistration('ada');
    asserts.assertEquals(
      begin.options.pubKeyCredParams.map((p) => p.alg),
      [-36, -258],
    );
  });

  it('should refuse registration for unknown or inactive users', async () => {
    for (const userId of ['ghost', 'sam']) {
      const error = await asserts.assertRejects(
        () => pact.beginPasskeyRegistration(userId),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'PASSKEY_REGISTRATION_FAILED');
    }
  });

  it('should log in with a passkey and mint a working session', async () => {
    events.length = 0;
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
      }),
      { challenge: begin.challenge },
    );
    const login = await pact.beginPasskeyLogin('ada@example.dev');
    asserts.assert(
      login.options.allowCredentials.some(
        (c) => c.id === authenticator.credentialId,
      ),
      'identifier-first login lists the user credentials',
    );
    const result = await pact.finishPasskeyLogin(
      await authenticator.assertionResponse({
        challenge: login.challenge,
        origin: ORIGIN,
        signCount: 1,
      }),
      { challenge: login.challenge },
    );
    asserts.assertStrictEquals(result.principal.id, 'ada');
    const ctx = await pact.authenticate({
      scheme: 'BEARER',
      token: result.session.token,
    });
    asserts.assertStrictEquals(ctx.principal.id, 'ada');
    const loginEvent = events.find((e) => e.event === 'login');
    asserts.assertEquals(loginEvent?.detail, ['ada', 'PASSKEY']);
    asserts.assert(
      counters.some(([id, n]) => id === authenticator.credentialId && n === 1),
      'updatePasskeyCounter must record the advance',
    );
  });

  it('should verify a passkey without minting a session, and refuse an owner who can no longer sign in', async () => {
    events.length = 0;
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
      }),
      { challenge: begin.challenge },
    );
    const assertion = async (signCount: number) => {
      const login = await pact.beginPasskeyLogin();
      return [
        await authenticator.assertionResponse({
          challenge: login.challenge,
          origin: ORIGIN,
          signCount,
          userHandle: 'ada',
        }),
        { challenge: login.challenge },
      ] as const;
    };
    const principal = await pact.verifyPasskeyLogin(...await assertion(1));
    asserts.assertStrictEquals(principal.id, 'ada');
    asserts.assert(await principal.hasPermission('Post', 'READ'));
    asserts.assertEquals(events, []);
    store.byId.set('ada', { ...store.byId.get('ada')!, status: 'LOCKED' });
    try {
      await expectCode(
        pact.verifyPasskeyLogin(...await assertion(2)),
        'INVALID_CREDENTIALS',
      );
    } finally {
      store.byId.set('ada', { ...store.byId.get('ada')!, status: 'ACTIVE' });
    }
    asserts.assertStrictEquals(events.at(-1)?.event, 'loginFailed');
  });

  it('should support usernameless login via the discoverable path', async () => {
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
      }),
      { challenge: begin.challenge },
    );
    const login = await pact.beginPasskeyLogin();
    asserts.assertStrictEquals(login.options.allowCredentials.length, 0);
    const result = await pact.finishPasskeyLogin(
      await authenticator.assertionResponse({
        challenge: login.challenge,
        origin: ORIGIN,
        signCount: 1,
        userHandle: 'ada',
      }),
      { challenge: login.challenge },
    );
    asserts.assertStrictEquals(result.principal.id, 'ada');
    // A mismatched user handle fails closed.
    const again = await pact.beginPasskeyLogin();
    const mismatch = await asserts.assertRejects(
      async () =>
        await pact.finishPasskeyLogin(
          await authenticator.assertionResponse({
            challenge: again.challenge,
            origin: ORIGIN,
            signCount: 5,
            userHandle: 'someone-else',
          }),
          { challenge: again.challenge },
        ),
      PactError,
    );
    asserts.assertStrictEquals(mismatch.code, 'INVALID_CREDENTIALS');
  });

  it('should hide unknown identifiers behind the usernameless shape', async () => {
    const known = await pact.beginPasskeyLogin('ghost@example.dev');
    asserts.assertStrictEquals(known.options.allowCredentials.length, 0);
  });

  it('should collapse failures to 401 and surface clones server-side', async () => {
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
        signCount: 7,
      }),
      { challenge: begin.challenge },
    );
    events.length = 0;
    // Unknown credential id.
    const login1 = await pact.beginPasskeyLogin();
    const bogus = await authenticator.assertionResponse({
      challenge: login1.challenge,
      origin: ORIGIN,
      signCount: 8,
    });
    const unknown = await asserts.assertRejects(
      () =>
        pact.finishPasskeyLogin(
          { ...bogus, id: 'bm90LXJlZ2lzdGVyZWQ' },
          { challenge: login1.challenge },
        ),
      PactError,
    );
    asserts.assertStrictEquals(unknown.code, 'INVALID_CREDENTIALS');
    // Counter regression: rejected AND flagged.
    const login2 = await pact.beginPasskeyLogin();
    const clone = await asserts.assertRejects(
      async () =>
        await pact.finishPasskeyLogin(
          await authenticator.assertionResponse({
            challenge: login2.challenge,
            origin: ORIGIN,
            signCount: 7, // not above the registered 7
          }),
          { challenge: login2.challenge },
        ),
      PactError,
    );
    asserts.assertStrictEquals(clone.code, 'INVALID_CREDENTIALS');
    const suspected = events.find((e) => e.event === 'passkeyCloneSuspected');
    asserts.assertEquals(suspected?.detail, [
      authenticator.credentialId,
      'ada',
    ]);
    const failed = events.filter((e) => e.event === 'loginFailed');
    asserts.assert(
      failed.every((e) => e.detail[1] === 'INVALID_CREDENTIALS'),
      'all passkey login failures collapse outward',
    );
  });
});

describe('Pact passkeys hardening', () => {
  const RP_ID = 'example.dev';
  const ORIGIN = 'https://app.example.dev';
  const store = makeStore();
  store.seed('ada', 'ada@example.dev');
  store.seed('x'.repeat(65), 'long@example.dev'); // over the user-handle cap
  const passkeys = new Map<string, PactStoredPasskey>();
  const counters: [string, number][] = [];
  const events: { event: string; detail: unknown[] }[] = [];
  const pact = Pact.create({
    ...BASE,
    hooks: {
      getUser: store.hooks.getUser,
      getPasskey: (id) => passkeys.get(id) ?? null,
      getPasskeys: (userId) =>
        [...passkeys.values()].filter((p) => p.userId === userId),
      savePasskey: (record) => {
        passkeys.set(record.id, record);
      },
      updatePasskeyCounter: (id, signCount) => {
        counters.push([id, signCount]);
      },
    },
    options: {
      cache: { ttl: { session: 5 } },
      passkeys: { rpId: RP_ID, rpName: 'Example', origins: [ORIGIN] },
    },
  });
  pact.on('loginFailed', (identifier, code) => {
    events.push({ event: 'loginFailed', detail: [identifier, code] });
  });

  it('should reject a challenge mismatch through both finish paths', async () => {
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    const wrongChallenge = await pact.beginPasskeyRegistration('ada');
    // Registration: response signed over one challenge, expected = another.
    const registration = await asserts.assertRejects(
      async () =>
        await pact.finishPasskeyRegistration(
          'ada',
          await authenticator.registrationResponse({
            challenge: begin.challenge,
            origin: ORIGIN,
          }),
          { challenge: wrongChallenge.challenge },
        ),
      PactError,
    );
    asserts.assertStrictEquals(
      registration.code,
      'PASSKEY_REGISTRATION_FAILED',
    );
    // Register properly, then a login with a mismatched challenge.
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
      }),
      { challenge: begin.challenge },
    );
    events.length = 0;
    counters.length = 0;
    const login = await pact.beginPasskeyLogin();
    const other = await pact.beginPasskeyLogin();
    const denied = await asserts.assertRejects(
      async () =>
        await pact.finishPasskeyLogin(
          await authenticator.assertionResponse({
            challenge: login.challenge,
            origin: ORIGIN,
            signCount: 1,
          }),
          { challenge: other.challenge },
        ),
      PactError,
    );
    asserts.assertStrictEquals(denied.code, 'INVALID_CREDENTIALS');
    asserts.assertStrictEquals(
      counters.length,
      0,
      'no counter write on failure',
    );
    const failed = events.find((e) => e.event === 'loginFailed');
    asserts.assertEquals(failed?.detail, [
      `passkey:${authenticator.credentialId}`,
      'INVALID_CREDENTIALS',
    ]);
  });

  it('should refuse finish for unknown or inactive users', async () => {
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    const response = await authenticator.registrationResponse({
      challenge: begin.challenge,
      origin: ORIGIN,
    });
    const ghost = await asserts.assertRejects(
      () =>
        pact.finishPasskeyRegistration('ghost', response, {
          challenge: begin.challenge,
        }),
      PactError,
    );
    asserts.assertStrictEquals(ghost.code, 'PASSKEY_REGISTRATION_FAILED');
    asserts.assertFalse(
      passkeys.has(authenticator.credentialId),
      'nothing persisted for an unknown user',
    );
  });

  it('should reject a userId over the 64-byte user-handle cap', async () => {
    const error = await asserts.assertRejects(
      () => pact.beginPasskeyRegistration('x'.repeat(65)),
      PactError,
      'user-handle',
    );
    asserts.assertStrictEquals(error.code, 'PASSKEY_REGISTRATION_FAILED');
  });

  it('should skip the counter write for synced passkeys at zero', async () => {
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
        signCount: 0,
      }),
      { challenge: begin.challenge },
    );
    counters.length = 0;
    const login = await pact.beginPasskeyLogin();
    await pact.finishPasskeyLogin(
      await authenticator.assertionResponse({
        challenge: login.challenge,
        origin: ORIGIN,
        signCount: 0,
      }),
      { challenge: login.challenge },
    );
    asserts.assertStrictEquals(
      counters.length,
      0,
      'zero-counter assertions must not write',
    );
  });
});

describe('Pact passkeys multi-device', () => {
  const RP_ID = 'example.dev';
  const ORIGIN = 'https://app.example.dev';
  const store = makeStore();
  store.seed('ada', 'ada@example.dev');
  store.seed('bare', 'bare@example.dev'); // active user, no passkeys
  const passkeys = new Map<string, PactStoredPasskey>();
  const pact = Pact.create({
    ...BASE,
    hooks: {
      getUser: store.hooks.getUser,
      getPasskey: (id) => passkeys.get(id) ?? null,
      getPasskeys: (userId) =>
        [...passkeys.values()].filter((p) => p.userId === userId),
      savePasskey: (record) => {
        passkeys.set(record.id, record);
      },
      updatePasskeyCounter: (id, signCount) => {
        const existing = passkeys.get(id)!;
        passkeys.set(id, { ...existing, signCount });
      },
    },
    options: {
      cache: { ttl: { session: 5 } },
      passkeys: { rpId: RP_ID, rpName: 'Example', origins: [ORIGIN] },
    },
  });

  async function register(): Promise<
    Awaited<ReturnType<typeof createAuthenticator>>
  > {
    const authenticator = await createAuthenticator(RP_ID);
    const begin = await pact.beginPasskeyRegistration('ada');
    await pact.finishPasskeyRegistration(
      'ada',
      await authenticator.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGIN,
      }),
      { challenge: begin.challenge },
    );
    return authenticator;
  }

  it('should support several passkeys per user, each able to sign in', async () => {
    const first = await register();
    const second = await register();
    const begin = await pact.beginPasskeyLogin('ada@example.dev');
    const ids = begin.options.allowCredentials.map((c) => c.id);
    asserts.assertArrayIncludes(ids, [
      first.credentialId,
      second.credentialId,
    ]);
    // Transports reported at registration are echoed for browser UX.
    asserts.assert(
      begin.options.allowCredentials.every(
        (c) => c.transports?.includes('internal'),
      ),
    );
    for (const authenticator of [first, second]) {
      const login = await pact.beginPasskeyLogin();
      const result = await pact.finishPasskeyLogin(
        await authenticator.assertionResponse({
          challenge: login.challenge,
          origin: ORIGIN,
          signCount: 1,
        }),
        { challenge: login.challenge },
      );
      asserts.assertStrictEquals(result.principal.id, 'ada');
    }
  });

  it('should show a passkey-less known user as the empty usernameless shape', async () => {
    const begin = await pact.beginPasskeyLogin('bare@example.dev');
    asserts.assertStrictEquals(begin.options.allowCredentials.length, 0);
  });

  it('should fail closed on a userHandle that is not valid base64url', async () => {
    const authenticator = await register();
    const login = await pact.beginPasskeyLogin();
    const response = await authenticator.assertionResponse({
      challenge: login.challenge,
      origin: ORIGIN,
      signCount: 1,
    });
    const mangled = {
      ...response,
      response: { ...response.response, userHandle: '%%%not-base64%%%' },
    };
    const error = await asserts.assertRejects(
      () => pact.finishPasskeyLogin(mangled, { challenge: login.challenge }),
      PactError,
    );
    asserts.assertStrictEquals(error.code, 'INVALID_CREDENTIALS');
  });
});

describe('Pact passkey sites', () => {
  type SiteName = 'console' | 'admin';
  type Sites = Record<SiteName, PactPasskeyConfig>;
  const ORIGINS = {
    console: 'https://console.example.com',
    admin: 'https://admin.example.com',
  } as const;
  const SEPARATE: Sites = {
    console: {
      rpId: 'console.example.com',
      rpName: 'Console',
      origins: [ORIGINS.console],
      timeout: 30_000,
    },
    admin: {
      rpId: 'admin.example.com',
      rpName: 'Admin',
      origins: [ORIGINS.admin],
    },
  };
  /** One parent rpId: only the origin tells the two sites apart. */
  const SHARED: Sites = {
    console: { ...SEPARATE.console, rpId: 'example.com' },
    admin: { ...SEPARATE.admin, rpId: 'example.com' },
  };
  const LAYOUTS: [string, Sites][] = [
    ['separate rpIds', SEPARATE],
    ['a shared rpId', SHARED],
  ];
  const SITE_NAMES: SiteName[] = ['console', 'admin'];
  type Authenticator = Awaited<ReturnType<typeof createAuthenticator>>;

  /** A Pact over an in-memory store that records every hook and event. */
  function open(passkeys: PactOptions['passkeys']) {
    const store = makeStore();
    store.seed('ada', 'ada@example.com');
    const rows = new Map<string, PactStoredPasskey>();
    const calls: string[] = [];
    const events: unknown[][] = [];
    const pact = Pact.create({
      ...BASE,
      hooks: {
        getUser: (query) => {
          calls.push('getUser');
          return store.hooks.getUser(query);
        },
        getPasskey: (id) => {
          calls.push('getPasskey');
          return rows.get(id) ?? null;
        },
        getPasskeys: (userId) => {
          calls.push('getPasskeys');
          return [...rows.values()].filter((p) => p.userId === userId);
        },
        savePasskey: (record) => {
          calls.push('savePasskey');
          rows.set(record.id, record);
        },
        updatePasskeyCounter: (id, signCount) => {
          calls.push('updatePasskeyCounter');
          rows.set(id, { ...rows.get(id)!, signCount });
        },
        saveSession: (session) => {
          calls.push('saveSession');
          store.hooks.saveSession(session);
        },
        getSession: store.hooks.getSession,
        deleteSession: store.hooks.deleteSession,
      },
      options: { passkeys },
    });
    pact.on('login', (principal, method) => {
      events.push(['login', principal.id, method]);
    });
    pact.on('loginFailed', (identifier, code) => {
      events.push(['loginFailed', identifier, code]);
    });
    pact.on('passkeyCloneSuspected', (credentialId) => {
      events.push(['passkeyCloneSuspected', credentialId]);
    });
    return {
      pact,
      rows,
      calls,
      events,
      sessions: store.sessions,
      /** Forget what setup recorded. */
      reset: () => {
        calls.length = 0;
        events.length = 0;
      },
    };
  }
  type Kit = ReturnType<typeof open>;

  /** Register a fresh passkey for ada on one site, the way a browser would. */
  async function register(
    kit: Kit,
    sites: Sites,
    site: SiteName,
    algorithm: PactPasskeyAlgorithm = 'ES256',
  ): Promise<{ key: Authenticator; record: PactStoredPasskey }> {
    const key = await createAuthenticator(sites[site].rpId, algorithm);
    const begin = await kit.pact.beginPasskeyRegistration('ada', 'Ada', {
      site,
    });
    const record = await kit.pact.finishPasskeyRegistration(
      'ada',
      await key.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGINS[site],
      }),
      { challenge: begin.challenge, site },
    );
    return { key, record };
  }

  /** Remove `rpId` from a stored row, as a table from before it existed. */
  function dropRpId(kit: Kit, id: string): void {
    const { rpId: _rpId, ...row } = kit.rows.get(id)!;
    kit.rows.set(id, row);
  }

  it('should register and sign in on each site as its own relying party', async () => {
    const kit = open(SEPARATE);
    for (const site of SITE_NAMES) {
      const { rpId, rpName, timeout = 60_000 } = SEPARATE[site];
      const creation = await kit.pact.beginPasskeyRegistration('ada', 'Ada', {
        site,
      });
      asserts.assertEquals(creation.options.rp, { id: rpId, name: rpName });
      asserts.assertStrictEquals(creation.options.timeout, timeout);
      const { key, record } = await register(kit, SEPARATE, site);
      asserts.assertStrictEquals(record.rpId, rpId);
      asserts.assertEquals(kit.rows.get(record.id), record);

      const login = await kit.pact.beginPasskeyLogin('ada@example.com', {
        site,
      });
      asserts.assertStrictEquals(login.options.rpId, rpId);
      asserts.assertStrictEquals(login.options.timeout, timeout);
      kit.reset();
      const result = await kit.pact.finishPasskeyLogin(
        await key.assertionResponse({
          challenge: login.challenge,
          origin: ORIGINS[site],
          signCount: 1,
          userHandle: 'ada',
        }),
        { challenge: login.challenge, site },
      );
      asserts.assertEquals(kit.events, [['login', 'ada', 'PASSKEY']]);
      const ctx = await kit.pact.authenticate({
        scheme: 'BEARER',
        token: result.session.token,
      });
      asserts.assertStrictEquals(ctx.principal.id, 'ada');
      asserts.assertStrictEquals(kit.rows.get(record.id)?.signCount, 1);
    }
  });

  for (const [layout, sites] of LAYOUTS) {
    it(`should refuse an assertion made on one site and finished as the other, with ${layout}`, async () => {
      for (const made of SITE_NAMES) {
        const finished = made === 'console' ? 'admin' : 'console';
        for (const begun of SITE_NAMES) {
          const label = `made on ${made}, begun for ${begun}`;
          const kit = open(sites);
          const { key } = await register(kit, sites, made);
          const { challenge } = await kit.pact.beginPasskeyLogin(undefined, {
            site: begun,
          });
          const response = await key.assertionResponse({
            challenge,
            origin: ORIGINS[made],
            signCount: 1,
          });
          kit.reset();
          for (
            const finish of [
              'finishPasskeyLogin',
              'verifyPasskeyLogin',
            ] as const
          ) {
            await expectCode(
              kit.pact[finish](response, { challenge, site: finished }),
              'INVALID_CREDENTIALS',
            );
            asserts.assertEquals(kit.events.at(-1), [
              'loginFailed',
              `passkey:${key.credentialId}`,
              'INVALID_CREDENTIALS',
            ], label);
          }
          asserts.assertStrictEquals(kit.sessions.size, 0, label);
          // The response itself is genuine: only the site refused it.
          const { principal } = await kit.pact.finishPasskeyLogin(response, {
            challenge,
            site: made,
          });
          asserts.assertStrictEquals(principal.id, 'ada', label);
        }
      }
    });

    it(`should refuse a registration made on one site and finished as the other, with ${layout}`, async () => {
      for (const made of SITE_NAMES) {
        const finished = made === 'console' ? 'admin' : 'console';
        for (const begun of SITE_NAMES) {
          const kit = open(sites);
          const { challenge } = await kit.pact.beginPasskeyRegistration(
            'ada',
            undefined,
            { site: begun },
          );
          const key = await createAuthenticator(sites[made].rpId);
          const response = await key.registrationResponse({
            challenge,
            origin: ORIGINS[made],
          });
          const error = await expectCode(
            kit.pact.finishPasskeyRegistration('ada', response, {
              challenge,
              site: finished,
            }),
            'PASSKEY_REGISTRATION_FAILED',
          );
          asserts.assertStrictEquals(
            error.context.reason,
            `origin '${ORIGINS[made]}' is not allowed`,
          );
          asserts.assertStrictEquals(kit.rows.size, 0);
          await kit.pact.finishPasskeyRegistration('ada', response, {
            challenge,
            site: made,
          });
          asserts.assertStrictEquals(kit.rows.size, 1);
        }
      }
    });
  }

  it('should refuse a passkey registered on another rpId, even when its key signs for this one', async () => {
    // The key holder signs the rpIdHash, so a software key can claim any
    // rpId. Only the rpId stored at registration tells where it belongs.
    const kit = open(SEPARATE);
    const { key, record } = await register(kit, SEPARATE, 'console');
    kit.rows.set(record.id, { ...record, signCount: 9 });
    const { challenge } = await kit.pact.beginPasskeyLogin(undefined, {
      site: 'admin',
    });
    for (const rpId of [SEPARATE.console.rpId, SEPARATE.admin.rpId]) {
      for (
        const finish of ['finishPasskeyLogin', 'verifyPasskeyLogin'] as const
      ) {
        for (const signCount of [1, 10]) {
          kit.reset();
          await expectCode(
            kit.pact[finish](
              await key.assertionResponse({
                challenge,
                origin: ORIGINS.admin,
                rpId,
                signCount,
              }),
              { challenge, site: 'admin' },
            ),
            'INVALID_CREDENTIALS',
          );
          // No clone alert at signCount 1: refused before the ceremony ran.
          asserts.assertEquals(kit.events, [[
            'loginFailed',
            `passkey:${key.credentialId}`,
            'INVALID_CREDENTIALS',
          ]]);
          asserts.assertEquals(kit.calls, ['getPasskey']);
        }
      }
    }
    asserts.assertStrictEquals(kit.sessions.size, 0);
  });

  it('should report a stored passkey without an rpId only to its key holder, and never sign it in', async () => {
    const kit = open(SEPARATE);
    const { key, record } = await register(kit, SEPARATE, 'console');
    dropRpId(kit, record.id);
    for (const site of SITE_NAMES) {
      const { challenge } = await kit.pact.beginPasskeyLogin(undefined, {
        site,
      });
      const sign = (tamper: boolean) =>
        key.assertionResponse({
          challenge,
          origin: ORIGINS[site],
          rpId: SEPARATE[site].rpId,
          signCount: 1,
          tamper,
        });
      for (
        const finish of ['finishPasskeyLogin', 'verifyPasskeyLogin'] as const
      ) {
        kit.reset();
        await expectCode(
          kit.pact[finish](await sign(true), { challenge, site }),
          'INVALID_CREDENTIALS',
        );
        asserts.assertStrictEquals(kit.events.at(-1)?.[0], 'loginFailed');

        kit.reset();
        const error = await expectCode(
          kit.pact[finish](await sign(false), { challenge, site }),
          'INVALID_OPTION',
        );
        asserts.assertEquals(error.context, {
          option: 'passkeys',
          reason: `the stored passkey '${record.id}' has no rpId: ` +
            'backfill the one it was registered under',
        });
        asserts.assertEquals(kit.events, []);
        asserts.assertEquals(kit.calls, ['getPasskey'], 'no write, no user');
      }
    }
    asserts.assertStrictEquals(kit.sessions.size, 0);
  });

  it("should leave other rpIds' passkeys out of both credential lists, keeping rows without one", async () => {
    const kit = open(SEPARATE);
    const onConsole = (await register(kit, SEPARATE, 'console')).record.id;
    const onAdmin = (await register(kit, SEPARATE, 'admin')).record.id;
    const old = (await register(kit, SEPARATE, 'admin')).record.id;
    dropRpId(kit, old);
    for (
      const [site, expected] of [
        ['console', [onConsole, old]],
        ['admin', [onAdmin, old]],
      ] as const
    ) {
      const login = await kit.pact.beginPasskeyLogin('ada@example.com', {
        site,
      });
      asserts.assertEquals(
        login.options.allowCredentials.map((c) => c.id),
        [...expected],
      );
      const creation = await kit.pact.beginPasskeyRegistration(
        'ada',
        undefined,
        { site },
      );
      asserts.assertEquals(
        creation.options.excludeCredentials.map((c) => c.id),
        [...expected],
      );
    }
  });

  it('should accept a passkey on every site that shares its rpId', async () => {
    const kit = open(SHARED);
    const { key, record } = await register(kit, SHARED, 'console');
    const login = await kit.pact.beginPasskeyLogin('ada@example.com', {
      site: 'admin',
    });
    asserts.assertEquals(
      login.options.allowCredentials.map((c) => c.id),
      [record.id],
    );
    const { principal } = await kit.pact.finishPasskeyLogin(
      await key.assertionResponse({
        challenge: login.challenge,
        origin: ORIGINS.admin,
        signCount: 1,
      }),
      { challenge: login.challenge, site: 'admin' },
    );
    asserts.assertStrictEquals(principal.id, 'ada');
  });

  it('should apply userVerification per site, and algorithms per site at registration only', async () => {
    const sites: Sites = {
      console: {
        ...SHARED.console,
        userVerification: 'PREFERRED',
        algorithms: ['RS256'],
      },
      admin: { ...SHARED.admin, algorithms: ['ES256'] },
    };
    const kit = open(sites);
    for (
      const [site, stance, alg] of [
        ['console', 'preferred', -257],
        ['admin', 'required', -7],
      ] as const
    ) {
      const creation = await kit.pact.beginPasskeyRegistration(
        'ada',
        undefined,
        { site },
      );
      asserts.assertStrictEquals(
        creation.options.authenticatorSelection.userVerification,
        stance,
      );
      asserts.assertEquals(
        creation.options.pubKeyCredParams.map((p) => p.alg),
        [alg],
      );
      const login = await kit.pact.beginPasskeyLogin(undefined, { site });
      asserts.assertStrictEquals(login.options.userVerification, stance);
    }

    const refused = await expectCode(
      register(kit, sites, 'admin', 'RS256'),
      'PASSKEY_REGISTRATION_FAILED',
    );
    asserts.assertStrictEquals(
      refused.context.reason,
      "algorithm 'RS256' is not enabled",
    );

    const { key } = await register(kit, sites, 'console', 'RS256');
    const signIn = async (site: SiteName, flags: number, signCount: number) => {
      const { challenge } = await kit.pact.beginPasskeyLogin(undefined, {
        site,
      });
      return await kit.pact.verifyPasskeyLogin(
        await key.assertionResponse({
          challenge,
          origin: ORIGINS[site],
          flags,
          signCount,
        }),
        { challenge, site },
      );
    };
    const PRESENT = 0x01;
    const VERIFIED = 0x05;
    asserts.assertStrictEquals((await signIn('console', PRESENT, 1)).id, 'ada');
    await expectCode(signIn('admin', PRESENT, 2), 'INVALID_CREDENTIALS');
    // An RS256 passkey signs in on admin, which registers ES256 only.
    asserts.assertStrictEquals((await signIn('admin', VERIFIED, 2)).id, 'ada');
  });

  /**
   * The five ceremony calls on `origin`, each valid except perhaps for
   * the `named` site. The responses are made before the calls are, so
   * nothing but the call under test reaches a hook.
   */
  async function ceremonies(
    kit: Kit,
    rpId: string,
    origin: string,
    site?: string,
  ) {
    const right = site === undefined ? {} : { site };
    const signUp = async () => {
      const key = await createAuthenticator(rpId);
      const { challenge } = await kit.pact.beginPasskeyRegistration(
        'ada',
        undefined,
        right,
      );
      const response = await key.registrationResponse({ challenge, origin });
      return { key, challenge, response };
    };
    const known = await signUp();
    await kit.pact.finishPasskeyRegistration('ada', known.response, {
      challenge: known.challenge,
      ...right,
    });
    const fresh = await signUp();
    const { challenge } = await kit.pact.beginPasskeyLogin(undefined, right);
    const assertion = (signCount: number) =>
      known.key.assertionResponse({ challenge, origin, signCount });
    const first = await assertion(1);
    const second = await assertion(2);
    kit.reset();
    return (named: { site?: string }): [string, () => Promise<unknown>][] => [
      [
        'beginPasskeyRegistration',
        () => kit.pact.beginPasskeyRegistration('ada', 'Ada', named),
      ],
      [
        'beginPasskeyLogin',
        () => kit.pact.beginPasskeyLogin('ada@example.com', named),
      ],
      [
        'finishPasskeyRegistration',
        () =>
          kit.pact.finishPasskeyRegistration('ada', fresh.response, {
            challenge: fresh.challenge,
            ...named,
          }),
      ],
      [
        'verifyPasskeyLogin',
        () => kit.pact.verifyPasskeyLogin(first, { challenge, ...named }),
      ],
      [
        'finishPasskeyLogin',
        () => kit.pact.finishPasskeyLogin(second, { challenge, ...named }),
      ],
    ];
  }

  it('should refuse a missing or unknown site on every method before anything runs', async () => {
    const kit = open(SEPARATE);
    const calls = await ceremonies(
      kit,
      SEPARATE.console.rpId,
      ORIGINS.console,
      'console',
    );
    const unnamed =
      'options.passkeys is a map of sites, so the ceremony must name one';
    const wrong: [unknown, string][] = [
      [undefined, unnamed],
      [null, unnamed],
      [0, unnamed],
      [['console'], unnamed],
      [Object.create(null), unnamed],
      [Symbol('console'), unnamed],
      ...[
        'billing',
        '',
        'Console',
        'console ',
        '__proto__',
        'constructor',
        'toString',
      ]
        .map((site): [string, string] => [
          site,
          `options.passkeys has no site named '${site}'`,
        ]),
    ];
    for (const [site, reason] of wrong) {
      for (const [method, call] of calls({ site: site as string })) {
        const error = await expectCode(call(), 'INVALID_OPTION');
        asserts.assertEquals(
          error.context,
          { option: 'site', reason },
          method,
        );
        asserts.assertEquals(kit.calls, [], method);
        asserts.assertEquals(kit.events, [], method);
      }
    }
    for (const [method, call] of calls({})) {
      const error = await expectCode(call(), 'INVALID_OPTION');
      asserts.assertStrictEquals(error.context.reason, unnamed, method);
    }
    await expectCode(kit.pact.beginPasskeyLogin(), 'INVALID_OPTION');
    await expectCode(
      kit.pact.beginPasskeyRegistration('ada'),
      'INVALID_OPTION',
    );
    asserts.assertEquals(kit.calls, []);
    // The same calls pass once they name the site.
    for (const [method, call] of calls({ site: 'console' })) {
      kit.reset();
      await call();
      asserts.assertNotEquals(kit.calls, [], method);
    }
  });

  it('should refuse a site on every method when one config is set', async () => {
    const kit = open(SEPARATE.console);
    const calls = await ceremonies(
      kit,
      SEPARATE.console.rpId,
      ORIGINS.console,
    );
    for (const site of ['console', '', '__proto__', null]) {
      for (const [method, call] of calls({ site: site as string })) {
        const error = await expectCode(call(), 'INVALID_OPTION');
        asserts.assertEquals(error.context, {
          option: 'site',
          reason: 'options.passkeys is one config, so a ceremony takes no site',
        }, method);
        asserts.assertEquals(kit.calls, [], method);
        asserts.assertEquals(kit.events, [], method);
      }
    }
    for (const [, call] of calls({ site: undefined })) await call();
  });

  it('should save no rpId under one config, and refuse a row that carries another', async () => {
    const kit = open(SEPARATE.console);
    const key = await createAuthenticator(SEPARATE.console.rpId);
    const begin = await kit.pact.beginPasskeyRegistration('ada');
    const record = await kit.pact.finishPasskeyRegistration(
      'ada',
      await key.registrationResponse({
        challenge: begin.challenge,
        origin: ORIGINS.console,
      }),
      { challenge: begin.challenge },
    );
    asserts.assertFalse('rpId' in record);
    asserts.assertStrictEquals(kit.rows.get(record.id), record);

    const signIn = async (rpId: unknown, signCount: number) => {
      const row = kit.rows.get(record.id)!;
      kit.rows.set(record.id, { ...row, rpId: rpId as string });
      const login = await kit.pact.beginPasskeyLogin('ada@example.com');
      const listed = login.options.allowCredentials.map((c) => c.id);
      const response = await key.assertionResponse({
        challenge: login.challenge,
        origin: ORIGINS.console,
        signCount,
      });
      return {
        listed,
        verify: () => kit.pact.verifyPasskeyLogin(response, login),
      };
    };
    // A NULL column that reaches pact as null counts as no rpId.
    let signCount = 0;
    for (const rpId of [undefined, null, SEPARATE.console.rpId]) {
      const { listed, verify } = await signIn(rpId, ++signCount);
      asserts.assertEquals(listed, [record.id]);
      asserts.assertStrictEquals((await verify()).id, 'ada');
    }
    kit.reset();
    const foreign = await signIn(SEPARATE.admin.rpId, ++signCount);
    asserts.assertEquals(foreign.listed, []);
    await expectCode(foreign.verify(), 'INVALID_CREDENTIALS');
    asserts.assertStrictEquals(kit.events.at(-1)?.[0], 'loginFailed');
    const creation = await kit.pact.beginPasskeyRegistration('ada');
    asserts.assertEquals(creation.options.excludeCredentials, []);
  });

  it('should refuse a malformed passkeys option at construction, naming the site', () => {
    const good = SEPARATE.console;
    const bad: [Partial<Record<keyof PactPasskeyConfig, unknown>>, string][] = [
      [{ rpId: undefined }, 'rpId must be a non-empty domain'],
      [{ rpId: 'https://a.example.com' }, 'rpId is a bare domain, not a URL'],
      [{ rpName: '' }, 'rpName must be a non-empty string'],
      [{ origins: [] }, 'origins must list at least one origin'],
      [
        { origins: [ORIGINS.admin] },
        `origin '${ORIGINS.admin}' is outside the rpId 'console.example.com' scope`,
      ],
      [
        { userVerification: 'required' },
        "userVerification must be 'REQUIRED', 'PREFERRED', or 'DISCOURAGED'",
      ],
      [{ algorithms: ['EdDSA'] }, "unsupported algorithm 'EdDSA'"],
      [{ algorithms: 5 }, 'algorithms must list at least one algorithm'],
      [
        { timeout: 0 },
        'timeout must be a positive integer of at most 600000 ms',
      ],
    ];
    const cases: [unknown, string][] = [
      ...bad.flatMap(([change, reason]): [unknown, string][] => [
        [{ ...good, ...change }, reason],
        [
          { admin: SEPARATE.admin, console: { ...good, ...change } },
          `site 'console': ${reason}`,
        ],
      ]),
      // Any config field at the top makes it one config, not a map.
      [
        { rpName: 'X', origins: good.origins },
        'rpId must be a non-empty domain',
      ],
      [{ origins: good.origins }, 'rpId must be a non-empty domain'],
      [{ algorithms: ['ES256'] }, 'rpId must be a non-empty domain'],
      [null, 'must be a PactPasskeyConfig object'],
      ['console', 'must be a PactPasskeyConfig object'],
      [[good], 'must be a PactPasskeyConfig object'],
      [{}, 'must be a PactPasskeyConfig, or a map with at least one site'],
      [
        new Map([['console', good]]),
        'must be a PactPasskeyConfig, or a map with at least one site',
      ],
      [{ console: null }, "site 'console': must be a PactPasskeyConfig object"],
      [
        { console: good, admin: 'admin.example.com' },
        "site 'admin': must be a PactPasskeyConfig object",
      ],
      [{ console: {} }, "site 'console': rpId must be a non-empty domain"],
    ];
    for (const [passkeys, reason] of cases) {
      const error = expectThrowCode(
        () => open(passkeys as PactOptions['passkeys']),
        'INVALID_OPTION',
      );
      asserts.assertEquals(error.context, { option: 'passkeys', reason });
      asserts.assertStrictEquals(
        error.message,
        `Invalid value for option 'passkeys': ${reason}`,
      );
    }
  });

  it('should require all five passkey hooks for a map of sites', () => {
    const hooks = {
      getUser: () => null,
      getPasskey: () => null,
      getPasskeys: () => [],
      savePasskey: () => {},
      updatePasskeyCounter: () => {},
    };
    for (const hook of Object.keys(hooks)) {
      const error = expectThrowCode(
        () =>
          Pact.create({
            ...BASE,
            hooks: { ...hooks, [hook]: undefined },
            options: { passkeys: SEPARATE },
          }),
        'MISSING_HOOK',
      );
      asserts.assertStrictEquals(
        error.context.hook,
        `${hook} (required when passkeys are configured)`,
      );
    }
  });

  it("should keep the sites it was built with when the caller's object changes", async () => {
    const origins: string[] = [ORIGINS.console];
    const sites: Record<string, PactPasskeyConfig> = {
      console: { ...SEPARATE.console, origins },
      admin: { ...SEPARATE.admin },
    };
    const kit = open(sites);
    const evil = 'https://evil.console.example.com';
    origins.push(evil);
    sites.admin!.rpId = 'evil.example.com';
    sites.billing = SEPARATE.console;
    delete sites.console;

    const { options } = await kit.pact.beginPasskeyLogin(undefined, {
      site: 'admin',
    });
    asserts.assertStrictEquals(options.rpId, SEPARATE.admin.rpId);
    await expectCode(
      kit.pact.beginPasskeyLogin(undefined, { site: 'billing' }),
      'INVALID_OPTION',
    );
    const { key } = await register(kit, SEPARATE, 'console');
    const { challenge } = await kit.pact.beginPasskeyLogin(undefined, {
      site: 'console',
    });
    await expectCode(
      kit.pact.verifyPasskeyLogin(
        await key.assertionResponse({ challenge, origin: evil, signCount: 1 }),
        { challenge, site: 'console' },
      ),
      'INVALID_CREDENTIALS',
    );
  });

  it('should resolve a site named __proto__ only when the map really has one', async () => {
    const kit = open(
      JSON.parse(`{"__proto__":${JSON.stringify(SEPARATE.admin)}}`),
    );
    const { options } = await kit.pact.beginPasskeyLogin(undefined, {
      site: '__proto__',
    });
    asserts.assertStrictEquals(options.rpId, SEPARATE.admin.rpId);
    await expectCode(
      kit.pact.beginPasskeyLogin(undefined, { site: 'constructor' }),
      'INVALID_OPTION',
    );
  });
});

// =============================================================================
// Password hashing: the `password` option and the hashPassword/verifyPassword
// hooks (Cloudflare Workers refuses PBKDF2 above 100 000 iterations).
// =============================================================================

describe('Pact password hashing', () => {
  /** A store whose createUser keeps what pact hashed. */
  function storeWithCreate() {
    const store = makeStore();
    const hooks = {
      ...store.hooks,
      createUser: (input: {
        identifier: string;
        status: string;
        passwordHash?: string;
        grants: string;
      }) => {
        const user: PactStoredUser = {
          id: `pu${store.byId.size + 1}`,
          status: input.status,
          passwordHash: input.passwordHash,
          grants: input.grants,
        };
        store.byId.set(user.id, user);
        store.byIdentifier.set(input.identifier, user.id);
        return user;
      },
    };
    return { store, hooks };
  }

  it('the password option sets the PBKDF2 count and digest for register and setPassword', async () => {
    const { store, hooks } = storeWithCreate();
    const pact = Pact.create({
      ...BASE,
      hooks,
      options: { password: { iterations: 1000, hash: 'SHA-512' } },
    });
    const user = await pact.register({
      identifier: 'a@x.dev',
      password: 'pw1',
    });
    asserts.assert(user.passwordHash?.startsWith('pbkdf2-sha512$1000$'));
    await pact.login({ identifier: 'a@x.dev', password: 'pw1' });
    await pact.setPassword(user.id, 'pw2');
    asserts.assert(
      store.lastSetPassword?.hash.startsWith('pbkdf2-sha512$1000$'),
    );
    await pact.login({ identifier: 'a@x.dev', password: 'pw2' });
  });

  it('a pepper hashes an HMAC of the password, marked pepper$, and only the same pepper verifies it', async () => {
    const { store, hooks } = storeWithCreate();
    const pepper = 'p'.repeat(32);
    const password = { iterations: 1000, pepper };
    const pact = Pact.create({ ...BASE, hooks, options: { password } });
    const user = await pact.register({ identifier: 'p@x.dev', password: 'pw' });
    const stored = user.passwordHash!;
    asserts.assert(stored.startsWith('pepper$pbkdf2-sha256$1000$'), stored);
    // The PBKDF2 input is not the password itself.
    asserts.assertFalse(
      await pbkdf2Verify('pw', stored.slice('pepper$'.length)),
    );
    await pact.login({ identifier: 'p@x.dev', password: 'pw' });
    await expectCode(
      pact.login({ identifier: 'p@x.dev', password: 'nope' }),
      'INVALID_CREDENTIALS',
    );
    const other = Pact.create({
      ...BASE,
      hooks,
      options: { password: { ...password, pepper: 'q'.repeat(32) } },
    });
    await expectCode(
      other.login({ identifier: 'p@x.dev', password: 'pw' }),
      'INVALID_CREDENTIALS',
    );
    // A peppered hash with no pepper configured is a deployment fault.
    const unpeppered = Pact.create({ ...BASE, hooks });
    await expectCode(
      unpeppered.login({ identifier: 'p@x.dev', password: 'pw' }),
      'INVALID_OPTION',
    );
    asserts.assertStrictEquals(store.lastSetPassword, undefined);
  });

  it('a login against a hash made before the pepper verifies and rewrites it peppered', async () => {
    const store = makeStore();
    store.seed('old1', 'o@x.dev', {
      passwordHash: await pbkdf2Hash('pw', { iterations: 1000 }),
    });
    const pact = Pact.create({
      ...BASE,
      hooks: store.hooks,
      options: { password: { iterations: 1000, pepper: 'p'.repeat(32) } },
    });
    await pact.login({ identifier: 'o@x.dev', password: 'pw' });
    asserts.assertStrictEquals(store.lastSetPassword?.userId, 'old1');
    asserts.assert(store.lastSetPassword?.hash.startsWith('pepper$'));
    store.lastSetPassword = undefined;
    await pact.login({ identifier: 'o@x.dev', password: 'pw' });
    asserts.assertStrictEquals(store.lastSetPassword, undefined);
  });

  it('hooks replace hashing everywhere, including the dummy hash for unknown users', async () => {
    const { store, hooks } = storeWithCreate();
    const hashed: string[] = [];
    const verified: string[] = [];
    const pact = Pact.create({
      ...BASE,
      hooks: {
        ...hooks,
        hashPassword: (password: string) => {
          hashed.push(password);
          return `peppered:${password}`;
        },
        verifyPassword: (password: string, stored: string) => {
          verified.push(stored);
          return stored === `peppered:${password}`;
        },
      },
    });
    const user = await pact.register({ identifier: 'b@x.dev', password: 'pw' });
    asserts.assertStrictEquals(user.passwordHash, 'peppered:pw');
    await pact.login({ identifier: 'b@x.dev', password: 'pw' });
    await expectCode(
      pact.login({ identifier: 'b@x.dev', password: 'nope' }),
      'INVALID_CREDENTIALS',
    );
    await pact.setPassword(user.id, 'pw2');
    asserts.assertStrictEquals(store.lastSetPassword?.hash, 'peppered:pw2');

    // An unknown identifier burns the hook too, against a dummy hash.
    const before = hashed.length;
    await expectCode(
      pact.login({ identifier: 'ghost@x.dev', password: 'pw' }),
      'INVALID_CREDENTIALS',
    );
    asserts.assertStrictEquals(hashed.length, before + 1);
    asserts.assertMatch(hashed.at(-1)!, /^[0-9a-f]{32}$/);
    asserts.assertStrictEquals(verified.at(-1), `peppered:${hashed.at(-1)}`);
  });

  it('a verify failure that is not a wrong password surfaces as itself', async () => {
    const store = makeStore();
    store.seed('vu1', 'c@x.dev');
    const boom = new Error('runtime refused the derivation');
    const failed: string[] = [];
    const pact = Pact.create({
      ...BASE,
      hooks: {
        ...store.hooks,
        hashPassword: (password: string) => password,
        verifyPassword: () => {
          throw boom;
        },
      },
    });
    pact.on('loginFailed', (_identifier, code) => {
      failed.push(code);
    });
    const err = await asserts.assertRejects(() =>
      pact.login({ identifier: 'c@x.dev', password: 'secret123' })
    );
    asserts.assertStrictEquals(err, boom);
    asserts.assertEquals(failed, []);
  });

  it('rejects a half-configured hook pair, and the option alongside the hooks', () => {
    const store = makeStore();
    const hashPassword = (p: string) => p;
    const verifyPassword = () => true;
    expectThrowCode(
      () => Pact.create({ ...BASE, hooks: { ...store.hooks, hashPassword } }),
      'MISSING_HOOK',
    );
    expectThrowCode(
      () => Pact.create({ ...BASE, hooks: { ...store.hooks, verifyPassword } }),
      'MISSING_HOOK',
    );
    expectThrowCode(
      () =>
        Pact.create({
          ...BASE,
          hooks: { ...store.hooks, hashPassword, verifyPassword },
          options: { password: { iterations: 100_000 } },
        }),
      'INVALID_OPTION',
    );
  });

  it('rejects malformed password options', () => {
    for (
      const password of [
        { iterations: 0 },
        { iterations: 1.5 },
        { hash: 'MD5' },
        { pepper: 'short' },
        'fast',
      ]
    ) {
      expectThrowCode(
        () =>
          Pact.create({
            ...BASE,
            options: { password: password as never },
          }),
        'INVALID_OPTION',
      );
    }
  });
});

describe('Pact boundary and cache-race hardening', () => {
  it('rejects Object.prototype permission names in modulePermissions as UNKNOWN_PERMISSION', () => {
    expectThrowCode(
      () =>
        Pact.create({
          bits: { READ: 1n },
          modulePermissions: { Post: ['toString' as never] },
        }),
      'UNKNOWN_PERMISSION',
    );
  });

  it('does not treat a cached API-key principal as an active user owner', async () => {
    const store = makeStore();
    store.keys.set('k-owner', {
      id: 'k-owner',
      status: 'ACTIVE',
      secret: 's-owner',
      grants: serializeGrants({ Post: 1n }),
    });
    store.keys.set('k-child', {
      id: 'k-child',
      userId: 'k-owner',
      status: 'ACTIVE',
      secret: 's-child',
      grants: serializeGrants({ Post: 1n }),
    });
    const cached = Pact.create({
      ...BASE,
      hooks: store.hooks,
      options: { cache: { ttl: { principal: 5 } } },
    });
    // Warm k-owner in the principal cache as an APIKEY principal.
    asserts.assertExists(await cached.principalOf('k-owner'));
    // k-child's owner gate must NOT accept an APIKEY principal as a USER owner.
    await expectCode(
      cached.authenticate({
        scheme: 'APIKEY',
        keyId: 'k-child',
        secret: 's-child',
      }),
      'INVALID_CREDENTIALS',
    );
  });

  it('does not write a revoked API key or logged-out session back into cache after an in-flight lookup', async () => {
    const store = makeStore();
    store.seed('u1', 'u1@example.dev');
    store.keys.set('k-race', {
      id: 'k-race',
      status: 'ACTIVE',
      secret: 's-race',
      grants: serializeGrants({ Post: 1n }),
    });
    let keyStarted!: () => void;
    const onKeyStart = new Promise<void>((r) => {
      keyStarted = r;
    });
    let releaseKey!: () => void;
    const keyGate = new Promise<void>((r) => {
      releaseKey = r;
    });
    let keyCalls = 0;

    let sessStarted!: () => void;
    const onSessStart = new Promise<void>((r) => {
      sessStarted = r;
    });
    let releaseSess!: () => void;
    const sessGate = new Promise<void>((r) => {
      releaseSess = r;
    });
    let sessCalls = 0;

    const cached = Pact.create({
      ...BASE,
      hooks: {
        ...store.hooks,
        getApiKey: async (id) => {
          keyCalls++;
          const row = store.keys.get(id) ?? null;
          if (keyCalls === 1) {
            keyStarted();
            await keyGate;
          }
          return row;
        },
        getSession: async (id) => {
          sessCalls++;
          const row = store.sessions.get(id) ?? null;
          if (sessCalls === 1) {
            sessStarted();
            await sessGate;
          }
          return row;
        },
      },
      options: { cache: { ttl: { apiKey: 5, session: 5 } } },
    });

    // API key revocation race:
    const keyAuth = cached.authenticate({
      scheme: 'APIKEY',
      keyId: 'k-race',
      secret: 's-race',
    });
    await onKeyStart;
    await cached.revokeApiKey('k-race');
    releaseKey();
    await keyAuth;
    await expectCode(
      cached.authenticate({
        scheme: 'APIKEY',
        keyId: 'k-race',
        secret: 's-race',
      }),
      'INVALID_CREDENTIALS',
    );

    // Session logout race: clear cache first so getSession hits the hook.
    const { session } = await cached.createSession('u1');
    await cached.clearCache();
    const sessAuth = cached.authenticate({
      scheme: 'BEARER',
      token: session.token,
    });
    await onSessStart;
    await cached.logout(session.token);
    releaseSess();
    await sessAuth;
    await expectCode(
      cached.authenticate({ scheme: 'BEARER', token: session.token }),
      'INVALID_CREDENTIALS',
    );
  });
});

describe('Pact magic links', () => {
  const makeHarness = (
    options?: PactOptions,
  ) => {
    const links = new Map<string, PactStoredMagicLink>();
    let consumeCalls = 0;
    const pact = Pact.create({
      ...BASE,
      hooks: {
        saveMagicLink: (record, opts) => {
          if (opts?.ifAbsent && links.has(record.id)) return;
          links.set(record.id, record);
        },
        consumeMagicLink: (id) => {
          consumeCalls++;
          const record = links.get(id) ?? null;
          links.delete(id);
          return record;
        },
      },
      options,
    });
    return { pact, links, getConsumeCalls: () => consumeCalls };
  };

  it('mints single-use link tokens without user hooks, carries metadata, and enforces expiry', async () => {
    const { pact, links } = makeHarness({
      secretPrefix: 'app',
      magicLink: { ttl: 10 },
    });
    const meta = { org: 'acme', redirect: '/home' };
    const { token, expiresAt } = await pact.requestMagicLink(
      'new@example.dev',
      { metadata: meta },
    );
    meta.org = 'mutated';

    asserts.assertMatch(token, /^app_ml_/);
    const ttlMs = expiresAt.getTime() - Date.now();
    asserts.assert(ttlMs > 9 * 60_000 && ttlMs <= 10 * 60_000 + 1_000);
    // Stored under sha-256 of the raw token, never plaintext.
    const hashed = await sha256(token);
    asserts.assert(links.has(hashed));
    asserts.assertFalse(links.has(token));

    const verified = await pact.verifyMagicLink(token);
    asserts.assertEquals(verified, {
      identifier: 'new@example.dev',
      metadata: { org: 'acme', redirect: '/home' },
    });
    // Single-use: second verification returns null.
    asserts.assertEquals(await pact.verifyMagicLink(token), null);

    // Without metadata, the key is omitted from the result.
    const plain = await pact.requestMagicLink('plain@example.dev', { ttl: 5 });
    asserts.assertEquals(await pact.verifyMagicLink(plain.token), {
      identifier: 'plain@example.dev',
    });

    // Expired token is rejected and burned.
    const expired = await pact.requestMagicLink('old@example.dev');
    const expId = await sha256(expired.token);
    const stored = links.get(expId)!;
    links.set(expId, { ...stored, expiresAt: new Date(Date.now() - 1_000) });
    asserts.assertEquals(await pact.verifyMagicLink(expired.token), null);
    asserts.assertFalse(links.has(expId));
  });

  it('rejects non-magic-link shapes without consuming live code records', async () => {
    const { pact, getConsumeCalls } = makeHarness();
    const { token: code } = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
    });
    const callsBefore = getConsumeCalls();

    asserts.assertEquals(
      await pact.verifyMagicLink('magic-link-code:ada@example.dev'),
      null,
    );
    asserts.assertEquals(
      await pact.verifyMagicLink(pact.generateEmailVerificationToken()),
      null,
    );
    asserts.assertEquals(
      await pact.verifyMagicLink(pact.generatePasswordResetToken()),
      null,
    );
    asserts.assertEquals(await pact.verifyMagicLink('pact_ml_'), null);
    asserts.assertEquals(getConsumeCalls(), callsBefore);

    // The live 6-digit code was never burned by those probes.
    asserts.assertEquals(
      await pact.verifyMagicLinkCode('ada@example.dev', code),
      { identifier: 'ada@example.dev' },
    );
  });

  it('enforces single-code replacement, 5-attempt lockout, and expiry for CODE kind', async () => {
    const { pact, links } = makeHarness();

    const first = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
      metadata: { flow: 'invite' },
    });
    asserts.assertMatch(first.token, /^\d{6}$/);

    // Issuing a second code replaces the first.
    const second = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
      metadata: { flow: 'login' },
    });
    const wrong = second.token === '000000' ? '000001' : '000000';

    // Four wrong guesses leave the 5th attempt alive with original expiry.
    for (let i = 0; i < 4; i++) {
      asserts.assertEquals(
        await pact.verifyMagicLinkCode('ada@example.dev', wrong),
        null,
      );
    }
    asserts.assertEquals(
      await pact.verifyMagicLinkCode('ada@example.dev', ` ${second.token} `),
      { identifier: 'ada@example.dev', metadata: { flow: 'login' } },
    );
    // Single-use: already consumed.
    asserts.assertEquals(
      await pact.verifyMagicLinkCode('ada@example.dev', second.token),
      null,
    );

    // Five wrong guesses burn the code permanently.
    const burned = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
    });
    const off = burned.token === '999999' ? '999998' : '999999';
    for (let i = 0; i < 5; i++) {
      asserts.assertEquals(
        await pact.verifyMagicLinkCode('ada@example.dev', off),
        null,
      );
    }
    asserts.assertEquals(
      await pact.verifyMagicLinkCode('ada@example.dev', burned.token),
      null,
    );

    // Expired code is rejected.
    const exp = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
    });
    const codeId = await sha256('magic-link-code:ada@example.dev');
    const rec = links.get(codeId)!;
    links.set(codeId, { ...rec, expiresAt: new Date(Date.now() - 1_000) });
    asserts.assertEquals(
      await pact.verifyMagicLinkCode('ada@example.dev', exp.token),
      null,
    );

    // Empty identifier or non-string code returns null cleanly.
    asserts.assertEquals(await pact.verifyMagicLinkCode('', '123456'), null);
    asserts.assertEquals(
      await pact.verifyMagicLinkCode(
        'ada@example.dev',
        null as unknown as string,
      ),
      null,
    );
  });

  it('validates options, inputs, and required hooks', async () => {
    asserts.assertThrows(
      () => Pact.create({ ...BASE, options: { magicLink: { ttl: 0 } } }),
      PactError,
    );

    const noHooks = Pact.create({ ...BASE });
    await expectCode(
      noHooks.requestMagicLink('ada@example.dev'),
      'MISSING_HOOK',
    );
    await expectCode(noHooks.verifyMagicLink('pact_ml_abc'), 'MISSING_HOOK');
    await expectCode(
      noHooks.verifyMagicLinkCode('ada@example.dev', '123456'),
      'MISSING_HOOK',
    );

    const saveOnly = Pact.create({
      ...BASE,
      hooks: { saveMagicLink: () => {} },
    });
    await expectCode(
      saveOnly.requestMagicLink('ada@example.dev', { kind: 'CODE' }),
      'MISSING_HOOK',
    );

    const { pact } = makeHarness();
    await expectCode(pact.requestMagicLink('   '), 'INVALID_OPTION');
    await expectCode(
      pact.requestMagicLink('ada@example.dev', {
        kind: 'SMS' as unknown as 'LINK',
      }),
      'INVALID_OPTION',
    );
    await expectCode(
      pact.requestMagicLink('ada@example.dev', { ttl: 0 }),
      'INVALID_OPTION',
    );
    await expectCode(
      pact.requestMagicLink('ada@example.dev', {
        metadata: ['bad'] as unknown as Record<string, unknown>,
      }),
      'INVALID_OPTION',
    );
    await expectCode(
      pact.requestMagicLink(
        'ada@example.dev',
        null as unknown as Record<string, unknown>,
      ),
      'INVALID_OPTION',
    );
  });

  it('passes ifAbsent on code retry write-back so a wrong guess never overwrites a concurrent resend', async () => {
    const links = new Map<string, PactStoredMagicLink>();
    let releaseVerifySave!: () => void;
    const verifySavePaused = new Promise<void>((r) => {
      releaseVerifySave = r;
    });
    let onVerifySaveReached!: () => void;
    const verifySaveReached = new Promise<void>((r) => {
      onVerifySaveReached = r;
    });
    let seenIfAbsent = false;

    const pact = Pact.create({
      ...BASE,
      hooks: {
        saveMagicLink: async (record, opts) => {
          if (opts?.ifAbsent) {
            seenIfAbsent = true;
            onVerifySaveReached();
            await verifySavePaused;
            if (links.has(record.id)) return;
          }
          links.set(record.id, record);
        },
        consumeMagicLink: (id) => {
          const record = links.get(id) ?? null;
          links.delete(id);
          return record;
        },
      },
    });

    const first = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
    });
    const wrong = first.token === '000000' ? '000001' : '000000';

    // Start a wrong-guess verification; it consumes the first code and pauses before write-back.
    const verifyPromise = pact.verifyMagicLinkCode('ada@example.dev', wrong);
    await verifySaveReached;

    // While the wrong guess is mid-flight, a resend stores a brand-new code.
    const second = await pact.requestMagicLink('ada@example.dev', {
      kind: 'CODE',
    });

    // Release the wrong guess's ifAbsent write-back; it must not clobber `second`.
    releaseVerifySave();
    asserts.assertEquals(await verifyPromise, null);
    asserts.assert(seenIfAbsent);

    // The newly emailed code still verifies cleanly.
    asserts.assertEquals(
      await pact.verifyMagicLinkCode('ada@example.dev', second.token),
      { identifier: 'ada@example.dev' },
    );
  });

  it('handles JSON-serialized ISO expiresAt defensively and fails closed on corrupt expiry values', async () => {
    const rawStore = new Map<string, string>();
    const pact = Pact.create({
      ...BASE,
      hooks: {
        saveMagicLink: (record, opts) => {
          if (opts?.ifAbsent && rawStore.has(record.id)) return;
          rawStore.set(record.id, JSON.stringify(record));
        },
        consumeMagicLink: (id) => {
          const raw = rawStore.get(id);
          rawStore.delete(id);
          // Simulates Redis JSON.parse without Date revival.
          return raw ? JSON.parse(raw) as PactStoredMagicLink : null;
        },
      },
    });

    const { token } = await pact.requestMagicLink('redis@example.dev');
    asserts.assertEquals(await pact.verifyMagicLink(token), {
      identifier: 'redis@example.dev',
    });

    // Wrong-guess retry on an unrevived JSON code still passes a Date to saveMagicLink.
    let retryExpiresAt: unknown;
    const pactWithCheck = Pact.create({
      ...BASE,
      hooks: {
        saveMagicLink: (record, opts) => {
          if (opts?.ifAbsent) {
            retryExpiresAt = record.expiresAt;
            if (rawStore.has(record.id)) return;
          }
          // Calling .getTime() mirrors a Redis hook computing PXAT.
          asserts.assert(Number.isFinite(record.expiresAt.getTime()));
          rawStore.set(record.id, JSON.stringify(record));
        },
        consumeMagicLink: (id) => {
          const raw = rawStore.get(id);
          rawStore.delete(id);
          return raw ? JSON.parse(raw) as PactStoredMagicLink : null;
        },
      },
    });
    const codeReq = await pactWithCheck.requestMagicLink('redis@example.dev', {
      kind: 'CODE',
    });
    const wrong = codeReq.token === '000000' ? '000001' : '000000';
    asserts.assertEquals(
      await pactWithCheck.verifyMagicLinkCode('redis@example.dev', wrong),
      null,
    );
    asserts.assert(retryExpiresAt instanceof Date);

    // Timezone-less strings (e.g. SQL timestamps) fail closed as expired so
    // local server timezones can never extend an expired token's window.
    for (const ambiguous of ['2099-12-31 23:59:59', '2099-12-31T23:59:59']) {
      const tzless = await pact.requestMagicLink('tzless@example.dev');
      const tzId = await sha256(tzless.token);
      rawStore.set(
        tzId,
        JSON.stringify({
          id: tzId,
          identifier: 'tzless@example.dev',
          expiresAt: ambiguous,
        }),
      );
      asserts.assertEquals(await pact.verifyMagicLink(tzless.token), null);
    }

    // Corrupt non-Date/non-ISO expiresAt fails closed as expired (no TypeError).
    const bad = await pact.requestMagicLink('corrupt@example.dev');
    const badId = await sha256(bad.token);
    rawStore.set(
      badId,
      JSON.stringify({
        id: badId,
        identifier: 'corrupt@example.dev',
        expiresAt: 12345,
      }),
    );
    asserts.assertEquals(await pact.verifyMagicLink(bad.token), null);
  });

  it('passes ifAbsent on verifyEmailCode retry write-back so a wrong guess never overwrites a concurrent resend', async () => {
    const store = makeStore();
    store.byId.set('u1', {
      id: 'u1',
      status: 'ACTIVE',
      passwordHash: HASH,
      grants: serializeGrants({ Post: 1n }),
    });
    store.byIdentifier.set('ada@example.dev', 'u1');
    let releaseVerifySave!: () => void;
    const verifySavePaused = new Promise<void>((r) => {
      releaseVerifySave = r;
    });
    let onVerifySaveReached!: () => void;
    const verifySaveReached = new Promise<void>((r) => {
      onVerifySaveReached = r;
    });
    let seenIfAbsent = false;

    const pact = Pact.create({
      ...BASE,
      hooks: {
        ...store.hooks,
        saveResetToken: async (record, opts) => {
          if (opts?.ifAbsent) {
            seenIfAbsent = true;
            onVerifySaveReached();
            await verifySavePaused;
            if (store.resets.has(record.id)) return;
          }
          store.resets.set(record.id, record);
        },
      },
    });

    const first = (await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
    }))!;
    const wrong = first.token === '000000' ? '000001' : '000000';

    const verifyPromise = pact.verifyEmailCode('ada@example.dev', wrong);
    await verifySaveReached;

    const second = (await pact.requestEmailVerification('ada@example.dev', {
      kind: 'CODE',
    }))!;

    releaseVerifySave();
    asserts.assertEquals(await verifyPromise, null);
    asserts.assert(seenIfAbsent);
    asserts.assertEquals(
      await pact.verifyEmailCode('ada@example.dev', second.token),
      'u1',
    );
  });

  it('rejects whitespace-padded keyId even when warm in apiKey cache and revokes cached APIKEY principals on owner suspension', async () => {
    const store = makeStore();
    store.byId.set('u-owner', {
      id: 'u-owner',
      status: 'ACTIVE',
      passwordHash: HASH,
      grants: serializeGrants({ Post: 1n }),
    });
    store.keys.set('pact_ak_1', {
      id: 'pact_ak_1',
      userId: 'u-owner',
      status: 'ACTIVE',
      secret: 'sec-1',
      grants: serializeGrants({ Post: 1n }),
    });

    const pact = Pact.create({
      ...BASE,
      hooks: store.hooks,
      options: { cache: { ttl: { apiKey: 5, principal: 5 } } },
    });

    // Warm both apiKey and principal caches.
    const ok = await pact.authenticate({
      scheme: 'APIKEY',
      keyId: 'pact_ak_1',
      secret: 'sec-1',
    });
    asserts.assertEquals(ok.principal.id, 'pact_ak_1');
    asserts.assert(await pact.hasPermission('pact_ak_1', 'Post', 'READ'));

    // Padded keyId must NOT hit the warm apiKey cache.
    await expectCode(
      pact.authenticate({
        scheme: 'APIKEY',
        keyId: ' pact_ak_1',
        secret: 'sec-1',
      }),
      'INVALID_CREDENTIALS',
    );

    // Suspending the owner + invalidating only the owner must immediately
    // revoke the cached APIKEY principal.
    store.byId.set('u-owner', {
      ...store.byId.get('u-owner')!,
      status: 'SUSPENDED',
    });
    await pact.invalidatePrincipal('u-owner');
    asserts.assertFalse(await pact.hasPermission('pact_ak_1', 'Post', 'READ'));
    asserts.assertEquals(await pact.principalOf('pact_ak_1'), null);
    asserts.assertEquals(
      (await pact.principalsOf(['pact_ak_1'])).get('pact_ak_1'),
      null,
    );
  });

  it('does not link OAuth onto an inactive account when linkVerifiedEmail is enabled', async () => {
    const store = makeStore();
    store.byId.set('u-pending', {
      id: 'u-pending',
      status: 'PENDING',
      passwordHash: HASH,
      grants: serializeGrants({}),
    });
    store.byIdentifier.set('victim@example.dev', 'u-pending');
    let linkCalled = false;

    const pact = Pact.create({
      ...BASE,
      hooks: {
        ...store.hooks,
        linkOAuth: () => {
          linkCalled = true;
        },
      },
      options: {
        oauth: {
          gh: {
            kind: 'GITHUB',
            clientId: 'cid',
            clientSecret: 'csec',
            redirectUri: 'https://app.example.dev/cb',
            linkVerifiedEmail: true,
            emailTrust: 'ALWAYS',
            fetch: (input) => {
              const url = String(input);
              if (url.includes('access_token')) {
                return Promise.resolve(
                  new Response(JSON.stringify({ access_token: 'at' }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                  }),
                );
              }
              return Promise.resolve(
                new Response(
                  JSON.stringify({ id: 42, email: 'victim@example.dev' }),
                  {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                  },
                ),
              );
            },
          },
        },
      },
    });

    await expectCode(
      pact.verifyOAuth('gh', { code: 'c', state: 's' }, {
        state: 's',
        codeVerifier: 'v',
      }),
      'NOT_ACTIVE',
    );
    asserts.assertFalse(linkCalled);
  });

  it('refresh handles ISO-string session dates without corrupting generation', async () => {
    const store = makeStore();
    store.byId.set('u1', {
      id: 'u1',
      status: 'ACTIVE',
      passwordHash: HASH,
      grants: serializeGrants({ Post: 1n }),
    });
    const rawSessions = new Map<string, string>();
    const pact = Pact.create({
      ...BASE,
      hooks: {
        ...store.hooks,
        saveSession: (s) => {
          rawSessions.set(s.id, JSON.stringify(s));
        },
        getSession: (id) => {
          const raw = rawSessions.get(id);
          return raw ? JSON.parse(raw) as PactStoredSession : null;
        },
        deleteSession: (id) => {
          rawSessions.delete(id);
        },
      },
      options: {
        session: {
          strategy: 'JWT',
          secret: '0123456789abcdef0123456789abcdef',
        },
      },
    });

    const first = await pact.createSession('u1');
    const rotated = await pact.refresh(first.session.refreshToken!);
    asserts.assert(rotated.session.refreshToken);
    // Grace-window concurrent refresh with ISO-string rotatedAt also works.
    const graced = await pact.refresh(first.session.refreshToken!);
    asserts.assert(graced.session.refreshToken);
  });
});
