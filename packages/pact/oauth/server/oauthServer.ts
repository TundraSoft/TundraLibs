/**
 * @fileoverview The OAuth 2.1 sign-in server: it checks requests to connect,
 * exchanges codes and refresh tokens, and revokes. Routes, pages, storage
 * and what a scope means stay with the app.
 *
 * @module
 */
import { sha256 } from '@tundralibs/crypt/digest';
import { constantTimeEqual } from '@tundralibs/crypt/OTP';
import { PactError } from '../../errors/mod.ts';
import type { Pact } from '../../Pact.ts';
import { parseStoredDate } from '../../storedDate.ts';
import type {
  PactOAuthServer,
  PactOAuthServerClient,
  PactOAuthServerHooks,
  PactOAuthServerOptions,
  PactOAuthServerReply,
  PactStoredOAuthConnection,
  PermissionBits,
} from '../../types/mod.ts';
import { isRegistered, withAnswer } from './redirects.ts';
import {
  checkScopes,
  isQuotable,
  LOOPBACK_HOSTS,
  parseAddress,
  readAddress,
} from './resourceMetadata.ts';
import { parseIssuer } from './serverMetadata.ts';

/** Seconds a code lives. */
const CODE_TTL = 60;

/** The longest a token may live or a connection stay unused: one year. */
const MAX_TTL_MINUTES = 525_600;

/** As for `session.refresh.grace`. */
const MAX_GRACE_SECONDS = 3600;

/** RFC 6749, appendix A.1. */
const CLIENT_ID = /^[\x20-\x7e]+$/;

/** RFC 7636: the verifier, and the sha-256 of one in base64url. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

const BASIC = /^basic +([a-z0-9+/]+=*) *$/i;

/** A refresh token ends in its family. */
const FAMILY = /\.([0-9a-f]{64})$/;

const CLIENT_AUTH = ['client_secret_basic', 'client_secret_post', 'none'];

const HOOKS = [
  'getClient',
  'saveCode',
  'consumeCode',
  'saveConnection',
  'getConnection',
  'rotateConnection',
  'deleteConnection',
  'saveAccessToken',
  'getAccessToken',
] as const satisfies readonly (keyof PactOAuthServerHooks)[];

/** A request that breaks the protocol. Thrown in this file, never out of it. */
class Refusal {
  constructor(readonly error: string, readonly description: string) {}
}

/** One parameter; an empty one was not sent (OAuth 2.1, section 3.1). */
function only(params: URLSearchParams, name: string): string | undefined {
  const values = params.getAll(name);
  if (values.length > 1) {
    throw new Refusal(
      name === 'resource' ? 'invalid_target' : 'invalid_request',
      `${name} must not be repeated`,
    );
  }
  return values[0] || undefined;
}

function required(params: URLSearchParams, name: string): string {
  const value = only(params, name);
  if (value === undefined) {
    throw new Refusal('invalid_request', `${name} is required`);
  }
  return value;
}

function scopesIn(params: URLSearchParams): string[] {
  const scopes = only(params, 'scope')?.split(' ') ?? [];
  if (!scopes.every(isQuotable)) {
    throw new Refusal('invalid_scope', 'scope is malformed');
  }
  return [...new Set(scopes)];
}

/** Scheme and host in lower case, and without one trailing slash. */
function resourceKey(address: string): string {
  return address
    .replace(/^[^:]+:\/\/[^/?#]*/, (origin) => origin.toLowerCase())
    .replace(/\/$/, '');
}

/** Whether a client is named by an address: it is public by definition. */
const isAddress = (id: string): boolean => id.startsWith('https://');

const invalidGrant = (): Refusal =>
  new Refusal('invalid_grant', 'the code or token is not valid');

/** RFC 6749 section 2.3.1: each half is form-encoded before base64. */
function readBasic(header: string): { id: string; secret: string } | null {
  try {
    const pair = atob(BASIC.exec(header)?.[1] ?? '');
    const colon = pair.indexOf(':');
    if (colon < 0) return null;
    const decode = (half: string) =>
      decodeURIComponent(half.replaceAll('+', ' '));
    return {
      id: decode(pair.slice(0, colon)),
      secret: decode(pair.slice(colon + 1)),
    };
  } catch {
    return null;
  }
}

/** Only who made the request knows both halves, so only they can end it. */
const familyOf = (code: string, verifier: string): Promise<string> =>
  sha256(`pact-oauth-family:${code} ${verifier}`);

const connectionIdOf = (family: string): Promise<string> =>
  sha256(`pact-oauth-connection:${family}`);

function wholeNumber(
  option: 'accessTtl' | 'refreshTtl' | 'refreshGrace',
  value: number,
  min: number,
  max: number,
): number {
  if (Number.isInteger(value) && value >= min && value <= max) return value;
  throw new PactError('INVALID_OPTION', {
    option,
    reason: `must be a whole number between ${min} and ${max}`,
  });
}

function reply(status: number, body: object): PactOAuthServerReply {
  return {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

/**
 * An OAuth 2.1 sign-in server over a {@link Pact}. Tokens it issues are
 * accepted by the same pact, or any other with the same `getAccessToken`
 * hook.
 *
 * @example
 * ```ts
 * import type { Pact } from '@tundralibs/pact';
 * import { oauthServer } from '@tundralibs/pact/oauth/server';
 * import type { PactOAuthServerHooks } from '@tundralibs/pact/types';
 *
 * declare const pact: Pact<{ READ: 1n }, 'POST'>;
 * declare const hooks: PactOAuthServerHooks;
 *
 * const ai = oauthServer(pact, {
 *   issuer: 'https://console.example.com',
 *   resources: ['https://api.example.com/mcp'],
 *   hooks,
 * });
 *
 * // POST /oauth/token
 * export async function token(request: Request): Promise<Response> {
 *   const reply = await ai.token(
 *     await request.text(),
 *     request.headers.get('authorization'),
 *   );
 *   return new Response(reply.body, reply);
 * }
 * ```
 *
 * @throws {PactError} INVALID_OPTION for an option that is malformed;
 *   MISSING_HOOK for a hook that is absent.
 */
export function oauthServer<B extends PermissionBits, M extends string>(
  pact: Pact<B, M>,
  options: PactOAuthServerOptions,
): PactOAuthServer {
  const { endpoints = {}, hooks, issuer, scopes: advertised = [] } = options;
  parseIssuer(issuer);
  const base = issuer.replace(/\/$/, '');
  const {
    authorize: authorizeUrl = `${base}/oauth/authorize`,
    token: tokenUrl = `${base}/oauth/token`,
    revoke: revokeUrl = `${base}/oauth/revoke`,
  } = endpoints;
  parseAddress('endpoints.authorize', authorizeUrl);
  parseAddress('endpoints.token', tokenUrl);
  parseAddress('endpoints.revoke', revokeUrl);
  checkScopes('scopes', advertised);
  const accessTtl = wholeNumber(
    'accessTtl',
    options.accessTtl ?? 60,
    1,
    MAX_TTL_MINUTES,
  );
  const refreshTtl = wholeNumber(
    'refreshTtl',
    options.refreshTtl ?? Math.max(43_200, accessTtl),
    accessTtl,
    MAX_TTL_MINUTES,
  );
  const refreshGrace = wholeNumber(
    'refreshGrace',
    options.refreshGrace ?? 0,
    0,
    MAX_GRACE_SECONDS,
  );
  const resources = new Map<string, string>();
  options.resources.forEach((resource, i) => {
    parseAddress(`resources[${i}]`, resource);
    const key = resourceKey(resource);
    if (resources.has(key)) {
      throw new PactError('INVALID_OPTION', {
        option: `resources[${i}]`,
        reason: 'is the same address as an earlier one',
      });
    }
    resources.set(key, resource);
  });
  if (resources.size === 0) {
    throw new PactError('INVALID_OPTION', {
      option: 'resources',
      reason: 'at least one address is required',
    });
  }
  for (const hook of HOOKS) {
    if (typeof hooks?.[hook] !== 'function') {
      throw new PactError('MISSING_HOOK', { hook });
    }
  }

  /** The configured spelling of the resource `asked` names. */
  const resourceFor = (asked: string | undefined): string => {
    const resource = asked !== undefined
      ? resources.get(resourceKey(asked))
      : resources.size === 1
      ? [...resources.values()][0]
      : undefined;
    if (resource === undefined) {
      throw new Refusal(
        'invalid_target',
        'resource must be an address this server issues tokens for',
      );
    }
    return resource;
  };

  /** Refuse a request that names another resource than the one approved, or
   * one approved for an address that is no longer configured. */
  const requireResource = (params: URLSearchParams, approved: string): void => {
    if (resourceFor(only(params, 'resource') ?? approved) !== approved) {
      throw new Refusal('invalid_target', 'resource is not the approved one');
    }
  };

  const isActivePerson = async (userId: string): Promise<boolean> =>
    // Keys and tokens have ids too.
    (await pact.principalOf(userId))?.kind === 'USER';

  const findClient = async (
    id: string,
  ): Promise<PactOAuthServerClient | null> => {
    if (!CLIENT_ID.test(id) || (isAddress(id) && readAddress(id) === null)) {
      return null;
    }
    const client = await hooks.getClient(id);
    if (client?.id !== id) return null;
    if (isAddress(id) && (client.secretHash ?? null) !== null) {
      throw new PactError('INVALID_OPTION', {
        option: 'hooks.getClient',
        reason: 'returned a secretHash for a client whose id is an https:// ' +
          'address; such a client is public and is never asked for a secret',
      });
    }
    return client;
  };

  /** Who asks, and the address they may be answered at. */
  const identify = async (params: URLSearchParams) => {
    const client = await findClient(required(params, 'client_id'));
    if (client === null) {
      throw new Refusal('invalid_client', 'the client is not known');
    }
    const { id, redirectUris } = client;
    const asked = only(params, 'redirect_uri') ??
      (redirectUris.length === 1 && !isAddress(id)
        ? redirectUris[0]
        : undefined);
    if (asked === undefined) {
      throw new Refusal('invalid_request', 'redirect_uri is required');
    }
    if (!isRegistered(redirectUris, asked)) {
      throw new Refusal(
        'invalid_request',
        'redirect_uri is not one the client may use',
      );
    }
    return { client, redirectUri: asked };
  };

  const inspect = (params: URLSearchParams) => {
    only(params, 'state');
    if (required(params, 'response_type') !== 'code') {
      throw new Refusal(
        'unsupported_response_type',
        "response_type must be 'code'",
      );
    }
    const codeChallenge = required(params, 'code_challenge');
    if (only(params, 'code_challenge_method') !== 'S256') {
      throw new Refusal(
        'invalid_request',
        "code_challenge_method must be 'S256'",
      );
    }
    if (!CHALLENGE.test(codeChallenge)) {
      throw new Refusal('invalid_request', 'code_challenge is malformed');
    }
    return {
      codeChallenge,
      resource: resourceFor(only(params, 'resource')),
      scopes: scopesIn(params),
    };
  };

  /** The whole check. An address to answer at exists only once the client and
   * its redirect address are known to belong together. */
  const check = async (query: string | URLSearchParams) => {
    const params = new URLSearchParams(query);
    const states = params.getAll('state');
    const state = states.length === 1 ? states[0] || undefined : undefined;
    let answer:
      | ((result: { code: string } | { error: string }) => string)
      | undefined;
    try {
      const { client, redirectUri } = await identify(params);
      answer = (result) =>
        withAnswer(redirectUri, { ...result, state, iss: issuer });
      return {
        ok: true as const,
        answer,
        client,
        redirectUri,
        ...inspect(params),
      };
    } catch (refusal) {
      if (!(refusal instanceof Refusal)) throw refusal;
      const { error, description } = refusal;
      return {
        ok: false as const,
        error,
        description,
        ...(answer === undefined ? {} : { returnUrl: answer({ error }) }),
      };
    }
  };

  /** {@link check}, for a request the app already showed as valid. */
  const requireValid = async (query: string | URLSearchParams) => {
    const request = await check(query);
    if (request.ok) return request;
    throw new PactError('OAUTH_REQUEST_INVALID', {
      error: request.error,
      reason: request.description,
    });
  };

  /** The id of the client that sent a form, once it proved who it is. */
  const authenticate = async (
    params: URLSearchParams,
    header: string | null | undefined,
  ): Promise<string> => {
    const refused = new Refusal(
      'invalid_client',
      'client authentication failed',
    );
    const basic = header ? readBasic(header) : undefined;
    if (basic === null) throw refused;
    const postedId = only(params, 'client_id');
    const postedSecret = only(params, 'client_secret');
    if (
      basic !== undefined &&
      (postedSecret !== undefined || (postedId ?? basic.id) !== basic.id)
    ) {
      throw new Refusal(
        'invalid_request',
        'client credentials must be sent in one way only',
      );
    }
    const id = basic?.id ?? required(params, 'client_id');
    const secret = (basic?.secret ?? postedSecret) || undefined;
    if (isAddress(id)) {
      if (secret !== undefined) throw refused;
      return id;
    }
    const client = await findClient(id);
    const secretHash = client?.secretHash ?? null;
    const proven = secretHash === null
      ? secret === undefined
      : secret !== undefined &&
        constantTimeEqual(await sha256(secret), secretHash);
    if (client === null || !proven) throw refused;
    return id;
  };

  const minutesFromNow = (minutes: number): Date =>
    new Date(Date.now() + minutes * 60_000);

  const isOver = (at: Date): boolean =>
    (parseStoredDate(at)?.getTime() ?? 0) <= Date.now();

  /** This client's connection on this server. */
  const findConnection = async (
    id: string,
    clientId: string,
  ): Promise<PactStoredOAuthConnection | null> => {
    const connection = await hooks.getConnection(id);
    return connection?.issuer === issuer && connection.clientId === clientId
      ? connection
      : null;
  };

  /** Store a new access token and return the raw one. */
  const issueAccessToken = async (
    connection: PactStoredOAuthConnection,
    scopes: readonly string[],
  ): Promise<string> => {
    const token = pact['_generateSecret']('at', 32);
    const { id, userId, clientId, resource, metadata } = connection;
    await hooks.saveAccessToken({
      id: await sha256(token),
      connectionId: id,
      userId,
      clientId,
      resource,
      scopes: scopes.filter((scope) => scope !== 'offline_access'),
      expiresAt: minutesFromNow(accessTtl),
      ...(metadata === undefined ? {} : { metadata }),
    });
    return token;
  };

  const newRefreshToken = (family: string): string =>
    `${pact.generateRefreshToken()}.${family}`;

  const granted = (
    accessToken: string,
    refreshToken: string | null,
    scopes: readonly string[],
  ): PactOAuthServerReply =>
    reply(200, {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: accessTtl * 60,
      ...(refreshToken === null ? {} : { refresh_token: refreshToken }),
      scope: scopes.join(' '),
    });

  const exchangeCode = async (
    params: URLSearchParams,
    clientId: string,
  ): Promise<PactOAuthServerReply> => {
    const code = required(params, 'code');
    const verifier = required(params, 'code_verifier');
    const redirectUri = only(params, 'redirect_uri');
    only(params, 'resource');
    if (!VERIFIER.test(verifier)) {
      throw new Refusal('invalid_request', 'code_verifier is malformed');
    }
    const family = await familyOf(code, verifier);
    const id = await connectionIdOf(family);
    const record = await hooks.consumeCode(await sha256(code));
    if (!record) {
      if (await findConnection(id, clientId) !== null) {
        await hooks.deleteConnection(id, 'CODE_REUSED');
      }
      throw invalidGrant();
    }
    if (
      isOver(record.expiresAt) || record.issuer !== issuer ||
      record.clientId !== clientId ||
      (redirectUri ?? record.redirectUri) !== record.redirectUri ||
      await sha256(verifier, 'base64url') !== record.codeChallenge
    ) {
      throw invalidGrant();
    }
    requireResource(params, record.resource);
    if (!await isActivePerson(record.userId)) throw invalidGrant();
    const { userId, resource, scopes, refresh, metadata } = record;
    const refreshToken = refresh ? newRefreshToken(family) : null;
    const connection: PactStoredOAuthConnection = {
      id,
      issuer,
      clientId,
      userId,
      resource,
      scopes,
      refreshHash: refreshToken === null ? null : await sha256(refreshToken),
      previousRefreshHash: null,
      rotatedAt: new Date(),
      expiresAt: minutesFromNow(refresh ? refreshTtl : accessTtl),
      ...(metadata === undefined ? {} : { metadata }),
    };
    await hooks.saveConnection(connection);
    const accessToken = await issueAccessToken(connection, scopes);
    // The code may have come back, or the person disconnected, since.
    if (await findConnection(id, clientId) === null) throw invalidGrant();
    return granted(accessToken, refreshToken, scopes);
  };

  /** The connection `hash` may still refresh. An older hash ends it. */
  const requireLive = async (
    connection: PactStoredOAuthConnection | null,
    hash: string,
  ): Promise<PactStoredOAuthConnection> => {
    if (connection === null || isOver(connection.expiresAt)) {
      throw invalidGrant();
    }
    const { id, refreshHash, previousRefreshHash, rotatedAt } = connection;
    if (hash === refreshHash) return connection;
    const since = parseStoredDate(rotatedAt)?.getTime() ?? 0;
    if (
      refreshGrace > 0 && hash === previousRefreshHash &&
      Date.now() - since <= refreshGrace * 1000
    ) {
      return connection;
    }
    await hooks.deleteConnection(id, 'REFRESH_REUSED');
    throw invalidGrant();
  };

  const refreshConnection = async (
    params: URLSearchParams,
    clientId: string,
  ): Promise<PactOAuthServerReply> => {
    const presented = required(params, 'refresh_token');
    const asked = scopesIn(params);
    const family = FAMILY.exec(presented)?.[1];
    if (family === undefined) throw invalidGrant();
    const id = await connectionIdOf(family);
    const hash = await sha256(presented);
    let connection = await requireLive(
      await findConnection(id, clientId),
      hash,
    );
    requireResource(params, connection.resource);
    if (!asked.every((scope) => connection.scopes.includes(scope))) {
      throw new Refusal('invalid_scope', 'scope was not approved');
    }
    if (!await isActivePerson(connection.userId)) throw invalidGrant();
    const scopes = asked.length === 0 ? connection.scopes : asked;
    // Before the rotation: whatever ends the connection from here on then
    // removes this token too.
    const accessToken = await issueAccessToken(connection, scopes);
    for (;;) {
      const refreshToken = newRefreshToken(family);
      const refreshHash = await sha256(refreshToken);
      const previousRefreshHash = connection.refreshHash as string;
      const rotated = await hooks.rotateConnection(id, previousRefreshHash, {
        refreshHash,
        previousRefreshHash,
        rotatedAt: new Date(),
        expiresAt: minutesFromNow(refreshTtl),
      });
      if (rotated === true) return granted(accessToken, refreshToken, scopes);
      const stored = await findConnection(id, clientId);
      if (
        stored?.refreshHash === previousRefreshHash ||
        stored?.refreshHash === refreshHash
      ) {
        throw new PactError('INVALID_OPTION', {
          option: 'hooks.rotateConnection',
          reason: 'must update the connection while its refresh hash is the ' +
            'one it is given, and return true exactly when it did',
        });
      }
      connection = await requireLive(stored, hash);
    }
  };

  /** Run an endpoint, with a {@link Refusal} as its RFC 6749 reply. */
  const serve = async (
    form: string | URLSearchParams,
    header: string | null | undefined,
    endpoint: (
      params: URLSearchParams,
      clientId: string,
    ) => Promise<PactOAuthServerReply>,
  ): Promise<PactOAuthServerReply> => {
    try {
      const params = new URLSearchParams(form);
      return await endpoint(params, await authenticate(params, header));
    } catch (refusal) {
      if (!(refusal instanceof Refusal)) throw refusal;
      const { error, description } = refusal;
      const body = { error, error_description: description };
      if (error !== 'invalid_client') return reply(400, body);
      const { headers, ...rest } = reply(401, body);
      return {
        ...rest,
        headers: { ...headers, 'www-authenticate': `Basic realm="${issuer}"` },
      };
    }
  };

  return {
    async authorize(query) {
      const request = await check(query);
      if (!request.ok) return request;
      const { client, redirectUri, resource, scopes } = request;
      const { id, name, uri } = client;
      const { host, hostname } = new URL(redirectUri);
      return {
        ok: true,
        client: { id, name, ...(uri === undefined ? {} : { uri }) },
        ...(isAddress(id) ? { clientHost: new URL(id).host } : {}),
        redirectHost: host,
        loopback: LOOPBACK_HOSTS.has(hostname),
        scopes,
        resource,
      };
    },

    async approve(query, { userId, scopes: approved, metadata }) {
      const request = await requireValid(query);
      const { answer, client, codeChallenge, redirectUri, resource } = request;
      const scopes = [...new Set(approved)];
      if (
        !scopes.every((scope) =>
          isQuotable(scope) &&
          (request.scopes.length === 0 || request.scopes.includes(scope))
        )
      ) {
        throw new PactError('OAUTH_REQUEST_INVALID', {
          error: 'invalid_scope',
          reason: 'a scope was approved that the client did not ask for',
        });
      }
      if (!await isActivePerson(userId)) {
        throw new PactError('INVALID_CREDENTIALS');
      }
      const code = pact['_generateSecret']('ac', 32);
      await hooks.saveCode({
        id: await sha256(code),
        issuer,
        clientId: client.id,
        userId,
        redirectUri,
        resource,
        scopes,
        codeChallenge,
        refresh: scopes.includes('offline_access') ||
          (client.grantTypes?.includes('refresh_token') ?? false),
        expiresAt: new Date(Date.now() + CODE_TTL * 1000),
        ...(metadata === undefined ? {} : { metadata }),
      });
      return answer({ code });
    },

    async deny(query) {
      return (await requireValid(query)).answer({ error: 'access_denied' });
    },

    token(form, authorizationHeader) {
      return serve(form, authorizationHeader, (params, clientId) => {
        const grantType = required(params, 'grant_type');
        if (grantType === 'authorization_code') {
          return exchangeCode(params, clientId);
        }
        if (grantType === 'refresh_token') {
          return refreshConnection(params, clientId);
        }
        throw new Refusal(
          'unsupported_grant_type',
          "grant_type must be 'authorization_code' or 'refresh_token'",
        );
      });
    },

    revoke(form, authorizationHeader) {
      return serve(form, authorizationHeader, async (params, clientId) => {
        const token = required(params, 'token');
        const family = FAMILY.exec(token)?.[1];
        const id = family === undefined
          ? (await hooks.getAccessToken(await sha256(token)))?.connectionId
          : await connectionIdOf(family);
        const connection = id === undefined
          ? null
          : await hooks.getConnection(id);
        if (connection?.issuer === issuer) {
          if (connection.clientId !== clientId) throw invalidGrant();
          await hooks.deleteConnection(connection.id, 'REVOKED');
        }
        return {
          status: 200,
          headers: { 'cache-control': 'no-store' },
          body: '',
        };
      });
    },

    metadata() {
      return {
        issuer,
        authorization_endpoint: authorizeUrl,
        token_endpoint: tokenUrl,
        revocation_endpoint: revokeUrl,
        scopes_supported: [...advertised, 'offline_access'],
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: [...CLIENT_AUTH],
        revocation_endpoint_auth_methods_supported: [...CLIENT_AUTH],
        authorization_response_iss_parameter_supported: true,
        ...(options.clientDocuments === true
          ? { client_id_metadata_document_supported: true }
          : {}),
      };
    },
  };
}
