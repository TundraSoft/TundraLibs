import * as asserts from '@std/asserts';
import { decodeBase64Url } from '@std/encoding';
import { describe, it } from '@tundralibs/compat/test';
import { encryptJWE } from './encrypt.ts';
import { decryptJWE } from './decrypt.ts';
import { JWEError, type JWEErrorReason } from './errors/mod.ts';
import type { JWEEncryption } from './types/mod.ts';

const KEY_LENGTHS: Record<JWEEncryption, number> = {
  A128GCM: 16,
  A192GCM: 24,
  A256GCM: 32,
};
const ENCRYPTIONS = Object.keys(KEY_LENGTHS) as JWEEncryption[];
const DECODER = new TextDecoder();

const rawKey = (bytes: number): Uint8Array =>
  new Uint8Array(bytes).map((_, i) => i + 1);

const aesKey = (
  bytes: number,
  usages: KeyUsage[] = ['encrypt', 'decrypt'],
  name = 'AES-GCM',
): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'raw',
    rawKey(bytes) as BufferSource,
    name,
    false,
    usages,
  );

const headerJSON = (jwe: string): string =>
  DECODER.decode(decodeBase64Url(jwe.split('.')[0] as string));

const assertReason = async (
  run: () => Promise<unknown>,
  reason: JWEErrorReason,
): Promise<JWEError> => {
  const error = await asserts.assertRejects(run, JWEError);
  asserts.assertEquals(error.context.reason, reason);
  return error;
};

describe('crypt.JWE.encrypt', () => {
  for (const enc of ENCRYPTIONS) {
    it(`round-trips ${enc} with raw bytes and a CryptoKey interchangeably`, async () => {
      const raw = rawKey(KEY_LENGTHS[enc]);
      const cryptoKey = await aesKey(KEY_LENGTHS[enc]);
      for (
        const [encryptKey, decryptKey] of [[raw, cryptoKey], [
          cryptoKey,
          raw,
        ]] as const
      ) {
        const jwe = await encryptJWE('héllo ✓', encryptKey, { enc });
        const { plaintext, header } = await decryptJWE(jwe, decryptKey, {
          encryptions: [enc],
        });
        asserts.assertEquals(DECODER.decode(plaintext), 'héllo ✓');
        asserts.assertEquals(header, { alg: 'dir', enc });
      }
    });
  }

  it('writes kid, typ and cty into the protected header in order', async () => {
    const jwe = await encryptJWE('x', rawKey(32), {
      enc: 'A256GCM',
      kid: 'k1',
      typ: 'JWE',
      cty: 'JWT',
    });
    asserts.assertEquals(
      headerJSON(jwe),
      '{"alg":"dir","enc":"A256GCM","kid":"k1","typ":"JWE","cty":"JWT"}',
    );
    const { header } = await decryptJWE(jwe, rawKey(32), {
      encryptions: ['A256GCM'],
    });
    asserts.assertEquals(header.kid, 'k1');
    asserts.assertEquals(header.cty, 'JWT');
  });

  it('leaves unset header members out', async () => {
    const jwe = await encryptJWE('x', rawKey(16), {
      enc: 'A128GCM',
      kid: undefined,
    });
    asserts.assertEquals(headerJSON(jwe), '{"alg":"dir","enc":"A128GCM"}');
  });

  it('emits an empty encrypted key, a 96-bit IV and a 128-bit tag', async () => {
    const jwe = await encryptJWE('12345', rawKey(16), { enc: 'A128GCM' });
    const parts = jwe.split('.');
    asserts.assertEquals(parts.length, 5);
    asserts.assertEquals(parts[1], '');
    asserts.assertEquals(decodeBase64Url(parts[2] as string).length, 12);
    asserts.assertEquals(decodeBase64Url(parts[3] as string).length, 5);
    asserts.assertEquals(decodeBase64Url(parts[4] as string).length, 16);
  });

  it('draws a fresh IV for every call', async () => {
    const first = await encryptJWE('same', rawKey(16), { enc: 'A128GCM' });
    const second = await encryptJWE('same', rawKey(16), { enc: 'A128GCM' });
    asserts.assertNotEquals(first.split('.')[2], second.split('.')[2]);
  });

  it('encrypts binary and empty plaintext', async () => {
    for (const input of [new Uint8Array([0, 255, 1, 128]), new Uint8Array()]) {
      const jwe = await encryptJWE(input, rawKey(16), { enc: 'A128GCM' });
      const { plaintext } = await decryptJWE(jwe, rawKey(16), {
        encryptions: ['A128GCM'],
      });
      asserts.assertEquals(plaintext, input);
    }
  });

  it('rejects an enc that is not AES-GCM', async () => {
    await assertReason(
      () =>
        encryptJWE('x', rawKey(32), {
          enc: 'A256CBC-HS512' as JWEEncryption,
        }),
      'UNSUPPORTED_ENC',
    );
  });

  it('rejects a raw key whose length does not match the enc', async () => {
    for (const enc of ENCRYPTIONS) {
      for (const bytes of [KEY_LENGTHS[enc] - 8, KEY_LENGTHS[enc] + 8]) {
        const error = await assertReason(
          () => encryptJWE('x', rawKey(bytes), { enc }),
          'INVALID_KEY',
        );
        asserts.assertEquals(error.context.enc, enc);
      }
    }
  });

  it('rejects a CryptoKey of the wrong algorithm, length or usage', async () => {
    const keys = [
      await aesKey(16, ['encrypt', 'decrypt'], 'AES-CBC'),
      await aesKey(32),
      await aesKey(16, ['decrypt']),
    ];
    for (const key of keys) {
      await assertReason(
        () => encryptJWE('x', key, { enc: 'A128GCM' }),
        'INVALID_KEY',
      );
    }
  });

  it('rejects a key that is neither bytes nor a CryptoKey', async () => {
    for (const key of ['a'.repeat(16), null, {}]) {
      await assertReason(
        () => encryptJWE('x', key as unknown as CryptoKey, { enc: 'A128GCM' }),
        'INVALID_KEY',
      );
    }
  });

  it('reports a key size the runtime refuses as UNSUPPORTED_RUNTIME', async () => {
    const subtle = crypto.subtle;
    const importKey = subtle.importKey;
    const refusal = new DOMException(
      '192-bit AES keys are not supported',
      'OperationError',
    );
    subtle.importKey = () => Promise.reject(refusal);
    try {
      const error = await assertReason(
        () => encryptJWE('x', rawKey(24), { enc: 'A192GCM' }),
        'UNSUPPORTED_RUNTIME',
      );
      asserts.assertStrictEquals(error.cause, refusal);
    } finally {
      subtle.importKey = importKey;
    }
  });
});
