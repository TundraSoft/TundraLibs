import { pbkdf2Hash, pbkdf2Verify, sha256 } from '@tundralibs/crypt/digest';
import {
  generateBase32Secret,
  generateHexSecret,
  hkdf,
} from '@tundralibs/crypt/generators';
import {
  constantTimeEqual,
  generateOTPAuthURL,
  generateTOTP,
  verifyTOTP,
} from '@tundralibs/crypt/OTP';
import {
  decodeJWT,
  issueJWT,
  type JWTAlgorithm,
  JWTError,
  type SigningKey,
  verifyJWT,
} from '@tundralibs/crypt/JWT';
import { signHMAC, verifyHMAC } from '@tundralibs/crypt/sign';
import { decryptJwe, encryptJwe, JWE_ENCRYPTIONS } from './jwe.ts';
import {
  loadSessionKeys,
  type SessionKey,
  validateSessionSigning,
} from './sessionKeys.ts';
import { type EventOptionKeys, Options } from '@tundralibs/utils';
import { AbstractEngine, Cacher } from '@tundralibs/cacher';
import { decodeBase64Url, encodeBase64Url } from '@std/encoding';
import type {
  ModulePermissions,
  PactAuthContext,
  PactBoundPrincipal,
  PactCacheConfig,
  PactCacheType,
  PactCredential,
  PactEvents,
  PactGrantKey,
  PactHmacAlgorithm,
  PactHooks,
  PactJweEncryption,
  PactLoginResult,
  PactMfaAttempt,
  PactOAuthLogoutOptions,
  PactOAuthProfile,
  PactOAuthProviderConfig,
  PactOAuthRedirect,
  PactOptions,
  PactPasskeyAssertionResponse,
  PactPasskeyCreationOptions,
  PactPasskeyRegistrationResponse,
  PactPasskeyRequestOptions,
  PactPrincipal,
  PactRequestSigningAlgorithm,
  PactSessionSigningAlgorithm,
  PactStoredAccessToken,
  PactStoredApiKey,
  PactStoredPasskey,
  PactStoredSession,
  PactStoredSigningKey,
  PactStoredUser,
  PactVerifiedCredentials,
  PactVerifiedMagicLink,
  PactVerifiedOAuth,
  PermissionBits,
} from './types/mod.ts';
import { PACT_AUTH_FAILURE_CODES, PactError } from './errors/mod.ts';
import { BoundPrincipal } from './BoundPrincipal.ts';
import { MemoryMfaGuard } from './MemoryMfaGuard.ts';
import { MemoryNonceStore } from './MemoryNonceStore.ts';
import { deserializeGrants, serializeGrants } from './grants.ts';
import { OAuthClient } from './oauth/mod.ts';
import { normalizeSigningKey, verifyRequestSignature } from './signingKeys.ts';
import {
  COSE_BY_ALGORITHM,
  type NormalizedPasskeyConfig,
  normalizePasskeySites,
  verifyAssertionCeremony,
  verifyRegistrationCeremony,
} from './passkeys/mod.ts';
import {
  decodeFromCache,
  encodeForCache,
  MAX_TTL_MINUTES,
  NS_SEP,
  PACT_CACHE_TYPES,
} from './cache.ts';

/** Auto-name counter for unnamed instances (`pact-<n>`). */
let instanceSeq = 0;

/** TOTP step length: crypt's default period, 30 seconds. */
const TOTP_PERIOD_MS = 30_000;

/**
 * A usable actor id: non-empty, no surrounding whitespace. cacher trims
 * keys, so a padded id like ' admin' would hit admin's warm cache entry
 * while the cold path resolves someone else (or nobody).
 */
const PACT_ID = /^\S(.*\S)?$/s;

/** A principal that acts for the user it belongs to. */
type OwnedPrincipal<M extends string> = Exclude<
  PactPrincipal<M>,
  { kind: 'USER' }
>;

/** Seconds an uncached bound principal is trusted before it re-resolves. */
const UNCACHED_FRESHNESS = 60;

/** Guesses a verification code allows; the last wrong one burns it. */
const CODE_ATTEMPTS = 5;

/** ISO-8601 timestamp with an explicit timezone (never local-time ambiguous). */
const ISO_TZ_DATE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Separates a tenant from a module in a grant key (`acme::POST`). */
const TENANT_SEP = '::';

/**
 * Split a grant key at its last `::`; an empty tenant means global. A tenant
 * containing `::` matches no grant, so it reads as global instead of
 * throwing: the tenant is usually request-derived, and a malformed one is a
 * 403, not a 500.
 */
function splitGrantKey(key: string): { tenant: string; module: string } {
  const at = key.lastIndexOf(TENANT_SEP);
  if (at === -1) return { tenant: '', module: key };
  const tenant = key.slice(0, at);
  return {
    tenant: tenant.includes(TENANT_SEP) ? '' : tenant,
    module: key.slice(at + TENANT_SEP.length),
  };
}

/** Marks a stored hash whose PBKDF2 input was the peppered password. */
const PEPPER_PREFIX = 'pepper$';

/** HKDF label for the pepper's HMAC key. */
const PEPPER_INFO = 'pact-password-pepper';

/** Shortest accepted pepper: 32 characters, a 256-bit HMAC key's worth. */
const MIN_PEPPER_LENGTH = 32;

/** Digests crypt's `pbkdf2Hash` accepts. */
const PBKDF2_HASHES: ReadonlySet<string> = new Set([
  'SHA-256',
  'SHA-384',
  'SHA-512',
]);

/**
 * The auth engine: bitmask authorization, login and sessions (opaque or
 * JWT with refresh rotation), six credential schemes, TOTP MFA, OAuth
 * sign-in, and content signing — all over the app's own storage via
 * {@link PactHooks}. Construct through {@link Pact.create}; transport
 * (headers, cookies, routes) stays with the framework, storage with the
 * application, cryptography with `@tundralibs/crypt`.
 *
 * @example
 * ```typescript
 * const pact = Pact.create({
 *   bits: { READ: 1n, EDIT: 2n },
 *   modulePermissions: { Post: ['READ', 'EDIT'] },
 *   hooks: { getPrincipal: (id) => lookupPrincipal(id) },
 * });
 * await pact.assert('user-1', 'Post', 'EDIT'); // throws PERMISSION_DENIED
 * ```
 */
export class Pact<B extends PermissionBits, M extends string>
  extends Options<PactOptions, PactEvents<M>> {
  /**
   * The instance name — the cacher NAMESPACE root (`<name>__principal`,
   * …), mirroring norm's instance naming. Same name = shared cache
   * across processes on a shared engine; different definitions MUST use
   * different names. Auto-generated (`pact-<n>`) when omitted; an
   * explicit name is REQUIRED to cache on a non-MEMORY engine.
   */
  public readonly name: string;

  /** The permission catalog: name → atomic bit, validated distinct
   * single positive bits at construction. */
  public readonly bits: Readonly<B>;
  /**
   * Derived from modulePermissions keys — a module exists iff it declares
   * its permission ceiling.
   */
  public readonly modules: readonly M[];
  /**
   * Resolved at construction: module -> OR-ed mask of its allowed bits.
   * Partial only for wide M (dynamic definitions); with a literal definition
   * every module has a mask by construction.
   */
  public readonly moduleMasks: Readonly<Partial<Record<M, bigint>>>;

  /**
   * App-defined lifecycle statuses permitted to authenticate/authorize;
   * any status outside this list is fail-closed at resolution.
   */
  public readonly activeStatuses: readonly string[];
  private readonly __activeStatusSet: ReadonlySet<string>;

  /**
   * Bring-your-own-storage seams — see PactHooks.
   */
  protected readonly _hooks: Readonly<PactHooks<M>>;

  // One client per configured oauth instance, built eagerly so config
  // errors surface at construction rather than first login. Mutable —
  // see updateOAuth()/removeOAuth() below — so a provider registered
  // after boot (a tenant's own enterprise IdP, say) gets the same
  // fail-fast validation as one declared in the constructor's `oauth`
  // option, just at a later moment.
  private readonly __oauth: Map<string, OAuthClient>;

  // Per-type cacher instances, created eagerly (so config errors surface
  // at construction) for exactly the types the user gave a positive TTL
  // — caching is opt-in, so no config means no instances at all.
  private readonly __caches: ReadonlyMap<PactCacheType, AbstractEngine>;

  /** How long a bound principal's grants stay authoritative (ms). */
  private readonly __principalFreshnessMs: number;

  /** `options.ownerLimit`, by the kind of principal it applies to. */
  private readonly __ownerLimit: Readonly<Record<'APIKEY' | 'TOKEN', boolean>>;

  /** Bumped by the revocation APIs; every outstanding bound principal
   * born under an older epoch re-resolves at its next check, and
   * in-flight principal/apiKey lookups skip writing back to the cache. */
  private __revocationEpoch = 0;

  /** Bumped when sessions are deleted or cleared, so an in-flight
   * `getSession` hook lookup never writes a revoked session back into
   * the session cache. */
  private __sessionEpoch = 0;

  /** Validated passkey configuration by site, one config under
   * `undefined`; the field itself undefined = feature off. */
  private readonly __passkeys?: ReadonlyMap<
    string | undefined,
    NormalizedPasskeyConfig
  >;
  /** In-process replay and attempt tracking when the MFA hooks are absent. */
  private readonly __mfaGuard = new MemoryMfaGuard();
  /** In-process nonce tracking when the `claimNonce` hook is absent. */
  private readonly __nonces = new MemoryNonceStore();
  // Per-type TTLs in SECONDS (validated minutes × 60).
  private readonly __cacheTtl: ReadonlyMap<PactCacheType, number>;

  /**
   * Typed front door: generics are inferred from the argument (callers never
   * write type args) and flow into the class's own B/M params — modules are
   * the keys of modulePermissions. A hand-written definition gets
   * literal-level checking of permission names here; dynamic data (config
   * files, DB) is covered by the constructor's mask resolution, which throws
   * on any unknown permission name.
   */
  static create<
    const PB extends PermissionBits,
    const MP extends ModulePermissions<PB>,
  >(definition: {
    bits: PB;
    modulePermissions: MP;
    name?: string;
    activeStatuses?: readonly string[];
    hooks?: PactHooks<keyof MP & string>;
    options?: EventOptionKeys<PactOptions, PactEvents<keyof MP & string>>;
  }): Pact<PB, keyof MP & string> {
    // `new this`, not `new Pact`: a subclass calling create() gets an
    // instance of itself (overrides live, instanceof holds). Subclasses
    // that narrow the constructor signature must shadow create() too —
    // JS silently discards the definition against undeclared params.
    return new this<PB, keyof MP & string>(
      definition.bits,
      definition.modulePermissions,
      definition.activeStatuses ?? ['ACTIVE'],
      definition.hooks ?? {},
      definition.options ?? {},
      definition.name,
    );
  }

  /**
   * Protected — {@link Pact.create} is the typed front door (it derives
   * `M` from the modulePermissions keys). Subclasses keeping this
   * signature inherit a working `create()`; a narrowed constructor must
   * shadow `create()` too.
   */
  protected constructor(
    bits: B,
    modulePermissions: ModulePermissions<B>,
    activeStatuses: readonly string[],
    hooks: PactHooks<M>,
    options: EventOptionKeys<PactOptions, PactEvents<M>>,
    name?: string,
  ) {
    super();
    if (name !== undefined) {
      // ':' is cacher's namespace separator; '__' is pact's type
      // separator — either would let one namespace become a prefix of
      // another (norm's rule, for the same reason).
      if (
        typeof name !== 'string' || name.length === 0 ||
        name !== name.trim() || name.includes(':') || name.includes(NS_SEP)
      ) {
        throw new PactError('INVALID_OPTION', {
          option: 'name',
          reason: "must be a non-empty trimmed string without ':' or '__'",
        });
      }
      this.name = name;
    } else {
      this.name = `pact-${++instanceSeq}`;
    }
    if (
      !Array.isArray(activeStatuses) || activeStatuses.length === 0 ||
      activeStatuses.some((s) => typeof s !== 'string' || s.trim() === '')
    ) {
      throw new PactError('INVALID_STATUSES');
    }
    this.activeStatuses = Object.freeze([...activeStatuses]);
    this.__activeStatusSet = new Set(activeStatuses);
    this._hooks = Object.freeze({ ...hooks });
    // Caching is OPT-IN: with no `cache` config nothing is cached and
    // every resolution hits the hooks — how (and whether) to cache is
    // the application's decision.
    super._setOptions(options, {
      secretPrefix: 'pact',
      session: {
        ttl: 480,
        strategy: 'OPAQUE',
        refresh: { ttl: 10_080, grace: 30 },
      },
      reset: { ttl: 15 },
      verification: { ttl: 1440 },
      magicLink: { ttl: 15 },
      mfa: { maxAttempts: 5, window: 15 },
    });
    this.bits = Object.freeze({ ...bits });
    this.__validateBits();
    this.modules = Object.freeze(
      Object.keys(modulePermissions),
    ) as readonly M[];
    this.moduleMasks = Object.freeze(
      this.__resolveModuleMasks(modulePermissions),
    );
    // Cacher returns the existing instance for a name it already built,
    // so Pacts created with the same explicit `name` share per-type
    // caches (the second one's engine options are ignored) — deliberate:
    // the name IS the deployment-wide cache identity. Unnamed instances
    // auto-namespace (`pact-<n>`) and never collide.
    const cache = this._getOption('cache');
    const engine = (cache?.engine ?? 'MEMORY').trim().toUpperCase();
    // Auto names (`pact-<n>`) are per-process counters: on a shared
    // external engine two processes (or two apps) would namespace
    // differently-or-identically by accident — the exact silent-collision
    // failure the name exists to prevent. Norm's rule, for norm's reason.
    if (cache !== undefined && engine !== 'MEMORY' && name === undefined) {
      throw new PactError('INVALID_OPTION', {
        option: 'name',
        reason: `an explicit instance name is required to cache on a ` +
          `shared ('${engine}') engine — the name is the cache namespace`,
      });
    }
    const ttl = new Map<PactCacheType, number>();
    for (
      const [type, minutes] of Object.entries(cache?.ttl ?? {}) as [
        PactCacheType,
        number,
      ][]
    ) {
      if (minutes > 0) ttl.set(type, minutes * 60);
    }
    const caches = new Map<PactCacheType, AbstractEngine>();
    try {
      for (const type of ttl.keys()) {
        caches.set(
          type,
          Cacher.create(engine, `${this._cacheName()}${NS_SEP}${type}`, {
            ...cache?.options,
          }),
        );
      }
    } catch (error) {
      throw new PactError('CACHE_INIT_FAILED', { engine }, error as Error);
    }
    this.__cacheTtl = ttl;
    this.__caches = caches;
    // Bound principals stay authoritative for the same window the
    // deployment already accepted for cached principals; uncached
    // deployments declared "always hit the store", so they get a tight
    // default no HTTP request outlives.
    this.__principalFreshnessMs = (ttl.get('principal') ?? UNCACHED_FRESHNESS) *
      1000;
    const oauth = new Map<string, OAuthClient>();
    for (
      const [name, cfg] of Object.entries(this._getOption('oauth') ?? {})
    ) {
      oauth.set(
        name,
        new OAuthClient(name, cfg, (reason) => {
          this._emit('idTokenUnverified', name, reason);
        }),
      );
    }
    this.__oauth = oauth;
    // Passkeys: validate config AND hook presence at construction, so
    // a misconfigured deployment fails at boot instead of surfacing
    // MISSING_HOOK mid-request.
    const passkeys = this._getOption('passkeys');
    if (passkeys !== undefined) {
      this.__passkeys = normalizePasskeySites(passkeys);
      const required = [
        'getPasskey',
        'getPasskeys',
        'savePasskey',
        'updatePasskeyCounter',
        'getUser',
      ] as const;
      for (const hook of required) {
        if (this._hooks[hook] === undefined) {
          throw new PactError('MISSING_HOOK', {
            hook: `${hook} (required when passkeys are configured)`,
          });
        }
      }
    }
    // A batch that resolves differently from the single lookup would make
    // a list page disagree with the request that checks the same actor.
    if (
      this._hooks.getPrincipals !== undefined &&
      this._hooks.getPrincipal === undefined
    ) {
      throw new PactError('MISSING_HOOK', {
        hook: 'getPrincipal (required with getPrincipals)',
      });
    }
    const { keys = false, tokens = true } = this._getOption('ownerLimit') ?? {};
    this.__ownerLimit = { APIKEY: keys, TOKEN: tokens };
    if (
      (keys || (tokens && this._hooks.getAccessToken !== undefined)) &&
      this._hooks.getPrincipal === undefined &&
      this._hooks.getUser === undefined
    ) {
      throw new PactError('MISSING_HOOK', {
        hook: `getPrincipal or getUser (required by ownerLimit.${
          keys ? 'keys' : 'tokens'
        })`,
      });
    }
    // A hash written by one scheme cannot be checked by the other.
    const { hashPassword, verifyPassword } = this._hooks;
    if ((hashPassword === undefined) !== (verifyPassword === undefined)) {
      throw new PactError('MISSING_HOOK', {
        hook: hashPassword === undefined
          ? 'hashPassword (required with verifyPassword)'
          : 'verifyPassword (required with hashPassword)',
      });
    }
  }

  /**
   * The permission names `module` declares in its ceiling.
   *
   * @throws {PactError} `UNKNOWN_MODULE` for a module not in the definition.
   */
  public getModulePermissions(module: M): readonly (keyof B)[] {
    const mask = this.getModulePermissionMask(module);
    return Object.entries(this.bits)
      .filter(([_, bit]) => (mask & bit) !== 0n)
      .map(([permission]) => permission as keyof B);
  }

  /**
   * The OR-ed mask of every permission `module` declares — its ceiling.
   *
   * @throws {PactError} `UNKNOWN_MODULE` for a module not in the definition.
   */
  public getModulePermissionMask(module: M): bigint {
    const mask = Object.hasOwn(this.moduleMasks, module)
      ? this.moduleMasks[module]
      : undefined;
    if (mask === undefined) {
      throw new PactError('UNKNOWN_MODULE', { module });
    }
    return mask;
  }

  /**
   * Does the principal behind `principalId` hold `permission` in
   * `module`? Resolution goes principal-cache → `getPrincipal` hook; an
   * unresolvable id (or a module absent from the resolved grants)
   * evaluates as an empty mask — fail-closed. `module` may be
   * tenant-scoped (`acme::POST`), in which case the principal's global
   * `POST` mask also counts; see {@link PactGrantKey}.
   *
   * @throws {PactError} `MISSING_HOOK` when no `getPrincipal` hook is
   *   configured; `UNKNOWN_MODULE` / `UNKNOWN_PERMISSION` /
   *   `PERMISSION_NOT_IN_MODULE` on definition misuse — only the grants
   *   evaluation itself is a boolean.
   */
  public async hasPermission(
    principalId: string,
    module: PactGrantKey<M>,
    permission: keyof B,
  ): Promise<boolean> {
    const principal = await this._resolvePrincipal(principalId);
    return this.__check(module, permission, principal?.grants ?? null);
  }

  /**
   * Like {@link hasPermission}, but throws when the permission is not
   * granted (including when `principalId` does not resolve).
   *
   * @throws {PactError} `PERMISSION_DENIED` when the principal lacks the
   *   permission; `MISSING_HOOK` and definition-misuse codes as in
   *   {@link hasPermission}.
   */
  public async assert(
    principalId: string,
    module: PactGrantKey<M>,
    permission: keyof B,
  ): Promise<void> {
    const principal = await this._resolvePrincipal(principalId);
    if (!this.__check(module, permission, principal?.grants ?? null)) {
      throw new PactError('PERMISSION_DENIED', {
        kind: principal?.kind ?? 'PRINCIPAL',
        principal: principalId,
        permission: String(permission),
        module,
      });
    }
  }

  /**
   * Resolve `id` and mint a bound principal: the plain principal data
   * plus `hasPermission`/`assert` that check against the resolved
   * grants with no further store round-trips while fresh (the freshness
   * budget is `cache.ttl.principal`, or 60s uncached, which an access
   * token always is; revocation APIs force re-resolution at the next
   * check). The out-of-request mint point — WebSocket upgrades, background
   * jobs, admin tooling; request handlers get one for free on
   * `authenticate`'s context.
   *
   * Bound principals cannot be forged (hand-built objects have no
   * working methods) and do not survive serialization or structured
   * clone — across a process boundary, pass the id and re-resolve.
   *
   * @throws {PactError} `MISSING_HOOK` as in {@link hasPermission}.
   */
  public async principalOf(
    id: string,
  ): Promise<PactBoundPrincipal<M, B> | null> {
    const epoch = this.__revocationEpoch;
    const principal = await this._resolvePrincipal(id);
    return principal === null ? null : this.__bind(principal, epoch);
  }

  /**
   * {@link principalOf} for many ids at once — a list page naming the
   * actors on its rows. Cached principals are served first; the rest go
   * to the `getPrincipals` hook in one call when it exists, else one
   * lookup each. An id the user side does not return is still tried as
   * an API key, a signing key, then an access token. Every distinct
   * requested id is a key of the result, `null` when it does not resolve.
   *
   * @throws {PactError} `MISSING_HOOK` as in {@link hasPermission}.
   */
  public async principalsOf(
    ids: readonly string[],
  ): Promise<Map<string, PactBoundPrincipal<M, B> | null>> {
    const unique = [...new Set(ids)];
    const epoch = this.__revocationEpoch;
    const resolved = this._hooks.getPrincipals === undefined
      ? await Promise.all(unique.map((id) => this._resolvePrincipal(id)))
      : await this.__resolveBatch(unique);
    return new Map(unique.map((id, i) => {
      const principal = resolved[i] ?? null;
      return [id, principal === null ? null : this.__bind(principal, epoch)];
    }));
  }

  /**
   * The `getPrincipals` path of {@link principalsOf}, in `ids` order:
   * cache first, one hook call for the misses, the key fallback for
   * the ids it left out, each cached as it resolves.
   */
  private async __resolveBatch(
    ids: readonly string[],
  ): Promise<(PactPrincipal<M> | null)[]> {
    const cached = new Map(
      await Promise.all(ids.map(async (id) =>
        [
          id,
          PACT_ID.test(id)
            ? await this._cacheGet<PactPrincipal<M>>('principal', id)
            : null,
        ] as const
      )),
    );
    const misses = ids.filter((id) => cached.get(id) === undefined);
    const found = new Map<string, PactPrincipal<M>>();
    const epoch = this.__revocationEpoch;
    if (misses.length > 0) {
      const wanted = new Set(misses);
      for (const principal of await this._hooks.getPrincipals!(misses)) {
        // Only what was asked, once: a stray row must not resolve an id.
        if (wanted.delete(principal.id)) found.set(principal.id, principal);
      }
    }
    const isUser = (id: string) => found.get(id)?.kind === 'USER';
    const answered = misses.filter((id) => found.has(id));
    const resolved = new Map<string, PactPrincipal<M> | null>();
    // Users first and warm entries last, so a key listed with its owner
    // finds them in the cache.
    for (
      const group of [
        answered.filter(isUser),
        misses.filter((id) => !found.has(id)),
        answered.filter((id) => !isUser(id)),
        ids.filter((id) => cached.get(id) !== undefined),
      ]
    ) {
      await Promise.all(group.map(async (id) => {
        const entry = cached.get(id);
        resolved.set(
          id,
          entry === undefined
            ? await this.__admit(id, found.get(id) ?? null, epoch)
            : entry && await this.__withinOwner(entry),
        );
      }));
    }
    return ids.map((id) => resolved.get(id) ?? null);
  }

  /**
   * The ONLY mint seam for bound principals; both entry points
   * (authenticate, principalOf) hand it pact-internal resolutions —
   * userland data never becomes a bound principal. The kernel closes
   * over this instance's evaluation, resolution, and epoch.
   */
  private __bind(
    principal: PactPrincipal<M>,
    epoch = this.__revocationEpoch,
  ): PactBoundPrincipal<M, B> {
    // One class carries either union arm, so it cannot BE the
    // discriminated union — the mint seam vouches for the shape.
    return new BoundPrincipal<B, M>(
      principal,
      {
        evaluate: (module, permission, grants) =>
          this.__check(module, permission, grants),
        resolve: (id) => this._resolvePrincipal(id),
        epoch: () => this.__revocationEpoch,
        // An access token is never cached, whatever the principal TTL.
        freshnessMs: principal.kind === 'TOKEN'
          ? UNCACHED_FRESHNESS * 1000
          : this.__principalFreshnessMs,
      },
      epoch,
    ) as unknown as PactBoundPrincipal<M, B>;
  }

  /**
   * Register sugar over the app's storage: existence check
   * (`getUser({ by: 'IDENTIFIER' })`), pbkdf2 hash, `createUser` hook.
   * Deeper validation (identifier format, password policy) belongs at
   * the application boundary, and identifier races are ultimately
   * settled by the storage layer's unique constraint. The default
   * status is the first entry of `activeStatuses`; pass e.g. a
   * pending-verification status to register a user who cannot yet
   * authenticate.
   *
   * @throws {PactError} `MISSING_HOOK` without `getUser` + `createUser`;
   *   `USER_EXISTS` on a duplicate identifier.
   */
  public async register(input: {
    identifier: string;
    password: string;
    grants?: Readonly<Partial<Record<PactGrantKey<M>, bigint>>>;
    status?: string;
    metadata?: Readonly<Record<string, unknown>>;
  }): Promise<PactStoredUser> {
    const { getUser, createUser } = this._hooks;
    if (getUser === undefined || createUser === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getUser and createUser' });
    }
    const existing = await getUser({
      by: 'IDENTIFIER',
      identifier: input.identifier,
    });
    if (existing !== null) {
      throw new PactError('USER_EXISTS', { identifier: input.identifier });
    }
    return await createUser({
      identifier: input.identifier,
      status: input.status ?? this.activeStatuses[0]!,
      passwordHash: await this.__hashPassword(input.password),
      grants: serializeGrants(input.grants ?? {}),
      metadata: input.metadata,
    });
  }

  /**
   * Issue an API key: generate the pair, hand the RAW secret to the
   * `saveApiKey` hook (encrypt it at rest, app-side — never hash, the
   * same secret serves presentation and HMAC), and return the pair.
   * This is the only time the secret is available — show it once.
   *
   * @throws {PactError} `MISSING_HOOK` without `saveApiKey`;
   *   `GRANTS_EXCEED_OWNER`, with nothing saved, when `ownerLimit.keys` is
   *   on and `grants` are more than the user `userId` holds.
   */
  public async issueApiKey(input: {
    userId?: string;
    grants?: Readonly<Partial<Record<PactGrantKey<M>, bigint>>>;
    status?: string;
    metadata?: Readonly<Record<string, unknown>>;
  } = {}): Promise<{ key: string; secret: string }> {
    const save = this._hooks.saveApiKey;
    if (save === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'saveApiKey' });
    }
    await this.__assertNewKey(input);
    const pair = this.generateAPIKeyPair();
    await save({
      id: pair.key,
      userId: input.userId,
      status: input.status ?? this.activeStatuses[0]!,
      secret: pair.secret,
      grants: serializeGrants(input.grants ?? {}),
      metadata: input.metadata,
    });
    return pair;
  }

  /**
   * Refuse `grants` beyond what the user `userId` holds now, read from
   * storage and not from the cache; a user who is missing or inactive holds
   * nothing. A tenant's grant does not cover the global one, while a global
   * one covers every tenant. pact calls this when it creates a key with
   * `ownerLimit.keys` on. It has no method that edits a key's grants, so
   * call it yourself when you do; it works whatever `ownerLimit` says.
   *
   * @throws {PactError} `GRANTS_EXCEED_OWNER`, its context's `excess` naming
   *   what is too much, by grant key; `MISSING_HOOK` with neither
   *   `getPrincipal` nor `getUser`.
   */
  public async assertWithinOwner(
    userId: string,
    grants: Readonly<Partial<Record<PactGrantKey<M>, bigint>>>,
  ): Promise<void> {
    const { getPrincipal, getUser } = this._hooks;
    if (getPrincipal === undefined && getUser === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getPrincipal or getUser' });
    }
    // Fail closed on junk ids — see PACT_ID.
    const owner = typeof userId === 'string' && PACT_ID.test(userId)
      ? await this.__resolveUserActor(userId)
      : null;
    const held = owner?.kind === 'USER' ? owner.grants : null;
    const excess: [string, string[]][] = [];
    for (const key of Object.keys(grants)) {
      let over = this.__grantOf(grants, key) & ~this.__maskFor(held, key);
      if (over === 0n) continue;
      const names: string[] = [];
      for (const [permission, bit] of Object.entries(this.bits)) {
        if ((over & bit) === 0n) continue;
        names.push(permission);
        over ^= bit;
      }
      if (over !== 0n) names.push(`0x${over.toString(16)}`);
      excess.push([key, names]);
    }
    if (excess.length > 0) {
      throw new PactError('GRANTS_EXCEED_OWNER', {
        userId,
        excess: Object.fromEntries(excess),
      });
    }
  }

  /** {@link assertWithinOwner} for a key being created, when `keys` is on. */
  private async __assertNewKey(input: {
    userId?: string;
    grants?: Readonly<Partial<Record<PactGrantKey<M>, bigint>>>;
  }): Promise<void> {
    const { userId, grants } = input;
    if (
      this.__ownerLimit.APIKEY && userId !== undefined && grants !== undefined
    ) {
      await this.assertWithinOwner(userId, grants);
    }
  }

  /**
   * Revoke an API key via the `revokeApiKey` hook, then evict its cache
   * entry so the revocation takes effect immediately rather than after
   * the TTL.
   *
   * @throws {PactError} `MISSING_HOOK` without `revokeApiKey`.
   */
  public async revokeApiKey(keyId: string): Promise<void> {
    const revoke = this._hooks.revokeApiKey;
    if (revoke === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'revokeApiKey' });
    }
    await revoke(keyId);
    this.__revocationEpoch++;
    await this._cacheInvalidate('apiKey', keyId);
    // The key may also live in the principal cache via id-based authz.
    await this._cacheInvalidate('principal', keyId);
  }

  /**
   * Register a client's public key for the SIGNATURE scheme: check it,
   * hand the normalized record to the `saveSigningKey` hook, and return
   * the new `<prefix>_sk_` key id. The client keeps the private key and
   * signs requests with `algorithm`, which is fixed for the key.
   *
   * @param input.publicKey - A public JWK, as an object or JWK JSON.
   *
   * @throws {PactError} `MISSING_HOOK` without `saveSigningKey`;
   *   `INVALID_OPTION` for an unknown `algorithm`, or a key that is not a
   *   JWK, carries a private member (`d`, `p`, `q`, `dp`, `dq`, `qi`,
   *   `k`), does not match `algorithm` (Ed25519 for `EdDSA`, P-256/P-384/
   *   P-521 for `ES256`/`ES384`/`ES512`, RSA for `RS256`/`PS256`), is RSA
   *   under 2048 bits, or cannot be imported; `INVALID_GRANTS` for a mask
   *   that is not a non-negative bigint; `GRANTS_EXCEED_OWNER` as in
   *   {@link issueApiKey}.
   */
  public async registerSigningKey(input: {
    publicKey: JsonWebKey | string;
    algorithm: PactRequestSigningAlgorithm;
    userId?: string;
    grants?: Readonly<Partial<Record<PactGrantKey<M>, bigint>>>;
    status?: string;
    metadata?: Readonly<Record<string, unknown>>;
  }): Promise<{ keyId: string }> {
    const save = this._hooks.saveSigningKey;
    if (save === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'saveSigningKey' });
    }
    const publicKey = await normalizeSigningKey(
      input.publicKey,
      input.algorithm,
    );
    await this.__assertNewKey(input);
    const keyId = this._generateSecret('sk', 16);
    await save({
      id: keyId,
      userId: input.userId,
      status: input.status ?? this.activeStatuses[0]!,
      publicKey,
      algorithm: input.algorithm,
      grants: serializeGrants(input.grants ?? {}),
      metadata: input.metadata,
    });
    return { keyId };
  }

  /**
   * Revoke a signing key via the `revokeSigningKey` hook, then evict its
   * cache entries so the revocation takes effect immediately rather than
   * after the TTL.
   *
   * @throws {PactError} `MISSING_HOOK` without `revokeSigningKey`.
   */
  public async revokeSigningKey(keyId: string): Promise<void> {
    const revoke = this._hooks.revokeSigningKey;
    if (revoke === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'revokeSigningKey' });
    }
    await revoke(keyId);
    this.__revocationEpoch++;
    await this._cacheInvalidate('signingKey', keyId);
    await this._cacheInvalidate('principal', keyId);
  }

  /**
   * Plain identifier + password login: mints an opaque session (token
   * shown once — only its sha-256 is stored) for the resolved
   * principal.
   *
   * Failure semantics: unknown identifier, password-less user, and
   * wrong password all throw the SAME variable-free
   * `INVALID_CREDENTIALS` (account existence never leaks) with
   * comparable pbkdf2 work burned on each path; `NOT_ACTIVE` — carrying
   * the actual status so the app can route (verify-your-email vs
   * suspended) — is only reachable AFTER the password verified, so it
   * is not an enumeration oracle. What to disclose to the END user is
   * the application's call.
   *
   * @throws {PactError} `INVALID_CREDENTIALS` / `NOT_ACTIVE` as above;
   *   `INVALID_GRANTS` when the stored grants are corrupt;
   *   `MISSING_HOOK` without `getUser`, or when no session store exists
   *   (neither a `saveSession` hook nor a session cache TTL);
   *   `INVALID_OPTION` when a `session.signing` key fails to load.
   */
  public async login(credentials: {
    identifier: string;
    password: string;
  }): Promise<PactLoginResult<M>> {
    const { principal } = await this.verifyCredentials(
      credentials.identifier,
      credentials.password,
    );
    const session = await this.__mintSession(principal.id);
    this._emit('login', principal, 'PASSWORD');
    return { principal, session };
  }

  /**
   * The identity half of {@link login}: prove `identifier` + `password`
   * WITHOUT minting a session. Failure semantics are login's exactly
   * (collapsed `INVALID_CREDENTIALS` with dummy-hash burn, `NOT_ACTIVE`
   * only post-verification, `loginFailed` emitted on auth failures).
   * `mfaRequired` says whether the user carries an MFA secret — the
   * seam for app-owned flows:
   *
   * ```ts ignore
   * const { principal, mfaRequired } = await pact.verifyCredentials(email, pw);
   * if (mfaRequired && !await pact.verifyMFA(principal.id, code)) throw ...;
   * const result = await pact.createSession(principal.id);
   * ```
   *
   * @throws {PactError} `INVALID_CREDENTIALS` / `NOT_ACTIVE` /
   *   `INVALID_GRANTS` / `MISSING_HOOK` as in {@link login}.
   */
  public async verifyCredentials(
    identifier: string,
    password: string,
  ): Promise<PactVerifiedCredentials<M, B>> {
    const epoch = this.__revocationEpoch;
    let user: PactStoredUser;
    try {
      user = await this.__verifyPassword(identifier, password);
    } catch (error) {
      if (
        error instanceof PactError && PACT_AUTH_FAILURE_CODES.has(error.code)
      ) {
        this._emit('loginFailed', identifier, error.code);
      }
      throw error;
    }
    const principal = await this.__resolveUserPrincipal(user, epoch);
    return {
      principal: this.__bind(principal, epoch),
      mfaRequired: user.mfaSecret !== undefined,
    };
  }

  /**
   * The mint half of {@link login}: create a session for an ACTIVE user
   * by id, no credential proof — the caller vouches for identity. The
   * seam for MFA-gated logins (after {@link verifyCredentials} +
   * `verifyMFA`), magic links, and impersonation — gate it accordingly;
   * pact asks no questions here. `metadata` is stored on the session
   * record; `method` labels the emitted `login` event (default
   * `'DIRECT'`). `ttl` overrides `session.ttl` for this session, in
   * minutes — a short session for a shared device, a long one for
   * "remember me". Under the JWT strategy it sets the refresh family's
   * lifetime in place of `session.refresh.ttl`; access tokens keep
   * `session.ttl`.
   *
   * @throws {PactError} `INVALID_CREDENTIALS` when `userId` does not
   *   resolve to an active USER principal (API keys hold no sessions);
   *   `INVALID_OPTION` for a `ttl` that is not a whole number of
   *   minutes up to 30 days, or when a `session.signing` key fails to
   *   load; `MISSING_HOOK` when no session store exists.
   */
  public async createSession(userId: string, options?: {
    metadata?: Readonly<Record<string, unknown>>;
    method?: string;
    ttl?: number;
  }): Promise<PactLoginResult<M>> {
    if (options?.ttl !== undefined) {
      this.__validateTtlGroup('createSession', { ttl: options.ttl });
    }
    const epoch = this.__revocationEpoch;
    const principal = await this._resolvePrincipal(userId);
    if (principal === null || principal.kind !== 'USER') {
      throw new PactError('INVALID_CREDENTIALS');
    }
    const session = await this.__mintSession(
      userId,
      options?.metadata,
      options?.ttl,
    );
    const bound = this.__bind(principal, epoch);
    this._emit('login', bound, options?.method ?? 'DIRECT');
    return { principal: bound, session };
  }

  /**
   * Build the authorization redirect for a configured OAuth instance.
   * The application must stow the returned `state`/`codeVerifier`/
   * `nonce` (cookie or server-side session) and hand them back to
   * {@link oauthLogin} as `expected` — pact holds no state between the
   * two calls. Optional `extraParams` (e.g. `login_hint`, `hd`, `prompt`)
   * are added per request without overriding pact's generated security
   * parameters.
   *
   * @throws {PactError} `UNKNOWN_PROVIDER` for an unconfigured instance;
   *   `OAUTH_EXCHANGE_FAILED` when OIDC discovery fails.
   */
  public async oauthRedirect(
    provider: string,
    extraParams?: Readonly<Record<string, string>>,
  ): Promise<PactOAuthRedirect> {
    const { url, state, verifier, nonce } = await this.__oauthClient(provider)
      .authorizationUrl(extraParams);
    return { url, state, codeVerifier: verifier, nonce };
  }

  /**
   * Build the OIDC RP-Initiated Logout redirect URL for a configured
   * OAuth instance, or `null` when the provider publishes no
   * `end_session_endpoint`. Call after {@link logout} when the app also
   * wants to end the upstream IdP session. For `COGNITO`,
   * `options.postLogoutRedirectUri` is required (mapped to `logout_uri`).
   *
   * @throws {PactError} `UNKNOWN_PROVIDER` for an unconfigured instance;
   *   `OAUTH_EXCHANGE_FAILED` when OIDC discovery fails; `INVALID_OPTION`
   *   when `COGNITO` logout omits `postLogoutRedirectUri`.
   */
  public async oauthLogoutUrl(
    provider: string,
    options?: PactOAuthLogoutOptions,
  ): Promise<string | null> {
    return await this.__oauthClient(provider).logoutUrl(options);
  }

  /**
   * Complete an OAuth login: {@link verifyOAuth}, then mint the same
   * opaque session as {@link login}. The verified `profile` is returned
   * on EVERY login so the application can sync changed claims.
   *
   * @throws {PactError} everything {@link verifyOAuth} throws, plus
   *   `OAUTH_UNLINKED` when no user resolved (no link, no verified-email
   *   link, autoProvision off), `MISSING_HOOK` without any session
   *   store, and `INVALID_OPTION` when a `session.signing` key fails to
   *   load.
   */
  public async oauthLogin(
    provider: string,
    params: { code: string; state?: string },
    expected: { state: string; codeVerifier: string; nonce?: string },
  ): Promise<PactLoginResult<M> & { profile: PactOAuthProfile }> {
    const { principal, profile } = await this.verifyOAuth(
      provider,
      params,
      expected,
    );
    if (principal === null) {
      this._emit('loginFailed', `${provider}:${profile.id}`, 'OAUTH_UNLINKED');
      throw new PactError('OAUTH_UNLINKED', { provider, subject: profile.id });
    }
    const session = await this.__mintSession(principal.id);
    this._emit('login', principal, provider);
    return { principal, session, profile };
  }

  /**
   * The identity half of {@link oauthLogin}: verify the callback (state,
   * PKCE, id_token per policy) and resolve the identity to a local user
   * WITHOUT minting a session. Resolution goes by the stored link
   * (`getUser({ by: 'OAUTH' })`); on a first login, a provider with
   * `linkVerifiedEmail` links a verified address to the account holding
   * it (`linkOAuth` hook), then one with `autoProvision` creates the user
   * (`createUser`). `principal` is `null` when none of that matched — the
   * application decides what an unlinked identity may do before
   * {@link createSession}.
   *
   * @throws {PactError} `UNKNOWN_PROVIDER` / `OAUTH_STATE_MISMATCH` /
   *   `OAUTH_EXCHANGE_FAILED` / `OAUTH_PROFILE_FAILED` /
   *   `OAUTH_IDTOKEN_INVALID` / `OAUTH_JWKS_UNAVAILABLE` /
   *   `OAUTH_DOMAIN_NOT_ALLOWED` from the flow;
   *   `NOT_ACTIVE` / `INVALID_GRANTS` as in {@link login};
   *   `MISSING_HOOK` without `getUser`, or without `linkOAuth` /
   *   `createUser` when linking / provisioning fires;
   *   `USER_EXISTS` when provisioning would reuse an identifier;
   *   `INVALID_OPTION` when `hooks.oauthIdentifier` returns an empty or
   *   non-string identifier.
   */
  public async verifyOAuth(
    provider: string,
    params: { code: string; state?: string },
    expected: { state: string; codeVerifier: string; nonce?: string },
  ): Promise<PactVerifiedOAuth<M, B>> {
    const getUser = this._hooks.getUser;
    if (getUser === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getUser' });
    }
    const client = this.__oauthClient(provider);
    const profile = await client.callback({
      code: params.code,
      state: params.state,
      expectedState: expected.state,
      verifier: expected.codeVerifier,
      expectedNonce: expected.nonce,
    });
    const epoch = this.__revocationEpoch;
    const user =
      await getUser({ by: 'OAUTH', provider, subject: profile.id }) ??
        await this.__firstOAuthLogin(client, profile);
    if (user === null) return { principal: null, profile, mfaRequired: false };
    if (!this.__activeStatusSet.has(user.status)) {
      this._emit('loginFailed', `${provider}:${profile.id}`, 'NOT_ACTIVE');
      throw new PactError('NOT_ACTIVE', {
        status: user.status,
        userId: user.id,
      });
    }
    const principal = await this.__resolveUserPrincipal(user, epoch);
    return {
      principal: this.__bind(principal, epoch),
      profile,
      mfaRequired: user.mfaSecret !== undefined,
    };
  }

  /**
   * An identity with no stored link: link it to the account holding its
   * verified address (`linkVerifiedEmail`), else provision it
   * (`autoProvision`), else null.
   */
  private async __firstOAuthLogin(
    client: OAuthClient,
    profile: PactOAuthProfile,
  ): Promise<PactStoredUser | null> {
    if (!client.linkVerifiedEmail && !client.autoProvision) return null;
    const getUser = this._hooks.getUser!;
    const provider = profile.provider;
    const verified = profile.email !== undefined &&
      profile.emailVerified === true;
    // The provider email becomes the identifier ONLY when the provider
    // vouches for it — an unverified address must not be able to claim
    // (and potentially hijack) an existing local identifier.
    const derived = verified ? profile.email! : `${provider}:${profile.id}`;
    const mapIdentifier = this._hooks.oauthIdentifier;
    const identifier = mapIdentifier === undefined
      ? derived
      : await mapIdentifier(derived, profile);
    if (typeof identifier !== 'string' || identifier.length === 0) {
      throw new PactError('INVALID_OPTION', {
        option: 'hooks.oauthIdentifier',
        reason: 'must return a non-empty string',
      });
    }
    const existing = await getUser({ by: 'IDENTIFIER', identifier });
    if (existing !== null && verified && client.linkVerifiedEmail) {
      if (!this.__activeStatusSet.has(existing.status)) return existing;
      const link = this._hooks.linkOAuth;
      if (link === undefined) {
        throw new PactError('MISSING_HOOK', { hook: 'linkOAuth' });
      }
      await link(existing.id, { provider, subject: profile.id, profile });
      return existing;
    }
    if (!client.autoProvision) return null;
    const createUser = this._hooks.createUser;
    if (createUser === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'createUser' });
    }
    // Provisioning never takes over an established account; linking one
    // is `linkVerifiedEmail`'s, or an explicit app flow.
    if (existing !== null) throw new PactError('USER_EXISTS', { identifier });
    return await createUser({
      identifier,
      status: this.activeStatuses[0]!,
      grants: serializeGrants({}),
      oauth: { provider, subject: profile.id, profile },
    });
  }

  /**
   * Names of every currently-registered OAuth provider instance —
   * whatever the constructor's `oauth` option declared, plus anything
   * added since via {@link updateOAuth}, minus anything removed via
   * {@link removeOAuth}. Read this to diff pact's own live state
   * against your own source of truth (a database table of per-tenant
   * identity providers, say) instead of keeping a second, separately
   * maintained list that can drift from it — see
   * docs/Pact-MultiTenantOAuth.md.
   */
  public get oauthProviders(): readonly string[] {
    return [...this.__oauth.keys()];
  }

  /**
   * Register or replace one OAuth provider instance after
   * construction — the same validation path the constructor's `oauth`
   * option runs, so a bad config still fails immediately rather than
   * at that provider's first login. Calling this again with an
   * existing `name` REPLACES it (a tenant editing their IdP settings,
   * say); `OAuthClient` instances are immutable, so a request already
   * mid-flow against the OLD client is unaffected — it completes
   * against the client it started with.
   *
   * Only mutates THIS instance. A horizontally-scaled deployment needs
   * its own way for every OTHER instance to learn of the change (a
   * periodic reconciliation loop reading the same source of truth is
   * the usual shape) — see docs/Pact-MultiTenantOAuth.md.
   *
   * @throws {PactError} `INVALID_OPTION` on an unknown `kind` or a
   *   missing/non-https `OIDC` issuer — same as the constructor.
   */
  public updateOAuth(name: string, config: PactOAuthProviderConfig): void {
    const client = new OAuthClient(name, config, (reason) => {
      this._emit('idTokenUnverified', name, reason);
    });
    this.__oauth.set(name, client);
  }

  /**
   * Remove one OAuth provider instance. A subsequent {@link
   * oauthRedirect} / {@link oauthLogin} against `name` fails
   * `UNKNOWN_PROVIDER`, the same as a name that was never configured.
   * Only mutates THIS instance — see {@link updateOAuth} for the
   * multi-process caveat.
   *
   * @returns Whether `name` was registered before this call.
   */
  public removeOAuth(name: string): boolean {
    return this.__oauth.delete(name);
  }

  /**
   * Validate one per-request credential and produce the authentication
   * envelope. The framework adapter EXTRACTS the credential from
   * transport — pact only validates. Authentication failures throw the
   * codes in `PACT_AUTH_FAILURE_CODES` (map those to 401, rethrow
   * everything else): `INVALID_CREDENTIALS` collapses unknown/wrong for
   * every scheme, `SESSION_EXPIRED` is the one distinct-UX failure, and
   * `NOT_ACTIVE` gates statuses post-verification. A bearer session
   * whose user vanished or went inactive collapses into
   * `INVALID_CREDENTIALS` — the re-login then reports the precise
   * reason. An access token (`OAUTH`) presented at an address it was not
   * issued for is `INVALID_CREDENTIALS` too.
   *
   * @throws {PactError} auth failures as above; `MISSING_HOOK` /
   *   `INVALID_GRANTS` for config/storage problems, and `INVALID_OPTION`
   *   when a `session.signing` key fails to load — those are NOT 401s.
   */
  public async authenticate(
    credential: PactCredential,
  ): Promise<PactAuthContext<M, B>> {
    try {
      // Runtime junk from untyped callers — a null credential, a junk
      // scheme, or non-string/empty FIELDS — must all fail closed as
      // 401s, never escape as raw TypeErrors (500s). This also rejects
      // empty secrets/payloads outright ('' === '' would otherwise
      // compare equal against a junk stored record).
      if (credential === null || typeof credential !== 'object') {
        throw new PactError('INVALID_CREDENTIALS');
      }
      switch (credential.scheme) {
        case 'BEARER':
          this.__requireCredentialStrings(credential.token);
          return await this.__authBearer(credential.token);
        case 'BASIC':
          this.__requireCredentialStrings(
            credential.identifier,
            credential.password,
          );
          return await this.__authBasic(
            credential.identifier,
            credential.password,
          );
        case 'APIKEY':
          this.__requireCredentialStrings(credential.keyId, credential.secret);
          return await this.__authApiKey(credential.keyId, credential.secret);
        case 'HMAC':
          this.__requireCredentialStrings(
            credential.keyId,
            credential.signature,
            credential.payload,
          );
          return await this.__authHmac(credential);
        case 'SIGNATURE':
          this.__requireCredentialStrings(
            credential.keyId,
            credential.signature,
            credential.payload,
          );
          return await this.__authSignature(credential);
        case 'OAUTH':
          this.__requireCredentialStrings(
            credential.token,
            credential.resource,
          );
          return await this.__authAccessToken(credential);
        default:
          throw new PactError('INVALID_CREDENTIALS');
      }
    } catch (error) {
      if (
        error instanceof PactError && PACT_AUTH_FAILURE_CODES.has(error.code)
      ) {
        this._emit(
          'authenticateFailed',
          typeof credential?.scheme === 'string'
            ? credential.scheme
            : 'UNKNOWN',
          error.code,
        );
      }
      throw error;
    }
  }

  /**
   * End one session: delete it from the app store (when the hook
   * exists) and evict it from the session cache. Idempotent — an
   * unknown or already-ended token is a no-op.
   *
   * @throws {PactError} `INVALID_OPTION` when a `session.signing` key
   *   fails to load.
   */
  public async logout(token: string): Promise<void> {
    let id: string;
    if (this._getOption('session')?.strategy === 'JWT') {
      try {
        // Signature-verified so a forged token cannot end someone
        // else's family — but expiry is IGNORED: logging out with an
        // expired access token must still kill the refresh family, or
        // "logout" silently leaves the account refreshable for days.
        id = (await this.__verifyJwt(token, 'ACCESS', {
          ignoreExpiration: true,
        })).sid;
      } catch (error) {
        // A key that fails to load is misconfiguration, not a bad token.
        if (error instanceof PactError && error.code === 'INVALID_OPTION') {
          throw error;
        }
        return; // idempotent: a forged/malformed token ends nothing
      }
    } else {
      id = await sha256(token);
    }
    await this._hooks.deleteSession?.(id);
    this.__sessionEpoch++;
    await this._cacheInvalidate('session', id);
    this._emit('logout', id);
  }

  /**
   * Rotate a refresh token (JWT strategy only): a current-generation
   * token advances the family and returns a fresh access + refresh
   * pair; the immediately-previous generation within the grace window
   * is re-issued without advancing (absorbing concurrent refreshes);
   * anything older is REUSE — the whole family is revoked, the
   * `refreshReused` event fires, and `REFRESH_REUSED` is thrown.
   *
   * @throws {PactError} `INVALID_OPTION` outside the JWT strategy or
   *   when a `session.signing` key fails to load;
   *   `INVALID_CREDENTIALS` / `SESSION_EXPIRED` / `REFRESH_REUSED` as
   *   auth failures; `MISSING_HOOK` for config problems.
   */
  public async refresh(refreshToken: string): Promise<PactLoginResult<M>> {
    const cfg = this._getOption('session');
    if (cfg?.strategy !== 'JWT') {
      throw new PactError('INVALID_OPTION', {
        option: 'session.strategy',
        reason: 'refresh requires the JWT session strategy',
      });
    }
    const payload = await this.__verifyJwt(refreshToken, 'REFRESH');
    // AUTHORITATIVE read: a reuse verdict revokes the whole family, so
    // it must never rest on a possibly-stale cached generation (a
    // read-through race or a swallowed cache write would make an honest
    // current-generation token look like theft).
    const session = await this.__getSessionAuthoritative(payload.sid);
    if (session === null) throw new PactError('INVALID_CREDENTIALS');
    const expiresAt = this.__parseDate(session.expiresAt);
    if (expiresAt === null || expiresAt.getTime() <= Date.now()) {
      await this.__dropSession(payload.sid);
      throw new PactError('SESSION_EXPIRED');
    }
    const rotatedAt = session.rotatedAt === undefined
      ? null
      : this.__parseDate(session.rotatedAt);
    const presented = payload.gen ?? -1;
    const current = session.generation ?? 0;
    const graceMs = (cfg.refresh?.grace ?? 30) * 1000;
    let issueAt: number;
    if (presented === current) {
      issueAt = current + 1;
      await this.__storeSession({
        ...session,
        expiresAt,
        generation: issueAt,
        rotatedAt: new Date(),
      });
    } else if (
      presented === current - 1 && graceMs > 0 &&
      rotatedAt !== null &&
      Date.now() - rotatedAt.getTime() <= graceMs
    ) {
      // Concurrent-refresh race: both callers end up on the CURRENT
      // generation; no rotation, no reuse verdict.
      issueAt = current;
    } else {
      await this.__dropSession(payload.sid);
      this._emit('refreshReused', payload.sid, session.userId);
      throw new PactError('REFRESH_REUSED', {
        sessionId: payload.sid,
        userId: session.userId,
      });
    }
    const principal = await this._resolvePrincipal(session.userId);
    if (principal === null) throw new PactError('INVALID_CREDENTIALS');
    return {
      principal,
      session: await this.__issueJwtPair(
        session.userId,
        payload.sid,
        issueAt,
        expiresAt,
      ),
    };
  }

  /**
   * The `session.signing` public keys as a JWKS document, current key
   * first, then `previous` — serve it so other services can verify access
   * tokens without the store. Each key carries `kid`, `alg` and
   * `use: 'sig'`, and never private material. A JWKS-only validator checks
   * signature and `exp`; it cannot see logout or family revocation, and
   * must require `use: 'ACCESS'` since refresh tokens share the key.
   *
   * @throws {PactError} `INVALID_OPTION` when `session.signing` is not
   *   configured, or when one of its keys fails to load.
   */
  public async jwks(): Promise<{
    keys: (JsonWebKey & {
      kid: string;
      alg: PactSessionSigningAlgorithm;
      use: 'sig';
    })[];
  }> {
    const signing = this._getOption('session')?.signing;
    if (signing === undefined) {
      throw new PactError('INVALID_OPTION', {
        option: 'session.signing',
        reason: 'jwks() publishes its keys, and none are configured',
      });
    }
    const ring = await this.__sessionKeys(signing);
    return { keys: ring.map((entry) => ({ ...entry.jwk })) };
  }

  /**
   * End every session of a user. Requires the `deleteSessions` hook —
   * the cache alone cannot enumerate per-user — and clears the whole
   * session cache afterwards so no evicted session survives as a
   * cached copy.
   *
   * @throws {PactError} `MISSING_HOOK` without `deleteSessions`.
   */
  public async logoutAll(userId: string): Promise<void> {
    const deleteSessions = this._hooks.deleteSessions;
    if (deleteSessions === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'deleteSessions' });
    }
    await deleteSessions(userId);
    this.__sessionEpoch++;
    await this._cacheClear('session');
  }

  /**
   * Set a user's password (hashing included), evict their cached
   * principal, and — when `deleteSessions` is configured — end their
   * sessions so the old credential stops working everywhere.
   *
   * @throws {PactError} `MISSING_HOOK` without `setPassword`.
   */
  public async setPassword(
    userId: string,
    newPassword: string,
  ): Promise<void> {
    const hook = this._hooks.setPassword;
    if (hook === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'setPassword' });
    }
    await hook(userId, await this.__hashPassword(newPassword));
    await this.invalidatePrincipal(userId);
    const deleteSessions = this._hooks.deleteSessions;
    if (deleteSessions !== undefined) {
      await deleteSessions(userId);
      this.__sessionEpoch++;
      await this._cacheClear('session');
    }
  }

  /**
   * Begin a password reset: mint a single-use token (stored by sha-256,
   * shown once) for the application to deliver out-of-band. Returns
   * `null` for an unknown identifier — what to reveal to the END user
   * is the application's call.
   *
   * @throws {PactError} `MISSING_HOOK` without `getUser` +
   *   `saveResetToken`.
   */
  public async requestPasswordReset(
    identifier: string,
  ): Promise<{ token: string; expiresAt: Date } | null> {
    const { getUser, saveResetToken } = this._hooks;
    if (getUser === undefined || saveResetToken === undefined) {
      throw new PactError('MISSING_HOOK', {
        hook: 'getUser and saveResetToken',
      });
    }
    const user = await getUser({ by: 'IDENTIFIER', identifier });
    if (user === null) return null;
    const ttl = this._getOption('reset')?.ttl ?? 15;
    const expiresAt = new Date(Date.now() + ttl * 60_000);
    const token = this.generatePasswordResetToken();
    await saveResetToken({
      id: await sha256(token),
      userId: user.id,
      purpose: 'PASSWORD_RESET',
      expiresAt,
    });
    return { token, expiresAt };
  }

  /**
   * Begin an email verification: mint a single-use token for the
   * application to deliver — the same primitive as the password reset,
   * tagged `EMAIL_VERIFICATION`. Register the user with a pending status
   * (see {@link register}) and flip it to an active one when
   * {@link verifyEmail} returns the id. Returns `null` for an unknown
   * identifier, so a "resend" endpoint can answer uniformly.
   *
   * `kind: 'CODE'` mints a six-digit code to type instead of a link
   * token, checked by {@link verifyEmailCode}. A user holds one code at a
   * time — a new one replaces the last — and each code allows five
   * guesses: the fifth wrong one burns it. Every new code restores that
   * budget, so bound how
   * often your resend endpoint mints one. `ttl` (minutes) overrides
   * `verification.ttl` for this token.
   *
   * @throws {PactError} `MISSING_HOOK` without `getUser` +
   *   `saveResetToken` (+ `consumeResetToken` for a code);
   *   `INVALID_OPTION` for options that are not an object, a `kind`
   *   other than `'LINK'` or `'CODE'`, or a `ttl` that is not a whole
   *   number of minutes up to 30 days.
   */
  public async requestEmailVerification(
    identifier: string,
    options: { kind?: 'LINK' | 'CODE'; ttl?: number } = {},
  ): Promise<{ token: string; expiresAt: Date } | null> {
    const { getUser, saveResetToken, consumeResetToken } = this._hooks;
    if (getUser === undefined || saveResetToken === undefined) {
      throw new PactError('MISSING_HOOK', {
        hook: 'getUser and saveResetToken',
      });
    }
    if (
      options === null || typeof options !== 'object' || Array.isArray(options)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'requestEmailVerification',
        reason: 'options must be an object',
      });
    }
    if (
      options.kind !== undefined && options.kind !== 'LINK' &&
      options.kind !== 'CODE'
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'requestEmailVerification.kind',
        reason: "must be 'LINK' or 'CODE'",
      });
    }
    const code = options.kind === 'CODE';
    if (code && consumeResetToken === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'consumeResetToken' });
    }
    if (options.ttl !== undefined) {
      this.__validateTtlGroup('requestEmailVerification', options);
    }
    const user = await getUser({ by: 'IDENTIFIER', identifier });
    if (user === null) return null;
    const ttl = options.ttl ?? this._getOption('verification')?.ttl ?? 1440;
    const expiresAt = new Date(Date.now() + ttl * 60_000);
    if (!code) {
      const token = this.generateEmailVerificationToken();
      await saveResetToken({
        id: await sha256(token),
        userId: user.id,
        purpose: 'EMAIL_VERIFICATION',
        expiresAt,
      });
      return { token, expiresAt };
    }
    const token = await this.__newCode();
    const id = await this.__codeRecordId(user.id);
    // Through the single-use contract, not an upsert: the old code is
    // consumed, then the new one stored.
    await consumeResetToken!(id);
    await saveResetToken({
      id,
      userId: user.id,
      purpose: 'EMAIL_VERIFICATION',
      expiresAt,
      code: await sha256(`${user.id}:${token}`),
      attempts: 0,
    });
    return { token, expiresAt };
  }

  /**
   * Complete a code-kind email verification (see
   * {@link requestEmailVerification}): the verified user's id when
   * `code` is the live one for `identifier`, else `null` — an unknown
   * identifier, no code, an expired code, or a wrong guess. A right code
   * is spent; a wrong guess spends one of the code's five attempts, and
   * the fifth burns it. `code` must be a string — any other type returns
   * `null`. As with {@link verifyEmail}, the status change is the
   * application's write.
   *
   * @throws {PactError} `MISSING_HOOK` without `getUser` +
   *   `saveResetToken` + `consumeResetToken`.
   */
  public async verifyEmailCode(
    identifier: string,
    code: string,
  ): Promise<string | null> {
    const { getUser, saveResetToken, consumeResetToken } = this._hooks;
    if (
      getUser === undefined || saveResetToken === undefined ||
      consumeResetToken === undefined
    ) {
      throw new PactError('MISSING_HOOK', {
        hook: 'getUser, saveResetToken and consumeResetToken',
      });
    }
    if (
      typeof identifier !== 'string' || identifier.length === 0 ||
      typeof code !== 'string'
    ) {
      return null;
    }
    const user = await getUser({ by: 'IDENTIFIER', identifier });
    if (user === null) return null;
    const record = await consumeResetToken(await this.__codeRecordId(user.id));
    if (
      record === null || record.purpose !== 'EMAIL_VERIFICATION' ||
      record.code === undefined || this.__sessionExpired(record)
    ) {
      return null;
    }
    const presented = await sha256(`${user.id}:${code.trim()}`);
    if (constantTimeEqual(presented, record.code)) return user.id;
    const attempts = (record.attempts ?? 0) + 1;
    if (attempts < CODE_ATTEMPTS) {
      const expiresAt = record.expiresAt instanceof Date
        ? record.expiresAt
        : new Date(record.expiresAt);
      await saveResetToken(
        { ...record, expiresAt, attempts },
        { ifAbsent: true },
      );
    }
    return null;
  }

  /**
   * Complete an email verification: consume the token (single-use) and
   * return the verified user's id — the application writes the status
   * change (pact has no status hook) and then invalidates the principal.
   * `null` on an invalid, expired, already-used, or wrong-purpose token;
   * a wrong-purpose token is burned all the same.
   *
   * @throws {PactError} `MISSING_HOOK` without `consumeResetToken`.
   */
  public async verifyEmail(token: string): Promise<string | null> {
    const { consumeResetToken } = this._hooks;
    if (consumeResetToken === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'consumeResetToken' });
    }
    if (!this.__isActionToken(token)) return null;
    const record = await consumeResetToken(await sha256(token));
    if (
      record === null || record.purpose !== 'EMAIL_VERIFICATION' ||
      record.code !== undefined || this.__sessionExpired(record)
    ) {
      return null;
    }
    return record.userId;
  }

  /**
   * Complete a password reset: consume the token (single-use — the hook
   * returns AND deletes), check its window, then delegate to
   * {@link setPassword} (which also evicts the principal and ends
   * sessions when possible). `false` on an invalid, expired,
   * already-used, or wrong-purpose token (an email-verification token
   * cannot reset a password — and is burned by the attempt).
   *
   * @throws {PactError} `MISSING_HOOK` without `consumeResetToken` +
   *   `setPassword`.
   */
  public async resetPassword(
    token: string,
    newPassword: string,
  ): Promise<boolean> {
    const { consumeResetToken, setPassword } = this._hooks;
    if (consumeResetToken === undefined || setPassword === undefined) {
      throw new PactError('MISSING_HOOK', {
        hook: 'consumeResetToken and setPassword',
      });
    }
    if (!this.__isActionToken(token)) return false;
    const record = await consumeResetToken(await sha256(token));
    if (
      record === null || record.purpose !== 'PASSWORD_RESET' ||
      this.__sessionExpired(record)
    ) {
      return false;
    }
    await this.setPassword(record.userId, newPassword);
    return true;
  }

  /**
   * Begin a magic-link (or 6-digit email-OTP) authentication: mint a
   * single-use token (stored by sha-256, shown once) for the application
   * to deliver out-of-band. Pact never queries `users` or mints a session
   * here — {@link verifyMagicLink} / {@link verifyMagicLinkCode} simply
   * confirm the identifier (and any `metadata`), leaving login, signup,
   * invite handling, MFA, and {@link createSession} to the application.
   *
   * `kind: 'CODE'` mints a six-digit code to type instead of a link
   * token, checked by {@link verifyMagicLinkCode}. An identifier holds
   * one code at a time — a new one replaces the last — and each code
   * allows five guesses: the fifth wrong one burns it. Every new code
   * restores that budget and
   * authenticates the identifier, so rate-limit how often your resend
   * endpoint mints one (per identifier and per IP). `ttl` (minutes)
   * overrides `magicLink.ttl` for this token. `identifier` is stored as
   * passed and matched exactly: normalise it (trim, lowercase an email)
   * before this call and {@link verifyMagicLinkCode}.
   *
   * @throws {PactError} `MISSING_HOOK` without `saveMagicLink` (+
   *   `consumeMagicLink` for a code); `INVALID_OPTION` for an empty
   *   identifier, bad `kind`, bad `metadata`, or out-of-range `ttl`.
   */
  public async requestMagicLink(
    identifier: string,
    options: {
      kind?: 'LINK' | 'CODE';
      ttl?: number;
      metadata?: Readonly<Record<string, unknown>>;
    } = {},
  ): Promise<{ token: string; expiresAt: Date }> {
    const { saveMagicLink, consumeMagicLink } = this._hooks;
    if (saveMagicLink === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'saveMagicLink' });
    }
    if (
      options === null || typeof options !== 'object' || Array.isArray(options)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'requestMagicLink',
        reason: 'options must be an object',
      });
    }
    if (
      options.kind !== undefined && options.kind !== 'LINK' &&
      options.kind !== 'CODE'
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'requestMagicLink.kind',
        reason: "must be 'LINK' or 'CODE'",
      });
    }
    const code = options.kind === 'CODE';
    if (code && consumeMagicLink === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'consumeMagicLink' });
    }
    if (typeof identifier !== 'string' || identifier.trim().length === 0) {
      throw new PactError('INVALID_OPTION', {
        option: 'identifier',
        reason: 'must be a non-empty string',
      });
    }
    if (options.ttl !== undefined) {
      this.__validateTtlGroup('requestMagicLink', options);
    }
    if (
      options.metadata !== undefined &&
      (options.metadata === null || typeof options.metadata !== 'object' ||
        Array.isArray(options.metadata))
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'requestMagicLink.metadata',
        reason: 'must be an object',
      });
    }
    const ttl = options.ttl ?? this._getOption('magicLink')?.ttl ?? 15;
    const expiresAt = new Date(Date.now() + ttl * 60_000);
    const metadata = options.metadata !== undefined
      ? { ...options.metadata }
      : undefined;
    if (!code) {
      const token = this.generateMagicLinkToken();
      await saveMagicLink({
        id: await sha256(token),
        identifier,
        expiresAt,
        ...(metadata !== undefined ? { metadata } : {}),
      });
      return { token, expiresAt };
    }
    const token = await this.__newCode();
    const id = await this.__magicLinkCodeRecordId(identifier);
    // Through the single-use contract, not an upsert: the old code is
    // consumed, then the new one stored.
    await consumeMagicLink!(id);
    await saveMagicLink({
      id,
      identifier,
      expiresAt,
      code: await sha256(`${identifier}:${token}`),
      attempts: 0,
      ...(metadata !== undefined ? { metadata } : {}),
    });
    return { token, expiresAt };
  }

  /**
   * Complete a link-kind magic-link verification: consume the token
   * (single-use) and return the authenticated `{ identifier, metadata? }`,
   * or `null` on an invalid, malformed, expired, or already-used token.
   * Non-link inputs (including code-record preimages) are rejected before
   * touching storage.
   *
   * @throws {PactError} `MISSING_HOOK` without `consumeMagicLink`.
   */
  public async verifyMagicLink(
    token: string,
  ): Promise<PactVerifiedMagicLink | null> {
    const { consumeMagicLink } = this._hooks;
    if (consumeMagicLink === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'consumeMagicLink' });
    }
    if (!this.__isMagicLinkToken(token)) return null;
    const record = await consumeMagicLink(await sha256(token));
    if (
      record === null || record.code !== undefined ||
      this.__sessionExpired(record)
    ) {
      return null;
    }
    return {
      identifier: record.identifier,
      ...(record.metadata !== undefined ? { metadata: record.metadata } : {}),
    };
  }

  /**
   * Complete a code-kind magic-link verification (see
   * {@link requestMagicLink}): returns `{ identifier, metadata? }` when
   * `code` matches the live code for `identifier`, else `null`. A right
   * code is spent; a wrong guess spends one of the code's five attempts,
   * and the fifth burns it. `code` must be a string — any other type
   * returns `null`.
   *
   * @throws {PactError} `MISSING_HOOK` without `saveMagicLink` +
   *   `consumeMagicLink`.
   */
  public async verifyMagicLinkCode(
    identifier: string,
    code: string,
  ): Promise<PactVerifiedMagicLink | null> {
    const { saveMagicLink, consumeMagicLink } = this._hooks;
    if (saveMagicLink === undefined || consumeMagicLink === undefined) {
      throw new PactError('MISSING_HOOK', {
        hook: 'saveMagicLink and consumeMagicLink',
      });
    }
    if (
      typeof identifier !== 'string' || identifier.length === 0 ||
      typeof code !== 'string'
    ) {
      return null;
    }
    const record = await consumeMagicLink(
      await this.__magicLinkCodeRecordId(identifier),
    );
    if (
      record === null || record.code === undefined ||
      record.identifier !== identifier || this.__sessionExpired(record)
    ) {
      return null;
    }
    const presented = await sha256(`${identifier}:${code.trim()}`);
    if (constantTimeEqual(presented, record.code)) {
      return {
        identifier: record.identifier,
        ...(record.metadata !== undefined ? { metadata: record.metadata } : {}),
      };
    }
    const attempts = (record.attempts ?? 0) + 1;
    if (attempts < CODE_ATTEMPTS) {
      const expiresAt = record.expiresAt instanceof Date
        ? record.expiresAt
        : new Date(record.expiresAt);
      await saveMagicLink(
        { ...record, expiresAt, attempts },
        { ifAbsent: true },
      );
    }
    return null;
  }

  /** Generate one API key pair: `<prefix>_ak_` id + `<prefix>_as_`
   * secret. {@link issueApiKey} calls this; use it directly when the app
   * owns persistence. */
  public generateAPIKeyPair(): { key: string; secret: string } {
    return {
      key: this._generateSecret('ak', 16),
      secret: this._generateSecret('as', 32),
    };
  }

  /** Generate one `<prefix>_pr_` password-reset token (store only its
   * sha-256 — see {@link requestPasswordReset}). */
  public generatePasswordResetToken(): string {
    return this._generateSecret('pr', 32);
  }

  /** Generate one `<prefix>_ev_` email-verification token (store only
   * its sha-256 — see {@link requestEmailVerification}). */
  public generateEmailVerificationToken(): string {
    return this._generateSecret('ev', 32);
  }

  /** Generate one `<prefix>_ml_` magic-link token (store only its
   * sha-256 — see {@link requestMagicLink}). */
  public generateMagicLinkToken(): string {
    return this._generateSecret('ml', 32);
  }

  /** The one code record a user holds: keyed by the user, not the code. */
  private async __codeRecordId(userId: string): Promise<string> {
    return await sha256(`email-verification-code:${userId}`);
  }

  /** The one magic-link code record an identifier holds. */
  private async __magicLinkCodeRecordId(identifier: string): Promise<string> {
    return await sha256(`magic-link-code:${identifier}`);
  }

  /**
   * Magic-link token shape guard (`<prefix>_ml_...`): checked before
   * `consumeMagicLink` so non-link inputs (notably the deterministic
   * preimage `magic-link-code:<identifier>` or reset/verification tokens)
   * can never consume or burn a live code.
   */
  private __isMagicLinkToken(token: string): boolean {
    if (typeof token !== 'string') return false;
    const prefix = this._getOption('secretPrefix') ?? 'pact';
    const minLength = prefix.length + 5;
    return token.length >= minLength && token.startsWith(`${prefix}_ml_`);
  }

  /**
   * Link-token shape guard (`<prefix>_ev_...` or `<prefix>_pr_...`):
   * checked before `consumeResetToken` so non-link inputs (notably the
   * deterministic preimage `email-verification-code:<userId>`) can
   * neither verify an email nor burn a live code, while keeping
   * cross-purpose burn between real link tokens intact.
   */
  private __isActionToken(token: string): boolean {
    if (typeof token !== 'string') return false;
    const prefix = this._getOption('secretPrefix') ?? 'pact';
    const minLength = prefix.length + 5;
    return token.length >= minLength && (
      token.startsWith(`${prefix}_ev_`) || token.startsWith(`${prefix}_pr_`)
    );
  }

  /** Generate one `<prefix>_st_` opaque session token (stored by
   * sha-256). */
  public generateSessionToken(): string {
    return this._generateSecret('st', 32);
  }

  /** Generate one `<prefix>_rt_` opaque refresh token. */
  public generateRefreshToken(): string {
    return this._generateSecret('rt', 32);
  }

  /**
   * TOTP seeds are unprefixed canonical base32 (20 bytes = 160 bits, the
   * RFC 4226 recommendation): authenticator apps and otpauth:// URLs expect
   * base32, and a prefix would corrupt the seed. 20 bytes = 32 base32 chars
   * (whole 40-bit groups), so the URL secret round-trips byte-identical.
   */
  public generateMFASecret(): string {
    return generateBase32Secret(20);
  }

  /** Build the `otpauth://totp/...` enrollment URL an authenticator app
   * scans (via QR) for `secret` — pair with {@link generateMFASecret}. */
  public generateMFAAuthURL(
    secret: string,
    accountName: string,
    issuer: string,
  ): string {
    return generateOTPAuthURL({ type: 'totp', secret, accountName, issuer });
  }

  /**
   * Start a passkey registration ceremony for an existing active user —
   * an authenticated flow (adding a passkey to an account, or right
   * after signup); the caller vouches for `userId`. Returns the
   * creation options for `navigator.credentials.create` plus the
   * challenge the app must stash and hand back to
   * {@link finishPasskeyRegistration} — pact holds no state between the
   * two calls.
   *
   * @param options - `site` names the relying party when
   *   `options.passkeys` is a map. It is the app serving the request;
   *   never read it from the request.
   * @throws {PactError} `INVALID_OPTION` when passkeys are not
   *   configured, or when `site` is missing or unknown under a map, or
   *   given under one config; `PASSKEY_REGISTRATION_FAILED` for an
   *   unknown or inactive user.
   */
  public async beginPasskeyRegistration(
    userId: string,
    displayName?: string,
    options?: { site?: string },
  ): Promise<{ options: PactPasskeyCreationOptions; challenge: string }> {
    const cfg = this.__requirePasskeys(options?.site);
    await this.__requireActivePasskeyUser(userId);
    const handle = new TextEncoder().encode(userId);
    // WebAuthn caps user handles at 64 bytes; over it the browser fails
    // credentials.create with an undiagnosable TypeError — reject here.
    if (handle.length > 64) {
      throw new PactError('PASSKEY_REGISTRATION_FAILED', {
        reason: 'userId exceeds the 64-byte WebAuthn user-handle limit',
      });
    }
    const existing = (await this._hooks.getPasskeys!(userId))
      .filter((passkey) => this.__rpIdMatches(passkey, cfg));
    const challenge = this.__passkeyChallenge();
    const name = displayName ?? userId;
    return {
      options: {
        rp: { id: cfg.rpId, name: cfg.rpName },
        user: {
          id: encodeBase64Url(handle),
          name,
          displayName: name,
        },
        challenge,
        pubKeyCredParams: [...cfg.algorithms].map((algorithm) => ({
          type: 'public-key',
          alg: COSE_BY_ALGORITHM[algorithm],
        })),
        timeout: cfg.timeout,
        excludeCredentials: existing.map((passkey) => ({
          type: 'public-key',
          id: passkey.id,
          ...(passkey.transports === undefined
            ? {}
            : { transports: passkey.transports }),
        })),
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: cfg.userVerification.toLowerCase() as
            | 'required'
            | 'preferred'
            | 'discouraged',
        },
        attestation: 'none',
      },
      challenge,
    };
  }

  /**
   * Verify the browser's registration result and persist the passkey
   * via `savePasskey`. Returns the stored record (nothing in it is
   * secret).
   *
   * The challenge is the ONLY link between begin and finish, and pact
   * does not bind it to a user — the app must: either authenticate this
   * call as the same `userId` the ceremony was begun for, or key its
   * challenge stash by user and ceremony kind. Under attestation policy
   * 'none' a registration response is constructible without an
   * authenticator, so an unbound finish endpoint would let anyone
   * attach their passkey to any account.
   *
   * @param expected - `challenge` from the begin call, and the same `site`
   *   as there when `options.passkeys` is a map. The record then carries
   *   that site's `rpId`, which `savePasskey` must store.
   * @throws {PactError} `PASSKEY_REGISTRATION_FAILED` with a diagnostic
   *   reason on any ceremony failure (challenge/origin/rpId mismatch,
   *   malformed attestation, disabled algorithm, duplicate credential,
   *   unknown or inactive user); `INVALID_OPTION` when passkeys are not
   *   configured, or for a wrong `site` as in
   *   {@link beginPasskeyRegistration}.
   */
  public async finishPasskeyRegistration(
    userId: string,
    response: PactPasskeyRegistrationResponse,
    expected: { challenge: string; site?: string },
  ): Promise<PactStoredPasskey> {
    const site = expected?.site;
    const cfg = this.__requirePasskeys(site);
    // Re-checked here, not only at begin: the user may have been
    // deactivated between the two calls, and a finish for a nonexistent
    // id must not persist a credential.
    await this.__requireActivePasskeyUser(userId);
    const verified = await verifyRegistrationCeremony(
      response,
      expected?.challenge ?? '',
      cfg,
    );
    if (await this._hooks.getPasskey!(verified.id) !== null) {
      throw new PactError('PASSKEY_REGISTRATION_FAILED', {
        reason: 'credential is already registered',
      });
    }
    const record: PactStoredPasskey = {
      ...verified,
      userId,
      ...(site === undefined ? {} : { rpId: cfg.rpId }),
    };
    await this._hooks.savePasskey!(record);
    return record;
  }

  /**
   * Start a passkey login ceremony. With an `identifier`, the returned
   * options carry the user's registered credentials in
   * `allowCredentials`; without one, the list is empty and the browser
   * offers its discoverable credentials (usernameless sign-in). An
   * unknown identifier is indistinguishable from a user with no
   * passkeys; a user WITH passkeys necessarily reveals their credential
   * ids — the inherent identifier-first tradeoff. Offer the
   * usernameless form to avoid it. Stash the challenge and hand it to
   * {@link finishPasskeyLogin}.
   *
   * @param options - `site`, as in {@link beginPasskeyRegistration}.
   * @throws {PactError} `INVALID_OPTION` when passkeys are not
   *   configured, or for a wrong `site` as in
   *   {@link beginPasskeyRegistration}.
   */
  public async beginPasskeyLogin(
    identifier?: string,
    options?: { site?: string },
  ): Promise<{ options: PactPasskeyRequestOptions; challenge: string }> {
    const cfg = this.__requirePasskeys(options?.site);
    let allowCredentials: PactPasskeyRequestOptions['allowCredentials'] = [];
    if (identifier !== undefined) {
      const user = await this._hooks.getUser!({ by: 'IDENTIFIER', identifier });
      if (user !== null && this.__activeStatusSet.has(user.status)) {
        allowCredentials = (await this._hooks.getPasskeys!(user.id))
          .filter((passkey) => this.__rpIdMatches(passkey, cfg))
          .map((passkey) => ({
            type: 'public-key',
            id: passkey.id,
            ...(passkey.transports === undefined
              ? {}
              : { transports: passkey.transports }),
          }));
      }
    }
    const challenge = this.__passkeyChallenge();
    return {
      options: {
        challenge,
        rpId: cfg.rpId,
        timeout: cfg.timeout,
        userVerification: cfg.userVerification.toLowerCase() as
          | 'required'
          | 'preferred'
          | 'discouraged',
        allowCredentials,
      },
      challenge,
    };
  }

  /**
   * Verify a passkey assertion and mint a session for the credential's
   * owner (through {@link createSession}; the `login` event fires with
   * method `'PASSKEY'`). Failures are {@link verifyPasskeyLogin}'s.
   * The session is not tied to the `site` it was minted for.
   *
   * @param expected - As in {@link verifyPasskeyLogin}.
   * @throws {PactError} `INVALID_CREDENTIALS` as in
   *   {@link verifyPasskeyLogin} (a 401); `INVALID_OPTION` as there, or
   *   when a `session.signing` key fails to load; `MISSING_HOOK` when no
   *   session store exists.
   */
  public async finishPasskeyLogin(
    response: PactPasskeyAssertionResponse,
    expected: { challenge: string; site?: string },
  ): Promise<PactLoginResult<M>> {
    const principal = await this.verifyPasskeyLogin(response, expected);
    return await this.createSession(principal.id, { method: 'PASSKEY' });
  }

  /**
   * The identity half of {@link finishPasskeyLogin}: verify the
   * assertion and return the credential owner's bound principal WITHOUT
   * minting a session — for a flow that mints its own
   * ({@link createSession} with metadata or a `ttl`) or uses the
   * passkey as a step-up. Every verification failure — unknown
   * credential, one registered under another `rpId`, challenge/origin
   * mismatch, bad signature, suspected clone, an owner who can no longer
   * sign in — collapses into the same `INVALID_CREDENTIALS` and emits
   * `loginFailed`; a counter regression additionally emits
   * `passkeyCloneSuspected` server-side.
   *
   * @param expected - `challenge` from {@link beginPasskeyLogin}, and the
   *   same `site` as there when `options.passkeys` is a map.
   * @throws {PactError} `INVALID_CREDENTIALS` as above (a 401);
   *   `INVALID_OPTION` when passkeys are not configured, for a wrong
   *   `site` as in {@link beginPasskeyRegistration}, or when a valid
   *   assertion uses a passkey stored without the `rpId` a map needs.
   */
  public async verifyPasskeyLogin(
    response: PactPasskeyAssertionResponse,
    expected: { challenge: string; site?: string },
  ): Promise<PactBoundPrincipal<M, B>> {
    const site = expected?.site;
    const cfg = this.__requirePasskeys(site);
    // Credential ids are at most 1023 bytes (1364 base64url chars) —
    // anything longer is junk and must not reach store hooks or event
    // listeners as an unbounded attacker-controlled string.
    const credentialId =
      typeof response?.id === 'string' && response.id.length <= 1364
        ? response.id
        : '';
    try {
      const passkey = credentialId === ''
        ? null
        : await this._hooks.getPasskey!(credentialId);
      if (passkey === null) throw new PactError('INVALID_CREDENTIALS');
      if (
        !this.__rpIdMatches(passkey, cfg) ||
        !this.__userHandleMatches(response, passkey.userId)
      ) {
        throw new PactError('INVALID_CREDENTIALS');
      }
      const verdict = await verifyAssertionCeremony(
        response,
        expected?.challenge ?? '',
        cfg,
        passkey,
      );
      if (!verdict.valid) {
        if (verdict.cloneSuspected) {
          this._emit('passkeyCloneSuspected', passkey.id, passkey.userId);
        }
        throw new PactError('INVALID_CREDENTIALS');
      }
      // Reported only past a valid signature: a missing backfill must be
      // loud, but an outsider must not learn which credentials exist.
      if (site !== undefined && passkey.rpId !== cfg.rpId) {
        throw new PactError('INVALID_OPTION', {
          option: 'passkeys',
          reason: `the stored passkey '${passkey.id}' has no rpId: ` +
            'backfill the one it was registered under',
        });
      }
      if (verdict.signCount > passkey.signCount) {
        await this._hooks.updatePasskeyCounter!(passkey.id, verdict.signCount);
      }
      const epoch = this.__revocationEpoch;
      const principal = await this._resolvePrincipal(passkey.userId);
      if (principal === null || principal.kind !== 'USER') {
        throw new PactError('INVALID_CREDENTIALS');
      }
      return this.__bind(principal, epoch);
    } catch (error) {
      if (
        error instanceof PactError && PACT_AUTH_FAILURE_CODES.has(error.code)
      ) {
        this._emit('loginFailed', `passkey:${credentialId}`, error.code);
      }
      throw error;
    }
  }

  /** Both registration ceremonies require an existing, active user. */
  private async __requireActivePasskeyUser(userId: string): Promise<void> {
    const user = await this._hooks.getUser!({ by: 'ID', id: userId });
    if (user === null || !this.__activeStatusSet.has(user.status)) {
      throw new PactError('PASSKEY_REGISTRATION_FAILED', {
        reason: 'unknown or inactive user',
      });
    }
  }

  /** The passkey feature gate: the settings of the named site (or of the
   * one config, which takes no name) or a loud refusal. */
  private __requirePasskeys(site: string | undefined): NormalizedPasskeyConfig {
    if (this.__passkeys === undefined) {
      throw new PactError('INVALID_OPTION', {
        option: 'passkeys',
        reason: 'passkey ceremonies require the passkeys option block',
      });
    }
    const cfg = this.__passkeys.get(site);
    if (cfg !== undefined) return cfg;
    let reason =
      'options.passkeys is a map of sites, so the ceremony must name one';
    if (this.__passkeys.has(undefined)) {
      reason = 'options.passkeys is one config, so a ceremony takes no site';
    } else if (typeof site === 'string') {
      reason = `options.passkeys has no site named '${site}'`;
    }
    throw new PactError('INVALID_OPTION', { option: 'site', reason });
  }

  /** Whether a stored passkey may belong to this relying party: false only
   * when it records another `rpId`. The assertion's own `rpIdHash` cannot
   * tell, because the key holder signs whichever one they like. */
  private __rpIdMatches(
    passkey: PactStoredPasskey,
    cfg: NormalizedPasskeyConfig,
  ): boolean {
    return (passkey.rpId ?? cfg.rpId) === cfg.rpId;
  }

  /** 32 random bytes as an unpadded base64url challenge. */
  private __passkeyChallenge(): string {
    return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  }

  /** A discoverable-credential userHandle, when present, must decode to
   * the stored owner id. */
  private __userHandleMatches(
    response: PactPasskeyAssertionResponse,
    userId: string,
  ): boolean {
    const handle = response?.response?.userHandle;
    if (handle === undefined || handle === null || handle === '') return true;
    try {
      return new TextDecoder().decode(decodeBase64Url(handle)) === userId;
    } catch {
      return false;
    }
  }

  /**
   * Verify a TOTP code against the user's enrolled seed. Returns
   * `false` for a wrong or reused code, an unenrolled or non-active user,
   * an unknown id, or a corrupt seed — fail-closed, boolean like a check.
   * Seed generation lives in {@link generateMFASecret} /
   * {@link generateMFAAuthURL}; persisting the seed (encrypted at rest)
   * is the application's write.
   *
   * A code is single-use: once a time step is accepted, it and every
   * earlier step are refused (RFC 6238 §5.2), through the
   * `claimTotpStep` hook or, without it, per process. Attempts are
   * limited by `options.mfa` through `countMfaAttempt` /
   * `resetMfaAttempts`, likewise per process without the hooks.
   *
   * @throws {PactError} `MISSING_HOOK` without `getUser`; `MFA_LOCKED`
   *   when the user exceeded `options.mfa.maxAttempts` in the window,
   *   even if this code is correct — {@link attemptMFA} returns that as
   *   a result instead.
   */
  public async verifyMFA(userId: string, code: string): Promise<boolean> {
    const attempt = await this.attemptMFA(userId, code);
    if (!attempt.ok && attempt.reason === 'LOCKED') {
      throw new PactError('MFA_LOCKED', { window: attempt.window, userId });
    }
    return attempt.ok;
  }

  /**
   * {@link verifyMFA} without the throw: the same single-use check and
   * the same attempt count, with a lockout returned as
   * `{ ok: false, reason: 'LOCKED', window }` so a sign-in flow can
   * answer it like any other outcome. A locked attempt still counts, and
   * its code is not checked.
   *
   * @throws {PactError} `MISSING_HOOK` without `getUser`.
   */
  public async attemptMFA(
    userId: string,
    code: string,
  ): Promise<PactMfaAttempt> {
    const getUser = this._hooks.getUser;
    if (getUser === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getUser' });
    }
    const invalid = { ok: false, reason: 'INVALID_CODE' } as const;
    const limit = this._getOption('mfa')!;
    const maxAttempts = limit.maxAttempts ?? 5;
    const windowMinutes = limit.window ?? 15;
    if (maxAttempts > 0) {
      const count = this._hooks.countMfaAttempt === undefined
        ? this.__mfaGuard.countAttempt(userId, windowMinutes * 60)
        : await this._hooks.countMfaAttempt(userId, windowMinutes * 60);
      if (count > maxAttempts) {
        return { ok: false, reason: 'LOCKED', window: windowMinutes };
      }
    }
    const user = await getUser({ by: 'ID', id: userId });
    if (
      user === null || user.mfaSecret === undefined ||
      !this.__activeStatusSet.has(user.status)
    ) {
      return invalid;
    }
    let step: number | undefined;
    try {
      step = await this.__matchTotpStep(code, user.mfaSecret);
    } catch {
      // A corrupt stored seed must honor the result contract, not 500.
      return invalid;
    }
    if (step === undefined) return invalid;
    const claimed = this._hooks.claimTotpStep === undefined
      ? this.__mfaGuard.claimStep(user.id, step)
      : await this._hooks.claimTotpStep(user.id, step);
    if (!claimed) return invalid;
    if (maxAttempts > 0) {
      if (this._hooks.resetMfaAttempts === undefined) {
        this.__mfaGuard.resetAttempts(userId);
      } else {
        await this._hooks.resetMfaAttempts(userId);
      }
    }
    return { ok: true };
  }

  /**
   * The 30-second TOTP step `code` matches within ±1 step of now, or
   * undefined. All three steps are always checked, so timing does not
   * reveal which one matched; the latest match wins.
   */
  private async __matchTotpStep(
    code: string,
    seed: string,
  ): Promise<number | undefined> {
    const now = Date.now();
    const current = Math.floor(now / TOTP_PERIOD_MS);
    let matched: number | undefined;
    for (const offset of [-1, 0, 1]) {
      const epoch = (current + offset) * TOTP_PERIOD_MS;
      if (await verifyTOTP(code, seed, { window: 0, epoch })) {
        matched = current + offset;
      }
    }
    return matched;
  }

  /**
   * HMAC-sign outbound content (webhook bodies, signed URLs, download
   * links). Without an explicit `key` the signing key is DERIVED from
   * the JWT session secret via HKDF under a content-signing label, so a
   * content signature and a session token can never validate each
   * other. Pass `key` to sign without the JWT strategy or to scope keys
   * per consumer.
   *
   * @throws {PactError} `INVALID_OPTION` when neither an explicit `key`
   *   nor a `session.secret` is configured.
   */
  public async sign(content: string, key?: string): Promise<string> {
    return await signHMAC(content, key ?? await this.__contentKey());
  }

  /**
   * Verify a signature produced by {@link sign}. Returns `false` on a
   * mismatch AND on malformed signature material — attacker-controlled
   * garbage must never 500 the caller.
   *
   * @throws {PactError} `INVALID_OPTION` as in {@link sign}.
   */
  public async verifySignature(
    content: string,
    signature: string,
    key?: string,
  ): Promise<boolean> {
    const resolved = key ?? await this.__contentKey();
    try {
      return await verifyHMAC(content, signature, resolved);
    } catch {
      return false;
    }
  }

  /**
   * Record that the key `keyId` used `nonce`, for `ttl` seconds, and
   * return whether this is its first use — `false` means a replay. The
   * HMAC and SIGNATURE middleware call it for every signed request whose
   * template signs `${x-nonce}`; call it yourself when you verify signed
   * requests by hand. Goes through the `claimNonce` hook, or process memory
   * without it (one process only).
   */
  public async claimNonce(
    keyId: string,
    nonce: string,
    ttl: number,
  ): Promise<boolean> {
    return this._hooks.claimNonce === undefined
      ? this.__nonces.claim(keyId, nonce, ttl)
      : await this._hooks.claimNonce(keyId, nonce, ttl);
  }

  /**
   * Sign `content` with an API key's secret — the secret never leaves pact.
   * The server-side half of a signed exchange: the caller signed its
   * request with this key (HMAC scheme); the response is signed back with
   * the same one. The key must exist and be active, with an active owner.
   *
   * @throws {PactError} INVALID_CREDENTIALS for an unknown key,
   *   NOT_ACTIVE for a disabled key or owner.
   */
  public async signFor(
    keyId: string,
    content: string,
    options: { algorithm?: PactHmacAlgorithm } = {},
  ): Promise<string> {
    const key = await this.__activeKey(keyId);
    return await signHMAC(content, key.secret, {
      hashAlgorithm: options.algorithm ?? 'SHA-256',
    });
  }

  /**
   * Encrypt `plaintext` for an API key as a compact JWE (`alg: dir`,
   * AES-GCM, `kid` = the key id; content key HKDF-derived from the secret).
   * The confidentiality layer over a key-authenticated exchange.
   *
   * @throws {PactError} INVALID_CREDENTIALS / NOT_ACTIVE as {@link signFor}.
   */
  public async encryptFor(
    keyId: string,
    plaintext: string | Uint8Array,
    options: { enc?: PactJweEncryption } = {},
  ): Promise<string> {
    const key = await this.__activeKey(keyId);
    return await encryptJwe(
      key.secret,
      keyId,
      plaintext,
      options.enc ?? 'A256GCM',
    );
  }

  /**
   * Open a compact JWE a client encrypted for `keyId` (see
   * {@link encryptFor}); `options.enc` restricts the accepted content
   * encryptions (default: every one pact offers).
   *
   * @throws {PactError} ENCRYPTION_INVALID when the token is malformed,
   *   uses another `alg`/`enc`, names another `kid`, or fails its tag;
   *   INVALID_CREDENTIALS / NOT_ACTIVE as {@link signFor}.
   */
  public async decryptFor(
    keyId: string,
    jwe: string,
    options: { enc?: readonly PactJweEncryption[] } = {},
  ): Promise<Uint8Array> {
    const key = await this.__activeKey(keyId);
    return await decryptJwe(
      key.secret,
      keyId,
      jwe,
      options.enc ?? JWE_ENCRYPTIONS,
    );
  }

  /** The stored key, active with an active owner, or a loud PactError. */
  private async __activeKey(keyId: string): Promise<PactStoredApiKey> {
    const key = await this.__getApiKey(keyId);
    if (key === null) throw new PactError('INVALID_CREDENTIALS');
    // NOT_ACTIVE / INVALID_GRANTS
    await this.__requireWithinOwner(this.__keyPrincipal(key));
    return key;
  }

  /**
   * Evict one principal from the cache and stale-mark every outstanding
   * bound principal (each re-resolves at its next check). Grants live in
   * app storage where pact cannot see writes, so call this after
   * changing an actor's grants/status to make the change take effect
   * immediately instead of after the TTL / freshness window.
   */
  public invalidatePrincipal(id: string): Promise<void> {
    this.__revocationEpoch++;
    return this._cacheInvalidate('principal', id);
  }

  /**
   * Clear every cached entry across all cache types — the coarse public
   * escape hatch (e.g. after a bulk grants migration or a security
   * incident). Per-type/per-key invalidation stays protected on the
   * hook paths. Best-effort: a backend failure on one type neither
   * throws nor blocks the others.
   */
  public async clearCache(): Promise<void> {
    this.__revocationEpoch++;
    this.__sessionEpoch++;
    await Promise.all(
      [...this.__caches.keys()].map((type) => this._cacheClear(type)),
    );
  }

  /**
   * Both options are optional — only well-formedness is rejected here; deep
   * cache validation belongs to Cacher when the engine is created.
   */
  protected override _processOption<K extends keyof PactOptions>(
    key: K,
    value: PactOptions[K],
  ): PactOptions[K] {
    if (value !== undefined) {
      switch (key) {
        case 'secretPrefix':
          if (typeof value !== 'string' || !/^[a-z0-9]{1,4}$/i.test(value)) {
            throw new PactError('INVALID_OPTION', {
              option: 'secretPrefix',
              reason: 'must be 1-4 alphanumeric characters',
            });
          }
          break;
        case 'cache':
          this.__validateCacheOption(value as PactCacheConfig);
          break;
        case 'session':
          this.__validateSessionOption(
            value as NonNullable<PactOptions['session']>,
          );
          break;
        case 'reset':
        case 'verification':
        case 'magicLink':
          this.__validateTtlGroup(key, value as { ttl?: number });
          break;
        case 'mfa':
          this.__validateMfaOption(
            value as NonNullable<PactOptions['mfa']>,
          );
          break;
        case 'ownerLimit':
          this.__validateOwnerLimitOption(
            value as NonNullable<PactOptions['ownerLimit']>,
          );
          break;
        case 'password':
          this.__validatePasswordOption(
            value as NonNullable<PactOptions['password']>,
          );
          break;
        case 'oauth':
          // Shallow shape only — per-instance validation happens in the
          // OAuthClient constructor, eagerly, at Pact construction.
          if (
            value === null || typeof value !== 'object' || Array.isArray(value)
          ) {
            throw new PactError('INVALID_OPTION', {
              option: 'oauth',
              reason: 'must be a record of instance name to provider config',
            });
          }
          break;
      }
    }
    return value;
  }

  /**
   * The cacher instance name is the key namespace and a deployment-wide
   * contract, rooted at the instance `name` from the create definition —
   * structural identity, not a cache tunable. Protected seam kept so
   * test subclasses can still override for isolation.
   */
  protected _cacheName(): string {
    return this.name;
  }

  /**
   * Resolve a principal by actor id: principal cache first, then the
   * `getPrincipal` hook — or, when only `getUser` is configured, a
   * `getUser({ by: 'ID' })` fetch resolved through the whitelist
   * (`getPrincipal` takes precedence when both exist). Non-null results
   * are cached when the `principal` type has a TTL. `null` means the
   * actor does not exist or must not authorize — callers treat it as no
   * access (fail-closed).
   *
   * @throws {PactError} `MISSING_HOOK` when neither hook is configured
   *   (checked before the cache, so misconfiguration is loud even on a
   *   warm cache).
   */
  protected async _resolvePrincipal(
    id: string,
  ): Promise<PactPrincipal<M> | null> {
    // Fail closed on junk ids — see PACT_ID.
    if (typeof id !== 'string' || !PACT_ID.test(id)) return null;
    const { getAccessToken, getApiKey, getPrincipal, getSigningKey, getUser } =
      this._hooks;
    if (
      getPrincipal === undefined && getUser === undefined &&
      getApiKey === undefined && getSigningKey === undefined &&
      getAccessToken === undefined
    ) {
      throw new PactError('MISSING_HOOK', {
        hook:
          'getPrincipal, getUser, getApiKey, getSigningKey, or getAccessToken',
      });
    }
    const cached = await this._cacheGet<PactPrincipal<M>>('principal', id);
    if (cached !== undefined) return await this.__withinOwner(cached);
    const epoch = this.__revocationEpoch;
    return await this.__admit(id, await this.__resolveUserActor(id), epoch);
  }

  /**
   * Finish resolving an id the cache did not have. `answered` is what the
   * app's user side said; `null` tries the id as a key or token. The RAW
   * principal is cached and the returned one is within its owner, so a
   * change to the owner reaches a key whose entry is warm.
   */
  private async __admit(
    id: string,
    answered: PactPrincipal<M> | null,
    epoch: number,
  ): Promise<PactPrincipal<M> | null> {
    // Actor ids share one namespace, so an id that is not a user may be
    // an API key, a signing key or an access token — without this fallback,
    // id-based authz would silently be user-only and every
    // key-authenticated request would 403.
    const raw = answered ?? await this.__resolveKeyActor(id);
    if (raw === null) return null;
    // An app that answers for a key itself has vouched for its owner, so
    // only the limit needs one.
    const principal =
      raw === answered && raw.kind === 'APIKEY' && !this.__ownerLimit.APIKEY
        ? raw
        : await this.__withinOwner(raw);
    // A cached access token would outlive its revocation.
    if (
      principal !== null && raw.kind !== 'TOKEN' &&
      this.__revocationEpoch === epoch
    ) {
      await this._cacheSet('principal', id, raw);
    }
    return principal;
  }

  /**
   * API-key, then signing-key, then access-token resolution, as stored — no
   * cache read, and no look at the owner.
   */
  private async __resolveKeyActor(
    id: string,
  ): Promise<PactPrincipal<M> | null> {
    const { getApiKey, getSigningKey } = this._hooks;
    const key = (getApiKey === undefined ? null : await this.__getApiKey(id)) ??
      (getSigningKey === undefined ? null : await this.__getSigningKey(id));
    return key === null
      ? await this.__resolveTokenActor(id)
      : this.__keyToPrincipal(key);
  }

  /**
   * Access-token resolution by record id: `null` once the token is gone or
   * expired, or its grants are corrupt.
   */
  private async __resolveTokenActor(
    id: string,
  ): Promise<PactPrincipal<M> | null> {
    if (this._hooks.getAccessToken === undefined) return null;
    const token = await this.__getAccessToken(id);
    return token === null || this.__sessionExpired(token)
      ? null
      : this.__tokenToPrincipal(token);
  }

  /**
   * User-only resolution (getPrincipal, else getUser) — no cache read,
   * no key fallback.
   */
  private async __resolveUserActor(
    id: string,
  ): Promise<PactPrincipal<M> | null> {
    const { getPrincipal, getUser } = this._hooks;
    if (getPrincipal !== undefined) return await getPrincipal(id);
    if (getUser !== undefined) {
      return this.__toPrincipal(await getUser({ by: 'ID', id }));
    }
    return null;
  }

  /**
   * Cache-aware user-only resolution for a key's owner.
   */
  private async __ownerPrincipal(
    userId: string,
  ): Promise<PactPrincipal<M> | null> {
    const cached = await this._cacheGet<PactPrincipal<M>>('principal', userId);
    if (cached !== undefined) return cached.kind === 'USER' ? cached : null;
    const epoch = this.__revocationEpoch;
    const owner = await this.__resolveUserActor(userId);
    if (owner !== null && this.__revocationEpoch === epoch) {
      await this._cacheSet('principal', userId, owner);
    }
    return owner;
  }

  /**
   * What a principal may do through its OWNER — the one place a key or
   * access token is measured against the user it belongs to, for every path
   * that hands one out. An owner who is inactive or gone denies (`null`):
   * suspending a user must suspend their keys. Where `ownerLimit` applies,
   * the grants become the ones the owner holds too. Users and service keys
   * pass through; without user hooks the linkage is informational.
   *
   * The owner is resolved WITHOUT the key fallback, so a crafted
   * userId-points-at-a-key cycle fails closed instead of recursing. The
   * result must never be cached: it would hide a change to the owner.
   */
  private async __withinOwner<P extends PactPrincipal<M>>(
    principal: P,
  ): Promise<P | null> {
    const { getPrincipal, getUser } = this._hooks;
    if (
      principal.kind === 'USER' || principal.userId === undefined ||
      (getPrincipal === undefined && getUser === undefined)
    ) {
      return principal;
    }
    const owner = await this.__ownerPrincipal(principal.userId);
    if (owner === null) return null;
    if (!this.__ownerLimit[principal.kind]) return principal;
    // Only a user can be a limit: a key named as the owner has its own.
    return owner.kind === 'USER'
      ? {
        ...principal,
        grants: this.__commonGrants(principal.grants, owner.grants),
      }
      : null;
  }

  /**
   * {@link __withinOwner} for the authenticate schemes, where the failure
   * REASON matters.
   *
   * @throws {PactError} `NOT_ACTIVE` with the owner's actual status;
   *   `INVALID_CREDENTIALS` when the owner record vanished;
   *   `INVALID_GRANTS` when the owner exists, is active, but carries
   *   corrupt grants.
   */
  private async __requireWithinOwner(
    key: OwnedPrincipal<M>,
  ): Promise<OwnedPrincipal<M>> {
    const principal = await this.__withinOwner(key);
    if (principal !== null) return principal;
    // Deny path only: fetch the record for a precise status when we
    // can; a vanished owner collapses like a vanished bearer user.
    const { getUser } = this._hooks;
    const owner = getUser !== undefined
      ? await getUser({ by: 'ID', id: key.userId! })
      : null;
    if (owner === null) throw new PactError('INVALID_CREDENTIALS');
    if (!this.__activeStatusSet.has(owner.status)) {
      throw new PactError('NOT_ACTIVE', {
        status: owner.status,
        userId: owner.id,
      });
    }
    throw new PactError('INVALID_GRANTS', {
      reason: `stored grants for user '${owner.id}' are malformed`,
    });
  }

  /**
   * Read a cached value; a backend failure degrades to a miss so the
   * caller falls back to the source — auth must not fail because the
   * cache is down.
   */
  protected async _cacheGet<T>(
    type: PactCacheType,
    key: string,
  ): Promise<T | undefined> {
    const engine = this.__caches.get(type);
    if (engine === undefined) return undefined;
    try {
      const raw = await engine.get<unknown>(key);
      return raw === undefined ? undefined : decodeFromCache(raw) as T;
    } catch {
      return undefined;
    }
  }

  /**
   * Store a value under the type's fixed TTL (never windowed — staleness
   * must stay bounded so a revocation cannot be masked by a hot entry
   * resetting its own expiry). No-op when the type has no TTL; a backend
   * failure is swallowed (the source read already succeeded — it just
   * was not cached).
   */
  protected async _cacheSet(
    type: PactCacheType,
    key: string,
    value: unknown,
  ): Promise<void> {
    const engine = this.__caches.get(type);
    const expiry = this.__cacheTtl.get(type);
    if (engine === undefined || expiry === undefined) return;
    try {
      await engine.set(key, encodeForCache(value), { expiry });
    } catch {
      // Degrade: a failed cache write must not fail the operation.
    }
  }

  /**
   * Drop one cached entry — call from every mutating path that stales it
   * (e.g. a password/status change invalidates the cached principal).
   */
  protected async _cacheInvalidate(
    type: PactCacheType,
    key: string,
  ): Promise<void> {
    const engine = this.__caches.get(type);
    if (engine === undefined) return;
    try {
      await engine.delete(key);
    } catch {
      // Best-effort: an unreachable backend expires the entry by TTL.
    }
  }

  /** Clear a whole type's namespace (e.g. sessions on a global logout). */
  protected async _cacheClear(type: PactCacheType): Promise<void> {
    const engine = this.__caches.get(type);
    if (engine === undefined) return;
    try {
      await engine.clear();
    } catch {
      // Best-effort: entries expire by TTL.
    }
  }

  /** One `<secretPrefix>_<tag>_<hex>` secret — the shared shape behind
   * every generate* method; protected so subclasses can mint their own
   * tagged kinds. */
  protected _generateSecret(tag: string, byteLength: number): string {
    const prefix = this._getOption('secretPrefix') ?? 'pact';
    return `${prefix}_${tag}_${generateHexSecret(byteLength)}`;
  }

  /**
   * Resolution WHITELIST: only id/kind/grants/metadata survive — the
   * stored record's credentials and extra fields never reach a principal
   * (which is cached, logged, and handed to app code). A status outside
   * activeStatuses and corrupt stored grants both deny (null) rather
   * than throw: storage state must not 500 the request path.
   */
  private __toPrincipal(
    user: PactStoredUser | null,
  ): PactPrincipal<M> | null {
    if (user === null || !this.__activeStatusSet.has(user.status)) {
      return null;
    }
    try {
      // Unknown module keys in stored grants are harmless — evaluation
      // only ever reads declared modules.
      const grants = deserializeGrants(user.grants) as Readonly<
        Partial<Record<PactGrantKey<M>, bigint>>
      >;
      return { kind: 'USER', id: user.id, grants, metadata: user.metadata };
    } catch {
      return null;
    }
  }

  /** Every credential field must be a non-empty string — 401 otherwise. */
  private __requireCredentialStrings(...values: unknown[]): void {
    for (const value of values) {
      if (typeof value !== 'string' || value.length === 0) {
        throw new PactError('INVALID_CREDENTIALS');
      }
    }
  }

  /** The configured OAuth client for `provider`, or a typed throw. */
  private __oauthClient(provider: string): OAuthClient {
    const client = this.__oauth.get(provider);
    if (client === undefined) {
      throw new PactError('UNKNOWN_PROVIDER', { provider });
    }
    return client;
  }

  /**
   * Mint + store one session under the configured strategy — shared by
   * password and OAuth logins so the session contract cannot drift
   * between entry points. OPAQUE: token stored by its sha-256. JWT: the
   * stored record is the refresh FAMILY (generation 0) and the tokens
   * are signed, not stored.
   */
  private async __mintSession(
    userId: string,
    metadata?: Readonly<Record<string, unknown>>,
    lifetime?: number,
  ): Promise<{ token: string; expiresAt: Date; refreshToken?: string }> {
    const cfg = this._getOption('session');
    if (cfg?.strategy === 'JWT') {
      const familyTtl = lifetime ?? cfg.refresh?.ttl ?? 10_080;
      const sid = generateHexSecret(16);
      const expiresAt = new Date(Date.now() + familyTtl * 60_000);
      await this.__storeSession({
        id: sid,
        userId,
        expiresAt,
        generation: 0,
        rotatedAt: new Date(),
        metadata,
      });
      return await this.__issueJwtPair(userId, sid, 0, expiresAt);
    }
    const ttl = lifetime ?? cfg?.ttl ?? 480;
    const expiresAt = new Date(Date.now() + ttl * 60_000);
    const token = this.generateSessionToken();
    await this.__storeSession({
      id: await sha256(token),
      userId,
      expiresAt,
      metadata,
    });
    return { token, expiresAt };
  }

  /**
   * One access + refresh pair for a session family at a generation —
   * signed with `session.signing` when set, HS256 with the secret
   * otherwise.
   */
  private async __issueJwtPair(
    userId: string,
    sid: string,
    gen: number,
    familyExpiresAt: Date,
  ): Promise<{ token: string; expiresAt: Date; refreshToken: string }> {
    const cfg = this._getOption('session');
    let key: SigningKey;
    let algorithm: JWTAlgorithm = 'HS256';
    let kid: string | undefined;
    if (cfg?.signing !== undefined) {
      key = cfg.signing.privateKey;
      algorithm = cfg.signing.algorithm;
      kid = (await this.__sessionKeys(cfg.signing))[0].kid;
    } else if (cfg?.secret !== undefined) {
      key = cfg.secret;
    } else {
      throw new PactError('INVALID_OPTION', {
        option: 'session.secret',
        reason: 'the JWT session strategy requires a signing secret',
      });
    }
    const expiresAt = new Date(Date.now() + (cfg?.ttl ?? 480) * 60_000);
    const token = await issueJWT(
      algorithm,
      {
        sub: userId,
        sid,
        use: 'ACCESS',
        exp: Math.floor(expiresAt.getTime() / 1000),
      },
      key,
      { kid },
    );
    const refreshToken = await issueJWT(
      algorithm,
      {
        sub: userId,
        sid,
        use: 'REFRESH',
        gen,
        exp: Math.floor(familyExpiresAt.getTime() / 1000),
      },
      key,
      { kid },
    );
    return { token, expiresAt, refreshToken };
  }

  // Built on first use and kept: the session.signing key ring. A key
  // that fails to load leaves it rejecting every call alike.
  private __sessionKeyRing?: Promise<SessionKey[]>;

  /** The session.signing key ring, current key first. */
  private __sessionKeys(
    signing: NonNullable<NonNullable<PactOptions['session']>['signing']>,
  ): Promise<SessionKey[]> {
    return this.__sessionKeyRing ??= loadSessionKeys(signing);
  }

  /**
   * Verify one of our own session JWTs and pin its `use` claim — an
   * access token can never pass as a refresh token or vice versa. Under
   * `session.signing` the header `kid` picks the key and pins its
   * algorithm; a missing or unknown `kid` is a bad token.
   */
  private async __verifyJwt(
    token: string,
    use: 'ACCESS' | 'REFRESH',
    options: { ignoreExpiration?: boolean } = {},
  ): Promise<{ sub: string; sid: string; gen?: number }> {
    const cfg = this._getOption('session');
    let key: SigningKey;
    let algorithm: JWTAlgorithm = 'HS256';
    if (cfg?.signing !== undefined) {
      const ring = await this.__sessionKeys(cfg.signing);
      let kid: string | undefined;
      try {
        kid = decodeJWT(token).header.kid;
      } catch {
        throw new PactError('INVALID_CREDENTIALS');
      }
      const match = ring.find((entry) => entry.kid === kid);
      if (match === undefined) throw new PactError('INVALID_CREDENTIALS');
      key = match.jwk;
      algorithm = match.algorithm;
    } else if (cfg?.secret !== undefined) {
      key = cfg.secret;
    } else {
      throw new PactError('INVALID_OPTION', {
        option: 'session.secret',
        reason: 'the JWT session strategy requires a signing secret',
      });
    }
    let payload: Record<string, unknown>;
    try {
      payload = await verifyJWT(token, key, {
        algorithm,
        ...(options.ignoreExpiration === true
          ? { ignoreExpiration: true }
          : {}),
      }) as Record<string, unknown>;
    } catch (error) {
      if (
        error instanceof JWTError && error.context.code === 'EXPIRED_TOKEN'
      ) {
        throw new PactError('SESSION_EXPIRED');
      }
      throw new PactError('INVALID_CREDENTIALS');
    }
    if (
      payload.use !== use || typeof payload.sid !== 'string' ||
      typeof payload.sub !== 'string'
    ) {
      throw new PactError('INVALID_CREDENTIALS');
    }
    return {
      sub: payload.sub,
      sid: payload.sid,
      gen: typeof payload.gen === 'number' ? payload.gen : undefined,
    };
  }

  /**
   * Best-effort family teardown (reuse detection, expiry cleanup).
   */
  private async __dropSession(sid: string): Promise<void> {
    try {
      await this._hooks.deleteSession?.(sid);
    } catch {
      // best-effort — the caller's verdict stands on its own
    }
    this.__sessionEpoch++;
    await this._cacheInvalidate('session', sid);
  }

  /**
   * Shared credential core for login() and BASIC authenticate:
   * timing-equalized lookup + verify, then the status gate — NOT_ACTIVE
   * is only reachable after the password verified.
   */
  private async __verifyPassword(
    identifier: string,
    password: string,
  ): Promise<PactStoredUser> {
    const getUser = this._hooks.getUser;
    if (getUser === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getUser' });
    }
    const user = await getUser({ by: 'IDENTIFIER', identifier });
    // Truthiness deliberately: an EMPTY stored hash must also burn the
    // dummy pbkdf2, or those accounts fail measurably faster.
    const hash = user?.passwordHash || await this.__getDummyHash();
    const verify = this._hooks.verifyPassword ??
      ((plain: string, stored: string) => this.__verifyStored(plain, stored));
    const verified = await verify(password, hash);
    if (user === null || user.passwordHash === undefined || !verified) {
      throw new PactError('INVALID_CREDENTIALS');
    }
    if (!this.__activeStatusSet.has(user.status)) {
      throw new PactError('NOT_ACTIVE', {
        status: user.status,
        userId: user.id,
      });
    }
    await this.__upgradeToPepper(user.id, password, hash);
    return user;
  }

  /**
   * Check `password` against a hash pact made: a `pepper$` hash through
   * the pepper, any other through plain PBKDF2.
   *
   * @throws {PactError} `INVALID_OPTION` for a peppered hash when no
   *   `password.pepper` is configured — a deployment fault, not a wrong
   *   password.
   */
  private async __verifyStored(
    password: string,
    stored: string,
  ): Promise<boolean> {
    if (!stored.startsWith(PEPPER_PREFIX)) {
      return await pbkdf2Verify(password, stored);
    }
    if (this._getOption('password')?.pepper === undefined) {
      throw new PactError('INVALID_OPTION', {
        option: 'password.pepper',
        reason: 'a stored password hash is peppered but no pepper is set',
      });
    }
    return await pbkdf2Verify(
      await this.__pepper(password),
      stored.slice(PEPPER_PREFIX.length),
    );
  }

  /**
   * After a verified login, store an unpeppered hash again under the
   * pepper through `setPassword`, when a pepper and that hook exist. A
   * failed write leaves the old hash, which still verifies; the next
   * login tries again.
   */
  private async __upgradeToPepper(
    userId: string,
    password: string,
    stored: string,
  ): Promise<void> {
    const setPassword = this._hooks.setPassword;
    if (
      setPassword === undefined || stored.startsWith(PEPPER_PREFIX) ||
      this._getOption('password')?.pepper === undefined
    ) {
      return;
    }
    try {
      await setPassword(userId, await this.__hashPassword(password));
    } catch {
      // best-effort — the login already succeeded on the old hash
    }
  }

  /**
   * Whitelist a stored user into a cached principal — callers gate
   * status FIRST, so a null from __toPrincipal here is unambiguously
   * corrupt grants and throws loudly (flows differ from authz's silent
   * fail-closed).
   */
  private async __resolveUserPrincipal(
    user: PactStoredUser,
    epoch = this.__revocationEpoch,
  ): Promise<PactPrincipal<M>> {
    const principal = this.__toPrincipal(user);
    if (principal === null) {
      throw new PactError('INVALID_GRANTS', {
        reason: `stored grants for user '${user.id}' are malformed`,
      });
    }
    if (this.__revocationEpoch === epoch) {
      await this._cacheSet('principal', principal.id, principal);
    }
    return principal;
  }

  /** BEARER scheme: JWT-strategy verify (use-claim pinned) or opaque
   * sha-256 lookup, then principal resolution. */
  private async __authBearer(token: string): Promise<PactAuthContext<M, B>> {
    if (this._getOption('session')?.strategy === 'JWT') {
      const payload = await this.__verifyJwt(token, 'ACCESS');
      const session = await this.__getSession(payload.sid);
      // A missing record means the family was revoked (logout / reuse).
      if (session === null) throw new PactError('INVALID_CREDENTIALS');
      if (this.__sessionExpired(session)) {
        await this.__dropSession(payload.sid);
        throw new PactError('SESSION_EXPIRED');
      }
      const epoch = this.__revocationEpoch;
      const principal = await this._resolvePrincipal(payload.sub);
      if (principal === null) throw new PactError('INVALID_CREDENTIALS');
      return {
        principal: this.__bind(principal, epoch),
        via: 'SESSION',
        sessionId: payload.sid,
        session,
      };
    }
    const sessionId = await sha256(token);
    const session = await this.__getSession(sessionId);
    if (session === null) throw new PactError('INVALID_CREDENTIALS');
    if (this.__sessionExpired(session)) {
      await this.__dropSession(sessionId);
      throw new PactError('SESSION_EXPIRED');
    }
    const epoch = this.__revocationEpoch;
    const principal = await this._resolvePrincipal(session.userId);
    if (principal === null) throw new PactError('INVALID_CREDENTIALS');
    return {
      principal: this.__bind(principal, epoch),
      via: 'SESSION',
      sessionId,
      session,
    };
  }

  /** BASIC scheme: full password verification per request, no session
   * minted. */
  private async __authBasic(
    identifier: string,
    password: string,
  ): Promise<PactAuthContext<M, B>> {
    const epoch = this.__revocationEpoch;
    const user = await this.__verifyPassword(identifier, password);
    const principal = await this.__resolveUserPrincipal(user, epoch);
    return { principal: this.__bind(principal, epoch), via: 'BASIC' };
  }

  /** APIKEY scheme: constant-time secret comparison against the stored
   * raw secret, then the owner gate. */
  private async __authApiKey(
    keyId: string,
    secret: string,
  ): Promise<PactAuthContext<M, B>> {
    const epoch = this.__revocationEpoch;
    const key = await this.__getApiKey(keyId);
    if (key === null || !constantTimeEqual(secret, key.secret)) {
      throw new PactError('INVALID_CREDENTIALS');
    }
    const principal = await this.__requireWithinOwner(this.__keyPrincipal(key));
    return { principal: this.__bind(principal, epoch), via: 'APIKEY' };
  }

  /** HMAC scheme: recompute the signature over the caller-canonicalized
   * payload with the key's raw secret; malformed material is a 401,
   * never a 500. */
  private async __authHmac(
    credential: Extract<PactCredential, { scheme: 'HMAC' }>,
  ): Promise<PactAuthContext<M, B>> {
    const epoch = this.__revocationEpoch;
    const key = await this.__getApiKey(credential.keyId);
    if (key === null) throw new PactError('INVALID_CREDENTIALS');
    let valid = false;
    try {
      valid = await verifyHMAC(
        credential.payload,
        credential.signature,
        key.secret,
        { hashAlgorithm: credential.algorithm ?? 'SHA-256' },
      );
    } catch {
      // Malformed signature material must 401, not 500.
    }
    if (!valid) throw new PactError('INVALID_CREDENTIALS');
    const principal = await this.__requireWithinOwner(this.__keyPrincipal(key));
    return { principal: this.__bind(principal, epoch), via: 'HMAC' };
  }

  /** SIGNATURE scheme: verify the caller-canonicalized payload with the
   * stored public key under the stored algorithm; malformed material is
   * a 401, never a 500. */
  private async __authSignature(
    credential: Extract<PactCredential, { scheme: 'SIGNATURE' }>,
  ): Promise<PactAuthContext<M, B>> {
    const epoch = this.__revocationEpoch;
    const key = await this.__getSigningKey(credential.keyId);
    if (
      key === null ||
      !await verifyRequestSignature(
        key,
        credential.payload,
        credential.signature,
      )
    ) {
      throw new PactError('INVALID_CREDENTIALS');
    }
    const principal = await this.__requireWithinOwner(this.__keyPrincipal(key));
    return { principal: this.__bind(principal, epoch), via: 'SIGNATURE' };
  }

  /** OAUTH scheme: sha-256 lookup through the hook on every request, then
   * the address, the expiry, and the owner gate. */
  private async __authAccessToken(
    credential: Extract<PactCredential, { scheme: 'OAUTH' }>,
  ): Promise<PactAuthContext<M, B>> {
    const epoch = this.__revocationEpoch;
    const token = await this.__getAccessToken(await sha256(credential.token));
    if (token === null || token.resource !== credential.resource) {
      throw new PactError('INVALID_CREDENTIALS');
    }
    const expiresAt = this.__parseDate(token.expiresAt);
    if (expiresAt === null) throw new PactError('INVALID_CREDENTIALS');
    if (expiresAt.getTime() <= Date.now()) {
      throw new PactError('SESSION_EXPIRED');
    }
    const raw = this.__tokenToPrincipal(token);
    if (raw === null) {
      throw new PactError('INVALID_GRANTS', {
        reason: `stored grants for access token '${token.id}' are malformed`,
      });
    }
    const principal = await this.__requireWithinOwner(raw);
    return { principal: this.__bind(principal, epoch), via: 'OAUTH', token };
  }

  /**
   * Access-token lookup by id, uncached. A record for another id is no
   * match: its principal would re-resolve by that id, which may be the
   * person's. Nor is one naming no person, which nothing would limit.
   */
  private async __getAccessToken(
    id: string,
  ): Promise<PactStoredAccessToken | null> {
    const hook = this._hooks.getAccessToken;
    if (hook === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getAccessToken' });
    }
    const token = await hook(id);
    return token?.id === id && token.userId ? token : null;
  }

  /** Whitelist an access-token record into its principal — null on corrupt
   * grants, no grants at all when the record has none. */
  private __tokenToPrincipal(
    token: PactStoredAccessToken,
  ): OwnedPrincipal<M> | null {
    try {
      const grants =
        (token.grants ? deserializeGrants(token.grants) : {}) as Readonly<
          Partial<Record<PactGrantKey<M>, bigint>>
        >;
      return {
        kind: 'TOKEN',
        id: token.id,
        userId: token.userId,
        grants,
        metadata: token.metadata,
      };
    } catch {
      return null;
    }
  }

  /**
   * Read-through session lookup: cache first, then the getSession hook
   * (caching the hit). Cache-only mode treats the session engine as the
   * store; with neither, bearer validation is unconfigured.
   */
  private async __getSession(id: string): Promise<PactStoredSession | null> {
    const cached = await this._cacheGet<PactStoredSession>('session', id);
    if (cached !== undefined) return cached;
    const hook = this._hooks.getSession;
    if (hook !== undefined) {
      const epoch = this.__sessionEpoch;
      const session = await hook(id);
      if (session !== null && this.__sessionEpoch === epoch) {
        await this._cacheSet('session', id, session);
      }
      return session;
    }
    if (this.__caches.get('session') === undefined) {
      throw new PactError('MISSING_HOOK', {
        hook: 'getSession (or a session cache TTL > 0)',
      });
    }
    return null;
  }

  /**
   * Read-through API-key lookup: cache first, then the getApiKey hook.
   */
  private async __getApiKey(keyId: string): Promise<PactStoredApiKey | null> {
    // Fail closed on junk ids — see PACT_ID. The cache trims its keys, so
    // a padded id would otherwise read the real key's warm entry.
    if (typeof keyId !== 'string' || !PACT_ID.test(keyId)) return null;
    const cached = await this._cacheGet<PactStoredApiKey>('apiKey', keyId);
    if (cached !== undefined) return cached;
    const hook = this._hooks.getApiKey;
    if (hook === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getApiKey' });
    }
    const epoch = this.__revocationEpoch;
    const key = await hook(keyId);
    if (key !== null && this.__revocationEpoch === epoch) {
      await this._cacheSet('apiKey', keyId, key);
    }
    return key;
  }

  /**
   * Read-through signing-key lookup: cache first, then the getSigningKey
   * hook.
   */
  private async __getSigningKey(
    keyId: string,
  ): Promise<PactStoredSigningKey | null> {
    // Fail closed on junk ids — see PACT_ID. The cache trims its keys, so
    // a padded id would otherwise read the real key's warm entry.
    if (!PACT_ID.test(keyId)) return null;
    const cached = await this._cacheGet<PactStoredSigningKey>(
      'signingKey',
      keyId,
    );
    if (cached !== undefined) return cached;
    const hook = this._hooks.getSigningKey;
    if (hook === undefined) {
      throw new PactError('MISSING_HOOK', { hook: 'getSigningKey' });
    }
    const epoch = this.__revocationEpoch;
    const key = await hook(keyId);
    if (key !== null && this.__revocationEpoch === epoch) {
      await this._cacheSet('signingKey', keyId, key);
    }
    return key;
  }

  /**
   * Whitelist an API-key or signing-key record into its principal —
   * fail-closed null on a non-active status or corrupt grants (the
   * resolution-path contract, mirroring __toPrincipal).
   */
  private __keyToPrincipal(
    key: PactStoredApiKey | PactStoredSigningKey,
  ): OwnedPrincipal<M> | null {
    if (!this.__activeStatusSet.has(key.status)) return null;
    try {
      const grants = deserializeGrants(key.grants) as Readonly<
        Partial<Record<PactGrantKey<M>, bigint>>
      >;
      return {
        kind: 'APIKEY',
        id: key.id,
        userId: key.userId,
        grants,
        metadata: key.metadata,
      };
    } catch {
      return null;
    }
  }

  /**
   * The throwing variant for the APIKEY/HMAC/SIGNATURE authenticate
   * schemes, where the failure REASON matters (NOT_ACTIVE vs corrupt
   * storage).
   */
  private __keyPrincipal(
    key: PactStoredApiKey | PactStoredSigningKey,
  ): OwnedPrincipal<M> {
    if (!this.__activeStatusSet.has(key.status)) {
      throw new PactError('NOT_ACTIVE', {
        status: key.status,
        userId: key.userId ?? key.id,
      });
    }
    const principal = this.__keyToPrincipal(key);
    if (principal === null) {
      throw new PactError('INVALID_GRANTS', {
        reason: `stored grants for ${
          'publicKey' in key ? 'signing key' : 'API key'
        } '${key.id}' are malformed`,
      });
    }
    return principal;
  }

  // Derived once per instance; hex-encoded because crypt's SigningKey
  // takes strings, not raw bytes.
  private __contentSignKey?: string;

  /** The default content-signing key: hkdf(session.secret) under the
   * 'pact:content-sign' info label, domain-separated from JWTs and
   * cached after first derivation. */
  private async __contentKey(): Promise<string> {
    if (this.__contentSignKey !== undefined) return this.__contentSignKey;
    const secret = this._getOption('session')?.secret;
    if (secret === undefined) {
      throw new PactError('INVALID_OPTION', {
        option: 'session.secret',
        reason: 'content signing without an explicit key requires the JWT ' +
          "session strategy's secret",
      });
    }
    const bytes = await hkdf(secret, { info: 'pact:content-sign' });
    this.__contentSignKey = Array.from(
      bytes,
      (b) => b.toString(16).padStart(2, '0'),
    ).join('');
    return this.__contentSignKey;
  }

  // Lazily-built once so every login failure path burns real pbkdf2
  // work — unknown identifiers and password-less users must cost the
  // same as a wrong password.
  private __dummyHash?: string;

  /** A lazily-built pbkdf2 hash burned on unknown-identifier logins so
   * account existence is not measurable from response timing. */
  private async __getDummyHash(): Promise<string> {
    this.__dummyHash ??= await this.__hashPassword(generateHexSecret(16));
    return this.__dummyHash;
  }

  /** The `hashPassword` hook, else crypt's PBKDF2 under the `password`
   * option — over the peppered password, marked `pepper$`, when a pepper
   * is set. */
  private async __hashPassword(password: string): Promise<string> {
    const hook = this._hooks.hashPassword;
    if (hook !== undefined) return await hook(password);
    const { iterations, hash, pepper } = this._getOption('password') ?? {};
    if (pepper === undefined) {
      return await pbkdf2Hash(password, { iterations, hash });
    }
    return PEPPER_PREFIX +
      await pbkdf2Hash(await this.__pepper(password), { iterations, hash });
  }

  /** HMAC key derived from `password.pepper`, built on first use. */
  private __pepperKey?: Promise<JsonWebKey>;

  /** HMAC-SHA-256 of `password` under the pepper's derived key, as hex. */
  private async __pepper(password: string): Promise<string> {
    this.__pepperKey ??= hkdf(this._getOption('password')!.pepper!, {
      info: PEPPER_INFO,
    }).then((raw) => ({ kty: 'oct', k: encodeBase64Url(raw) }));
    return await signHMAC(password, await this.__pepperKey);
  }

  /**
   * Store a minted session. With a saveSession hook the app store is
   * authoritative and the cache is a read-cache (type TTL). Without it
   * the session engine IS the store: write with the session's remaining
   * LIFETIME (not the read-cache TTL) and do NOT swallow failures — a
   * session that cannot be stored must not be handed out.
   */
  private async __storeSession(session: PactStoredSession): Promise<void> {
    const save = this._hooks.saveSession;
    if (save !== undefined) {
      await save(session);
      await this._cacheSet('session', session.id, session);
      return;
    }
    const engine = this.__caches.get('session');
    if (engine === undefined) {
      throw new PactError('MISSING_HOOK', {
        hook: 'saveSession (or a session cache TTL > 0)',
      });
    }
    // Clamp: cacher treats 0 as "never expire" and throws on negatives.
    const seconds = Math.max(
      1,
      Math.ceil((session.expiresAt.getTime() - Date.now()) / 1000),
    );
    await engine.set(session.id, encodeForCache(session), { expiry: seconds });
  }

  /**
   * Cache-only mode has no hook: the session engine IS authoritative.
   */
  private async __getSessionAuthoritative(
    id: string,
  ): Promise<PactStoredSession | null> {
    const hook = this._hooks.getSession;
    if (hook !== undefined) return await hook(id);
    return await this.__getSession(id);
  }

  /**
   * A fresh 6-digit email code: crypt's TOTP over a one-off random
   * secret. The secret is dropped; only a hash of the code is stored.
   */
  private async __newCode(): Promise<string> {
    return await generateTOTP(generateBase32Secret(20));
  }

  /**
   * Parse a `Date` or explicit-timezone ISO-8601 string into a valid
   * `Date`, or `null` for NaN, timezone-less strings, or corrupt values.
   */
  private __parseDate(raw: unknown): Date | null {
    const at = raw instanceof Date
      ? raw.getTime()
      : typeof raw === 'string' && ISO_TZ_DATE.test(raw)
      ? Date.parse(raw)
      : Number.NaN;
    return Number.isFinite(at) ? new Date(at) : null;
  }

  /**
   * A NaN or non-Date expiry (tampered/corrupt record) must count as
   * expired, not immortal or a raw TypeError: `NaN <= now` is false, so
   * the naive compare fails open. ISO-8601 strings with an explicit
   * timezone (`Z` or `±HH:MM`, e.g. from `JSON.stringify(Date)`) are
   * parsed defensively; timezone-less strings (such as SQL timestamps)
   * and unparseable values fail closed as expired.
   */
  private __sessionExpired(record: { expiresAt: Date }): boolean {
    const parsed = this.__parseDate(record.expiresAt);
    return parsed === null || parsed.getTime() <= Date.now();
  }

  /**
   * Evaluate a possibly tenant-scoped key against `grants`: the module half
   * must be declared, and its mask is {@link __maskFor}'s.
   */
  private __check(
    key: PactGrantKey<M>,
    permission: keyof B,
    grants: Readonly<Partial<Record<PactGrantKey<M>, bigint>>> | null,
  ): boolean {
    return this.__evaluate(
      splitGrantKey(key).module as M,
      permission,
      this.__maskFor(grants, key),
    );
  }

  /** Everything `grants` allow under one key: the global grants of its
   * module, and its tenant's own. */
  private __maskFor(
    grants: Readonly<Partial<Record<PactGrantKey<M>, bigint>>> | null,
    key: string,
  ): bigint {
    const { tenant, module } = splitGrantKey(key);
    const global = this.__grantOf(grants, module) |
      this.__grantOf(grants, `${TENANT_SEP}${module}`);
    return tenant === ''
      ? global
      : global | this.__grantOf(grants, `${tenant}${TENANT_SEP}${module}`);
  }

  /**
   * The grants under which a check passes exactly when it passes under `a`
   * and under `b`. A global grant on one side meets a tenant grant on the
   * other, so every tenant either side names is worked out with both sides'
   * global grants, not entry by entry.
   */
  private __commonGrants(
    a: PactPrincipal<M>['grants'],
    b: PactPrincipal<M>['grants'],
  ): PactPrincipal<M>['grants'] {
    const common = new Map<string, bigint>();
    for (const key of [...Object.keys(a), ...Object.keys(b)]) {
      const mask = this.__maskFor(a, key) & this.__maskFor(b, key);
      const { tenant, module } = splitGrantKey(key);
      if (mask !== 0n) common.set(tenant === '' ? module : key, mask);
    }
    return Object.fromEntries(common) as PactPrincipal<M>['grants'];
  }

  /**
   * Effective mask for one grant key — own keys only (a prototype-chain
   * name like 'constructor' must not resolve to a Function), bigints
   * only, and negative masks clamp to 0n: a sign bug in app grant
   * composition must never become all-access (-1n & bit is true for
   * every bit).
   */
  private __grantOf(
    grants: Readonly<Partial<Record<PactGrantKey<M>, bigint>>> | null,
    key: string,
  ): bigint {
    if (grants === null || !Object.hasOwn(grants, key)) {
      return 0n;
    }
    const mask = grants[key as PactGrantKey<M>];
    return typeof mask === 'bigint' && mask > 0n ? mask : 0n;
  }

  /**
   * The sync mask-level evaluation both public checks share. Throws only
   * on definition misuse (unknown module/permission, permission outside
   * the module's ceiling) — `grants` is the sole request-time input, so
   * a throw here is a programming error, never a denial. Lookups are
   * own-key guarded: bits/moduleMasks are plain objects, so a request-
   * derived name like 'constructor' would otherwise resolve to an
   * inherited Function and crash the & below as a raw TypeError.
   */
  private __evaluate(
    module: M,
    permission: keyof B,
    grants: bigint,
  ): boolean {
    const moduleMask = Object.hasOwn(this.moduleMasks, module)
      ? this.moduleMasks[module]
      : undefined;
    if (moduleMask === undefined) {
      throw new PactError('UNKNOWN_MODULE', { module });
    }
    // B[keyof B] loses its bigint-ness once narrowed (B[keyof B] & {}), which
    // breaks the & operator below — pin the lookup type instead.
    const permissionBit = Object.hasOwn(this.bits, permission)
      ? this.bits[permission] as bigint | undefined
      : undefined;
    if (permissionBit === undefined) {
      throw new PactError('UNKNOWN_PERMISSION', {
        permission: String(permission),
      });
    }
    if ((moduleMask & permissionBit) === 0n) {
      throw new PactError('PERMISSION_NOT_IN_MODULE', {
        permission: String(permission),
        module,
      });
    }
    return (grants & permissionBit) !== 0n;
  }

  /**
   * Session group: the shared ttl shape plus the JWT-strategy fields.
   */
  private __validateSessionOption(
    value: NonNullable<PactOptions['session']>,
  ): void {
    this.__validateTtlGroup('session', value);
    if (
      value.strategy !== undefined && value.strategy !== 'OPAQUE' &&
      value.strategy !== 'JWT'
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'session.strategy',
        reason: "must be 'OPAQUE' or 'JWT'",
      });
    }
    if (
      value.strategy === 'JWT' && value.signing === undefined &&
      (typeof value.secret !== 'string' || value.secret.length < 32)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'session.secret',
        reason:
          'the JWT strategy requires a signing secret of at least 32 characters',
      });
    }
    if (value.signing !== undefined) {
      if (value.strategy !== 'JWT') {
        throw new PactError('INVALID_OPTION', {
          option: 'session.signing',
          reason: "signs JWT-strategy tokens and requires strategy 'JWT'",
        });
      }
      validateSessionSigning(value.signing);
      // Optional beside signing, but content signing still keys off it.
      if (
        value.secret !== undefined &&
        (typeof value.secret !== 'string' || value.secret.length < 32)
      ) {
        throw new PactError('INVALID_OPTION', {
          option: 'session.secret',
          reason: 'when set beside signing, must be at least 32 characters',
        });
      }
    }
    if (value.refresh !== undefined) {
      this.__validateTtlGroup('session.refresh', value.refresh);
      const grace = value.refresh.grace;
      if (
        grace !== undefined &&
        (typeof grace !== 'number' || !Number.isInteger(grace) || grace < 0 ||
          grace > 3600)
      ) {
        throw new PactError('INVALID_OPTION', {
          option: 'session.refresh.grace',
          reason: 'must be an integer number of seconds between 0 and 3600',
        });
      }
    }
  }

  /**
   * Shared shape check for the { ttl?: minutes } option groups.
   */
  private __validatePasswordOption(
    value: NonNullable<PactOptions['password']>,
  ): void {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new PactError('INVALID_OPTION', {
        option: 'password',
        reason: 'must be an object',
      });
    }
    if (
      this._hooks.hashPassword !== undefined ||
      this._hooks.verifyPassword !== undefined
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'password',
        reason: 'has no effect with the hashPassword/verifyPassword hooks; ' +
          'set the hash settings inside the hooks instead',
      });
    }
    const { iterations, hash, pepper } = value;
    if (
      pepper !== undefined &&
      (typeof pepper !== 'string' || pepper.length < MIN_PEPPER_LENGTH)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'password.pepper',
        reason: `must be a string of at least ${MIN_PEPPER_LENGTH} characters`,
      });
    }
    if (
      iterations !== undefined &&
      (!Number.isInteger(iterations) || iterations < 1)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'password.iterations',
        reason: 'must be a positive integer',
      });
    }
    if (hash !== undefined && !PBKDF2_HASHES.has(hash)) {
      throw new PactError('INVALID_OPTION', {
        option: 'password.hash',
        reason: "must be 'SHA-256', 'SHA-384' or 'SHA-512'",
      });
    }
  }

  private __validateMfaOption(value: NonNullable<PactOptions['mfa']>): void {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new PactError('INVALID_OPTION', {
        option: 'mfa',
        reason: 'must be an object',
      });
    }
    const { maxAttempts, window } = value;
    if (
      maxAttempts !== undefined &&
      (!Number.isInteger(maxAttempts) || maxAttempts < 0)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'mfa.maxAttempts',
        reason: 'must be a non-negative integer (0 turns the limit off)',
      });
    }
    if (
      window !== undefined &&
      (!Number.isInteger(window) || window < 1 || window > MAX_TTL_MINUTES)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'mfa.window',
        reason: 'must be an integer number of minutes between 1 and ' +
          `${MAX_TTL_MINUTES} (30 days)`,
      });
    }
  }

  /** A limit read as on or off by truthiness would turn 'false' into on and
   * 0 into off. */
  private __validateOwnerLimitOption(
    value: NonNullable<PactOptions['ownerLimit']>,
  ): void {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new PactError('INVALID_OPTION', {
        option: 'ownerLimit',
        reason: 'must be an object',
      });
    }
    for (const kind of ['keys', 'tokens'] as const) {
      if (value[kind] !== undefined && typeof value[kind] !== 'boolean') {
        throw new PactError('INVALID_OPTION', {
          option: `ownerLimit.${kind}`,
          reason: 'must be a boolean',
        });
      }
    }
  }

  private __validateTtlGroup(option: string, value: { ttl?: number }): void {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new PactError('INVALID_OPTION', {
        option,
        reason: 'must be an object',
      });
    }
    const ttl = value.ttl;
    if (
      ttl !== undefined &&
      (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 ||
        ttl > MAX_TTL_MINUTES)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: `${option}.ttl`,
        reason: 'must be an integer number of minutes between 1 and ' +
          `${MAX_TTL_MINUTES} (30 days)`,
      });
    }
  }

  /**
   * Well-formedness only (split from _processOption for readability);
   * engine existence and engine-option validity stay with Cacher, whose
   * rejection the constructor wraps as CACHE_INIT_FAILED.
   */
  private __validateCacheOption(cfg: PactCacheConfig): void {
    if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
      throw new PactError('INVALID_OPTION', {
        option: 'cache',
        reason: 'must be a PactCacheConfig object',
      });
    }
    if (
      cfg.engine !== undefined &&
      (typeof cfg.engine !== 'string' || cfg.engine.trim() === '')
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'cache.engine',
        reason: 'must be a non-empty string',
      });
    }
    if (
      cfg.options !== undefined &&
      (cfg.options === null || typeof cfg.options !== 'object' ||
        Array.isArray(cfg.options))
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'cache.options',
        reason: 'must be a CacherOptions object',
      });
    }
    if (
      cfg.ttl !== undefined &&
      (cfg.ttl === null || typeof cfg.ttl !== 'object' ||
        Array.isArray(cfg.ttl))
    ) {
      throw new PactError('INVALID_OPTION', {
        option: 'cache.ttl',
        reason: 'must be a record of cache type to minutes',
      });
    }
    for (const [type, minutes] of Object.entries(cfg.ttl ?? {})) {
      if (!PACT_CACHE_TYPES.has(type)) {
        throw new PactError('INVALID_OPTION', {
          option: 'cache.ttl',
          reason: `unknown cache type '${type}'`,
        });
      }
      if (
        typeof minutes !== 'number' || !Number.isInteger(minutes) ||
        minutes < 0 || minutes > MAX_TTL_MINUTES
      ) {
        throw new PactError('INVALID_OPTION', {
          option: `cache.ttl.${type}`,
          reason: 'must be an integer number of minutes between 0 and ' +
            `${MAX_TTL_MINUTES} (30 days)`,
        });
      }
    }
  }

  /**
   * Bits are atomic capabilities: each must be a distinct single positive
   * bit. Combinations live in grants (a grant is a mask), never in the
   * definition — the single-bit invariant is what keeps every `& bit`
   * check exact (any-of vs all-of cannot diverge on one bit). A zero bit
   * can never be granted; a shared bit makes two permissions
   * indistinguishable (grant one = grant both).
   */
  private __validateBits(): void {
    const seen = new Map<bigint, string>();
    for (const [name, bit] of Object.entries(this.bits)) {
      if (bit <= 0n) {
        throw new PactError('INVALID_BIT', { permission: name, bit });
      }
      if ((bit & (bit - 1n)) !== 0n) {
        throw new PactError('COMPOSITE_BIT', { permission: name, bit });
      }
      const dup = seen.get(bit);
      if (dup !== undefined) {
        throw new PactError('DUPLICATE_BIT', {
          existing: dup,
          permission: name,
          bit,
        });
      }
      seen.set(bit, name);
    }
  }

  /**
   * Validation IS resolution: an unknown permission name throws while
   * building the masks, so no separate validation pass exists to drift out
   * of sync. Unknown modules cannot exist — the keys ARE the modules.
   * A module name may not contain '::', which would make a tenant-scoped
   * grant key ambiguous.
   */
  private __resolveModuleMasks(
    modulePermissions: ModulePermissions<B>,
  ): Partial<Record<M, bigint>> {
    // Null prototype: a module literally named '__proto__' must become
    // an own key, not a silent prototype swap.
    const masks: Partial<Record<M, bigint>> = Object.create(null);
    for (const [module, permissions] of Object.entries(modulePermissions)) {
      if (module.includes(TENANT_SEP)) {
        throw new PactError('INVALID_OPTION', {
          option: 'modulePermissions',
          reason: `module '${module}' must not contain '::' (tenant separator)`,
        });
      }
      let mask = 0n;
      for (const permission of permissions) {
        const bit = Object.hasOwn(this.bits, permission)
          ? this.bits[permission]
          : undefined;
        if (bit === undefined) {
          throw new PactError('UNKNOWN_PERMISSION', {
            permission: String(permission),
            module,
          });
        }
        mask |= bit;
      }
      masks[module as M] = mask;
    }
    return masks;
  }
}
