import type { PactRequestSigningAlgorithm } from './PactRequestSigningAlgorithm.ts';

/**
 * The stored signing-key record: a client's public key, registered with
 * `registerSigningKey`. The client keeps the private key; nothing here is
 * secret, so it needs no encryption at rest.
 */
export type PactStoredSigningKey = {
  /** The key id — the actor id of the APIKEY principal it yields. */
  readonly id: string;
  /** Owning user, when the key belongs to one. */
  readonly userId?: string;
  /** App-defined lifecycle status, gated like user status. */
  readonly status: string;
  /** The public key as JWK JSON, normalized to its key members. */
  readonly publicKey: string;
  /** The one algorithm the key verifies with. */
  readonly algorithm: PactRequestSigningAlgorithm;
  /** Serialized per-module grants (see `serializeGrants`). */
  readonly grants: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
};
