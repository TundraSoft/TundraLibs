/**
 * @fileoverview `createPactMiddleware(pact, options)` — the framework-neutral
 * factory every adapter wraps: one options bag, one challenge, and the two
 * halves as pure functions over a request view and an auth context. An
 * adapter for any stack is a few lines mapping a verdict to its response.
 *
 * @module
 */
import type { Pact } from '../Pact.ts';
import type {
  PactAuthContext,
  PactCredential,
  PermissionBits,
} from '../types/mod.ts';
import { PactError } from '../errors/mod.ts';
import type {
  PactMiddlewareConfig,
  PactMiddlewareCore,
  PactMiddlewareDenial,
  PactMiddlewareOptions,
  PactMiddlewareRequest,
  PactMiddlewareResponder,
} from './types/mod.ts';
import {
  failureResponse,
  hasBody,
  isFreshTimestamp,
  queryOf,
  readCarrier,
  requestPayload,
  resolveOptions,
  signedCredential,
} from './shared.ts';
import { contentDigest } from './template.ts';
import { resourceAt } from './resources.ts';
// The file, not the barrel: the middleware needs nothing else from there.
import { isQuotable } from '../oauth/server/resourceMetadata.ts';

/** The scheme words a `WWW-Authenticate` challenge uses. */
const CHALLENGE_NAME = {
  BEARER: 'Bearer',
  BASIC: 'Basic',
  APIKEY: 'ApiKey',
  HMAC: 'HMAC',
  SIGNATURE: 'Signature',
  OAUTH: 'Bearer',
} as const;
const JOSE = 'application/jose';
/** Longest nonce accepted: room for any random token, not for a payload. */
const MAX_NONCE_LENGTH = 128;
const DECODER = new TextDecoder();

/** The same view with `body()` read once, however many features need it. */
function memoBody(req: PactMiddlewareRequest): PactMiddlewareRequest {
  const read = req.body;
  if (read === undefined) return req;
  let pending: Promise<Uint8Array | string | null> | undefined;
  return {
    method: req.method,
    path: req.path,
    query: req.query,
    authority: req.authority,
    scheme: req.scheme,
    header: (name) => req.header(name),
    body: () => pending ??= read.call(req),
  };
}

/** The media type of a header value, without parameters, lowercased. */
function mediaType(value: string | null): string {
  return (value ?? '').split(';', 1)[0]!.trim().toLowerCase();
}

/**
 * Build the neutral core over one instance and one options bag. The
 * adapters (`expressPact`, `fastifyPact`, `oakPact`, `honoPact`) are
 * thin glue over this; use it directly for any other framework.
 *
 * @example
 * ```ts ignore
 * const core = createPactMiddleware(pact, { optional: true });
 * async function myAuth(req: MyRequest, res: MyResponse, pass: () => void) {
 *   const verdict = await core.authenticate({
 *     method: req.method, path: req.pathname, header: (n) => req.headers.get(n),
 *   });
 *   if (!verdict.ok) return res.send(verdict.denial.status, verdict.denial.body, verdict.denial.headers);
 *   req.auth = verdict.auth;
 *   pass();
 * }
 * ```
 *
 * @throws {PactError} INVALID_OPTION when a carrier, template or `oauth`
 *   option is malformed; UNKNOWN_MODULE / PERMISSION_NOT_IN_MODULE from
 *   `authorize()` when the module or permission is not in the instance's
 *   catalog — at the call site, not on the first request.
 */
export function createPactMiddleware<
  B extends PermissionBits,
  M extends string,
>(
  pact: Pact<B, M>,
  options: PactMiddlewareOptions = {},
): PactMiddlewareCore<B, M> {
  const config = resolveOptions(options);
  const signsNonce = config.hmac.template.keys.includes('x-nonce');
  const realm = options.realm === undefined
    ? []
    : [`realm="${options.realm.replace(/["\\]/g, '')}"`];

  /** One challenge (RFC 7235). */
  const challengeOf = (
    scheme: PactCredential['scheme'],
    params: readonly string[] = [],
  ): string => {
    const all = [...realm, ...params].join(', ');
    return all === ''
      ? CHALLENGE_NAME[scheme]
      : `${CHALLENGE_NAME[scheme]} ${all}`;
  };
  const schemes = [...config.schemes];
  const challenge = schemes.map((s) => challengeOf(s)).join(', ');

  /** What an `oauth` resource sends: the metadata document first, so an
   * OAuth client finds it before any other scheme. */
  const challengeAt = (
    resource: PactMiddlewareConfig['oauth'][number],
    details: { error?: string; scopes?: readonly string[] },
  ): string => {
    const scope = (details.scopes ?? resource.scopes).filter(isQuotable)
      .join(' ');
    const scopes = scope === '' ? [] : [`scope="${scope}"`];
    const metadata = `resource_metadata="${resource.metadataUrl}"`;
    if (details.error === 'insufficient_scope') {
      return challengeOf('OAUTH', [
        'error="insufficient_scope"',
        ...scopes,
        metadata,
      ]);
    }
    const error = details.error === 'invalid_token'
      ? ['error="invalid_token"']
      : [];
    return [
      challengeOf('OAUTH', [metadata, ...scopes, ...error]),
      ...schemes.filter((s) => s !== 'BEARER').map((s) => challengeOf(s)),
    ].join(', ');
  };
  const challengeFor: PactMiddlewareCore<B, M>['challengeFor'] = (
    req,
    details = {},
  ) => {
    const resource = resourceAt(req, config.oauth);
    return resource ? challengeAt(resource, details) : challenge;
  };

  const challengeHeader = (value: string): Readonly<Record<string, string>> =>
    options.challenge === false || value === ''
      ? {}
      : { 'www-authenticate': value };
  /** Both ways to refuse, given the challenge a 401 carries. */
  const denials = (challenged: () => string) => {
    const deny = (
      status: PactMiddlewareDenial['status'],
      error: string,
    ): PactMiddlewareDenial => ({
      status,
      body: { error },
      headers: status === 401 ? challengeHeader(challenged()) : {},
    });
    const denyFrom = (error: unknown): PactMiddlewareDenial => {
      const failure = failureResponse(error);
      if (failure === null) throw error; // not pact's — the framework's error path
      return deny(
        failure.status as PactMiddlewareDenial['status'],
        failure.body.error,
      );
    };
    return { deny, denyFrom };
  };

  /** The headers of a 403: for an access token, the scopes to ask for. */
  const stepUp = async (
    auth: PactAuthContext<M, B>,
    module: M,
    permission: string,
  ): Promise<Readonly<Record<string, string>>> => {
    const resource = config.oauth.find(({ url }) =>
      url === auth.token?.resource
    );
    if (resource === undefined) return {};
    const needed = await options.oauth?.scopesFor?.(auth, module, permission);
    const scopes = (needed ?? []).filter(isQuotable);
    return scopes.length === 0 ? {} : challengeHeader(
      challengeAt(resource, { error: 'insufficient_scope', scopes }),
    );
  };

  /** Sign and/or encrypt the finished response for one key-bound caller. */
  const responder = (
    keyId: string,
    signs: boolean,
    encrypts: boolean,
    req: PactMiddlewareRequest,
  ): PactMiddlewareResponder =>
  async (res) => {
    const headers: Record<string, string> = {};
    let body = res.body;
    let patched: string | undefined;
    if (
      encrypts && config.encryption !== null && body !== null && body.length > 0
    ) {
      patched = await pact.encryptFor(keyId, body, {
        enc: config.encryption.enc,
      });
      body = patched;
      headers['content-type'] = JOSE;
    }
    if (signs && config.hmac.response !== null) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = req.header(config.hmac.nonceHeader);
      const digest = await contentDigest(body);
      const payload = config.hmac.response.render((key) => {
        switch (key) {
          case '@status':
            return String(res.status);
          case '@method':
            return req.method.toUpperCase();
          case '@path':
            return req.path;
          case '@query':
            return queryOf(req);
          case 'x-timestamp':
            return timestamp;
          case 'x-nonce':
            return nonce ?? '';
          case 'x-key-id':
            return keyId;
          case 'content-digest':
            return digest;
          default:
            return ''; // unreachable: response keys are validated at boot
        }
      });
      headers[config.hmac.timestampHeader] = timestamp;
      headers[config.hmac.signatureHeader] = await pact.signFor(
        keyId,
        payload,
        { algorithm: config.hmac.algorithm },
      );
      if (nonce !== null) headers[config.hmac.nonceHeader] = nonce;
    }
    return patched === undefined ? { headers } : { headers, body: patched };
  };

  /**
   * Open an encrypted request payload for a key-bound caller: the
   * plaintext, `undefined` when none arrived, or a denial.
   */
  const openPayload = async (
    keyId: string,
    req: PactMiddlewareRequest,
    { deny, denyFrom }: ReturnType<typeof denials>,
  ): Promise<Uint8Array | undefined | { denial: PactMiddlewareDenial }> => {
    if (config.encryption === null) return undefined;
    const raw = await req.body?.() ?? null;
    if (!hasBody(req, raw)) return undefined;
    if (mediaType(req.header('content-type')) !== JOSE) {
      return config.encryption.required
        ? { denial: deny(400, 'ENCRYPTION_INVALID') }
        : undefined;
    }
    if (raw === null) {
      // The adapter cannot see a JOSE body: nothing to decrypt with.
      return { denial: deny(400, 'ENCRYPTION_INVALID') };
    }
    const jwe = typeof raw === 'string' ? raw : DECODER.decode(raw);
    try {
      return await pact.decryptFor(keyId, jwe.trim(), {
        enc: [config.encryption.enc],
      });
    } catch (error) {
      return { denial: denyFrom(error) };
    }
  };

  return {
    challenge,
    challengeFor,
    resourceOf: (req) => {
      const resource = resourceAt(req, config.oauth);
      return resource && resource.url;
    },
    async authenticate(incoming) {
      const req = memoBody(incoming);
      const carrier = readCarrier(req, config);
      const refused = denials(() =>
        challengeFor(
          req,
          carrier?.kind === 'credential' &&
            carrier.credential.scheme === 'OAUTH'
            ? { error: 'invalid_token' }
            : {},
        )
      );
      const { deny, denyFrom } = refused;
      if (carrier === null) {
        if (options.optional === true) return { ok: true, auth: undefined };
        return { ok: false, denial: deny(401, 'NO_CREDENTIALS') };
      }
      // Freshness is checked before the body is digested, so a stale or
      // forged signed request costs no hashing and no key lookup.
      if (
        carrier.kind === 'signed' &&
        !isFreshTimestamp(
          req.header(config.hmac.timestampHeader),
          config.hmac.maxSkew,
        )
      ) {
        return { ok: false, denial: deny(401, 'STALE_TIMESTAMP') };
      }
      // A signed nonce makes each request single-use; an unsigned one
      // could be rewritten by whoever replays it, so it is only echoed.
      const nonce = carrier.kind === 'signed' && signsNonce
        ? req.header(config.hmac.nonceHeader) ?? ''
        : null;
      if (nonce !== null && (nonce === '' || nonce.length > MAX_NONCE_LENGTH)) {
        return { ok: false, denial: deny(401, 'INVALID_NONCE') };
      }
      let credential: PactCredential;
      if (carrier.kind === 'credential') {
        credential = carrier.credential;
      } else {
        const payload = await requestPayload(req, config);
        if (payload === null) {
          return { ok: false, denial: deny(401, 'INVALID_CREDENTIALS') };
        }
        credential = signedCredential(carrier, payload, config);
      }
      let auth: PactAuthContext<M, B>;
      try {
        auth = await pact.authenticate(credential);
      } catch (error) {
        return { ok: false, denial: denyFrom(error) };
      }
      if (
        credential.scheme !== 'APIKEY' && credential.scheme !== 'HMAC' &&
        credential.scheme !== 'SIGNATURE'
      ) {
        return { ok: true, auth };
      }
      const keyId = credential.keyId;
      // Claimed only once the signature holds, so a forged request cannot
      // spend a nonce. The window covers every timestamp still accepted.
      // Keyed by the resolved principal, not the id as sent, so no
      // spelling of the key id gets a fresh nonce space.
      if (
        nonce !== null &&
        !(await pact.claimNonce(
          auth.principal.id,
          nonce,
          2 * config.hmac.maxSkew,
        ))
      ) {
        return { ok: false, denial: deny(401, 'NONCE_REUSED') };
      }
      // pact holds no shared secret for a signing key: nothing to open
      // the payload with or to sign and encrypt the response with.
      if (credential.scheme === 'SIGNATURE') return { ok: true, auth };
      const opened = await openPayload(keyId, req, refused);
      if (opened !== undefined && !(opened instanceof Uint8Array)) {
        return { ok: false, denial: opened.denial };
      }
      const signs = credential.scheme === 'HMAC' &&
        config.hmac.response !== null;
      // The response is encrypted for callers who showed they can read
      // one: they sent a JWE, asked for one, or the deployment demands it.
      const encrypts = config.encryption !== null &&
        (opened !== undefined || config.encryption.required ||
          mediaType(req.header('accept')) === JOSE);
      const respond = signs || encrypts
        ? responder(keyId, signs, encrypts, req)
        : undefined;
      return {
        ok: true,
        auth,
        ...(opened === undefined ? {} : { body: opened }),
        ...(respond === undefined ? {} : { respond }),
      };
    },
    authorize(module, permission) {
      // getModulePermissions throws UNKNOWN_MODULE itself; the ceiling
      // check is ours. Both at build time — a typo is a boot error.
      if (!pact.getModulePermissions(module).includes(permission)) {
        throw new PactError('PERMISSION_NOT_IN_MODULE', { permission, module });
      }
      return async (auth, req) => {
        const { deny, denyFrom } = denials(() =>
          req === undefined ? challenge : challengeFor(req)
        );
        if (auth === undefined) return deny(401, 'NO_CREDENTIALS');
        try {
          await auth.principal.assert(module, permission);
          return undefined;
        } catch (error) {
          const denial = denyFrom(error);
          return denial.status === 403
            ? { ...denial, headers: await stepUp(auth, module, permission) }
            : denial;
        }
      };
    },
  };
}
