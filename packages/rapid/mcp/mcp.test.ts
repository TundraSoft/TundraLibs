import * as asserts from '@std/asserts';
import { ambient } from '@tundralibs/ambient';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import { MemoryExporter } from '@tundralibs/tracer';
import { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidApplicationOptions, RapidSchema } from '../types/mod.ts';
import { html, template } from '../ui/mod.ts';
import { mcp } from './mcp.ts';

const MODERN = '2026-07-28';
const JSON_TYPE = { 'content-type': 'application/json' };

type Json = Record<string, unknown>;
type Reply = { status: number; headers: Headers; body: Json; text: string };
type Sent = { headers?: Record<string, string>; path?: string };

const boot = (options: Partial<RapidApplicationOptions> = {}) =>
  Application.initialize({
    name: 'links',
    server: { port: 0 },
    logger: { handlers: [] },
    ...options,
  });

/** POST `body` as it stands, and read the reply. */
async function post(
  app: Application,
  body: string,
  { headers = {}, path = '/mcp' }: Sent = {},
): Promise<Reply> {
  const response = await app.fetch(
    new Request(`http://rapid.test${path}`, {
      method: 'POST',
      headers: { ...JSON_TYPE, ...headers },
      body,
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text === '' ? {} : JSON.parse(text),
    text,
  };
}

/** One request as a 2026-07-28 client sends it. */
const modern = (
  app: Application,
  method: string,
  params: Json = {},
  { headers, path }: Sent = {},
) =>
  post(
    app,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
    {
      path,
      headers: {
        'mcp-protocol-version': MODERN,
        'mcp-method': method,
        ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
        ...headers,
      },
    },
  );

/** One request as an older client sends it, after `initialize` agreed on `version`. */
const legacy = (
  app: Application,
  method: string,
  params?: Json,
  version = '2025-11-25',
  headers: Record<string, string> = {},
) =>
  post(app, JSON.stringify({ jsonrpc: '2.0', id: 'a', method, params }), {
    headers: { 'mcp-protocol-version': version, ...headers },
  });

const resultOf = (reply: Reply): Json => {
  asserts.assertEquals(reply.status, 200, reply.text);
  asserts.assert(reply.body.result !== undefined, reply.text);
  return reply.body.result as Json;
};
const errorOf = (reply: Reply) =>
  reply.body.error as { code: number; message: string; data?: Json };
const namesIn = (reply: Reply, key: 'tools' | 'prompts') =>
  (resultOf(reply)[key] as { name: string }[]).map((entry) => entry.name);
/** The disclosed envelope a failed tool carries as its text. */
const failureOf = (reply: Reply): Json => {
  const result = resultOf(reply);
  asserts.assertEquals(result.isError, true);
  asserts.assertEquals('structuredContent' in result, false);
  return JSON.parse((result.content as { text: string }[])[0]!.text);
};

/** `x-user: ada` may do what `may` lists; anyone else named is known and may do nothing. */
const bindAuth = (app: Application, may: string[] = ['Links:CREATE']) =>
  app.auth({
    authenticate: (ctx) => {
      const user = 'headers' in ctx ? ctx.headers.get('x-user') : null;
      return Promise.resolve(user === null ? undefined : { user });
    },
    authorize: (ctx, access) =>
      ctx.auth?.user === 'ada' && may.includes(access),
    onDenied: (ctx) => {
      if (ctx.type === 'HTTP') ctx.setHeader('www-authenticate', 'Bearer');
    },
  });

/** A schema written by hand, for what guardian does not produce. */
const schema = (json: unknown, parse = (v: unknown) => v): RapidSchema => ({
  parse,
  toJSONSchema: () => json,
});

type Line = { level: string; msg: string; meta: Json; action: unknown };

/** The app's log lines, each with the action the app's log context gives it. */
function captureLog(app: Application): Line[] {
  const lines: Line[] = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    (app.log as unknown as Json)[level] = (msg: string, meta: Json = {}) => {
      lines.push({ level, msg, meta, action: ambient.get()?.action });
    };
  }
  return lines;
}

const refusedAs = (code: string, part: string, run: () => unknown) => {
  const error = asserts.assertThrows(run, RapidError, part);
  asserts.assertEquals(error.code, code);
};

/** What a page of the app shows for an error, never an MCP address. */
const ErrorPage = template<Json>(() => html`<p>error page</p>`, 'ErrorPage');

const LinkInput = Guardian.object({ slug: Guardian.string().minLength(3) });

/** Two tools, one of them guarded, and one prompt. */
async function linksApp(
  options: Partial<Parameters<typeof mcp>[1]> = {},
  appOptions: Partial<RapidApplicationOptions> = {},
) {
  const app = await boot(appOptions);
  bindAuth(app);
  mcp(app, { path: '/mcp', instructions: 'Short links.', ...options })
    .tool('create_link', {
      title: 'Create a link',
      description: 'Create a short link',
      input: LinkInput,
      access: 'Links:CREATE',
      annotations: { destructiveHint: false },
    }, (input, ctx) => ({ slug: input.slug, by: ctx.auth?.user }))
    .tool('time', { description: 'The time' }, () => 'noon')
    .prompt('weekly_report', {
      title: 'Weekly report',
      description: 'The weekly report',
      arguments: [{ name: 'team', title: 'Team', required: true }],
    }, (args) => `Write the weekly report for ${args.team}`);
  return app;
}

describe('rapid.mcp', () => {
  describe('the 2026-07-28 version', () => {
    it('server/discover says what it is, and claims only tools and prompts', async () => {
      const reply = await modern(await linksApp(), 'server/discover');
      asserts.assertEquals(
        reply.headers.get('content-type'),
        'application/json',
      );
      asserts.assertEquals(reply.body, {
        jsonrpc: '2.0',
        id: 1,
        result: {
          resultType: 'complete',
          supportedVersions: [
            '2026-07-28',
            '2025-11-25',
            '2025-06-18',
          ],
          capabilities: { tools: {}, prompts: {} },
          instructions: 'Short links.',
          ttlMs: 300000,
          cacheScope: 'public',
          _meta: {
            'io.modelcontextprotocol/serverInfo': {
              name: 'links',
              version: '1.0.0',
            },
          },
        },
      });
    });

    it('lists tools with their schemas, in the order they were registered', async () => {
      const app = await linksApp({
        name: 'Links AI',
        version: '2.1.0',
        ttl: 5,
      });
      const result = resultOf(await modern(app, 'tools/list'));
      asserts.assertEquals(result, {
        resultType: 'complete',
        tools: [
          {
            name: 'create_link',
            title: 'Create a link',
            description: 'Create a short link',
            inputSchema: LinkInput.toJSONSchema(),
            annotations: { destructiveHint: false },
          },
          {
            name: 'time',
            description: 'The time',
            inputSchema: { type: 'object', additionalProperties: false },
          },
        ],
        ttlMs: 5000,
        cacheScope: 'public',
        _meta: {
          'io.modelcontextprotocol/serverInfo': {
            name: 'Links AI',
            version: '2.1.0',
          },
        },
      });
    });

    it('runs a tool with the parsed input and the request context', async () => {
      const app = await linksApp();
      const result = resultOf(
        await modern(app, 'tools/call', {
          name: 'create_link',
          arguments: { slug: 'docs' },
        }, { headers: { 'x-user': 'ada' } }),
      );
      const { _meta, ...rest } = result;
      asserts.assertEquals(rest, {
        resultType: 'complete',
        content: [{ type: 'text', text: '{"slug":"docs","by":"ada"}' }],
        structuredContent: { slug: 'docs', by: 'ada' },
      });
      asserts.assert(_meta !== undefined);
    });

    it('lists a prompt and answers it with one user message', async () => {
      const app = await linksApp();
      asserts.assertEquals(
        resultOf(await modern(app, 'prompts/list')).prompts,
        [
          {
            name: 'weekly_report',
            title: 'Weekly report',
            description: 'The weekly report',
            arguments: [{ name: 'team', title: 'Team', required: true }],
          },
        ],
      );
      const result = resultOf(
        await modern(app, 'prompts/get', {
          name: 'weekly_report',
          arguments: { team: 'web' },
        }),
      );
      asserts.assertEquals(result.description, 'The weekly report');
      asserts.assertEquals(result.messages, [{
        role: 'user',
        content: { type: 'text', text: 'Write the weekly report for web' },
      }]);
    });

    it('refuses a header that is missing or does not repeat the body: 400, -32020', async () => {
      const app = await linksApp();
      const call = { name: 'time' };
      for (
        const [headers, message] of [
          [{ 'mcp-method': 'tools/list' }, 'Mcp-Method header value'],
          [{ 'mcp-method': 'TOOLS/CALL' }, 'Mcp-Method header value'],
          [{ 'mcp-name': 'create_link' }, 'Mcp-Name header value'],
          [
            { 'mcp-protocol-version': '2025-11-25' },
            'MCP-Protocol-Version header value',
          ],
        ] as const
      ) {
        const reply = await modern(app, 'tools/call', call, { headers });
        asserts.assertEquals(reply.status, 400);
        asserts.assertEquals(reply.body.id, 1);
        asserts.assertEquals(errorOf(reply).code, -32020);
        asserts.assertStringIncludes(errorOf(reply).message, message);
      }
      const body = (method: string) =>
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params: {
            ...call,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': MODERN,
              'io.modelcontextprotocol/clientCapabilities': {},
            },
          },
        });
      const version = { 'mcp-protocol-version': MODERN };
      for (
        const [headers, header] of [
          [{}, 'MCP-Protocol-Version'],
          [version, 'Mcp-Method'],
          [{ ...version, 'mcp-method': 'tools/call' }, 'Mcp-Name'],
        ] as const
      ) {
        const reply = await post(app, body('tools/call'), { headers });
        asserts.assertEquals(reply.status, 400);
        asserts.assertEquals(errorOf(reply), {
          code: -32020,
          message: `Header mismatch: ${header} header is required`,
        });
      }
    });

    it('reads Mcp-Name in its Base64 form, and refuses one that does not decode', async () => {
      const app = await linksApp();
      const named = (value: string) =>
        modern(app, 'tools/call', { name: 'time' }, {
          headers: { 'mcp-name': value },
        });
      asserts.assertEquals((await named('=?base64?dGltZQ==?=')).status, 200);
      for (
        const value of [
          '=?base64?b3RoZXI=?=', // another name
          '=?base64?%%%?=', // not Base64
          '=?base64?/w==?=', // not UTF-8
          '=?BASE64?dGltZQ==?=', // the markers are exact
        ]
      ) {
        const reply = await named(value);
        asserts.assertEquals(reply.status, 400, value);
        asserts.assertEquals(errorOf(reply).code, -32020, value);
      }
    });

    it('refuses a version it does not serve with the ones it does: 400, -32022', async () => {
      const app = await linksApp();
      const asked = '2027-01-01';
      const reply = await post(
        app,
        JSON.stringify({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/list',
          params: {
            _meta: { 'io.modelcontextprotocol/protocolVersion': asked },
          },
        }),
        { headers: { 'mcp-protocol-version': asked } },
      );
      asserts.assertEquals(reply.status, 400);
      asserts.assertEquals(reply.body, {
        jsonrpc: '2.0',
        id: 7,
        error: {
          code: -32022,
          message: 'Unsupported protocol version',
          data: {
            supported: [
              '2026-07-28',
              '2025-11-25',
              '2025-06-18',
            ],
            requested: asked,
          },
        },
      });
    });

    it('refuses a request without its required _meta: 400, -32602', async () => {
      const app = await linksApp();
      const headers = {
        'mcp-protocol-version': MODERN,
        'mcp-method': 'tools/list',
      };
      for (
        const params of [
          undefined,
          { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
        ]
      ) {
        const reply = await post(
          app,
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
            params,
          }),
          { headers },
        );
        asserts.assertEquals(reply.status, 400);
        asserts.assertEquals(errorOf(reply).code, -32602);
      }
    });

    it('answers a method it does not have with 404 and -32601, those of older versions included', async () => {
      const app = await linksApp();
      for (
        const method of [
          'resources/list',
          'subscriptions/listen',
          'initialize',
          'ping',
        ]
      ) {
        const reply = await modern(app, method);
        asserts.assertEquals(reply.status, 404, method);
        asserts.assertEquals(reply.body, {
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    });
  });

  describe('the older versions', () => {
    it('initialize agrees on the version asked for, or offers its newest, and mints no session', async () => {
      const app = await linksApp();
      const initialize = (protocolVersion: string) =>
        post(
          app,
          JSON.stringify({
            jsonrpc: '2.0',
            id: 0,
            method: 'initialize',
            params: {
              protocolVersion,
              capabilities: {},
              clientInfo: { name: 'c', version: '1' },
            },
          }),
          { headers: { 'mcp-session-id': 'mine' } },
        );
      const reply = await initialize('2025-06-18');
      asserts.assertEquals(reply.body, {
        jsonrpc: '2.0',
        id: 0,
        result: {
          protocolVersion: '2025-06-18',
          serverInfo: { name: 'links', version: '1.0.0' },
          capabilities: { tools: {}, prompts: {} },
          instructions: 'Short links.',
        },
      });
      asserts.assertEquals(reply.headers.has('mcp-session-id'), false);
      asserts.assertEquals(
        resultOf(await initialize('2024-01-01')).protocolVersion,
        '2025-11-25',
      );
    });

    it('accepts a notification with 202 and no body', async () => {
      const app = await linksApp();
      const reply = await post(
        app,
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        { headers: { 'mcp-protocol-version': '2025-11-25' } },
      );
      asserts.assertEquals([reply.status, reply.text], [202, '']);
    });

    it('answers ping, lists and calls without the fields of 2026-07-28', async () => {
      const app = await linksApp();
      asserts.assertEquals(resultOf(await legacy(app, 'ping')), {});
      const listed = resultOf(await legacy(app, 'tools/list'));
      asserts.assertEquals(Object.keys(listed), ['tools']);
      asserts.assertEquals(
        (listed.tools as Json[])[0]!.title,
        'Create a link',
      );
      asserts.assertEquals(
        resultOf(
          await legacy(
            app,
            'tools/call',
            { name: 'create_link', arguments: { slug: 'docs' } },
            '2025-11-25',
            { 'x-user': 'ada' },
          ),
        ),
        {
          content: [{ type: 'text', text: '{"slug":"docs","by":"ada"}' }],
          structuredContent: { slug: 'docs', by: 'ada' },
        },
      );
      asserts.assertEquals(
        resultOf(
          await legacy(app, 'prompts/get', {
            name: 'weekly_report',
            arguments: { team: 'web' },
          }),
        ),
        {
          description: 'The weekly report',
          messages: [{
            role: 'user',
            content: { type: 'text', text: 'Write the weekly report for web' },
          }],
        },
      );
    });

    it('refuses 2025-03-26, which would oblige it to take batches', async () => {
      const app = await linksApp();
      const old = await legacy(app, 'tools/list', {}, '2025-03-26');
      asserts.assertEquals([old.status, errorOf(old).code], [400, -32022]);
      // Its clients send no version header, and 2026-07-28 has them refused.
      const bare = await post(
        app,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      );
      asserts.assertEquals([bare.status, errorOf(bare).code], [400, -32020]);
      asserts.assertStringIncludes(
        errorOf(bare).message as string,
        'MCP-Protocol-Version',
      );
    });

    it('refuses an unknown version header with 400, and an unknown method in a 200', async () => {
      const app = await linksApp();
      const wrong = await legacy(app, 'tools/list', {}, '2024-11-05');
      asserts.assertEquals(wrong.status, 400);
      asserts.assertEquals(errorOf(wrong).code, -32022);
      for (const method of ['resources/list', 'server/discover']) {
        const reply = await legacy(app, method);
        asserts.assertEquals(reply.status, 200);
        asserts.assertEquals(errorOf(reply).code, -32601);
      }
    });
  });

  describe('messages', () => {
    it('refuses a batch, a message that is not a request, and text that is not JSON', async () => {
      const app = await linksApp();
      const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
      for (
        const [body, code] of [
          [JSON.stringify([ping]), -32600],
          [JSON.stringify([]), -32600],
          ['"ping"', -32600],
          ['null', -32600],
          ['', -32600],
          [JSON.stringify({ ...ping, jsonrpc: '1.0' }), -32600],
          [JSON.stringify({ ...ping, id: null }), -32600],
          [
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              method: 'notifications/initialized',
            }),
            -32600,
          ],
          [JSON.stringify({ ...ping, id: 1.5 }), -32600],
          [JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), -32600],
          [JSON.stringify({ jsonrpc: '2.0', method: 'tools/call' }), -32600],
          [JSON.stringify({ ...ping, params: [] }), -32602],
          ['{"jsonrpc":', -32700],
        ] as const
      ) {
        const reply = await post(app, body);
        asserts.assertEquals(reply.status, 400, body);
        asserts.assertEquals(errorOf(reply).code, code, body);
        asserts.assertNotEquals(reply.body.id, null, body);
      }
      asserts.assertStringIncludes(
        errorOf(await post(app, JSON.stringify([ping]))).message,
        'Batches are not supported',
      );
    });

    it('takes JSON only: another content type is a 415 with a JSON-RPC body', async () => {
      const app = await linksApp();
      const reply = await post(
        app,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        { headers: { 'content-type': 'text/plain' } },
      );
      asserts.assertEquals(reply.status, 415);
      asserts.assertEquals(reply.body.jsonrpc, '2.0');
      asserts.assertEquals(errorOf(reply).code, 415);
    });

    it('answers GET and DELETE with 405 whatever server.methodNotAllowed says', async () => {
      const app = await linksApp();
      app.post('/other', () => ({ content: 'x' }));
      for (const method of ['GET', 'DELETE']) {
        const response = await app.fetch(
          new Request('http://rapid.test/mcp', { method }),
        );
        await response.body?.cancel();
        asserts.assertEquals(response.status, 405);
        asserts.assertEquals(response.headers.get('allow'), 'POST, OPTIONS');
      }
      const other = await app.fetch(new Request('http://rapid.test/other'));
      await other.body?.cancel();
      asserts.assertEquals(other.status, 404);
    });

    it('an unknown tool or prompt, and a cursor nobody was given, are -32602', async () => {
      const app = await linksApp();
      for (
        const [method, params, message] of [
          ['tools/call', { name: 'nope' }, 'Unknown tool: nope'],
          ['prompts/get', { name: 'nope' }, 'Unknown prompt: nope'],
          ['tools/list', { cursor: 'x' }, 'Invalid cursor'],
          [
            'tools/call',
            { name: 'time', arguments: [] },
            'params.arguments must be an object',
          ],
        ] as const
      ) {
        for (const ask of [modern, legacy]) {
          const reply = await ask(app, method, params);
          asserts.assertEquals(reply.status, 200);
          asserts.assertEquals(errorOf(reply), { code: -32602, message });
        }
      }
    });
  });

  describe('access', () => {
    it('401 and 403 are HTTP statuses with the binding header and a JSON-RPC body; the public tool beside runs', async () => {
      const app = await linksApp();
      const call = { name: 'create_link', arguments: { slug: 'docs' } };
      const anonymous = await modern(app, 'tools/call', call);
      asserts.assertEquals(anonymous.status, 401);
      asserts.assertEquals(anonymous.headers.get('www-authenticate'), 'Bearer');
      asserts.assertEquals(anonymous.body, {
        jsonrpc: '2.0',
        id: 1,
        error: {
          code: 401,
          message: 'Authentication required',
          data: {
            code: 'RAPID_UNAUTHENTICATED',
            message: 'Authentication required',
            details: { access: 'Links:CREATE' },
            requestId: anonymous.headers.get('x-request-id'),
          },
        },
      });
      const other = await modern(app, 'tools/call', call, {
        headers: { 'x-user': 'bob' },
      });
      asserts.assertEquals([other.status, errorOf(other).code], [403, 403]);
      const open = await modern(app, 'tools/call', { name: 'time' });
      asserts.assertEquals(resultOf(open).content, [
        { type: 'text', text: 'noon' },
      ]);
    });

    it('a refusal that carries a redirect stays a JSON-RPC error, on GET too', async () => {
      const app = await boot({
        ui: { prefer: 'html', errorTemplates: { default: ErrorPage } },
      });
      app.auth({
        authenticate: () => undefined,
        authorize: () => false,
        onDenied: () => ({ redirect: '/login' }),
      });
      app.use(async (_ctx, next) => {
        try {
          await next();
        } catch (error) {
          throw new RapidError((error as RapidError).code, {
            redirect: '/login',
          });
        }
      });
      mcp(app, { path: '/mcp' })
        .tool('guarded', { description: 'x', access: 'Links:READ' }, () => 1);
      const called = await modern(app, 'tools/call', { name: 'guarded' });
      const got = await app.fetch(
        new Request('http://rapid.test/mcp', {
          headers: { accept: 'text/html' },
        }),
      );
      const body = await got.text();
      asserts.assertEquals(
        [called.status, called.headers.get('location'), errorOf(called).code],
        [401, null, 401],
      );
      asserts.assertEquals(
        [got.status, got.headers.get('location'), JSON.parse(body).error.code],
        [405, null, 405],
      );
      asserts.assertEquals(`${called.text}${body}`.includes('/login'), false);
    });

    it('a guarded prompt is judged before its arguments are', async () => {
      const app = await boot();
      bindAuth(app);
      mcp(app, { path: '/mcp' }).prompt('secret', {
        description: 'x',
        access: 'Links:CREATE',
        arguments: [{ name: 'team', required: true }],
      }, () => 'text');
      const reply = await modern(app, 'prompts/get', { name: 'secret' });
      asserts.assertEquals(reply.status, 401);
    });

    it('access on the address guards every message, and makes its lists private', async () => {
      const app = await linksApp({ access: 'Links:CREATE' });
      const anonymous = await modern(app, 'server/discover');
      asserts.assertEquals(anonymous.status, 401);
      asserts.assertEquals(anonymous.body.jsonrpc, '2.0');
      const known = await modern(app, 'server/discover', {}, {
        headers: { 'x-user': 'ada' },
      });
      asserts.assertEquals(resultOf(known).cacheScope, 'private');
    });

    it('lists everything to everyone, or with filter only what the caller may run, privately', async () => {
      const open = await linksApp();
      asserts.assertEquals(
        namesIn(await modern(open, 'tools/list'), 'tools'),
        ['create_link', 'time'],
      );
      const app = await linksApp({ filter: 'access' });
      const anonymous = await modern(app, 'tools/list');
      asserts.assertEquals(namesIn(anonymous, 'tools'), ['time']);
      asserts.assertEquals(resultOf(anonymous).cacheScope, 'private');
      asserts.assertEquals(anonymous.headers.has('www-authenticate'), false);
      asserts.assertEquals(
        namesIn(
          await modern(app, 'tools/list', {}, { headers: { 'x-user': 'ada' } }),
          'tools',
        ),
        ['create_link', 'time'],
      );
    });

    it('a filtered list is a 503, not a shorter one, while authentication is down', async () => {
      const app = await boot();
      app.auth({
        authenticate: () => Promise.reject(new Error('store down')),
        authorize: () => false,
      });
      mcp(app, { path: '/mcp', filter: 'access' })
        .tool('a', { description: 'a', access: 'x' }, () => 'a');
      const reply = await modern(app, 'tools/list');
      asserts.assertEquals([reply.status, errorOf(reply).code], [503, -32603]);
      asserts.assertEquals(reply.text.includes('store down'), false);
    });

    it('refuses an origin that is not listed before authenticating, on every method', async () => {
      const app = await boot();
      let authenticated = 0;
      app.auth({
        authenticate: () => {
          authenticated++;
          return Promise.resolve(undefined);
        },
        authorize: () => true,
      });
      mcp(app, { path: '/mcp', origins: ['https://app.test'] })
        .tool('time', { description: 'x' }, () => 'noon');
      const from = (origin: string) =>
        modern(app, 'tools/list', {}, { headers: { origin } });
      for (const origin of ['https://evil.test', 'null', 'http://app.test']) {
        const reply = await from(origin);
        asserts.assertEquals(reply.status, 403, origin);
        asserts.assertEquals(errorOf(reply).message, 'Origin not allowed');
      }
      asserts.assertEquals(authenticated, 0);
      asserts.assertEquals((await from('https://app.test')).status, 200);
      const get = await app.fetch(
        new Request('http://rapid.test/mcp', {
          headers: { origin: 'https://evil.test' },
        }),
      );
      await get.body?.cancel();
      asserts.assertEquals(get.status, 403);
      const closed = await linksApp();
      const reply = await modern(closed, 'tools/list', {}, {
        headers: { origin: 'https://app.test' },
      });
      asserts.assertEquals(reply.status, 403);
    });

    it('reports each tool and prompt as an action, under the access that guards it', async () => {
      const app = await linksApp();
      asserts.assertEquals(app.accessReport(), [
        { kind: 'HTTP', action: 'POST /mcp' },
        {
          kind: 'TOOL',
          action: '/mcp create_link',
          access: 'Links:CREATE',
        },
        { kind: 'TOOL', action: '/mcp time' },
        { kind: 'PROMPT', action: '/mcp weekly_report' },
      ]);
      const guarded = await linksApp({ access: 'Mcp:USE' });
      asserts.assertEquals(
        guarded.accessReport().map((row) => row.access),
        ['Mcp:USE', 'Links:CREATE', 'Mcp:USE', 'Mcp:USE'],
      );
    });

    it('a tool with access and no auth binding fails the boot', async () => {
      const app = await boot();
      mcp(app, { path: '/mcp' })
        .tool('a', { description: 'a', access: 'Links:READ' }, () => 'a');
      const error = await asserts.assertRejects(
        () => app.start(),
        RapidError,
        "/mcp a declares access 'Links:READ'",
      );
      asserts.assertEquals(error.code, 'RAPID_AUTH_UNBOUND');
    });
  });

  describe('results', () => {
    /** An app with one tool `t` answering `value`, checked by `output`. */
    const answering = async (value: unknown, output?: RapidSchema) => {
      const app = await boot({ mode: 'PRODUCTION' });
      mcp(app, { path: '/mcp' })
        .tool('t', { description: 't', output }, () => value);
      return app;
    };
    const call = (app: Application) => modern(app, 'tools/call', { name: 't' });

    it('sends a string as text, any other JSON value structured, undefined as nothing', async () => {
      for (
        const [value, text, legacyStructured] of [
          [{ a: 1 }, '{"a":1}', true],
          [[1, 2], '[1,2]', false],
          [null, 'null', false],
          [3, '3', false],
          [false, 'false', false],
        ] as const
      ) {
        const app = await answering(value);
        const result = resultOf(await call(app));
        asserts.assertEquals(result.content, [{ type: 'text', text }]);
        asserts.assertEquals(result.structuredContent, value);
        // Before 2026-07-28 structured content is an object.
        asserts.assertEquals(
          'structuredContent' in
            resultOf(await legacy(app, 'tools/call', { name: 't' })),
          legacyStructured,
          text,
        );
      }
      const text = resultOf(await call(await answering('plain')));
      asserts.assertEquals(text.content, [{ type: 'text', text: 'plain' }]);
      asserts.assertEquals('structuredContent' in text, false);
      const nothing = resultOf(await call(await answering(undefined)));
      asserts.assertEquals(nothing.content, []);
      asserts.assertEquals('structuredContent' in nothing, false);
    });

    it('a value JSON cannot carry is an opaque failure', async () => {
      const loop: Json = {};
      loop.self = loop;
      for (
        const value of [
          1n,
          loop,
          () => 1,
          new Uint8Array(2),
          new ReadableStream(),
        ]
      ) {
        const reply = await call(await answering(value));
        const { requestId, ...failure } = failureOf(reply);
        asserts.assertEquals(requestId, reply.headers.get('x-request-id'));
        asserts.assertEquals(failure, {
          code: 'RAPID_RESPONSE_INVALID',
          message: 'Internal server error',
        });
      }
    });

    it('publishes output, and a result that fails it is an opaque failure in PRODUCTION too', async () => {
      const output = Guardian.object({ total: Guardian.number() });
      const good = await answering({ total: 2 }, output);
      const [tool] = resultOf(await modern(good, 'tools/list')).tools as Json[];
      asserts.assertEquals(tool!.outputSchema, output.toJSONSchema());
      asserts.assertEquals(resultOf(await call(good)).structuredContent, {
        total: 2,
      });
      for (const value of [{ total: 'secret' }, undefined]) {
        const reply = await call(await answering(value, output));
        asserts.assertEquals(failureOf(reply).code, 'RAPID_RESPONSE_INVALID');
        asserts.assertEquals(reply.text.includes('secret'), false);
      }
    });

    it('an output that is not an object is published to 2026-07-28 alone', async () => {
      const app = await answering('noon', schema({ type: 'string' }));
      const listed = async (reply: Promise<Reply>) =>
        (resultOf(await reply).tools as Json[])[0]!.outputSchema;
      asserts.assertEquals(await listed(modern(app, 'tools/list')), {
        type: 'string',
      });
      asserts.assertEquals(await listed(legacy(app, 'tools/list')), undefined);
      const result = resultOf(await call(app));
      asserts.assertEquals(result.content, [{ type: 'text', text: 'noon' }]);
      asserts.assertEquals(result.structuredContent, 'noon');
    });
  });

  describe('failures', () => {
    it('bad arguments are a result the model can read, with what to correct', async () => {
      const app = await linksApp();
      const short = await modern(app, 'tools/call', {
        name: 'create_link',
        arguments: { slug: 'a' },
      }, { headers: { 'x-user': 'ada' } });
      const failure = failureOf(short);
      asserts.assertEquals(failure.code, 'RAPID_VALIDATION_FAILED');
      asserts.assertEquals(
        Object.keys((failure.details as { fields: Json }).fields),
        ['slug'],
      );
      // A tool without `input` takes none, and says so.
      const extra = failureOf(
        await modern(app, 'tools/call', {
          name: 'time',
          arguments: { zone: 'utc' },
        }),
      );
      asserts.assertEquals(extra.details, {
        message: 'Unknown argument: zone',
      });
    });

    it('a handler that throws is disclosed by the same rule as a route: a 4xx speaks, a 5xx does not', async () => {
      const app = await boot({ mode: 'PRODUCTION' });
      mcp(app, { path: '/mcp' })
        .tool('taken', { description: 'x' }, () => {
          throw new RapidError('RAPID_CONFLICT', { message: 'Slug is taken' });
        })
        .tool('broken', { description: 'x' }, () => {
          throw new Error('db at 10.0.0.1 refused');
        })
        .prompt('gone', { description: 'x' }, () => {
          throw new RapidError('RAPID_NOT_FOUND', { message: 'No such team' });
        })
        .prompt('broken', { description: 'x' }, () => {
          throw new Error('db at 10.0.0.1 refused');
        });
      const lines = captureLog(app);
      const taken = failureOf(
        await modern(app, 'tools/call', { name: 'taken' }),
      );
      asserts.assertEquals(taken.message, 'Slug is taken');
      const broken = await modern(app, 'tools/call', { name: 'broken' });
      asserts.assertEquals(failureOf(broken).message, 'Internal server error');
      const gone = errorOf(await modern(app, 'prompts/get', { name: 'gone' }));
      asserts.assertEquals([gone.code, gone.message], [-32602, 'No such team']);
      const prompt = await modern(app, 'prompts/get', { name: 'broken' });
      asserts.assertEquals(errorOf(prompt).code, -32603);
      asserts.assertEquals(errorOf(prompt).message, 'Internal server error');
      for (const reply of [broken, prompt]) {
        asserts.assertEquals(reply.text.includes('10.0.0.1'), false);
      }
      const errors = lines.filter((line) => line.level === 'error');
      asserts.assertEquals(
        errors.map((line) => [line.action, line.meta.message]),
        [
          ['/mcp broken', 'db at 10.0.0.1 refused'],
          ['/mcp broken', 'db at 10.0.0.1 refused'],
        ],
      );
    });

    it('app.mapError turns an error rapid does not know into one the model can read, for tools and prompts alike', async () => {
      class DomainError extends Error {}
      const seen: unknown[] = [];
      const app = await boot({ mode: 'PRODUCTION' });
      app.mapError(async (error, ctx) => {
        seen.push([(error as Error).message, ctx.action]);
        await Promise.resolve();
        return error instanceof DomainError
          ? new RapidError('RAPID_CONFLICT', { message: error.message })
          : undefined;
      });
      const failing = (error: Error) => () => {
        throw error;
      };
      mcp(app, { path: '/mcp' })
        .tool(
          'taken',
          { description: 'x' },
          failing(new DomainError('Slug is taken')),
        )
        .tool('other', { description: 'x' }, failing(new Error('10.0.0.1')))
        .tool('picky', { description: 'x', input: LinkInput }, () => 'ok')
        .tool('fine', { description: 'x' }, () => 'ok')
        .prompt(
          'gone',
          { description: 'x' },
          failing(new DomainError('No such team')),
        );
      const lines = captureLog(app);
      const call = (name: string) => modern(app, 'tools/call', { name });
      const taken = failureOf(await call('taken'));
      asserts.assertEquals(
        [taken.code, taken.message],
        ['RAPID_CONFLICT', 'Slug is taken'],
      );
      const other = await call('other');
      asserts.assertEquals(failureOf(other).message, 'Internal server error');
      asserts.assertEquals(other.text.includes('10.0.0.1'), false);
      asserts.assertEquals(
        failureOf(await call('picky')).code,
        'RAPID_VALIDATION_FAILED',
      );
      asserts.assertEquals(resultOf(await call('fine')).isError, undefined);
      const gone = errorOf(await modern(app, 'prompts/get', { name: 'gone' }));
      asserts.assertEquals([gone.code, gone.message], [-32602, 'No such team']);
      asserts.assertEquals(seen.map((row) => (row as string[])[1]), [
        '/mcp taken',
        '/mcp other',
        '/mcp picky',
        '/mcp gone',
      ]);
      asserts.assertEquals(
        lines.filter((line) => line.level === 'error')
          .map((line) => line.meta.message),
        ['10.0.0.1'],
      );
    });

    it('app.mapError sees a refused access once, under the tool, and the answer stays an HTTP status', async () => {
      const app = await boot();
      const seen: unknown[] = [];
      app.auth({ authenticate: () => undefined, authorize: () => false });
      app.mapError((error, ctx) => {
        seen.push([(error as RapidError).code, ctx.action]);
        return new RapidError('RAPID_NOT_FOUND', { message: 'No such tool' });
      });
      mcp(app, { path: '/mcp' })
        .tool('guarded', { description: 'x', access: 'Links:READ' }, () => 1);
      const reply = await modern(app, 'tools/call', { name: 'guarded' });
      asserts.assertEquals([reply.status, errorOf(reply).message], [
        404,
        'No such tool',
      ]);
      asserts.assertEquals(seen, [['RAPID_UNAUTHENTICATED', '/mcp guarded']]);
    });

    it('an error from outside the tool keeps its HTTP status and takes the JSON-RPC body, never an error page', async () => {
      const app = await boot();
      app.ui({ prefer: 'html' });
      app.preAuth(async (ctx, next) => {
        if (ctx.type === 'HTTP' && ctx.headers.has('x-limit')) {
          throw new RapidError('RAPID_RATE_LIMITED');
        }
        await next();
      });
      mcp(app, { path: '/mcp' }).tool('a', { description: 'a' }, () => 'a');
      const reply = await modern(app, 'tools/list', {}, {
        headers: { 'x-limit': '1', 'rapid-swap': '1' },
      });
      asserts.assertEquals(reply.status, 429);
      asserts.assertEquals(errorOf(reply).code, 429);
    });

    it('refuses prompt arguments that are missing, unknown or not text', async () => {
      const app = await linksApp();
      for (
        const [args, message] of [
          [undefined, 'Missing required argument: team'],
          [{ team: 1 }, 'Argument must be a string: team'],
          [{ team: 'web', to: 'x' }, 'Unknown argument: to'],
        ] as const
      ) {
        const reply = await modern(app, 'prompts/get', {
          name: 'weekly_report',
          arguments: args,
        });
        asserts.assertEquals(errorOf(reply), { code: -32602, message });
      }
    });
  });

  describe('what a request is recorded as', () => {
    const setUp = async () => {
      const exporter = new MemoryExporter();
      const app = await linksApp({}, {
        server: { port: 0, metrics: true },
        tracer: { exporter },
      });
      const lines = captureLog(app);
      const access = () =>
        lines.filter((line) => typeof line.meta.ms === 'number')
          .map((line) => [line.meta.action, line.meta.status]);
      return { app, access, exporter };
    };

    it('a registered tool or prompt gives its name to the access line, the metrics and a span', async () => {
      const { app, access, exporter } = await setUp();
      await modern(app, 'tools/call', { name: 'time' });
      await modern(app, 'tools/call', { name: 'create_link' });
      await modern(app, 'prompts/get', {
        name: 'weekly_report',
        arguments: { team: 'web' },
      });
      asserts.assertEquals(access(), [
        ['/mcp time', 200],
        ['/mcp create_link', 401],
        ['/mcp weekly_report', 200],
      ]);
      const metrics = app.meter!.collect('PROMETHEUS');
      for (const name of ['time', 'create_link', 'weekly_report']) {
        asserts.assertStringIncludes(metrics, `action="/mcp ${name}"`);
      }
      asserts.assertEquals(exporter.spans.map((span) => span.name), [
        '/mcp time',
        'POST /mcp',
        '/mcp create_link',
        'POST /mcp',
        '/mcp weekly_report',
        'POST /mcp',
      ]);
      asserts.assertEquals(
        exporter.spans[0]!.parentSpanId,
        exporter.spans[1]!.context.spanId,
      );
    });

    it('a name nobody registered stays POST /mcp and makes no metric series', async () => {
      const { app, access, exporter } = await setUp();
      await modern(app, 'tools/call', { name: 'made_up' });
      await modern(app, 'prompts/get', { name: 'made_up' });
      asserts.assertEquals(access(), [['POST /mcp', 200], ['POST /mcp', 200]]);
      asserts.assertEquals(
        app.meter!.collect('PROMETHEUS').includes('made_up'),
        false,
      );
      asserts.assertEquals(
        exporter.spans.map((span) => span.name),
        ['POST /mcp', 'POST /mcp'],
      );
    });
  });

  describe('names', () => {
    it('prototype names are ordinary names: absent until registered, then served', async () => {
      const app = await linksApp();
      for (const name of ['__proto__', 'constructor', 'toString']) {
        asserts.assertEquals(
          errorOf(await modern(app, 'tools/call', { name })).message,
          `Unknown tool: ${name}`,
        );
        asserts.assertEquals(
          errorOf(await modern(app, 'prompts/get', { name })).message,
          `Unknown prompt: ${name}`,
        );
      }
      const named = await boot();
      const ai = mcp(named, { path: '/mcp' });
      const own = ['__proto__', 'constructor'];
      for (const name of own) {
        ai.tool(name, { description: 'x' }, () => name);
        ai.prompt(name, {
          description: 'x',
          arguments: [{ name: '__proto__' }, { name: 'constructor' }],
        }, (args) => `${args['__proto__']}|${args['constructor']}`);
      }
      for (const name of own) {
        asserts.assertEquals(
          resultOf(await modern(named, 'tools/call', { name })).content,
          [{ type: 'text', text: name }],
        );
        const said = async (args: string) =>
          (resultOf(
            await modern(named, 'prompts/get', {
              name,
              arguments: JSON.parse(args),
            }),
          ).messages as { content: Json }[])[0]!.content.text;
        asserts.assertEquals(await said('{}'), 'undefined|undefined');
        asserts.assertEquals(
          await said('{"__proto__":"a","constructor":"b"}'),
          'a|b',
        );
      }
    });

    it('a name breaking the rules, or taken, is refused at registration', async () => {
      const app = await boot();
      const ai = mcp(app, { path: '/mcp' });
      const add = (name: string) => () =>
        ai.tool(name, { description: 'x' }, () => 'x');
      for (const name of ['', 'two words', 'a/b', 'é', 'x'.repeat(129)]) {
        refusedAs('RAPID_CONFIG', 'a name is 1 to 128', add(name));
      }
      add('x'.repeat(128))();
      add('same')();
      refusedAs('RAPID_CONFIG', "tool 'same' is registered twice", add('same'));
      const prompt = () => ai.prompt('same', { description: 'x' }, () => 'x');
      prompt();
      refusedAs('RAPID_CONFIG', "prompt 'same' is registered twice", prompt);
      refusedAs(
        'RAPID_CONFIG',
        "lists argument 'a' twice",
        () =>
          ai.prompt('p', {
            description: 'x',
            arguments: [{ name: 'a' }, { name: 'a' }],
          }, () => 'x'),
      );
      refusedAs(
        'RAPID_CONFIG',
        'access must be a non-empty string',
        () => ai.tool('b', { description: 'x', access: ' ' }, () => 'x'),
      );
      asserts.assertEquals(app.accessReport().length, 4);
    });

    it('nothing registers once the app serves', async () => {
      const app = await linksApp();
      const ai = mcp(app, { path: '/late' });
      await modern(app, 'tools/list');
      refusedAs(
        'RAPID_CONFIG',
        'register before the app starts',
        () => ai.tool('late', { description: 'x' }, () => 'x'),
      );
      refusedAs(
        'RAPID_CONFIG',
        'register before the app starts',
        () => mcp(app, { path: '/later' }),
      );
    });
  });

  describe('schemas and options', () => {
    it('refuses a schema that cannot be published', async () => {
      const ai = mcp(await boot(), { path: '/mcp' });
      const object = { type: 'object', properties: {} };
      for (
        const [options, part] of [
          [{ input: { parse: (v: unknown) => v } }, 'input must be a schema'],
          [{ output: { parse: (v: unknown) => v } }, 'output must be a schema'],
          [{ input: schema({ type: 'string' }) }, 'an object at its root'],
          [{ input: schema({ anyOf: [object] }) }, 'an object at its root'],
          [
            {
              input: schema({
                ...object,
                properties: { a: { type: 'string', 'x-mcp-header': 'A' } },
              }),
            },
            'x-mcp-header',
          ],
        ] as [{ input?: RapidSchema; output?: RapidSchema }, string][]
      ) {
        refusedAs(
          'RAPID_CONFIG',
          part,
          () => ai.tool('t', { description: 'x', ...options }, () => 'x'),
        );
      }
    });

    it('refuses options that would do nothing or not what they say', async () => {
      const app = await boot();
      for (
        const [options, part] of [
          [{}, 'needs a path'],
          [{ path: '/mcp', ttl: -1 }, 'ttl'],
          [{ path: '/mcp', ttl: NaN }, 'ttl'],
          [{ path: '/mcp', filter: 'yes' }, 'filter'],
          [{ path: '/mcp', origins: ['app.test'] }, 'origins'],
          [{ path: '/mcp', origins: ['https://app.test/'] }, 'origins'],
        ] as [never, string][]
      ) {
        refusedAs('RAPID_CONFIG', part, () => mcp(app, options));
      }
      asserts.assertEquals(app.accessReport(), []);
    });

    it('two addresses are two servers, each with its own tools and middleware', async () => {
      const app = await boot();
      const ran: string[] = [];
      mcp(app, { path: '/mcp', name: 'one' }, async (ctx, next) => {
        ran.push(ctx.path);
        await next();
      }).tool('a', { description: 'a' }, () => 'first');
      mcp(app, { path: '/admin/mcp', name: 'two' })
        .tool('a', { description: 'a' }, () => 'second')
        .tool('b', { description: 'b' }, () => 'b');
      const path = '/admin/mcp';
      asserts.assertEquals(
        namesIn(await modern(app, 'tools/list'), 'tools'),
        ['a'],
      );
      asserts.assertEquals(
        namesIn(await modern(app, 'tools/list', {}, { path }), 'tools'),
        ['a', 'b'],
      );
      asserts.assertEquals(
        resultOf(await modern(app, 'tools/call', { name: 'a' }, { path }))
          .content,
        [{ type: 'text', text: 'second' }],
      );
      asserts.assertEquals(ran, ['/mcp']);
      // No prompts, so the capability is not claimed and the method not known.
      asserts.assertEquals(
        resultOf(await modern(app, 'server/discover')).capabilities,
        { tools: {} },
      );
      asserts.assertEquals(
        (await modern(app, 'prompts/list')).status,
        404,
      );
    });

    it('authentication and app.use() run once for a call, and a path parameter reaches the tool', async () => {
      const app = await boot();
      const ran: string[] = [];
      app.auth({
        authenticate: () => {
          ran.push('authenticate');
          return Promise.resolve({ user: 'ada' });
        },
        authorize: () => true,
      });
      app.use(async (_ctx, next) => {
        ran.push('use');
        await next();
      });
      mcp(app, { path: '/:org:/mcp' }).tool(
        'org',
        { description: 'x', access: 'x' },
        (_input, ctx) => ctx.params.org,
      );
      const reply = await modern(app, 'tools/call', { name: 'org' }, {
        path: '/acme/mcp',
      });
      asserts.assertEquals(resultOf(reply).content, [
        { type: 'text', text: 'acme' },
      ]);
      asserts.assertEquals(ran, ['authenticate', 'use']);
    });
  });
});
