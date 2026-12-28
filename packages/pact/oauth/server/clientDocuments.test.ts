/**
 * @fileoverview Tests for reading a client from the document its id is the
 * address of: which addresses are fetched, which documents are believed, and
 * for how long.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Pact, PactError } from '../../mod.ts';
import type {
  PactOAuthClientDocumentsOptions,
  PactOAuthServerHooks,
} from '../../types/mod.ts';
import { clientDocuments, oauthServer } from './mod.ts';

const ID = 'https://app.dev/client.json';
const CLIENT = {
  id: ID,
  name: 'App',
  redirectUris: ['https://app.dev/cb'],
};

const text = (changes: Record<string, unknown> = {}) =>
  JSON.stringify({
    client_id: ID,
    client_name: 'App',
    redirect_uris: ['https://app.dev/cb'],
    ...changes,
  });

const json = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Response(body, {
    headers: { 'content-type': 'application/json', ...headers },
  });

type Answer = (
  id: string,
  init: RequestInit,
) => Response | Promise<Response>;

/** A helper whose network is `answer`, and the requests it made. */
function reading(
  answer: Answer = () => json(text()),
  options: PactOAuthClientDocumentsOptions = {},
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const find = clientDocuments({
    ...options,
    fetch: async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return await answer(String(input), init);
    },
  });
  return { calls, find };
}

/** Run with the clock `seconds` ahead. */
async function later<T>(seconds: number, run: () => Promise<T>): Promise<T> {
  const { now } = Date;
  Date.now = () => now() + seconds * 1000;
  try {
    return await run();
  } finally {
    Date.now = now;
  }
}

const never = new Promise<never>(() => {});

describe('clientDocuments', () => {
  it('reads a client from the document at its id', async () => {
    const { calls, find } = reading(() =>
      json(text({
        client_uri: 'https://app.dev/about',
        grant_types: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_method: 'none',
        logo_uri: 'https://app.dev/logo.png',
      }))
    );
    asserts.assertEquals(await find(ID), {
      ...CLIENT,
      uri: 'https://app.dev/about',
      grantTypes: ['authorization_code', 'refresh_token'],
    });
    asserts.assertStrictEquals(calls.length, 1);
    const { url, init: { signal, ...init } } = calls[0]!;
    asserts.assertStrictEquals(url, ID);
    asserts.assert(signal instanceof AbortSignal);
    // Workers know neither `redirect: 'error'` nor `credentials`.
    asserts.assertEquals(init, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
    });
  });

  it('asks no network for an id that is not a public address', async () => {
    const lookups: string[] = [];
    const { calls, find } = reading(undefined, {
      lookup: (host) => {
        lookups.push(host);
        return Promise.resolve(['8.8.8.8']);
      },
    });
    for (
      const id of [
        '',
        'web',
        'http://app.dev/c',
        'HTTPS://app.dev/c',
        'https://APP.dev/c',
        'https://app.dev',
        'https://app.dev/',
        'https://app.dev/?a=1',
        'https://app.dev:443/c',
        'https://app.dev/c#a',
        'https://app.dev/c#',
        'https://a:b@app.dev/c',
        'https://a@app.dev/c',
        'https://app.dev/a/../c',
        'https://app.dev/a/%2e%2e/c',
        'https://app.dev/a b',
        ' https://app.dev/c',
        'https://app.dev\\c',
        `https://app.dev/${'a'.repeat(2033)}`,
        'https://app/c',
        'https://app.dev./c',
        'https://localhost/c',
        'https://localhost./c',
        'https://a.localhost/c',
        'https://printer.local/c',
        'https://db.internal/c',
        'https://db.internal./c',
        'https://nas.home.arpa/c',
        'https://home.arpa/c',
        'https://127.0.0.1/c',
        'https://8.8.8.8/c',
        'https://127.1/c',
        'https://2130706433/c',
        'https://0x7f.0.0.1/c',
        'https://0177.0.0.1/c',
        'https://127.0.0.1./c',
        'https://[::1]/c',
        'https://[2001:4860:4860::8888]/c',
      ]
    ) {
      asserts.assertStrictEquals(await find(id), null, id);
    }
    asserts.assertEquals(calls, []);
    asserts.assertEquals(lookups, []);
  });

  it('accepts every other spelling of a public name', async () => {
    for (
      const id of [
        'https://app.dev:8443/c',
        'https://app.dev/c?v=1',
        'https://xn--bcher-kva.example/Client',
        'https://localhost.app.dev/c',
        'https://internal.dev/c',
        'https://myhome.arpa/c',
        'https://1.2.3.4.app.dev/c',
        `https://app.dev/${'a'.repeat(2032)}`,
      ]
    ) {
      const { find } = reading((url) => json(text({ client_id: url })));
      asserts.assertStrictEquals((await find(id))?.id, id);
    }
  });

  it('refuses a name that leads anywhere private', async () => {
    const cases: [() => Promise<string[]>, boolean][] = [
      [() => Promise.resolve(['8.8.8.8', '2001:4860:4860::8888']), true],
      [() => Promise.resolve(['8.8.8.8', '10.0.0.1']), false],
      [() => Promise.resolve(['169.254.169.254']), false],
      [() => Promise.resolve(['::ffff:127.0.0.1']), false],
      [() => Promise.resolve(['fd00::1']), false],
      [() => Promise.resolve([]), false],
      [() => Promise.resolve(['not an address']), false],
      [() => Promise.reject(new Error('NXDOMAIN')), false],
    ];
    for (const [answer, allowed] of cases) {
      const hosts: string[] = [];
      const { calls, find } = reading(
        () => json(text({ client_id: 'https://app.dev:8443/c' })),
        {
          lookup: (host) => {
            hosts.push(host);
            return answer();
          },
        },
      );
      const client = await find('https://app.dev:8443/c');
      asserts.assertStrictEquals(client !== null, allowed);
      asserts.assertStrictEquals(calls.length, allowed ? 1 : 0);
      asserts.assertEquals(hosts, ['app.dev']);
    }
  });

  it('asks allow every time, even for a client it remembers', async () => {
    let answer: unknown = true;
    const asked: string[] = [];
    const { calls, find } = reading(undefined, {
      allow: (url) => {
        asked.push(url.href);
        return answer as boolean;
      },
    });
    asserts.assertEquals(await find(ID), CLIENT);
    for (const no of [false, undefined, 1, Promise.resolve(false)]) {
      answer = no;
      asserts.assertStrictEquals(await find(ID), null);
    }
    answer = Promise.resolve(true);
    asserts.assertEquals(await find(ID), CLIENT);
    asserts.assertStrictEquals(calls.length, 1);
    asserts.assertEquals(asked, Array(6).fill(ID));
    // A rule that breaks is the app's to know about.
    const broken = reading(undefined, {
      allow: () => {
        throw new TypeError('no rules');
      },
    });
    await asserts.assertRejects(() => broken.find(ID), TypeError);
  });

  it('believes only a small JSON answer with status 200', async () => {
    const plain = (body: string, type?: string, status = 200) =>
      new Response(body, {
        status,
        headers: type === undefined ? {} : { 'content-type': type },
      });
    const padded = (size: number) => {
      const body = text();
      return body + ' '.repeat(size - body.length);
    };
    const cases: [string, Answer, boolean][] = [
      ['charset', () => plain(text(), 'Application/JSON; charset=utf-8'), true],
      ['suffix', () => plain(text(), 'application/cimd+json'), true],
      ['html', () => plain(text(), 'text/html'), false],
      ['text', () => plain(text(), 'text/plain; a=application/json'), false],
      ['jsonp', () => plain(text(), 'application/jsonp'), false],
      ['no type', () => json(text(), { 'content-type': '' }), false],
      ['201', () => plain(text(), 'application/json', 201), false],
      ['404', () => plain(text(), 'application/json', 404), false],
      [
        'redirect',
        () =>
          new Response(text(), {
            status: 302,
            headers: { location: ID, 'content-type': 'application/json' },
          }),
        false,
      ],
      // What a browser makes of a redirect it was told not to follow.
      ['opaque', () => Response.error(), false],
      ['no body', () => json(null), false],
      ['largest', () => json(padded(5120)), true],
      ['too large', () => json(padded(5121)), false],
      ['not JSON', () => json('{'), false],
      [
        'not UTF-8',
        () =>
          json(
            new Uint8Array([
              ...new TextEncoder().encode(text()).slice(0, -1),
              ...[0x2c, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d],
            ]),
          ),
        false,
      ],
      ['network', () => Promise.reject(new TypeError('refused')), false],
    ];
    for (const [name, answer, believed] of cases) {
      asserts.assertEquals(
        await reading(answer).find(ID),
        believed ? CLIENT : null,
        name,
      );
    }
  });

  it('stops reading at the limit and at the timeout', async () => {
    const chunk = new Uint8Array(1024).fill(0x20);
    let sent = 0;
    const endless = reading(() =>
      json(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            sent++;
            controller.enqueue(chunk);
          },
        }),
      )
    );
    asserts.assertStrictEquals(await endless.find(ID), null);
    asserts.assert(sent < 10);
    // The rest of the answer is not wanted, so the request is closed.
    asserts.assertStrictEquals(endless.calls[0]!.init.signal?.aborted, true);

    const silent = () => json(new ReadableStream<Uint8Array>({}));
    const stuck: [Answer | undefined, PactOAuthClientDocumentsOptions][] = [
      // Headers arrive, a body never does.
      [silent, {}],
      // A transport that ignores the signal.
      [() => never, {}],
      [undefined, { lookup: () => never }],
    ];
    for (const [answer, options] of stuck) {
      const { calls, find } = reading(answer, { timeout: 0.02, ...options });
      asserts.assertStrictEquals(await find(ID), null);
      for (const { init } of calls) {
        asserts.assertStrictEquals(init.signal?.aborted, true);
      }
    }
  });

  it('refuses a document that is not one of a public client', async () => {
    const cases: Record<string, unknown>[] = [
      { client_id: undefined },
      { client_id: `${ID}/` },
      { client_id: [ID] },
      { client_name: undefined },
      { client_name: '' },
      { client_name: '  ' },
      { client_name: 7 },
      { client_name: 'a'.repeat(201) },
      { client_name: 'a\nb' },
      { client_name: 'a\u0000' },
      { client_name: 'a\u0085' },
      { client_name: 'a\u2028b' },
      // These show the text after them in another order.
      { client_name: 'a\u202Eb' },
      { client_name: 'a\u2066b' },
      { client_name: 'a\u200Fb' },
      { client_name: 'a\u061Cb' },
      { redirect_uris: undefined },
      { redirect_uris: 'https://app.dev/cb' },
      { redirect_uris: [] },
      { redirect_uris: ['app:/cb', 'http://app.dev/cb', 7] },
      { client_secret: 'x' },
      { client_secret: null },
      { client_secret_expires_at: 0 },
      { token_endpoint_auth_method: 'client_secret_post' },
      { token_endpoint_auth_method: 'private_key_jwt' },
      { token_endpoint_auth_method: null },
    ];
    for (const changes of cases) {
      const { find } = reading(() => json(text(changes)));
      asserts.assertStrictEquals(await find(ID), null, JSON.stringify(changes));
    }
    for (const body of ['null', '[]', '"x"', '7', '{"__proto__":{}}']) {
      asserts.assertStrictEquals(
        await reading(() => json(body)).find(ID),
        null,
      );
    }
  });

  it('leaves out what it cannot use', async () => {
    const read = (changes: Record<string, unknown>) =>
      reading(() => json(text(changes))).find(ID);
    for (
      const uri of [
        'javascript:alert(1)',
        'http://app.dev/',
        'http://localhost/',
        'https://a:b@app.dev/',
        'https://app.dev/"onclick=',
        '/about',
        7,
        null,
      ]
    ) {
      asserts.assertEquals(await read({ client_uri: uri }), CLIENT);
    }
    asserts.assertEquals(
      await read({
        redirect_uris: ['app:/cb', 'http://localhost/cb', 'https://app.dev/#a'],
        grant_types: ['refresh_token', 7],
      }),
      {
        ...CLIENT,
        redirectUris: ['http://localhost/cb'],
        grantTypes: ['refresh_token'],
      },
    );
    asserts.assertEquals(await read({ grant_types: 'refresh_token' }), CLIENT);
    asserts.assertStrictEquals(
      (await read({ client_name: 'é'.repeat(200) }))?.name.length,
      200,
    );
  });

  it('remembers a client as long as its document says', async () => {
    const cases: [string | null, number, number][] = [
      // The header, seconds it is remembered, and seconds it is not.
      [null, 299, 301],
      ['public', 299, 301],
      ['max-age=60', 59, 61],
      ['public, Max-Age="60"', 59, 61],
      ['max-age=99999999', 86_399, 86_401],
      ['max-age=0', -1, 0],
      ['no-store', -1, 0],
      ['no-cache, max-age=60', -1, 0],
      ['max-age=60, no-store', -1, 0],
      ['max-age=soon', -1, 0],
      // Meant for shared caches, which this is not.
      ['s-maxage=60', 299, 301],
    ];
    for (const [header, kept, gone] of cases) {
      const { calls, find } = reading(() =>
        json(text(), header === null ? {} : { 'cache-control': header })
      );
      await find(ID);
      if (kept >= 0) {
        asserts.assertEquals(await later(kept, () => find(ID)), CLIENT);
        asserts.assertStrictEquals(calls.length, 1, `${header}`);
      }
      asserts.assertEquals(await later(gone, () => find(ID)), CLIENT);
      asserts.assertStrictEquals(calls.length, 2, `${header}`);
    }
  });

  it('never remembers a refusal, nor more than 500 clients', async () => {
    let up = false;
    const down = reading(() =>
      up ? json(text()) : json('', { 'cache-control': 'max-age=60' })
    );
    asserts.assertStrictEquals(await down.find(ID), null);
    up = true;
    asserts.assertEquals(await down.find(ID), CLIENT);

    const { calls, find } = reading((url) => json(text({ client_id: url })));
    const id = (n: number) => `https://app.dev/${n}`;
    for (let n = 0; n <= 500; n++) await find(id(n));
    await find(id(1));
    asserts.assertStrictEquals(calls.length, 501);
    await find(id(0));
    asserts.assertStrictEquals(calls.length, 502);

    // Those that must not be remembered push nobody out.
    const some = reading((url) =>
      json(
        text({ client_id: url }),
        url === ID ? {} : { 'cache-control': 'no-store' },
      )
    );
    for (let n = 0; n <= 500; n++) await some.find(n === 0 ? ID : id(n));
    await some.find(ID);
    asserts.assertStrictEquals(some.calls.length, 501);
  });

  it('makes one request for calls that arrive together', async () => {
    const { calls, find } = reading((url) => json(text({ client_id: url })));
    const other = `${ID}?2`;
    const found = await Promise.all([find(ID), find(ID), find(other)]);
    asserts.assertEquals(found.map((client) => client?.id), [ID, ID, other]);
    asserts.assertEquals(calls.map(({ url }) => url), [ID, other]);

    // A request that never comes back holds up nobody after it.
    let hang = true;
    const stuck = reading(() => hang ? never : json(text()), { timeout: 0.02 });
    asserts.assertEquals(
      await Promise.all([stuck.find(ID), stuck.find(ID)]),
      [null, null],
    );
    hang = false;
    asserts.assertEquals(await stuck.find(ID), CLIENT);
    asserts.assertStrictEquals(stuck.calls.length, 2);
  });

  it('leaves no timer behind', async () => {
    const { clearTimeout, setTimeout } = globalThis;
    const running = new Set<unknown>();
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      const timer = setTimeout(...args);
      running.add(timer);
      return timer;
    }) as typeof setTimeout;
    globalThis.clearTimeout = (timer) => {
      running.delete(timer);
      clearTimeout(timer);
    };
    try {
      await reading().find(ID);
      asserts.assertStrictEquals(running.size, 0);
    } finally {
      Object.assign(globalThis, { clearTimeout, setTimeout });
    }
  });

  it('refuses a timeout that is no time', () => {
    for (const timeout of [0, -1, NaN, Infinity, 61]) {
      const error = asserts.assertThrows(
        () => clientDocuments({ timeout }),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
      asserts.assertStrictEquals(error.context.option, 'timeout');
    }
  });

  it('serves as the getClient of a sign-in server', async () => {
    const { find } = reading(() =>
      json(text({ redirect_uris: ['http://127.0.0.1/cb'] }))
    );
    const unused = () => {
      throw new Error('not for this test');
    };
    const hooks: PactOAuthServerHooks = {
      getClient: find,
      saveCode: unused,
      consumeCode: unused,
      saveConnection: unused,
      getConnection: unused,
      rotateConnection: unused,
      deleteConnection: unused,
      saveAccessToken: unused,
      getAccessToken: unused,
    };
    const ai = oauthServer(
      Pact.create({
        bits: { READ: 1n },
        modulePermissions: { Post: ['READ'] },
      }),
      {
        issuer: 'https://id.dev',
        resources: ['https://api.dev/mcp'],
        clientDocuments: true,
        hooks,
      },
    );
    const request = await ai.authorize(
      new URLSearchParams({
        response_type: 'code',
        client_id: ID,
        redirect_uri: 'http://127.0.0.1:51004/cb',
        code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        code_challenge_method: 'S256',
      }),
    );
    asserts.assert(request.ok);
    asserts.assertStrictEquals(request.client.name, 'App');
    asserts.assertStrictEquals(request.clientHost, 'app.dev');
    asserts.assertStrictEquals(request.redirectHost, '127.0.0.1:51004');
  });
});
