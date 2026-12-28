# Errors

Every failure in rapid is a `RapidError` with a registered code, an HTTP
status, and one disclosure rule. This page is the reference: how anything
thrown becomes a response, what the client sees in each mode, every code and
when it is raised, and how to raise and read errors in your own code.

---

## TL;DR

- Throw `new RapidError('RAPID_…', { message?, details?, debug?, cause?,
  redirect? })` anywhere — handler, middleware, hook. Rapid maps the code to a
  status and builds the response; you never write an error envelope by hand.
- Anything else thrown becomes `RAPID_UNHANDLED` (500) with its message and
  stack kept in `debug`, which **never** reaches a client in PRODUCTION.
- Your business code can throw error classes of its own:
  [`app.mapError`](#your-own-error-classes) turns them into `RapidError`s in one
  place.
- **4xx `message` and `details` are public.** They describe the client's own
  request and are sent verbatim in PRODUCTION. Write them as client-facing
  text.
- **Every 500 is opaque in PRODUCTION** — `Internal server error`, whatever
  its code; other 5xx keep their generic default (`Request timed out`).
- The same envelope goes out on every transport: JSON on HTTP, an error frame
  on sockets; HTML when the UI layer resolves a
  request to a page.

---

## From a throw to a response

[`app.mapError`](#your-own-error-classes) translates it first, when you
registered one. `RapidError.from(error)` then normalises whatever a handler,
middleware or hook threw — in this order:

1. A `RapidError` is used as-is.
2. An `Error` carrying `context.code` that is a registered code (a rapid error
   re-imported across a realm boundary) is re-wrapped with its message,
   `details`, `debug` and `redirect`.
3. A `@tundralibs/guardian` validation failure — recognised structurally, no
   import — becomes `RAPID_VALIDATION_FAILED` (400) with one client-safe
   message per failing field under `details.fields`.
4. **Everything else** — a plain `Error`, a database driver's error, a
   `TypeError` from a bug, a rejected promise with a string — becomes
   `RAPID_UNHANDLED` (500). The original message and stack are stored under
   `debug`; the original error is the `cause`.

The transport then runs the shared cycle's `disclose()`: the error is logged
(a 5xx at `error` level with its stack and `debug`; a 4xx at `debug` level,
no stack — a scanner's 404s must not flood the error log), `app.onError` may
override the envelope, and the response is built from `payload(mode)`.

A reply that cannot be sent takes the same path as a throw: content that will
not serialise (a BigInt, a cycle) or a signed reply cookie that cannot be
signed. `app.onError` runs once and the request is logged and counted with the
error's status. If the hook already ran for this request and its own reply
cannot be sent, the default envelope of the original error goes out.

A header name or value HTTP cannot carry (a CR, an LF, a NUL or a character
above U+00FF) is refused where it is set, by the reply, `ctx.setHeader` or
`ctx.appendHeader`. DEVELOPMENT names the header in the message.

## What the client sees

|             | DEVELOPMENT        | PRODUCTION                                                                                       |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------ |
| `status`    | the code's status  | the same — a status is never rewritten                                                           |
| `code`      | yes                | yes                                                                                              |
| `message`   | the thrown message | 5xx: the registry default (every **500** reads `Internal server error`); 4xx: the thrown message |
| `details`   | yes                | 5xx: dropped; 4xx: kept                                                                          |
| `debug`     | yes                | **never**                                                                                        |
| `requestId` | yes                | yes                                                                                              |

`mode` defaults to `PRODUCTION`; set `mode: DEVELOPMENT` (config or options)
for local work. The body always carries `requestId`, and so does the response
header (`headers.requestId`, default `x-request-id`), so a client's report can
be matched to the server log line.

```json
{
  "code": "RAPID_ACCESS_DENIED",
  "message": "Access denied",
  "details": { "module": "Posts", "permission": "EDIT" },
  "requestId": "13504782277023891456"
}
```

### Pitfalls

- **A 4xx is a public statement.** A 400 thrown with the message
  `user 42 not in table accounts` ships that text to the caller in
  PRODUCTION. Put internal detail in `debug`, never in the `message` or
  `details` of a 4xx.
- **Do not catch and re-throw as a string.** A thrown string becomes an opaque
  500 with the string in `debug` — correct, but you lose the code you meant.
- **Guardian on server-side data.** The structural recognition turns _any_
  guardian failure into a 400 — including one from validating a database row
  you read. Validate server data inside a `try` that rethrows a
  `RAPID_UNHANDLED`, or use a plain assertion, so a corrupt row is the 500 it is.
- **`app.onError` runs in the request's ambient scope** and may return a
  replacement `{ status, content }`, or a promise of one. It receives the FULL
  `RapidError` (`debug` included) and its return is sent as-is — build the body
  from `error.payload(app.mode)` unless you mean to disclose more.
- **The replacement replaces the reply.** The failed reply's `content-type`,
  `content-encoding`, `content-length`, `content-range`, `etag`,
  `last-modified` and cache headers are dropped unless the replacement sets
  them. Without a `status` it keeps the error's.
- **It may be a redirect.** Over HTTP `{ redirect: '/login' }` needs no
  `content` and passes the same target checks as a handler's redirect.
- **A hook that throws, or returns something else**, such as no sendable
  `content` or status 204, 205 or 304, or a refused redirect, is logged and the
  default envelope is used.

## Code reference

The registry (`RAPID_ERROR_CODES`) — status, PRODUCTION message, and when
rapid raises it. Codes marked _specific_ are never derived from a bare status
(a handler that sets `status: 422` on its own reply is not an idempotency
mismatch); they are only ever thrown by name.

| Code                            | Status | PRODUCTION message                                       | Raised when                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | ------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAPID_UNHANDLED`               | 500    | Internal server error                                    | Anything thrown that is not a `RapidError` or a guardian failure. The real message/stack live in `debug`.                                                                                                                                                                                                                                                                                                                          |
| `RAPID_CONFIG`                  | 500    | Internal server error                                    | A bad option at boot or at a factory (`cors({ maxAge: -1 })`, `timeout(0)`, an unknown `authorize()` module). Usually at `initialize()`/`start()` or when a factory is called; a few misuses surface per request instead: a signing feature (`session()`, `csrf()`, `{ signed: true }`) with no app `secret`, a `rateLimit()` `max` function that returns no positive integer, `fetch()` on an app with socket commands.           |
| `RAPID_VALIDATION_FAILED`       | 400    | Request validation failed                                | A guardian schema failed (`details.fields`), a malformed JSON/form body, a rejected encrypted payload (`details.reason`).                                                                                                                                                                                                                                                                                                          |
| `RAPID_QUERY_INVALID`           | 400    | Invalid query                                            | The query string breached `server.query` caps (filters, sorts, value length, array items).                                                                                                                                                                                                                                                                                                                                         |
| `RAPID_RESPONSE_INVALID`        | 500    | Internal server error                                    | A reply rapid cannot send: a redirect that would leave the origin, a 1xx status, a bad cookie name, a handler returning something that is not a reply, content that cannot be serialised, a header name or value HTTP cannot carry, a handler writing after `respond()`.                                                                                                                                                           |
| `RAPID_TEMPLATE_RENDER`         | 500    | Internal server error                                    | A UI template, layout, `title`/`meta` callback or view projection threw while rendering.                                                                                                                                                                                                                                                                                                                                           |
| `RAPID_UNAUTHENTICATED`         | 401    | Authentication required                                  | No usable credential (`pactAuth` with `optional: false`, `authorize()` on an anonymous request, a login route rejecting a password), or a declared `access` refused for an anonymous caller (`details: { access }`, the route pattern only in `debug.action`).                                                                                                                                                                     |
| `RAPID_ACCESS_DENIED`           | 403    | Access denied                                            | An identified caller is refused: a declared `access` the binding denies (`details: { access }`, the route pattern only in `debug.action`), `authorize(module, permission)` without the grant (`details: { module, permission }`, plus `tenant` when tenant-scoped), an `Origin` an [`mcp()`](./Rapid-MCP.md) address does not list, or a guarded middleware on a transport it does not support (`details: { transport, guards }`). |
| `RAPID_AUTH_UNBOUND`            | 500    | Internal server error                                    | A route or socket command declares `access` and no `app.auth()` binding is registered. Fails `start()` or the first `fetch()`.                                                                                                                                                                                                                                                                                                     |
| `RAPID_AUTH_UNAVAILABLE`        | 503    | Authentication unavailable                               | _specific_ — the binding's `authenticate` threw something other than a 4xx `RapidError`, on an action that declares `access`.                                                                                                                                                                                                                                                                                                      |
| `RAPID_CACHE_UNBOUND`           | 500    | Internal server error                                    | A route declares `cache` and there is no `app.cache()` store (fails `start()` or the first `fetch()`), or `invalidateCache()` is called without one.                                                                                                                                                                                                                                                                               |
| `RAPID_COMPOSE_UNKNOWN_ROUTE`   | 500    | Internal server error                                    | A `compose` part names a path no GET route has. Fails at boot.                                                                                                                                                                                                                                                                                                                                                                     |
| `RAPID_COMPOSE_PARTS`           | 400    | Invalid parts selection                                  | _specific_ — `?parts=` is repeated, has an empty or repeated name, names a part the page does not declare, or asks for HTML of a part with no template.                                                                                                                                                                                                                                                                            |
| `RAPID_CSRF_INVALID`            | 403    | CSRF token invalid                                       | A state-changing request without a valid, session-bound CSRF token (`csrf()`).                                                                                                                                                                                                                                                                                                                                                     |
| `RAPID_NOT_FOUND`               | 404    | Not found                                                | No route matched — including a `uiOnly` or UI runtime route requested on the api surface.                                                                                                                                                                                                                                                                                                                                          |
| `RAPID_METHOD_NOT_ALLOWED`      | 405    | Method not allowed                                       | The path exists for other methods (`details.allow`, mirrored in the `Allow` header).                                                                                                                                                                                                                                                                                                                                               |
| `RAPID_CONFLICT`                | 409    | Conflict                                                 | Free for app use — a generic state conflict.                                                                                                                                                                                                                                                                                                                                                                                       |
| `RAPID_IDEMPOTENCY_KEY_INVALID` | 400    | Idempotency key invalid                                  | _specific_ — the `Idempotency-Key` header exceeds 255 characters.                                                                                                                                                                                                                                                                                                                                                                  |
| `RAPID_IDEMPOTENCY_IN_FLIGHT`   | 409    | A request with this idempotency key is already in flight | _specific_ — the key's first attempt has not finished (or was cut off by `timeout()` and is still detached).                                                                                                                                                                                                                                                                                                                       |
| `RAPID_IDEMPOTENCY_MISMATCH`    | 422    | Idempotency key reused with a different request          | _specific_ — the key was first used with another method, path or body (fingerprint differs).                                                                                                                                                                                                                                                                                                                                       |
| `RAPID_PAYLOAD_TOO_LARGE`       | 413    | Payload too large                                        | The body exceeded `server.maxBodySize`, a file exceeded `uploads.maxSize`, or more than `uploads.maxFiles` parts.                                                                                                                                                                                                                                                                                                                  |
| `RAPID_UNSUPPORTED_MEDIA`       | 415    | Unsupported media type                                   | An upload's extension is not in `uploads.allowedExtensions`, or its bytes do not match its extension; or a request to an `mcp()` address is not `application/json`.                                                                                                                                                                                                                                                                |
| `RAPID_TIMEOUT`                 | 504    | Request timed out                                        | `timeout(seconds)` fired. The work keeps running detached — see the middleware catalog.                                                                                                                                                                                                                                                                                                                                            |
| `RAPID_RATE_LIMITED`            | 429    | Too many requests                                        | `rateLimit()` budget exceeded (`retry-after` set).                                                                                                                                                                                                                                                                                                                                                                                 |
| `RAPID_UPLOADS_UNAVAILABLE`     | 501    | File uploads are not available in this runtime           | A file part arrived with no upload directory: on Workers or in the browser with `uploads.path` unset.                                                                                                                                                                                                                                                                                                                              |

The `RAPID_` prefix is reserved for the framework.

## Raising errors in your code

```ts
import { RapidError } from '@tundralibs/rapid';

declare const orders: { find(id: string): Promise<{ owner: string } | null> };
declare const me: string;

async function loadOrder(id: string) {
  const order = await orders.find(id);
  if (order === null) {
    // 4xx: message + details are PUBLIC — say what the client can act on.
    throw new RapidError('RAPID_NOT_FOUND', {
      message: 'No such order',
      details: { id },
    });
  }
  if (order.owner !== me) {
    // Internal reasoning goes in `debug`: never rendered in PRODUCTION.
    throw new RapidError('RAPID_ACCESS_DENIED', {
      debug: { owner: order.owner, caller: me },
    });
  }
  return order;
}
```

`details` is a plain JSON-serialisable object (a BigInt fails serialisation
and turns the response into a 500; functions and `undefined` are silently
dropped).
`cause` keeps the original error for the server log.

### Redirect instead of an error page

`redirect` names where a browser goes instead of seeing the error page:

```ts
import { RapidError } from '@tundralibs/rapid';

function requireCart(cart: string | undefined): string {
  if (cart !== undefined) return cart;
  throw new RapidError('RAPID_NOT_FOUND', {
    message: 'No open cart',
    redirect: '/shop',
  });
}
```

It answers a GET or HEAD with a 302 in two cases:

- rapid would have answered with an [error page](./Rapid-UI.md#errors);
- a browser opened the address, whatever the route returns: a download, an
  image, JSON. rapid can tell by the `Accept` header, where a browser names
  `text/html`. A script's `fetch()` and an `<img>` do not.

A POST, a swap, the `api` surface, a socket frame, a composed part and an MCP
call get the error as usual, and none of them names the address. `app.onError`
runs first and its reply wins.

The address passes the same checks as a handler's redirect. If it is refused,
that is logged and the error page goes out. An empty address counts as none.

A refused `access` gets its `redirect` from the auth binding: see
[Redirect a refused page](./Rapid-Auth.md#redirect-a-refused-page).

## Your own error classes

Code that knows nothing of rapid throws errors of its own, with its own codes.
Turn them into `RapidError`s once, before the app starts:

```ts
import { Application, RapidError } from '@tundralibs/rapid';

class ShopError extends Error {
  constructor(
    readonly code: 'SOLD_OUT' | 'NO_SUCH_ITEM',
    message: string,
  ) {
    super(message);
  }
}

const RAPID_CODES = {
  SOLD_OUT: 'RAPID_CONFLICT',
  NO_SUCH_ITEM: 'RAPID_NOT_FOUND',
} as const;

const app = await Application.initialize({ name: 'shop' });
app.mapError((error) =>
  error instanceof ShopError
    ? new RapidError(RAPID_CODES[error.code], {
      message: error.message,
      details: { reason: error.code },
      cause: error,
    })
    : undefined
);

app.post('/buy', () => {
  throw new ShopError('SOLD_OUT', 'The last one is gone');
});
// 409 {"code":"RAPID_CONFLICT","message":"The last one is gone","details":{"reason":"SOLD_OUT"},…}
```

It covers routes, socket commands, composed parts and the tools and prompts of
[`mcp()`](./Rapid-MCP.md#errors). `ctx.action` names the one that failed.

- **Return nothing to keep the error.** So does any value that is not an
  `Error`. An error rapid still does not know is a 500.
- **It gets rapid's own errors too.** Leave those alone unless you mean to
  change them: `idempotency()`, for one, goes by `RAPID_TIMEOUT`.
- **It runs inside every `app.use()` middleware**, around the `access` check,
  the route's own middleware and the handler. A `catch` out there gets the
  mapped error, and so does `app.onError`. What is thrown further out, such as
  the 404 of an unknown URL, is mapped just before `app.onError`.
- **It sees each error once** per request or socket frame, and may be async.
- **If it throws, that is the error.** The one it was given is then logged,
  unless you threw a `RapidError`.
- **`authenticate` is judged before it.** Only a `RapidError` is a refusal there,
  so an error class of yours counts as [an outage](./Rapid-Auth.md#bind-an-auth-platform).

## Reading errors

- **Server log.** Every 5xx logs `message`, `code`, `requestId`, `stack` and
  `debug` at `error`; every 4xx logs `message`, `code`, `requestId` at
  `debug`; and the access line (`logger.access`) carries the `code` with the
  status and duration. Correlate on `requestId`.
- **In tests.** `app.fetch(new Request(...))` returns the JSON envelope;
  a socket command rejects with `{ code, message, data? }`.
- **`RapidError.from(x)`** is exported for app-level boundaries (a queue
  consumer, a CLI) that want the same normalisation.

## Sockets

A socket command's failure rides rpc's error frame as `{ code, message,
data? }`. A framework error keeps its code; a handler-authored error reply
(a `{ status: 422, content: {...} }` returned from the handler) gets the
registry code for that exact status (`409` → `RAPID_CONFLICT`, `404` →
`RAPID_NOT_FOUND`); a status with no registry code falls back by class —
`RAPID_VALIDATION_FAILED` for 4xx, `RAPID_UNHANDLED` for 5xx — and keeps its
content as `data`, so a socket
client learns the same thing an HTTP client would.

---

[← Back to rAPId](../README.md)
