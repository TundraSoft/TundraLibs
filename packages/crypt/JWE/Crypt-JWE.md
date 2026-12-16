# Crypt-JWE

Compact-serialization JSON Web Encryption (RFC 7516) with direct encryption:
the key you hold is the AES-GCM content key.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

## Overview

`alg` is always `dir`. `enc` is `A128GCM`, `A192GCM` or `A256GCM`, which takes
a key of exactly 16, 24 or 32 bytes. Key wrapping (`A*KW`, `RSA-OAEP`,
`ECDH-ES`) and the `A*CBC-HS*` encryptions are not supported.

### Features

| Feature                  | Bun | Deno | Node.js | Workers | Browser |
| ------------------------ | --- | ---- | ------- | ------- | ------- |
| `A128GCM` / `A256GCM`    | ✅  | ✅   | ✅      | ✅      | ✅      |
| `A192GCM`                | ✅  | ✅   | ✅      | ✅      | ⚠️\*    |
| Raw key or `CryptoKey`   | ✅  | ✅   | ✅      | ✅      | ✅      |
| `kid` / `typ` / `cty` in | ✅  | ✅   | ✅      | ✅      | ✅      |

\*Chromium-based browsers refuse 192-bit AES keys. Both functions then throw
`JWEError` with reason `UNSUPPORTED_RUNTIME`.

## Installation

**Deno:**

```bash
deno add @tundralibs/crypt
```

**Bun:**

```bash
bunx jsr add @tundralibs/crypt
```

**Node.js:**

```bash
npx jsr add @tundralibs/crypt
```

## API Reference

### `encryptJWE()`

Encrypts to `header..iv.ciphertext.tag`.

```ts ignore
function encryptJWE(
  plaintext: string | Uint8Array,
  key: Uint8Array | CryptoKey,
  options: JWEEncryptOptions,
): Promise<string>;
```

- `plaintext`: a string is encoded as UTF-8.
- `key`: raw bytes of the length `enc` needs, or an AES-GCM `CryptoKey` of
  that length with the `encrypt` usage.
- `options`: `enc`, plus optional `kid`, `typ` and `cty`. The protected header
  is `{ alg: 'dir', enc, kid, typ, cty }` with unset members left out.

Each call uses a fresh random 96-bit IV. The encoded header is the additional
authenticated data, so changing any header byte makes decryption fail.

```ts
import { encryptJWE } from '@tundralibs/crypt/JWE';

const key = crypto.getRandomValues(new Uint8Array(32));
const jwe = await encryptJWE('{"card":"4242"}', key, {
  enc: 'A256GCM',
  kid: 'key-2026-12',
  cty: 'application/json',
});
```

### `decryptJWE()`

Decrypts a compact JWE from this module or any other `dir` + AES-GCM producer.

```ts ignore
function decryptJWE(
  jwe: string,
  key: Uint8Array | CryptoKey,
  options: JWEDecryptOptions,
): Promise<JWEDecryptResult>;
```

- `key`: raw bytes, or an AES-GCM `CryptoKey` with the `decrypt` usage, of the
  length the header's `enc` needs.
- `options.encryptions`: the `enc` values to accept. It is required and has no
  default; an empty list accepts nothing.

Returns `{ plaintext, header }` once the authentication tag verifies. The
`plaintext` is bytes; decode it with `TextDecoder` for text.

```ts
import { decryptJWE } from '@tundralibs/crypt/JWE';

declare const jwe: string;
declare const key: Uint8Array;

const { plaintext, header } = await decryptJWE(jwe, key, {
  encryptions: ['A256GCM'],
});
console.log(header.kid, new TextDecoder().decode(plaintext));
```

### `decodeJWEHeader()`

Reads the protected header without decrypting, to pick a key by `kid`.

```ts ignore
function decodeJWEHeader(jwe: string): JWEHeader;
```

It applies the same header checks as `decryptJWE`, except the allow-list.

> **Warning:** the header is unauthenticated until `decryptJWE` succeeds.
> Anyone can write any `kid`; use it only to choose a key.

```ts
import { decodeJWEHeader, decryptJWE } from '@tundralibs/crypt/JWE';

declare const jwe: string;
declare const keys: Map<string, Uint8Array>;

const { kid } = decodeJWEHeader(jwe);
const key = kid === undefined ? undefined : keys.get(kid);
if (key !== undefined) {
  const { plaintext } = await decryptJWE(jwe, key, {
    encryptions: ['A256GCM'],
  });
  console.log(new TextDecoder().decode(plaintext));
}
```

## Errors

Every failure is a `JWEError`. Branch on `error.context.reason`:

| Reason                  | When                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `INVALID_FORMAT`        | Not five dot-separated parts                                                        |
| `INVALID_BASE64`        | A part is not unpadded base64url                                                    |
| `INVALID_HEADER`        | The header is not a JSON object, or `kid`, `typ` or `cty` is not a string           |
| `UNSUPPORTED_ALG`       | `alg` is not `dir`                                                                  |
| `UNSUPPORTED_ENC`       | `enc` is not AES-GCM, or not in `options.encryptions`                               |
| `UNSUPPORTED_CRIT`      | The header has `crit`: no critical extensions are understood (RFC 7516 §4.1.13)     |
| `UNSUPPORTED_ZIP`       | The header has `zip`: compression is not supported                                  |
| `INVALID_ENCRYPTED_KEY` | The encrypted-key part is not empty                                                 |
| `INVALID_IV`            | The IV is not 12 bytes                                                              |
| `INVALID_TAG`           | The tag is not 16 bytes                                                             |
| `INVALID_KEY`           | The key is not raw bytes or an AES-GCM `CryptoKey` that fits the `enc` and the call |
| `UNSUPPORTED_RUNTIME`   | The runtime refused the key size, as Chromium does for 192-bit AES                  |
| `DECRYPTION_FAILED`     | The tag did not verify: a wrong key, or any altered part                            |

`JWEErrorReasons` maps each reason to its message. Messages are fixed text and
never include token content.

```ts
import { decryptJWE, JWEError } from '@tundralibs/crypt/JWE';

declare const jwe: string;
declare const key: Uint8Array;

try {
  await decryptJWE(jwe, key, { encryptions: ['A256GCM'] });
} catch (e) {
  if (e instanceof JWEError && e.context.reason === 'DECRYPTION_FAILED') {
    // wrong key, or the token was altered
  }
}
```

## Security Notes

- With a random 96-bit IV, NIST SP 800-38D caps one key at 2^32 encryptions.
  Rotate a long-lived key before that.
- A wrong key and an altered token both give `DECRYPTION_FAILED`, so the error
  does not reveal which part failed.
- `decryptJWE` checks the header before it decrypts, and returns it only after
  the tag verifies.

---

[← Back to Crypt](../README.md)
