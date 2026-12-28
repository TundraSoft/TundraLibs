/**
 * @fileoverview Carriers (standard defaults, custom header/prefix, the
 * two-header key form, Basic as an API key), HMAC payload rendering, the
 * option validation, and the PactError → status mapping.
 * @module
 */
import * as asserts from '@std/asserts';
import { encodeBase64 } from '@std/encoding';
import { describe, it } from '@tundralibs/compat/test';
import {
  extractCredential,
  failureResponse,
  isFreshTimestamp,
  queryOf,
  resolveOptions,
} from './shared.ts';
import { contentDigest } from './template.ts';
import { PactError } from '../errors/mod.ts';
import type {
  PactMiddlewareOptions,
  PactMiddlewareRequest,
} from './types/mod.ts';

function request(
  headers: Record<string, string>,
  extra: Partial<PactMiddlewareRequest> = {},
): PactMiddlewareRequest {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    method: 'get',
    path: '/x',
    header: (name) => lower[name.toLowerCase()] ?? null,
    ...extra,
  };
}

describe('extractCredential', () => {
  it('should parse each standard carrier into its scheme', async () => {
    asserts.assertEquals(
      await extractCredential(request({ authorization: 'Bearer tok-1' })),
      { scheme: 'BEARER', token: 'tok-1' },
    );
    asserts.assertEquals(
      await extractCredential(
        request({ Authorization: `basic ${btoa('ada:pw:1')}` }),
      ),
      // Scheme names are case-insensitive; only the first colon splits.
      { scheme: 'BASIC', identifier: 'ada', password: 'pw:1' },
    );
    asserts.assertEquals(
      await extractCredential(request({ authorization: 'ApiKey k1:s:1' })),
      { scheme: 'APIKEY', keyId: 'k1', secret: 's:1' },
    );
  });

  it('should decode UTF-8 Basic credentials and still preserve legacy Latin-1 clients', async () => {
    const utf8 = encodeBase64(
      new TextEncoder().encode('josé@example.com:pässwörd'),
    );
    asserts.assertEquals(
      await extractCredential(request({ authorization: `Basic ${utf8}` })),
      { scheme: 'BASIC', identifier: 'josé@example.com', password: 'pässwörd' },
    );
    const latin1 = btoa('jos\u00e9:p\u00e4ss');
    asserts.assertEquals(
      await extractCredential(request({ authorization: `Basic ${latin1}` })),
      { scheme: 'BASIC', identifier: 'josé', password: 'päss' },
    );
  });

  it('should return null for malformed, empty, or unknown carriers', async () => {
    const cases: Record<string, string>[] = [
      { authorization: 'Basic %%%not-base64%%%' },
      { authorization: `Basic ${btoa('no-colon')}` },
      { authorization: 'ApiKey no-colon' },
      { authorization: 'Bearer ' },
      { authorization: 'Bearertok' },
      { authorization: 'Digest whatever' },
      {},
    ];
    for (const headers of cases) {
      asserts.assertStrictEquals(
        await extractCredential(request(headers)),
        null,
        JSON.stringify(headers),
      );
    }
  });

  it('should honour custom headers and prefixes per carrier', async () => {
    const options = {
      bearer: { header: 'x-session', prefix: '' },
      basic: { prefix: 'Legacy' },
      apiKey: { keyHeader: 'x-api-key', secretHeader: 'x-api-secret' },
    };
    asserts.assertEquals(
      await extractCredential(request({ 'x-session': 'tok' }), options),
      { scheme: 'BEARER', token: 'tok' },
    );
    asserts.assertEquals(
      await extractCredential(
        request({ authorization: `Legacy ${btoa('u:p')}` }),
        options,
      ),
      { scheme: 'BASIC', identifier: 'u', password: 'p' },
    );
    // The standard prefix no longer matches once replaced.
    asserts.assertStrictEquals(
      await extractCredential(
        request({ authorization: `Basic ${btoa('u:p')}` }),
        options,
      ),
      null,
    );
    asserts.assertEquals(
      await extractCredential(
        request({ 'X-Api-Key': 'k9', 'X-Api-Secret': 's9' }),
        options,
      ),
      { scheme: 'APIKEY', keyId: 'k9', secret: 's9' },
    );
    asserts.assertStrictEquals(
      await extractCredential(request({ 'x-api-key': 'k9' }), options),
      null,
      'half of the two-header form is absent, not malformed',
    );
  });

  it('should route Basic to an API key when so configured', async () => {
    asserts.assertEquals(
      await extractCredential(
        request({ authorization: `Basic ${btoa('k1:s1')}` }),
        { basic: { credential: 'apiKey' } },
      ),
      { scheme: 'APIKEY', keyId: 'k1', secret: 's1' },
    );
    // Gated by the BASIC carrier, not the APIKEY scheme.
    asserts.assertStrictEquals(
      await extractCredential(
        request({ authorization: `Basic ${btoa('k1:s1')}` }),
        { schemes: ['APIKEY'], basic: { credential: 'apiKey' } },
      ),
      null,
    );
  });

  it('should ignore HMAC headers unless the scheme is on, then render the template', async () => {
    const headers = {
      'x-key-id': 'k1',
      'x-signature': 'ab12',
      'x-timestamp': '1700000000',
    };
    asserts.assertStrictEquals(await extractCredential(request(headers)), null);
    const req = request(headers, {
      method: 'post',
      path: '/billing',
      query: 'b=2&a=1',
      body: () => Promise.resolve('{"amount":5}'),
    });
    const credential = await extractCredential(req, { hmac: {} });
    asserts.assertEquals(credential, {
      scheme: 'HMAC',
      keyId: 'k1',
      signature: 'ab12',
      payload: `POST\n/billing?b=2&a=1\n1700000000\n${await contentDigest(
        '{"amount":5}',
      )}`,
      algorithm: 'SHA-256',
    });
    // Custom template: derived components, the nonce, a plain header,
    // an absent header rendering empty; custom header names still feed
    // the frozen keys.
    const custom = await extractCredential(
      request(
        {
          'x-kid': 'k1',
          'x-sig': 'ab12',
          'x-ts': '1',
          'x-nonce': 'n1',
          'x-tenant': 'acme',
        },
        {
          method: 'get',
          path: '/p',
          query: '?q=1',
          authority: 'API.Example.com:8443',
          scheme: 'HTTPS',
        },
      ),
      {
        hmac: {
          keyHeader: 'x-kid',
          signatureHeader: 'x-sig',
          timestampHeader: 'x-ts',
          algorithm: 'SHA-512',
          template:
            '${@method}|${@path}|${@request-target}|${@authority}|${@scheme}|${@target-uri}|${x-timestamp}|${x-nonce}|${x-key-id}|${x-tenant}|${x-missing}|${content-digest}',
        },
      },
    );
    asserts.assert(custom?.scheme === 'HMAC');
    asserts.assertStrictEquals(custom.algorithm, 'SHA-512');
    asserts.assertStrictEquals(
      custom.payload,
      `GET|/p|/p?q=1|api.example.com:8443|https|https://api.example.com:8443/p?q=1|1|n1|k1|acme||${await contentDigest(
        null,
      )}`,
    );
    // A request whose framing headers show a body arrived, but whose raw
    // bytes are unavailable, must not silently digest empty bytes.
    asserts.assertStrictEquals(
      await extractCredential(
        request({ ...headers, 'content-length': '17' }, { method: 'post' }),
        { hmac: {} },
      ),
      null,
    );
    asserts.assertStrictEquals(
      await extractCredential(
        request({ ...headers, 'transfer-encoding': 'chunked' }, {
          method: 'post',
        }),
        { hmac: {} },
      ),
      null,
    );
    // An explicit Content-Length: 0 is genuinely bodiless.
    const zeroLen = await extractCredential(
      request({ ...headers, 'content-length': '0' }, { method: 'post' }),
      { hmac: {} },
    );
    asserts.assert(zeroLen?.scheme === 'HMAC');
  });

  it('should read a signature header opening with the Signature token as SIGNATURE only when that scheme is on', async () => {
    const headers = {
      'x-key-id': 'pact_sk_1',
      'x-signature': 'signature c2ln',
      'x-timestamp': '1700000000',
    };
    const req = request(headers, {
      method: 'post',
      path: '/billing',
      body: () => Promise.resolve('{}'),
    });
    asserts.assertEquals(
      await extractCredential(req, { schemes: ['SIGNATURE'] }),
      {
        scheme: 'SIGNATURE',
        keyId: 'pact_sk_1',
        signature: 'c2ln',
        payload: `POST\n/billing\n1700000000\n${await contentDigest('{}')}`,
      },
    );
    // HMAC alone reads the whole value as its signature, as before.
    const hmac = await extractCredential(req, { hmac: {} });
    asserts.assert(hmac?.scheme === 'HMAC');
    asserts.assertStrictEquals(hmac.signature, 'signature c2ln');
    // The token with nothing after it, or no token, reads as absent.
    for (const value of ['Signature ', 'ab12']) {
      asserts.assertStrictEquals(
        await extractCredential(request({ ...headers, 'x-signature': value }), {
          schemes: ['SIGNATURE'],
        }),
        null,
      );
    }
  });

  it('should treat a scheme excluded by options as absent', async () => {
    asserts.assertStrictEquals(
      await extractCredential(request({ authorization: 'Bearer t' }), {
        schemes: ['APIKEY'],
      }),
      null,
    );
    asserts.assertEquals(
      await extractCredential(request({ authorization: 'ApiKey k:s' }), {
        schemes: ['APIKEY'],
      }),
      { scheme: 'APIKEY', keyId: 'k', secret: 's' },
    );
  });

  it('should read a bearer token as OAUTH for the resource a request belongs to', async () => {
    const oauth = { resources: ['https://api.dev/mcp'] };
    const bearer = { authorization: 'Bearer t' };
    asserts.assertEquals(
      await extractCredential(request(bearer, { path: '/mcp/tools' }), {
        schemes: ['APIKEY'],
        oauth,
      }),
      { scheme: 'OAUTH', token: 't', resource: 'https://api.dev/mcp' },
    );
    asserts.assertEquals(await extractCredential(request(bearer), { oauth }), {
      scheme: 'BEARER',
      token: 't',
    });
  });
});

describe('resolveOptions', () => {
  it('should fill every default and reject bad header names and skews', () => {
    const config = resolveOptions();
    asserts.assertEquals([...config.schemes], ['BEARER', 'BASIC', 'APIKEY']);
    asserts.assertEquals(config.bearer, {
      header: 'authorization',
      prefix: 'Bearer',
    });
    asserts.assertEquals(config.hmac.keyHeader, 'x-key-id');
    asserts.assertStrictEquals(config.hmac.maxSkew, 300);
    asserts.assertStrictEquals(config.encryption, null);
    asserts.assertEquals(
      [...resolveOptions({ hmac: {} }).schemes],
      ['BEARER', 'BASIC', 'APIKEY', 'HMAC'],
    );
    asserts.assertStrictEquals(
      resolveOptions({ hmac: { response: false } }).hmac.response,
      null,
    );
    asserts.assertEquals(resolveOptions({ encryption: {} }).encryption, {
      enc: 'A256GCM',
      required: false,
    });
    asserts.assertStrictEquals(
      resolveOptions({ bearer: { header: 'X-Token' } }).bearer.header,
      'x-token',
    );
    // An empty prefix on its own header is fine; on a shared one it shadows.
    resolveOptions({ bearer: { header: 'x-token', prefix: '' } });
    resolveOptions({ schemes: ['BEARER'], bearer: { prefix: '' } });
    for (
      const [options, reason] of [
        [{ bearer: { header: 'bad header' } }, 'bearer.header'],
        [{ hmac: { maxSkew: 0 } }, "'hmac.maxSkew': 0 is not a positive"],
        [{ hmac: { template: '${@path}' } }, 'hmac.template'],
        [{ bearer: { prefix: 'Bearer ' } }, "'Bearer ' contains whitespace"],
        [{ bearer: { prefix: '' } }, 'would shadow the BASIC carrier'],
        [{ apiKey: { prefix: '' } }, 'would shadow the BEARER carrier'],
      ] as const
    ) {
      const error = asserts.assertThrows(
        () => resolveOptions(options),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
      asserts.assertStringIncludes(error.message, reason);
    }
  });

  it('should reject an oauth option that could never work or that a header cannot carry', () => {
    const at = 'https://api.dev/mcp';
    const cases: [PactMiddlewareOptions, string][] = [
      [{ schemes: ['BEARER', 'OAUTH'] }, "option 'schemes'"],
      [{ oauth: { resources: [] } }, "option 'oauth.resources'"],
      [{ oauth: {} as never }, "option 'oauth.resources'"],
      [
        { oauth: { resources: [at, 'http://api.dev/x'] } },
        "option 'oauth.resources[1].url'",
      ],
      [
        { oauth: { resources: [`${at}#a`] } },
        "option 'oauth.resources[0].url'",
      ],
      [
        { oauth: { resources: ['https://u:p@api.dev/mcp'] } },
        "option 'oauth.resources[0].url'",
      ],
      [
        { oauth: { resources: [{ url: at, scopes: ['a"b'] }] } },
        "option 'oauth.resources[0].scopes'",
      ],
      [
        { oauth: { resources: [{ url: at, scopes: ['offline_access'] }] } },
        "option 'oauth.resources[0].scopes'",
      ],
      [
        { oauth: { resources: [{ url: at, metadataUrl: `${at}"` }] } },
        "option 'oauth.resources[0].metadataUrl'",
      ],
      // The same host and path, spelled differently.
      [
        { oauth: { resources: [at, 'https://API.dev:443/mcp?x=1'] } },
        'another resource already has the address api.dev/mcp',
      ],
      // The bearer carrier is read at the resource, so it can be shadowed.
      [
        {
          schemes: ['APIKEY'],
          apiKey: { prefix: '' },
          oauth: { resources: [at] },
        },
        'would shadow the BEARER carrier',
      ],
    ];
    for (const [options, reason] of cases) {
      const error = asserts.assertThrows(
        () => resolveOptions(options),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
      asserts.assertStringIncludes(error.message, reason);
    }
    for (
      const url of [
        'http://localhost:3000/mcp',
        'http://127.0.0.1/mcp',
        'http://[::1]:3000/mcp',
      ]
    ) {
      asserts.assertStrictEquals(
        resolveOptions({ oauth: { resources: [url] } }).oauth[0]?.url,
        url,
      );
    }
  });
});

describe('queryOf and isFreshTimestamp', () => {
  it('should read a bare ? as no query, like URL.search, and prefix a missing ?', () => {
    const q = (query?: string) =>
      queryOf({ method: 'GET', path: '/', header: () => null, query });
    asserts.assertStrictEquals(q(undefined), '');
    asserts.assertStrictEquals(q(''), '');
    asserts.assertStrictEquals(q('?'), '');
    asserts.assertStrictEquals(q('a=1'), '?a=1');
    asserts.assertStrictEquals(q('?a=1&b=?'), '?a=1&b=?');
  });

  it('should accept only integer seconds inside the window', () => {
    const now = Math.floor(Date.now() / 1000);
    asserts.assert(isFreshTimestamp(String(now - 30), 60));
    asserts.assertFalse(isFreshTimestamp(String(now - 61), 60));
    asserts.assertFalse(
      isFreshTimestamp(String(Date.now()), 60),
      'milliseconds',
    );
    asserts.assertFalse(isFreshTimestamp('-1', 60));
    asserts.assertFalse(isFreshTimestamp(null, 60));
  });
});

describe('failureResponse', () => {
  it('should map pact error codes to their HTTP statuses', () => {
    const cases: [string, number, string][] = [
      ['INVALID_CREDENTIALS', 401, 'INVALID_CREDENTIALS'],
      ['SESSION_EXPIRED', 401, 'SESSION_EXPIRED'],
      ['REFRESH_REUSED', 401, 'REFRESH_REUSED'],
      ['PERMISSION_DENIED', 403, 'PERMISSION_DENIED'],
      ['GRANTS_EXCEED_OWNER', 403, 'GRANTS_EXCEED_OWNER'],
      ['USER_EXISTS', 409, 'USER_EXISTS'],
      ['ENCRYPTION_INVALID', 400, 'ENCRYPTION_INVALID'],
      ['OAUTH_REQUEST_INVALID', 400, 'OAUTH_REQUEST_INVALID'],
      // Config/storage failures are 500 with the code hidden.
      ['MISSING_HOOK', 500, 'INTERNAL'],
    ];
    for (const [code, status, body] of cases) {
      const failure = failureResponse(
        // deno-lint-ignore no-explicit-any
        new PactError(code as any, {
          hook: 'x',
          status: 'y',
          userId: 'z',
          kind: 'USER',
          principal: 'p',
          permission: 'READ',
          module: 'Post',
          identifier: 'i',
          reason: 'r',
        }),
      );
      asserts.assertStrictEquals(failure?.status, status, code);
      asserts.assertStrictEquals(failure?.body.error, body, code);
    }
  });

  it('should return null for non-pact errors', () => {
    asserts.assertStrictEquals(failureResponse(new TypeError('boom')), null);
    asserts.assertStrictEquals(failureResponse('junk'), null);
  });

  it('should map MFA_LOCKED to 429', () => {
    const res = failureResponse(
      new PactError('MFA_LOCKED', { userId: 'u1', attempts: 5, window: 15 }),
    );
    asserts.assertEquals(res, { status: 429, body: { error: 'MFA_LOCKED' } });
  });
});
