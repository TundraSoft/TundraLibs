import * as asserts from '@std/asserts';
import { encodeBase64Url } from '@std/encoding';
import { describe, it } from '@tundralibs/compat/test';
import { decodeJWEHeader } from './helpers.ts';
import { encryptJWE } from './encrypt.ts';
import { JWEError, type JWEErrorReason } from './errors/mod.ts';

const KEY = new Uint8Array(16).map((_, i) => i + 1);

const headerPart = (json: string): string =>
  encodeBase64Url(new TextEncoder().encode(json));

describe('crypt.JWE.decodeJWEHeader', () => {
  it('returns the protected header without a key', async () => {
    const jwe = await encryptJWE('x', KEY, {
      enc: 'A128GCM',
      kid: 'k1',
      typ: 'JWE',
    });
    asserts.assertEquals(decodeJWEHeader(jwe), {
      alg: 'dir',
      enc: 'A128GCM',
      kid: 'k1',
      typ: 'JWE',
    });
  });

  it('keeps header members it does not know', () => {
    const header = headerPart('{"alg":"dir","enc":"A128GCM","x-app":[1]}');
    asserts.assertEquals(decodeJWEHeader(`${header}..a.b.c`), {
      alg: 'dir',
      enc: 'A128GCM',
      'x-app': [1],
    });
  });

  it('rejects junk with the reason', () => {
    const cases: [string, JWEErrorReason][] = [
      ['', 'INVALID_FORMAT'],
      ['a.b.c', 'INVALID_FORMAT'],
      ['!!..a.b.c', 'INVALID_BASE64'],
      [`${headerPart('{"alg":')}..a.b.c`, 'INVALID_HEADER'],
      [
        `${headerPart('{"alg":"RSA-OAEP","enc":"A128GCM"}')}..a.b.c`,
        'UNSUPPORTED_ALG',
      ],
      [
        `${headerPart('{"alg":"dir","enc":"A128CBC-HS256"}')}..a.b.c`,
        'UNSUPPORTED_ENC',
      ],
      [
        // Valid JSON once a stray 0xFF is replaced with U+FFFD.
        `${
          encodeBase64Url(
            new Uint8Array([
              ...new TextEncoder().encode(
                '{"alg":"dir","enc":"A128GCM","kid":"',
              ),
              0xff,
              ...new TextEncoder().encode('"}'),
            ]),
          )
        }..a.b.c`,
        'INVALID_HEADER',
      ],
    ];
    for (const [jwe, reason] of cases) {
      const error = asserts.assertThrows(() => decodeJWEHeader(jwe), JWEError);
      asserts.assertEquals(error.context.reason, reason);
    }
  });
});
