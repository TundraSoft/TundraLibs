# Testing

What `@tundralibs/rapid/testing` gives you, how each kind of test is written,
and how to keep a suite green on Deno, Bun and Node at once.

---

## TL;DR

- `client(app)` drives routes through `app.fetch()` — no port, no network,
  the whole middleware onion. `{ status, headers, body, text }` back, JSON
  decoded.
- `view(overrides)` builds the frozen view bag a template receives, for
  pure template tests.
- One suite, three runtimes: import `describe`/`it` from
  `@tundralibs/rapid/testing` (re-exported from `@tundralibs/compat/test`).

---

## Setup

```ts
import { Guardian } from '@tundralibs/guardian'; // also: deno add @tundralibs/guardian
import { Application } from '@tundralibs/rapid';
import { client, describe, it } from '@tundralibs/rapid/testing';
import * as asserts from '@std/assert';

describe('users', () => {
  it('answers on /ping', async () => {
    const app = await Application.initialize({
      name: 'test',
      mode: 'DEVELOPMENT', // disclosed errors — read the real message in a failure
      logger: { handlers: [] }, // silent
    });
    app.get(
      '/ping',
      { response: Guardian.object({ ok: Guardian.boolean() }) },
      () => ({ content: { ok: true } }),
    );

    const api = client(app);
    const res = await api.get('/ping');
    asserts.assertEquals(res.status, 200);
    asserts.assertEquals(res.body, { ok: true });
    await app.stop();
  });
});
```

`mode: 'DEVELOPMENT'` is worth setting in tests: a 500 then carries the
thrown message and `debug` in its body instead of `Internal server error`.
In DEVELOPMENT every data route must declare its `response`, as in the
app itself; a test that is not about replies can set
`server: { requireResponse: false }`.
`logger: { handlers: [] }` keeps the output quiet; drop it when you want to
see the access lines.

## `client(app)` — HTTP through the whole cycle

`client(app).get|post|put|patch|delete(path, options?)` builds a `Request`
against `http://rapid.test` and hands it to `app.fetch()`; every middleware,
the router, the representer and disclosure run exactly as in production. An
empty body typed as JSON gives an `undefined` body.

| Option    | Effect                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `body`    | JSON-serialised; `content-type: application/json` unless `headers` names one.                                                   |
| `headers` | Request headers; explicit entries win.                                                                                          |
| `query`   | Query-string pairs.                                                                                                             |
| `swap`    | `true` sends the app's **resolved** swap header, so a UI test never hardcodes a header a later htmx config would silently miss. |
| `host`    | The hostname (default `rapid.test`) — for `server.api.hosts` tests. An absolute `path` overrides it.                            |

The response is `{ status, headers, body, text }`. `text` is the raw body
(`(await api.get('/pricing')).text` for a rendered page); `body` is that text
JSON-parsed when the content type includes `json`, else the text itself. Type
`body` with the call's generic — `api.get<{ ok: boolean }>('/health')` — it
defaults to `unknown`. For streams, byte bodies or
manual control call `app.fetch(new Request(...))` directly — it is the same
path.

Things to test through `client()`: error envelopes (`body.code`,
`body.requestId`), the `x-request-id` / `x-response-time` stamps, login and
session flows (see below), CSRF (`client()` sees the `set-cookie` header either way;
`csrf({ secure: false })` only when a real browser drives the test over
plain http), the fragment / page / JSON
matrix of a templated route (`swap: true` vs a plain request), and the api
surface (`host: 'api.rapid.test'` or an `/api/...` path).

An app with a socket command must listen, and `app.fetch()` refuses it unless
`app.websocket()` was mounted.
Register commands in their own function and leave them out of a test that
drives routes.

### Cookies

`client(app, { cookies: true })` keeps cookies between that client's calls, so
a login test carries nothing by hand:

```ts
import { Application } from '@tundralibs/rapid';
import { getSession, session } from '@tundralibs/rapid/middlewares';
import { client } from '@tundralibs/rapid/testing';
import * as asserts from '@std/assert';

const app = await Application.initialize({
  name: 'test',
  secret: 'a-test-secret-of-32-characters-or-more',
});
app.use(session());
app.post('/login', async (ctx) => {
  (await getSession(ctx))!.set('user', 'ada');
  return { content: 'ok' };
});
app.get('/me', async (ctx) => ({
  content: { user: (await getSession(ctx))!.get('user') },
}));

const api = client(app, { cookies: true });
await api.post('/login');
asserts.assertEquals((await api.get('/me')).body, { user: 'ada' });
```

- A cookie goes to the paths its `Path` covers. A `Max-Age` of zero or less,
  or a past `Expires`, removes it; a held cookie does not age out later.
- `Domain`, `Secure`, `SameSite` and `HttpOnly` are ignored: the client talks
  to one app in-process.
- A call with its own `cookie` header sends that one; the client still learns
  from the reply.
- `api.cookies` is a frozen `name -> value` snapshot of what it holds.

## Fakes

A route file is a function, so pass it the fake: `users(app, fakeStore)`. A
handler that calls `inject()` resolves against the app's own container:

```ts
import { Application } from '@tundralibs/rapid';
import { client } from '@tundralibs/rapid/testing';
import { inject, label } from '@tundralibs/doctor'; // also: deno add @tundralibs/doctor
import * as asserts from '@std/assert';

const Clock = label<{ now(): string }>('Clock');

const app = await Application.initialize({ name: 'test' });
app.get('/time', () => ({ content: { at: inject(Clock).now() } }));
app.container.stock(Clock, { now: () => 'FROZEN' }); // this app only
asserts.assertEquals((await client(app).get('/time')).body, { at: 'FROZEN' });
```

A test of a route with `access` binds a small `app.auth({ authenticate,
authorize })` of its own: `authorize: () => true` when authorization is not
its subject. An app that declares `access` with nothing bound refuses to
serve, as in production.

## Templates and the UI

```ts
import { html, render, template } from '@tundralibs/rapid/ui';
import { view } from '@tundralibs/rapid/testing';
import * as asserts from '@std/assert';

const Hello = template<{ name: string }>((d, v) =>
  html`<p data-path="${v.path}">Hi ${d.name}</p>`
);

asserts.assertEquals(
  render(Hello.render({ name: '<b>' }, view({ path: '/x' }))),
  '<p data-path="/x">Hi &lt;b&gt;</p>',
);
```

`view()` returns a frozen bag with `requestId: 'test-request'`,
`runtimePath: '/__rapid/ui.js'`, `path: '/'`, `asset: (p) => p` and any
overrides or projection extras; `query` stays frozen even when overridden,
so a template that mutates it fails here, not in production. The
representation matrix (fragment vs page vs JSON, `Vary`, error pages) is an
integration test through `client()` with and without `swap: true`.

The client runtime scripts have no DOM runner in the suite; rapid pins them
by source-string invariants, and the examples are the manual check.

## Sockets

`app.fetch()` serves HTTP only, so a socket command needs a listening app:
`await app.start()` on `server: { port: 0 }` and connect an
`@tundralibs/rpc` `Client` to `ws://127.0.0.1:${app.port}/ws`. A command with
`bind` is a function of its arguments: test its meaning by calling the
function it shares with the route.

## Three runtimes

rapid's tests run on Deno, Bun and Node in CI, and yours should too:

```bash
deno test -A
bun test
node --import tsx --test 'src/**/*.test.ts'
```

- Import `describe`/`it`/`beforeAll`/`afterAll` from
  `@tundralibs/rapid/testing`; they resolve to the runtime's own runner.
- Never reach for a runtime global (`Deno.*`, `Bun.*`, `process`) in a test
  that must run everywhere; `@tundralibs/compat` has the portable helpers
  (temp dirs, files, env).
- Bun and tsx read `tsconfig.json` from the working directory — run them
  from the project root.
- Timing-sensitive assertions (rate-limit windows, session TTLs) should
  use a small `window` or `ttl` and a real `setTimeout`, not fake clocks;
  the in-memory hooks use wall-clock seconds.

## What each kind of test should cover

- **Business code**: call it directly, with no app.
- **A route**: `client()`; assert status, body shape and the headers the
  route promises. Include one failure path per error code the route can
  produce.
- **A middleware**: `client()` with a stub route behind it; assert what it
  stamps on success, what survives an error, and that off-transport
  invocations pass through (or are refused, for a `guard*`).
- **A config option**: assert the boot rejects the bad value
  (`assertRejects(() => Application.initialize({...}), Error, 'the key')`)
  and that the good value has the documented effect.
- **A template**: render it with `view()` and compare strings.

A test must be able to fail. Never assert what the type checker already
proves.

---

[← Back to rAPId](../README.md)
