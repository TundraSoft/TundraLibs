/**
 * @fileoverview {@link PactMiddlewareOptions} — the one options bag every
 * framework adapter and the neutral core share: which schemes, how each
 * is carried, the HMAC signing contract, and optional payload encryption.
 *
 * @module
 */
import type {
  PactAuthContext,
  PactCredential,
  PactHmacAlgorithm,
  PactJweEncryption,
} from '../../types/mod.ts';
import type { PactProtectedResource } from './PactProtectedResource.ts';

/**
 * Behavior switches shared by every framework adapter. Every carrier
 * (header name, scheme prefix) defaults to the standard; set one only to
 * match clients you do not control.
 */
export type PactMiddlewareOptions = {
  /**
   * Credential schemes the middleware accepts. A presented credential
   * of a scheme not listed here is treated as absent. Scheme names refer
   * to the carrier: `'BASIC'` with `basic.credential: 'apiKey'` still
   * authenticates as an API key. `'SIGNATURE'` (public-key request
   * signatures) is accepted only when listed here. `'OAUTH'` is refused
   * here: the `oauth` option turns it on.
   *
   * @default ['BEARER', 'BASIC', 'APIKEY'] (plus 'HMAC' when `hmac` is set)
   */
  readonly schemes?: readonly PactCredential['scheme'][];
  /**
   * When true, a request without a credential continues unauthenticated
   * (nothing is attached) instead of being rejected with 401. A request
   * that presents a credential is still verified and still fails with
   * 401 when it is invalid.
   *
   * @default false
   */
  readonly optional?: boolean;
  /**
   * Send a `WWW-Authenticate` header (one challenge per accepted scheme)
   * with every 401 the two handlers raise, and with the 403 `oauth`
   * describes.
   *
   * @default true
   */
  readonly challenge?: boolean;
  /** The `realm` parameter of those challenges. Omitted when unset. */
  readonly realm?: string;
  /** Bearer carrier (RFC 6750): `<header>: <prefix> <token>`. */
  readonly bearer?: {
    /** @default 'authorization' */
    readonly header?: string;
    /**
     * Case-insensitive, no whitespace; `''` reads the whole header as the
     * token (then the header must not be shared with another carrier).
     * @default 'Bearer'
     */
    readonly prefix?: string;
  };
  /** Basic carrier (RFC 7617): `<header>: <prefix> base64(id:secret)`. */
  readonly basic?: {
    /** @default 'authorization' */
    readonly header?: string;
    /** @default 'Basic' */
    readonly prefix?: string;
    /**
     * What the pair is: a user's identifier + password, or an API key's
     * id + secret (authenticates as the key — `via: 'APIKEY'`).
     *
     * @default 'user'
     */
    readonly credential?: 'user' | 'apiKey';
  };
  /**
   * API-key carrier: one header holding `<prefix> <keyId>:<secret>`
   * (default `Authorization: ApiKey k:s`), or two headers holding the
   * halves.
   */
  readonly apiKey?:
    | {
      /** @default 'authorization' */
      readonly header?: string;
      /** @default 'ApiKey' */
      readonly prefix?: string;
    }
    | {
      readonly keyHeader: string;
      readonly secretHeader: string;
    };
  /**
   * Enables the HMAC scheme: the key id, a signature over the rendered
   * request `template`, and a freshness timestamp travel in headers; the
   * secret never does. After the handler, the response is signed over
   * the rendered `response` template with the same key.
   *
   * Templates use frozen RFC 9421 component names inside `${…}` — see
   * `Pact-Middleware.md`. The header names below are what the wire
   * carries; the template keys never change.
   *
   * The SIGNATURE scheme uses the same headers, request `template`, and
   * `maxSkew`, with `Signature <base64>` in the signature header; it has
   * no response signature and ignores `algorithm`.
   */
  readonly hmac?: {
    /** @default 'x-key-id' */
    readonly keyHeader?: string;
    /**
     * Hex HMAC, request and response; `Signature <base64>` from a
     * SIGNATURE caller. @default 'x-signature'
     */
    readonly signatureHeader?: string;
    /** Integer Unix seconds, request and response. @default 'x-timestamp' */
    readonly timestampHeader?: string;
    /**
     * Client nonce, echoed on the response. When `template` signs
     * `${x-nonce}`, every request must carry one (1-128 characters, else
     * 401 `INVALID_NONCE`) and each key may use it once within the
     * timestamp window (else 401 `NONCE_REUSED`) — see the `claimNonce`
     * hook. An unsigned nonce is only echoed.
     *
     * @default 'x-nonce'
     */
    readonly nonceHeader?: string;
    /**
     * What the client signs. Mandatory keys: `${@method}`, `${@path}`,
     * `${x-timestamp}`, `${content-digest}`.
     *
     * @default '${@method}\n${@path}${@query}\n${x-timestamp}\n${content-digest}'
     */
    readonly template?: string;
    /**
     * What the server signs back; `false` turns response signing off.
     * Mandatory keys: `${@status}`, `${x-timestamp}`, `${content-digest}`.
     *
     * @default '${@status}\n${x-timestamp}\n${content-digest}'
     */
    readonly response?: string | false;
    /** @default 'SHA-256' */
    readonly algorithm?: PactHmacAlgorithm;
    /**
     * Largest accepted |server time − `${x-timestamp}`| in seconds; a
     * request outside it is a 401 `STALE_TIMESTAMP`.
     *
     * @default 300
     */
    readonly maxSkew?: number;
  };
  /**
   * Payload encryption for API-key and HMAC requests:
   * a request body sent as `application/jose` is a compact JWE for the
   * key, opened with its secret and handed to the handler decrypted. The
   * response body is encrypted back for a caller who sent a JWE, sends
   * `Accept: application/jose`, or when `required` is on. Session
   * (Bearer) and SIGNATURE requests are untouched — they hold no shared
   * secret.
   */
  readonly encryption?: {
    /** The one content encryption accepted and produced. @default 'A256GCM' */
    readonly enc?: PactJweEncryption;
    /**
     * Reject (400 `ENCRYPTION_INVALID`) a key-authenticated request that
     * carries a plaintext body.
     *
     * @default false
     */
    readonly required?: boolean;
  };
  /**
   * Accept OAuth access tokens at these addresses. On a request whose path
   * is a resource's path or below it, the bearer carrier holds an access
   * token for that resource, whether or not `'BEARER'` is in `schemes`: it
   * authenticates as `via: 'OAUTH'`, and a session token is refused. Every
   * other carrier, and every other path, works as without this option.
   *
   * The longest matching path wins. Resources that share a path are told
   * apart by the request's `authority`, and a bearer token is refused when
   * none matches; a path only one resource has ignores the authority, since
   * proxies rewrite it. Paths are compared as received, and a bearer token
   * under a resource whose path has a `.` or `..` segment is refused.
   *
   * Needs the `getAccessToken` hook.
   */
  readonly oauth?: {
    /** At least one; no two with the same host and path. */
    readonly resources: readonly (string | PactProtectedResource)[];
    /**
     * The scopes that would allow `permission` in `module`. Called by
     * `authorize` when an access token lacks the grant; a non-empty answer
     * is sent in the 403 so the client can ask the person for more.
     *
     * @default none — the 403 has no header
     */
    readonly scopesFor?: (
      auth: PactAuthContext,
      module: string,
      permission: string,
    ) =>
      | readonly string[]
      | undefined
      | Promise<readonly string[] | undefined>;
  };
};
