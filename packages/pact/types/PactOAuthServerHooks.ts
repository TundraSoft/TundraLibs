import type { PactOAuthServerClient } from './PactOAuthServerClient.ts';
import type { PactStoredAccessToken } from './PactStoredAccessToken.ts';
import type { PactStoredOAuthCode } from './PactStoredOAuthCode.ts';
import type { PactStoredOAuthConnection } from './PactStoredOAuthConnection.ts';

/**
 * Storage of a sign-in server. All are required. pact hands them hashes,
 * never a raw code, token or client secret. One that throws fails the call.
 */
export type PactOAuthServerHooks = {
  /**
   * The client with exactly this `client_id`, or `null`. `clientDocuments`
   * reads the ones whose id is an `https://` address.
   */
  getClient: (
    id: string,
  ) => PactOAuthServerClient | null | Promise<PactOAuthServerClient | null>;
  saveCode: (record: PactStoredOAuthCode) => void | Promise<void>;
  /**
   * Return AND delete the code in one motion. It must be atomic, e.g.
   * `DELETE … WHERE id = $1 RETURNING *`: a read followed by a delete lets
   * one code be used twice. Return the record whatever it holds: pact checks
   * it afterwards, so a code presented wrongly is burned.
   */
  consumeCode: (
    id: string,
  ) => PactStoredOAuthCode | null | Promise<PactStoredOAuthCode | null>;
  saveConnection: (record: PactStoredOAuthConnection) => void | Promise<void>;
  /** Read it from the primary, never from a cache or a lagging replica. */
  getConnection: (
    id: string,
  ) =>
    | PactStoredOAuthConnection
    | null
    | Promise<PactStoredOAuthConnection | null>;
  /**
   * Store the next refresh hash, but only while the stored one is still
   * `currentHash`, and answer whether it was. One atomic update, e.g.
   * `UPDATE … WHERE id = $1 AND refresh_hash = $2`.
   */
  rotateConnection: (
    id: string,
    currentHash: string,
    next: Pick<
      PactStoredOAuthConnection,
      'refreshHash' | 'previousRefreshHash' | 'rotatedAt' | 'expiresAt'
    >,
  ) => boolean | Promise<boolean>;
  /**
   * Delete the connection and every access token with its `connectionId`.
   * `REVOKED`: the client asked. `REFRESH_REUSED` and `CODE_REUSED`: an old
   * refresh token or a used code came back, which may mean it was stolen.
   */
  deleteConnection: (
    id: string,
    reason: 'REVOKED' | 'REFRESH_REUSED' | 'CODE_REUSED',
  ) => void | Promise<void>;
  saveAccessToken: (
    record: Omit<PactStoredAccessToken, 'grants'>,
  ) => void | Promise<void>;
  /** The same function as pact's own `getAccessToken` hook. */
  getAccessToken: (
    id: string,
  ) => PactStoredAccessToken | null | Promise<PactStoredAccessToken | null>;
};
