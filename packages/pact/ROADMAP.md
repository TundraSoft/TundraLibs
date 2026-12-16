# Roadmap

Known limitations and planned work, in rough priority order. None of these
block production use; each has a documented workaround today.

| Item                                         | Today                                                                                          | Planned                                                                                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Passkey Ed25519 credentials                  | ES256 and RS256 ship; `-8` needs OKP support in crypt first                                    | COSE OKP in `coseToJwk`, then an `ED25519` algorithm option                                                                  |
| Passkey full attestation                     | Policy `none`: attStmt parsed, chains not verified                                             | packed/TPM chain verification, on device-allowlist demand                                                                    |
| Stateless validation mode                    | `session.signing` (RS/PS/ES/EdDSA) + `jwks()` ship; JWKS-only validators cannot see revocation | An optional `isRevoked` denylist hook so JWKS-only validators can honor logout and refresh-family revocation — demand-driven |
| `TOKEN` scheme (static webhook-style tokens) | Model as API keys                                                                              | First-class hashed static tokens                                                                                             |
| OAuth provider-token access                  | Provider tokens serve the login exchange and are discarded                                     | Surfacing (and refreshing) provider tokens for API calls on the user's behalf                                                |
| Claims/attribute rules                       | Bitmask modules only; attribute logic stays in app code                                        | A small claims DSL over the bitmask kernel                                                                                   |
| Encrypted cache entries                      | API-key cache trusts the engine ([Caching](docs/Pact-Caching.md))                              | Optional pact-side encryption of its own cache payloads                                                                      |

---

[← Back to Pact](README.md)
