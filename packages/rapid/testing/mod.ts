/**
 * @fileoverview `@tundralibs/rapid/testing` — the test helpers. Re-exports
 * compat/test's lifecycle so a test file imports everything from here, and
 * adds `client()` (drive routes through `app.fetch`, no port), `socket()`
 * (drive socket commands and channels, no port) and `view()` (a view bag for
 * template tests).
 *
 * @example
 * ```ts ignore
 * import { afterAll, beforeAll, client, describe, it, socket, view } from '@tundralibs/rapid/testing';
 * ```
 * @module
 */

import type { ServerWebSocket } from '@tundralibs/compat/webserver';
import type {
  InboundFrame,
  MessageFrame,
  OutboundFrame,
  ResultFrame,
  ServerErrorFrame,
  SubscribedFrame,
} from '@tundralibs/rpc';
import type { Application } from '../Application.ts';
import type { RapidApplicationSocketData, RapidView } from '../types/mod.ts';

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

/** Options of the {@link client} itself. */
export type TestClientOptions = {
  /**
   * Keep cookies between this client's calls: every reply's `set-cookie` is
   * remembered and sent back to the paths it names (RFC 6265 path match). A
   * `Max-Age` of zero or less, or a past `Expires`, removes the cookie;
   * expiry is read only when the cookie arrives. `Domain`, `Secure`,
   * `SameSite` and `HttpOnly` are ignored — the client talks to one app
   * in-process. A call with its own `cookie` header sends that one as given.
   * @default false
   */
  cookies?: boolean;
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

/** Whether `start()` mounts a socket for `app`: a command or a channel. */
const mountsSocket = (app: Application): boolean =>
  app.socketCommands.length > 0 || app.channels.size > 0;

type JarCookie = { name: string; value: string; path: string };

/** RFC 6265 §5.1.4 path-match. */
const pathMatches = (path: string, cookiePath: string): boolean =>
  path === cookiePath ||
  (path.startsWith(cookiePath) &&
    (cookiePath.endsWith('/') || path[cookiePath.length] === '/'));

/** Keep, replace or remove the cookie one `set-cookie` line describes. */
function learn(
  jar: Map<string, JarCookie>,
  line: string,
  requestPath: string,
): void {
  const [pair = '', ...attributes] = line.split(';');
  const eq = pair.indexOf('=');
  const name = pair.slice(0, eq).trim();
  if (eq < 0 || name === '') return;
  // The default path is the "directory" of the request path (§5.1.4).
  let path = requestPath.slice(0, requestPath.lastIndexOf('/')) || '/';
  let maxAge: number | undefined;
  let expires: number | undefined;
  for (const attribute of attributes) {
    const [key = '', ...rest] = attribute.split('=');
    const value = rest.join('=').trim();
    switch (key.trim().toLowerCase()) {
      case 'path':
        if (value.startsWith('/')) path = value;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(value)) maxAge = Number(value);
        break;
      case 'expires':
        expires = Date.parse(value);
        break;
    }
  }
  const key = `${name};${path}`; // neither part can hold a `;`
  // `Max-Age` wins over `Expires`; an unparsable date compares false.
  const expired = maxAge !== undefined
    ? maxAge <= 0
    : expires !== undefined && expires <= Date.now();
  if (expired) jar.delete(key);
  else jar.set(key, { name, value: pair.slice(eq + 1).trim(), path });
}

/**
 * A route client over `app.fetch` — no port, JSON in/out, parsed responses.
 * An empty body typed as JSON gives an `undefined` body.
 *
 * It stands for a started app: on one with socket commands or channels, a
 * request first mounts the socket with `app.websocket()`, after which
 * registering a command and `app.start()` with its own listener are refused.
 *
 * `cookies` on the returned object is a frozen `name -> value` snapshot of
 * what the client holds, with values as the server sent them; of two cookies
 * with one name, the one with the longer path. Without
 * `{ cookies: true }` it is `{}`.
 */
export function client(
  app: Application,
  clientOptions: TestClientOptions = {},
):
  & Record<'get' | 'post' | 'put' | 'patch' | 'delete', ClientMethod>
  & { readonly cookies: Readonly<Record<string, string>> } {
  const jar = new Map<string, JarCookie>();
  // Longest path first, the order a browser sends them in.
  const held = (): JarCookie[] =>
    [...jar.values()].sort((a, b) => b.path.length - a.path.length);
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
    if (!headers.has('cookie')) {
      const cookie = held()
        .filter((c) => pathMatches(url.pathname, c.path))
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');
      if (cookie !== '') headers.set('cookie', cookie);
    }
    init.headers = headers;
    if (mountsSocket(app)) {
      await app.websocket().catch((error) => {
        // `fetch()` needs the mount only for the commands of an app that is
        // not running; otherwise it serves, or gives its own refusal.
        if (app.socketCommands.length > 0 && !app.running) throw error;
      });
    }
    const res = await app.fetch(new Request(url, init));
    if (clientOptions.cookies === true) {
      for (const line of res.headers.getSetCookie()) {
        learn(jar, line, url.pathname);
      }
    }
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
    get cookies() {
      return Object.freeze(
        Object.fromEntries(held().reverse().map((c) => [c.name, c.value])),
      );
    },
  };
}

/** What the upgrade request of a {@link socket} connection carries. */
export type TestSocketOptions = {
  /** Upgrade headers — a credential or an `origin` goes here. */
  headers?: Record<string, string>;
  /** Upgrade query pairs, read back as `ctx.connection.query`. */
  query?: Record<string, string>;
  /**
   * Cookies for the `cookie` upgrade header, sent as given — pass the
   * `cookies` of a {@link client}. A `cookie` entry in `headers` wins.
   */
  cookies?: Readonly<Record<string, string>>;
};

/**
 * A connection opened by {@link socket}. Each call resolves with the server's
 * answer frame as received — a refusal is an answer, not a rejection — and
 * rejects when no answer came or the connection is closed.
 */
export type TestSocket = {
  /** Invoke a command (`cmd` frame). */
  send(
    command: string,
    payload?: unknown,
  ): Promise<ResultFrame | ServerErrorFrame>;
  /** Subscribe to a channel (`sub` frame). */
  subscribe(
    channel: string,
  ): Promise<SubscribedFrame | ResultFrame | ServerErrorFrame>;
  /** Leave a channel (`unsub` frame). */
  unsubscribe(
    channel: string,
  ): Promise<SubscribedFrame | ResultFrame | ServerErrorFrame>;
  /** Every message pushed to this connection so far, oldest first. */
  readonly messages: readonly Pick<MessageFrame, 'channel' | 'data'>[];
  /** Disconnect, as a client going away does. */
  close(): Promise<void>;
};

/**
 * A socket connection with no listener: it drives the handler of
 * `app.websocket()`, so the origin check, the auth binding, `bind`, `access`,
 * middleware and the error envelope all run as on a real connection.
 *
 * It mounts that handler, with the rules of `app.websocket()`: register
 * commands first. A direct `app.fetch()` before the mount refuses it; a
 * {@link client} request mounts it itself, so the two work in either order.
 *
 * @throws {Error} When the app declares no socket command and no channel, or
 *   refuses the upgrade.
 * @throws {UnsupportedRuntimeError} On Cloudflare Workers and in the browser.
 *
 * @example
 * ```ts
 * import { Application } from '@tundralibs/rapid';
 * import { socket } from '@tundralibs/rapid/testing';
 *
 * const app = await Application.initialize({ name: 'test' });
 * app.socket('ping', () => ({ content: 'pong' }));
 *
 * const conn = await socket(app);
 * console.log(await conn.send('ping'));
 * await conn.close();
 * await app.stop();
 * ```
 */
export async function socket(
  app: Application,
  options: TestSocketOptions = {},
): Promise<TestSocket> {
  if (!mountsSocket(app)) {
    throw new Error(
      'socket(): the app mounts no socket — it declares no socket command and no channel',
    );
  }
  const handler = await app.websocket();
  const url = new URL(
    app.option('server')?.socketPath ?? '/ws',
    'http://rapid.test',
  );
  for (const [k, v] of Object.entries(options.query ?? {})) {
    url.searchParams.set(k, v);
  }
  const headers = new Headers(options.headers);
  const cookie = Object.entries(options.cookies ?? {})
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  if (cookie !== '' && !headers.has('cookie')) headers.set('cookie', cookie);
  const request = new Request(url, { headers });
  const peer = { remoteAddress: null, remotePort: null };
  const decision = await handler.upgrade!(request, peer);
  if (typeof decision !== 'object') {
    throw new Error(
      'socket(): the upgrade was refused — the app does not allow this origin',
    );
  }

  let closed = false;
  let lastId = 0;
  const replies = new Map<string, OutboundFrame>();
  const messages: Pick<MessageFrame, 'channel' | 'data'>[] = [];
  const shut = async (code: number, reason: string): Promise<void> => {
    if (closed) return;
    closed = true;
    await handler.close!(ws, code, reason);
  };
  const ws: ServerWebSocket<RapidApplicationSocketData> = {
    data: decision.data,
    protocol: '',
    bufferedAmount: 0,
    get readyState() {
      return closed ? 3 : 1;
    },
    send(data) {
      if (closed) return;
      const frame = JSON.parse(String(data)) as OutboundFrame;
      if (frame.type === 'msg') {
        messages.push({ channel: frame.channel, data: frame.data });
      } else if (frame.id !== undefined) replies.set(frame.id, frame);
    },
    close: (code = 1000, reason = '') => void shut(code, reason),
    ping: () => false,
    pong: () => false,
  };
  await handler.open!(ws, { request, ...peer });

  const assertOpen = (what: string): void => {
    if (closed) throw new Error(`${what}: the connection is closed`);
  };
  // rpc's message callback settles only after the frame's handler has, and
  // the reply is written inside it: no reply by then means none is coming.
  const exchange = async <F extends OutboundFrame>(
    what: string,
    frame: (id: string) => InboundFrame,
  ): Promise<F> => {
    assertOpen(what);
    const id = String(++lastId);
    await handler.message!(ws, JSON.stringify(frame(id)));
    const reply = replies.get(id);
    replies.delete(id);
    if (reply === undefined) throw new Error(`${what} got no reply`);
    return reply as F;
  };

  return {
    send: (cmd, payload) =>
      exchange(
        `command '${cmd}'`,
        (id) => ({ id, type: 'cmd', cmd, payload }),
      ),
    subscribe: (channel) =>
      exchange(
        `subscribe '${channel}'`,
        (id) => ({ id, type: 'sub', channel }),
      ),
    unsubscribe: (channel) =>
      exchange(
        `unsubscribe '${channel}'`,
        (id) => ({ id, type: 'unsub', channel }),
      ),
    get messages() {
      return [...messages];
    },
    close: async () => {
      assertOpen('close()');
      await shut(1000, '');
    },
  };
}
