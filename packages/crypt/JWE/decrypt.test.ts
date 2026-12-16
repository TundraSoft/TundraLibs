import * as asserts from '@std/asserts';
import { decodeBase64Url, encodeBase64Url } from '@std/encoding';
import { describe, it } from '@tundralibs/compat/test';
import { decryptJWE } from './decrypt.ts';
import { encryptJWE } from './encrypt.ts';
import { JWEError, type JWEErrorReason } from './errors/mod.ts';
import type { JWEEncryption } from './types/mod.ts';

// RFC 7520 §5.6, "Direct Encryption Using AES-GCM".
const RFC7520_KEY = 'XctOhJAkA-pD9Lh7ZgW_2A';
const RFC7520_KID = '77c7e2b8-6e13-45cf-8672-617b5b45243a';
const RFC7520_JWE =
  'eyJhbGciOiJkaXIiLCJraWQiOiI3N2M3ZTJiOC02ZTEzLTQ1Y2YtODY3Mi02MTdiNWI0NTI0M2EiLCJlbmMiOiJBMTI4R0NNIn0' +
  '..refa467QzzKx6QAB.' +
  'JW_i_f52hww_ELQPGaYyeAB6HYGcR559l9TYnSovc23XJoBcW29rHP8yZOZG7YhLpT1bjFuvZPjQS-m0IFtVcXkZXdH_lr_FrdYt9HRUYkshtrMmIUAyGmUnd9zMDB2n0cRDIHAzFVeJUDxkUwVAE7_YGRPdcqMyiBoCO-FBdE-Nceb4h3-FtBP-c_BIwCPTjb9o0SbdcdREEMJMyZBH8ySWMVi1gPD9yxi-aQpGbSv_F9N4IZAxscj5g-NJsUPbjk29-s7LJAGb15wEBtXphVCgyy53CoIKLHHeJHXex45Uz9aKZSRSInZI-wjsY0yu3cT4_aQ3i1o-tiE-F8Ios61EKgyIQ4CWao8PFMj8TTnp' +
  '.vbb32Xvllea2OtmHAdccRQ';

const ENCODER = new TextEncoder();
const KEY = new Uint8Array(32).map((_, i) => i + 1);
const A256: { encryptions: JWEEncryption[] } = { encryptions: ['A256GCM'] };

const assertReason = async (
  run: () => Promise<unknown>,
  reason: JWEErrorReason,
): Promise<void> => {
  const error = await asserts.assertRejects(run, JWEError);
  asserts.assertEquals(error.context.reason, reason);
};

/** Replace part `index` of a compact JWE. */
const withPart = (jwe: string, index: number, part: string): string => {
  const parts = jwe.split('.');
  parts[index] = part;
  return parts.join('.');
};

/** Encode `header` (JSON text, or a value to stringify) as a header part. */
const encodeHeader = (header: unknown): string =>
  encodeBase64Url(
    ENCODER.encode(
      typeof header === 'string' ? header : JSON.stringify(header),
    ),
  );

/** Flip one bit in a base64url part, keeping its length. */
const flipBit = (part: string): string => {
  const bytes = decodeBase64Url(part);
  bytes[0] = (bytes[0] as number) ^ 1;
  return encodeBase64Url(bytes);
};

const sample = (): Promise<string> =>
  encryptJWE('attack at dawn', KEY, { enc: 'A256GCM', kid: 'k1' });

describe('crypt.JWE.decrypt', () => {
  it('decrypts the RFC 7520 §5.6 direct-encryption example', async () => {
    const { plaintext, header } = await decryptJWE(
      RFC7520_JWE,
      decodeBase64Url(RFC7520_KEY),
      { encryptions: ['A128GCM'] },
    );
    asserts.assertEquals(header, {
      alg: 'dir',
      kid: RFC7520_KID,
      enc: 'A128GCM',
    });
    asserts.assert(new TextDecoder().decode(plaintext).endsWith('Frodo.'));
  });

  it('decrypts the RFC 7520 example with the key as a CryptoKey', async () => {
    const key = await crypto.subtle.importKey(
      'raw',
      decodeBase64Url(RFC7520_KEY) as BufferSource,
      'AES-GCM',
      false,
      ['decrypt'],
    );
    const { header } = await decryptJWE(RFC7520_JWE, key, {
      encryptions: ['A128GCM'],
    });
    asserts.assertEquals(header.kid, RFC7520_KID);
  });

  it('rejects an enc outside the allow-list, including an empty one', async () => {
    const key = decodeBase64Url(RFC7520_KEY);
    for (const encryptions of [['A256GCM'], []] as JWEEncryption[][]) {
      await assertReason(
        () => decryptJWE(RFC7520_JWE, key, { encryptions }),
        'UNSUPPORTED_ENC',
      );
    }
  });

  it('rejects anything but five parts', async () => {
    const jwe = await sample();
    for (const bad of ['', 'a.b.c.d', `${jwe}.x`, 42 as unknown as string]) {
      await assertReason(() => decryptJWE(bad, KEY, A256), 'INVALID_FORMAT');
    }
  });

  it('rejects a part that is not unpadded base64url', async () => {
    const jwe = await sample();
    for (const index of [0, 2, 3, 4]) {
      for (const bad of ['ab!c', 'ab+/', 'YWI=', 'a']) {
        await assertReason(
          () => decryptJWE(withPart(jwe, index, bad), KEY, A256),
          'INVALID_BASE64',
        );
      }
    }
  });

  it('rejects a header that is not a JSON object', async () => {
    const jwe = await sample();
    for (const header of ['not json', 'null', '[]', '"dir"', '7']) {
      await assertReason(
        () => decryptJWE(withPart(jwe, 0, encodeHeader(header)), KEY, A256),
        'INVALID_HEADER',
      );
    }
  });

  it('rejects a kid, typ or cty that is not a string', async () => {
    const jwe = await sample();
    for (const member of ['kid', 'typ', 'cty']) {
      const header = { alg: 'dir', enc: 'A256GCM', [member]: 1 };
      await assertReason(
        () => decryptJWE(withPart(jwe, 0, encodeHeader(header)), KEY, A256),
        'INVALID_HEADER',
      );
    }
  });

  const headerCases: [string, Record<string, unknown>, JWEErrorReason][] = [
    [
      'an alg other than dir',
      { alg: 'A256KW', enc: 'A256GCM' },
      'UNSUPPORTED_ALG',
    ],
    ['a missing alg', { enc: 'A256GCM' }, 'UNSUPPORTED_ALG'],
    ['a CBC-HS enc', { alg: 'dir', enc: 'A256CBC-HS512' }, 'UNSUPPORTED_ENC'],
    ['a missing enc', { alg: 'dir' }, 'UNSUPPORTED_ENC'],
    [
      'a crit member',
      { alg: 'dir', enc: 'A256GCM', crit: ['exp'], exp: 1 },
      'UNSUPPORTED_CRIT',
    ],
    [
      'an empty crit',
      { alg: 'dir', enc: 'A256GCM', crit: [] },
      'UNSUPPORTED_CRIT',
    ],
    [
      'a zip member',
      { alg: 'dir', enc: 'A256GCM', zip: 'DEF' },
      'UNSUPPORTED_ZIP',
    ],
  ];
  for (const [name, header, reason] of headerCases) {
    it(`rejects ${name} before decrypting`, async () => {
      const jwe = withPart(await sample(), 0, encodeHeader(header));
      await assertReason(() => decryptJWE(jwe, KEY, A256), reason);
    });
  }

  it('rejects a non-empty encrypted key', async () => {
    const jwe = withPart(await sample(), 1, encodeBase64Url(KEY));
    await assertReason(
      () => decryptJWE(jwe, KEY, A256),
      'INVALID_ENCRYPTED_KEY',
    );
  });

  it('rejects an IV that is not 12 bytes', async () => {
    const jwe = await sample();
    for (const bytes of [0, 11, 16]) {
      const iv = encodeBase64Url(new Uint8Array(bytes));
      await assertReason(
        () => decryptJWE(withPart(jwe, 2, iv), KEY, A256),
        'INVALID_IV',
      );
    }
  });

  it('rejects a tag that is not 16 bytes', async () => {
    const jwe = await sample();
    for (const bytes of [0, 12, 17]) {
      const tag = encodeBase64Url(new Uint8Array(bytes));
      await assertReason(
        () => decryptJWE(withPart(jwe, 4, tag), KEY, A256),
        'INVALID_TAG',
      );
    }
  });

  it('rejects a key that does not fit the enc or cannot decrypt', async () => {
    const jwe = await sample();
    const encryptOnly = await crypto.subtle.importKey(
      'raw',
      KEY as BufferSource,
      'AES-GCM',
      false,
      ['encrypt'],
    );
    for (const key of [KEY.subarray(0, 16), encryptOnly]) {
      await assertReason(() => decryptJWE(jwe, key, A256), 'INVALID_KEY');
    }
  });

  it('fails authentication with the wrong key', async () => {
    const wrong = KEY.map((b) => b ^ 0xff);
    await assertReason(
      () =>
        decryptJWE(RFC7520_JWE, wrong.subarray(0, 16), {
          encryptions: ['A128GCM'],
        }),
      'DECRYPTION_FAILED',
    );
    await assertReason(
      async () => decryptJWE(await sample(), wrong, A256),
      'DECRYPTION_FAILED',
    );
  });

  it('fails authentication when any of header, iv, ciphertext or tag is altered', async () => {
    const jwe = await sample();
    const reordered = encodeHeader('{"enc":"A256GCM","alg":"dir","kid":"k1"}');
    const altered = [
      withPart(jwe, 0, reordered),
      withPart(jwe, 0, encodeHeader({ alg: 'dir', enc: 'A256GCM', kid: 'k2' })),
      ...[2, 3, 4].map((index) =>
        withPart(jwe, index, flipBit(jwe.split('.')[index] as string))
      ),
    ];
    for (const token of altered) {
      await assertReason(
        () => decryptJWE(token, KEY, A256),
        'DECRYPTION_FAILED',
      );
    }
  });
});
