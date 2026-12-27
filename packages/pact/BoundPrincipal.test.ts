/**
 * @fileoverview Tests for bound principals: mint points, freshness,
 * epoch-driven revocation, and the unforgeability properties.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { sha256 } from '@tundralibs/crypt/digest';
import { Pact } from './mod.ts';
import { PactError } from './errors/mod.ts';
import { serializeGrants } from './grants.ts';
import type {
  PactBoundPrincipal,
  PactPrincipal,
  PactStoredAccessToken,
} from './types/mod.ts';

type Mods = 'Post';
let resolves = 0;
const GRANTS = new Map<string, bigint>([['ada', 3n]]);

const pact = Pact.create({
  bits: { READ: 1n, EDIT: 2n },
  modulePermissions: { Post: ['READ', 'EDIT'] },
  hooks: {
    getPrincipal: (id): PactPrincipal<Mods> | null => {
      resolves++;
      const mask = GRANTS.get(id);
      return mask === undefined
        ? null
        : { kind: 'USER', id, grants: { Post: mask } };
    },
    getApiKey: (id) =>
      id === 'k1'
        ? {
          id: 'k1',
          status: 'ACTIVE',
          secret: 'sk-1',
          grants: serializeGrants({ Post: 1n }),
        }
        : null,
  },
});

function forceStale(bound: PactBoundPrincipal<Mods>, mintedAt = 0): void {
  // deno-lint-ignore no-explicit-any
  (bound as any).__mintedAt = mintedAt;
}

describe('BoundPrincipal', () => {
  describe('minting', () => {
    it('should resolve once and answer fresh checks with no further I/O', async () => {
      resolves = 0;
      const bound = await pact.principalOf('ada');
      asserts.assertExists(bound);
      asserts.assertStrictEquals(resolves, 1);
      for (let i = 0; i < 10; i++) {
        asserts.assert(await bound.hasPermission('Post', 'READ'));
      }
      asserts.assert(await bound.hasPermission('Post', 'EDIT'));
      asserts.assertStrictEquals(resolves, 1, 'fresh checks must not resolve');
    });

    it('should keep the plain principal data intact', async () => {
      const bound = await pact.principalOf('ada');
      asserts.assertStrictEquals(bound?.kind, 'USER');
      asserts.assertStrictEquals(bound?.id, 'ada');
      asserts.assertStrictEquals(bound?.grants.Post, 3n);
    });

    it('should mint nothing for an unknown id', async () => {
      asserts.assertStrictEquals(await pact.principalOf('nobody'), null);
    });

    it('should attach a bound principal on the authenticate context', async () => {
      const ctx = await pact.authenticate({
        scheme: 'APIKEY',
        keyId: 'k1',
        secret: 'sk-1',
      });
      asserts.assertStrictEquals(
        typeof ctx.principal.hasPermission,
        'function',
      );
      await ctx.principal.assert('Post', 'READ');
      const error = await asserts.assertRejects(
        () => ctx.principal.assert('Post', 'EDIT'),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'PERMISSION_DENIED');
      asserts.assertStringIncludes(error.message, 'k1');
    });
  });

  describe('freshness and revocation', () => {
    it('should surface revocation at the next check after an epoch bump', async () => {
      GRANTS.set('eva', 3n);
      const bound = (await pact.principalOf('eva'))!;
      asserts.assert(await bound.hasPermission('Post', 'EDIT'));
      GRANTS.set('eva', 1n); // app-side revocation of EDIT
      asserts.assert(
        await bound.hasPermission('Post', 'EDIT'),
        'held object sees old grants until epoch/staleness',
      );
      await pact.invalidatePrincipal('eva');
      resolves = 0;
      asserts.assertFalse(await bound.hasPermission('Post', 'EDIT'));
      asserts.assert(await bound.hasPermission('Post', 'READ'));
      asserts.assertStrictEquals(resolves, 1, 'one resolve per refresh');
    });

    it('should self-heal a time-stale object against fresh grants', async () => {
      GRANTS.set('tom', 1n);
      const bound = (await pact.principalOf('tom'))!;
      GRANTS.set('tom', 3n);
      forceStale(bound);
      asserts.assert(await bound.hasPermission('Post', 'EDIT'));
    });

    it('should deny a vanished actor for one window, then retry', async () => {
      GRANTS.set('kim', 1n);
      const bound = (await pact.principalOf('kim'))!;
      GRANTS.delete('kim');
      forceStale(bound);
      resolves = 0;
      asserts.assertFalse(await bound.hasPermission('Post', 'READ'));
      asserts.assertFalse(await bound.hasPermission('Post', 'READ'));
      asserts.assertStrictEquals(
        resolves,
        1,
        'the null verdict holds for the window without re-resolving',
      );
      GRANTS.set('kim', 1n);
      forceStale(bound);
      asserts.assert(
        await bound.hasPermission('Post', 'READ'),
        'a reactivated actor recovers',
      );
    });

    it('should not stamp stale grants with a post-revocation epoch or write them back to cache', async () => {
      const liveGrants = new Map<string, bigint>([['race', 3n]]);
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let unblockFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        unblockFirst = resolve;
      });
      let calls = 0;
      const cachedPact = Pact.create({
        bits: { READ: 1n, EDIT: 2n },
        modulePermissions: { Post: ['READ', 'EDIT'] },
        hooks: {
          getPrincipal: async (id): Promise<PactPrincipal<Mods> | null> => {
            calls++;
            const mask = liveGrants.get(id);
            if (calls === 1) {
              releaseFirst();
              await firstGate;
            }
            return mask === undefined
              ? null
              : { kind: 'USER', id, grants: { Post: mask } };
          },
        },
        options: { cache: { ttl: { principal: 5 } } },
      });

      // Start an in-flight principalOf() that reads pre-revocation EDIT.
      const pending = cachedPact.principalOf('race');
      await firstStarted;
      // Revoke EDIT and invalidate BEFORE the in-flight lookup settles.
      liveGrants.set('race', 1n);
      await cachedPact.invalidatePrincipal('race');
      unblockFirst();

      const fromRace = (await pending)!;
      // The bound principal minted from the racing read must re-resolve
      // and see the revocation immediately.
      asserts.assertFalse(await fromRace.hasPermission('Post', 'EDIT'));
      asserts.assert(await fromRace.hasPermission('Post', 'READ'));

      // And a brand new principalOf() must NOT hit stale cached grants.
      const fresh = (await cachedPact.principalOf('race'))!;
      asserts.assertFalse(await fresh.hasPermission('Post', 'EDIT'));

      // Same race during BoundPrincipal.__refreshIfStale():
      liveGrants.set('race2', 3n);
      let refreshCalls = 0;
      let releaseRefresh!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
      let unblockRefresh!: () => void;
      const refreshGate = new Promise<void>((resolve) => {
        unblockRefresh = resolve;
      });
      const refreshPact = Pact.create({
        bits: { READ: 1n, EDIT: 2n },
        modulePermissions: { Post: ['READ', 'EDIT'] },
        hooks: {
          getPrincipal: async (id): Promise<PactPrincipal<Mods> | null> => {
            refreshCalls++;
            const mask = liveGrants.get(id);
            if (refreshCalls === 2) {
              releaseRefresh();
              await refreshGate;
            }
            return mask === undefined
              ? null
              : { kind: 'USER', id, grants: { Post: mask } };
          },
        },
        options: { cache: { ttl: { principal: 5 } } },
      });
      const held = (await refreshPact.principalOf('race2'))!;
      await refreshPact.invalidatePrincipal('race2');
      // Kick off a refresh that reads pre-revocation grants (EDIT = 3n).
      const checkPromise = held.hasPermission('Post', 'EDIT');
      await refreshStarted;
      // Revoke EDIT mid-refresh and invalidate again.
      liveGrants.set('race2', 1n);
      await refreshPact.invalidatePrincipal('race2');
      unblockRefresh();

      asserts.assertFalse(
        await checkPromise,
        'in-flight refresh must retry and deny the revoked permission',
      );
      asserts.assertFalse(await held.hasPermission('Post', 'EDIT'));
      const freshAfterRefresh = (await refreshPact.principalOf('race2'))!;
      asserts.assertFalse(
        await freshAfterRefresh.hasPermission('Post', 'EDIT'),
      );
    });
  });

  describe('access tokens', () => {
    const people = new Map<string, bigint>([['ada', 3n]]);
    const tokens = new Map<string, PactStoredAccessToken>();
    const tokenPact = Pact.create({
      bits: { READ: 1n, EDIT: 2n },
      modulePermissions: { Post: ['READ', 'EDIT'] },
      hooks: {
        getPrincipal: (id): PactPrincipal<Mods> | null => {
          const mask = people.get(id);
          return mask === undefined
            ? null
            : { kind: 'USER', id, grants: { Post: mask } };
        },
        getAccessToken: (id) => tokens.get(id) ?? null,
      },
      options: { cache: { ttl: { principal: 60 } } },
    });
    const resource = 'https://api.example.dev/mcp';
    /** A principal held past its request, as a WebSocket holds one. */
    const hold = async (token: string) => {
      const record: PactStoredAccessToken = {
        id: await sha256(token),
        connectionId: 'c1',
        userId: 'ada',
        clientId: 'client-1',
        resource,
        scopes: ['posts:write'],
        expiresAt: new Date(Date.now() + 60_000),
        grants: serializeGrants({ Post: 3n }),
      };
      tokens.set(record.id, record);
      const { principal } = await tokenPact.authenticate({
        scheme: 'OAUTH',
        token,
        resource,
      });
      return { record, principal };
    };

    it('should re-resolve a held token through the hook each minute, whatever the principal TTL: new grants, then nothing once it expires', async () => {
      const { record, principal } = await hold('t-held');
      const age = () => forceStale(principal, Date.now() - 61_000);
      asserts.assert(await principal.hasPermission('Post', 'EDIT'));
      tokens.set(record.id, {
        ...record,
        grants: serializeGrants({ Post: 1n }),
      });
      age();
      asserts.assertFalse(await principal.hasPermission('Post', 'EDIT'));
      asserts.assert(await principal.hasPermission('Post', 'READ'));
      tokens.set(record.id, { ...record, expiresAt: new Date(Date.now() - 1) });
      age();
      asserts.assertFalse(await principal.hasPermission('Post', 'READ'));
    });

    it('should drop a held token at the next check when it is revoked, or its person suspended, and the id invalidated', async () => {
      const revoked = await hold('t-revoked');
      tokens.delete(revoked.record.id);
      await tokenPact.invalidatePrincipal(revoked.record.id);
      asserts.assertFalse(
        await revoked.principal.hasPermission('Post', 'READ'),
      );
      const suspended = await hold('t-suspended');
      people.delete('ada');
      await tokenPact.invalidatePrincipal('ada');
      asserts.assertFalse(
        await suspended.principal.hasPermission('Post', 'READ'),
      );
      people.set('ada', 3n);
    });
  });

  describe('unforgeability', () => {
    it('should not carry the capability through structured clone', async () => {
      const bound = (await pact.principalOf('ada'))!;
      let stripped = true;
      try {
        const clone = structuredClone(bound) as { hasPermission?: unknown };
        stripped = typeof clone.hasPermission !== 'function';
      } catch {
        // A DataCloneError equally means the proof did not cross.
      }
      asserts.assert(stripped);
    });

    it('should fail closed for a prototype-grafted forgery', async () => {
      const bound = (await pact.principalOf('ada'))!;
      const forged = Object.assign(
        Object.create(Object.getPrototypeOf(bound)),
        {
          kind: 'USER',
          id: 'admin',
          __grants: { Post: 3n },
          __mintedAt: Date.now(),
          __epoch: 0,
        },
      ) as PactBoundPrincipal<Mods>;
      asserts.assertFalse(await forged.hasPermission('Post', 'READ'));
    });

    it('should keep definition misuse loud through the bound path', async () => {
      const bound = (await pact.principalOf('ada'))!;
      const error = await asserts.assertRejects(
        () => bound.hasPermission('Nope' as Mods, 'READ'),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'UNKNOWN_MODULE');
    });
  });
});
