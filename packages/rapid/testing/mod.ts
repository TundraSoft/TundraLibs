/**
 * @fileoverview `@tundralibs/rapid/testing` — the test helpers. Re-exports
 * compat/test's lifecycle so a test file imports everything from here, and
 * adds `client()` (drive routes through `app.fetch`, no port) and `view()`
 * (a view bag for template tests).
 *
 * @example
 * ```ts ignore
 * import { afterAll, beforeAll, client, describe, it, view } from '@tundralibs/rapid/testing';
 * ```
 * @module
 */

import type { Application } from '../Application.ts';
import type { RapidView } from '../types/mod.ts';

export {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  test,
} from '@tundralibs/compat/test';

/**
 * A parsed response: `status`, `headers`, the auto-decoded `body` (typed
 * by the call's generic, `unknown` by default) and the raw `text`.
 */
export type TestResponse<B = unknown> = {
  status: number;
  headers: Headers;
  body: B;
  /** The raw response body — the page an HTML route rendered. */
  text: string;
};

/** Per-call options for a {@link client} request. */
export type ClientOptions = {
  /** JSON-serialised as the body; sets `content-type: application/json` unless `headers` names one. */
  body?: unknown;
  /** Request headers — explicit entries win over the defaults (a cookie goes here: `{ cookie: 'sid=…' }`). */
  headers?: Record<string, string>;
  /** Query-string pairs appended to `path`. */
  query?: Record<string, string>;
  /**
   * Send the request as a SWAP — sets the app's RESOLVED swap header
   * (`app.ui({ swapHeader })` or the `rapid-swap` default), so tests of
   * the fragment/page/JSON matrix never hardcode a header name that a
   * later htmx config would silently miss.
   */
  swap?: boolean;
  /**
   * The hostname the request addresses (default `rapid.test`) — for
   * `server.api.hosts` tests: `client(app).get('/users', { host:
   * 'api.rapid.test' })`. An absolute `path` overrides it.
   * @default 'rapid.test'
   */
  host?: string;
};

type ClientMethod = <B = unknown>(
  path: string,
  options?: ClientOptions,
) => Promise<TestResponse<B>>;

/**
 * A frozen {@link RapidView} for template unit tests — the same shape
 * `buildView` hands real renders (`render(MyTemplate.render(data,
 * view()))`), with sane defaults so the pairing test never hand-builds
 * the bag. Overrides (and projection extras) merge over the defaults.
 */
export function view(
  overrides: Partial<RapidView> & Record<string, unknown> = {},
): RapidView {
  return Object.freeze({
    requestId: 'test-request',
    runtimePath: '/__rapid/ui.js',
    path: '/',
    asset: (p: string): string => p, // the no-map default: pass-through
    ...overrides,
    // Frozen even when OVERRIDDEN — buildView deep-freezes query, so a
    // template mutating it must fail here, not first in production.
    query: Object.freeze({ ...overrides.query }) as Readonly<
      Record<string, string>
    >,
  });
}

/**
 * A route client over `app.fetch` — no port, JSON in/out, parsed responses.
 * An empty body typed as JSON gives an `undefined` body.
 */
export function client(app: Application): Record<
  'get' | 'post' | 'put' | 'patch' | 'delete',
  ClientMethod
> {
  const call = (method: string): ClientMethod =>
  async <B>(
    path: string,
    options: ClientOptions = {},
  ): Promise<TestResponse<B>> => {
    const url = new URL(path, `http://${options.host ?? 'rapid.test'}`);
    for (const [k, v] of Object.entries(options.query ?? {})) {
      url.searchParams.set(k, v);
    }
    const init: RequestInit = { method };
    // A `Headers` instance: case-insensitive, so an explicit `Content-Type`
    // wins over the JSON default instead of being appended beside it.
    const headers = new Headers(options.headers);
    const swapHeader = app.uiOptions?.swapHeader ?? 'rapid-swap';
    if (options.swap === true && !headers.has(swapHeader)) {
      headers.set(swapHeader, '1');
    }
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
    }
    init.headers = headers;
    const res = await app.fetch(new Request(url, init));
    const ct = res.headers.get('content-type') ?? '';
    const text = await res.text();
    const body = !ct.includes('json')
      ? text
      : text === ''
      ? undefined
      : JSON.parse(text);
    return { status: res.status, headers: res.headers, body, text };
  };
  return {
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: call('DELETE'),
  };
}
