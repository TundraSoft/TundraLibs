/**
 * @fileoverview The test helpers themselves — `client()` (route driving
 * over app.fetch) and `view()`.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { getSession, session } from '../middlewares/mod.ts';
import { client, socket, view } from './mod.ts';

describe('rapid/testing client', () => {
  it('drives routes over app.fetch with parsed responses', async () => {
    const app = await Application.initialize({
      name: 'client-test',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      uploads: { path: '/tmp/rapid-client-test' },
    });
    app.get(
      '/echo/:name:',
      (ctx) => ({ content: { hi: ctx.args.params.name } }),
    );
    app.post('/sum', async (ctx) => {
      const { a, b } = (await ctx.payload) as { a: number; b: number };
      return { status: 201, content: { sum: a + b } };
    });
    const api = client(app);
    const got = await api.get('/echo/ada', { query: { q: '1' } });
    asserts.assertEquals([got.status, got.body], [200, { hi: 'ada' }]);
    const posted = await api.post('/sum', { body: { a: 2, b: 3 } });
    asserts.assertEquals([posted.status, posted.body], [201, { sum: 5 }]);
    await app.stop();
  });

  it('types body by the generic and keeps the raw text', async () => {
    const app = await Application.initialize({
      name: 'client-text-test',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      uploads: { path: '/tmp/rapid-client-test' },
    });
    app.get('/echo/:name:', (ctx) => ({
      content: { hi: ctx.args.params.name },
    }));
    app.get('/page', () => ({
      headers: { 'content-type': 'text/html' },
      content: '<h1>Pricing</h1>',
    }));
    const api = client(app);
    const json = await api.get<{ hi: string }>('/echo/ada');
    const hi: string = json.body.hi; // compiles only through the generic
    asserts.assertEquals(hi, 'ada');
    asserts.assertEquals(JSON.parse(json.text), { hi: 'ada' });
    const page = await api.get('/page');
    asserts.assertEquals(page.text, '<h1>Pricing</h1>');
    await app.stop();
  });

  it('gives an undefined body for an empty reply typed as JSON', async () => {
    const app = await Application.initialize({
      name: 'client-empty-test',
      logger: { handlers: [] },
    });
    app.get('/empty', () => ({
      headers: { 'content-type': 'application/json' },
      content: '',
    }));
    const got = await client(app).get('/empty');
    asserts.assertEquals([got.status, got.body, got.text], [
      200,
      undefined,
      '',
    ]);
    await app.stop();
  });

  it('view() hands a frozen bag with defaults; overrides and extras merge', () => {
    const bag = view();
    asserts.assert(Object.isFrozen(bag));
    asserts.assertEquals(bag.path, '/');
    asserts.assertEquals(bag.runtimePath, '/__rapid/ui.js');
    const custom = view({ path: '/posts', user: { name: 'Ada' } }) as
      & ReturnType<typeof view>
      & { user?: { name: string } };
    asserts.assertEquals(custom.path, '/posts');
    asserts.assertEquals(custom.user?.name, 'Ada');
    // An OVERRIDDEN query is frozen too — buildView deep-freezes it, so
    // a query-mutating template must fail in the unit test, not first
    // in production.
    const overridden = view({ query: { level: 'advanced' } });
    asserts.assert(Object.isFrozen(overridden.query));
    asserts.assertEquals(overridden.query['level'], 'advanced');
  });

  it('client swap:true sends the app-RESOLVED swap header', async () => {
    const app = await Application.initialize({
      name: 'client-swap-test',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.ui({ swapHeader: 'hx-request' });
    const seen: (string | null)[] = [];
    app.get('/probe', (ctx) => {
      seen.push(ctx.headers.get('hx-request'), ctx.headers.get('rapid-swap'));
      return { content: 'ok' };
    });
    const api = client(app);
    await api.get('/probe', { swap: true });
    // The configured name, not the hardcoded default.
    asserts.assertEquals(seen, ['1', null]);
    await app.stop();
  });
});

describe('rapid/testing client — cookies', () => {
  const boot = () =>
    Application.initialize({
      name: 'client-cookies',
      secret: 'test-secret-that-is-at-least-32-characters',
      logger: { handlers: [] },
    });
  const jarApp = async () => {
    const app = await boot();
    const echo = (ctx: { headers: Headers }) => ({
      content: { cookie: ctx.headers.get('cookie') },
    });
    app.get('/set', (ctx) => {
      ctx.setCookie('a', '1', { path: '/' });
      ctx.setCookie('b', '2', { path: '/admin' });
      return { content: 'ok' };
    });
    app.get('/echo', echo);
    app.get('/admin', echo);
    app.get('/admin/deep', echo);
    app.get('/administrator', echo);
    app.get('/clear', () => ({
      status: 401,
      headers: { 'set-cookie': 'a=; Max-Age=0; Path=/' },
      content: 'no',
    }));
    app.get('/expire', () => ({
      redirect: '/echo',
      content: '',
      headers: { 'set-cookie': 'a=; Expires=Thu, 01 Jan 1970 00:00:00 GMT' },
    }));
    app.get('/dir/set', () => ({
      headers: { 'set-cookie': 'd=4' },
      content: 'ok',
    }));
    app.get('/dir/echo', echo);
    return app;
  };

  it('sends back what a reply set, under its path only', async () => {
    const app = await jarApp();
    const api = client(app, { cookies: true });
    await api.get('/set');
    asserts.assertEquals((await api.get('/echo')).body, { cookie: 'a=1' });
    for (const path of ['/admin', '/admin/deep']) {
      asserts.assertEquals((await api.get(path)).body, {
        cookie: 'b=2; a=1',
      });
    }
    asserts.assertEquals((await api.get('/administrator')).body, {
      cookie: 'a=1',
    });
    asserts.assertEquals(api.cookies, { a: '1', b: '2' });
    asserts.assert(Object.isFrozen(api.cookies));
    await app.stop();
  });

  it('gives a cookie with no Path the directory of the request', async () => {
    const app = await jarApp();
    const api = client(app, { cookies: true });
    await api.get('/dir/set');
    asserts.assertEquals((await api.get('/dir/echo')).body, { cookie: 'd=4' });
    asserts.assertEquals((await api.get('/echo')).body, { cookie: null });
    await app.stop();
  });

  it('removes on Max-Age=0 and a past Expires, on error and redirect replies', async () => {
    const app = await jarApp();
    const api = client(app, { cookies: true });
    for (const [path, status] of [['/clear', 401], ['/expire', 302]] as const) {
      await api.get('/set');
      asserts.assertEquals((await api.get(path)).status, status);
      asserts.assertEquals(api.cookies, { b: '2' });
    }
    await app.stop();
  });

  it('sends an explicit cookie header as given, and still learns', async () => {
    const app = await jarApp();
    const api = client(app, { cookies: true });
    await api.get('/set');
    const own = await api.get('/echo', { headers: { Cookie: 'z=9' } });
    asserts.assertEquals(own.body, { cookie: 'z=9' });
    await api.get('/clear', { headers: { cookie: 'z=9' } });
    asserts.assertEquals(api.cookies, { b: '2' });
    await app.stop();
  });

  it('runs a session() login without a hand-carried cookie', async () => {
    const app = await boot();
    app.use(session());
    app.post('/login', async (ctx) => {
      (await getSession(ctx))!.set('user', 'ada');
      return { content: 'ok' };
    });
    app.get('/me', async (ctx) => ({
      content: { user: (await getSession(ctx))!.get('user') ?? null },
    }));
    app.post('/logout', async (ctx) => {
      (await getSession(ctx))!.destroy();
      return { content: 'ok' };
    });
    const api = client(app, { cookies: true });
    await api.post('/login');
    asserts.assertEquals((await api.get('/me')).body, { user: 'ada' });
    await api.post('/logout');
    asserts.assertEquals((await api.get('/me')).body, { user: null });
    asserts.assertEquals(api.cookies, {});
    await app.stop();
  });

  it('keeps nothing without the option', async () => {
    const app = await jarApp();
    const api = client(app);
    await api.get('/set');
    asserts.assertEquals((await api.get('/echo')).body, { cookie: null });
    asserts.assertEquals(api.cookies, {});
    await app.stop();
  });
});

describe('rapid/testing client — header precedence', () => {
  it('an explicit Content-Type / swap header wins over the defaults regardless of case', async () => {
    const app = await Application.initialize({
      name: 'client-headers',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      uploads: { path: '/tmp/rapid-client-headers' },
    });
    app.post('/ct', (ctx) => ({
      content: {
        type: ctx.headers.get('content-type'),
        swap: ctx.headers.get('rapid-swap'),
      },
    }));
    try {
      const api = client(app);
      const r = await api.post('/ct', {
        body: 'raw',
        swap: true,
        headers: { 'Content-Type': 'text/plain', 'Rapid-Swap': '0' },
      });
      asserts.assertEquals(r.body, { type: 'text/plain', swap: '0' });
    } finally {
      await app.stop();
    }
  });
});

describe('rapid/testing socket', () => {
  const boot = async () => {
    const app = await Application.initialize({
      name: 'socket-test',
      logger: { handlers: [] },
    });
    app.auth({
      authenticate(ctx) {
        const headers = ctx.type === 'HTTP'
          ? ctx.headers
          : ctx.connection.headers;
        const user = headers.get('authorization') === 'Bearer t'
          ? 'ada'
          : /(?:^|; )sid=([^;]+)/.exec(headers.get('cookie') ?? '')?.[1];
        return user === undefined ? undefined : { user };
      },
      authorize: (ctx) => ctx.auth !== undefined,
    });
    app.socket('echo', (ctx) => ({
      content: {
        got: ctx.payload ?? null,
        room: ctx.connection.query['room'] ?? null,
      },
    }));
    app.socket('boom', () => {
      throw new Error('boom');
    });
    app.socket('me', { access: 'signed-in' }, (ctx) => ({
      content: { auth: ctx.auth },
    }));
    app.socket('announce', async () => {
      await app.publish('news', 'from a command');
      return { content: 'ok' };
    });
    app.channel('news');
    return app;
  };

  it('answers a command with the reply frame', async () => {
    const app = await boot();
    const conn = await socket(app, { query: { room: 'a' } });
    asserts.assertEquals(await conn.send('echo', { n: 1 }), {
      id: '1',
      type: 'result',
      ok: true,
      data: { got: { n: 1 }, room: 'a' },
    });
    await app.stop();
  });

  it('answers a command that throws with the error frame', async () => {
    const app = await boot();
    const conn = await socket(app);
    asserts.assertObjectMatch(await conn.send('boom'), {
      type: 'result',
      ok: false,
      error: { code: 'RAPID_UNHANDLED' },
    });
    await app.stop();
  });

  it('judges access on the upgrade headers', async () => {
    const app = await boot();
    const anonymous = await socket(app);
    asserts.assertObjectMatch(await anonymous.send('me'), {
      ok: false,
      error: { code: 'RAPID_UNAUTHENTICATED' },
    });
    const ada = await socket(app, { headers: { authorization: 'Bearer t' } });
    asserts.assertObjectMatch(await ada.send('me'), {
      ok: true,
      data: { auth: { user: 'ada' } },
    });
    await app.stop();
  });

  it('takes the cookies a client(app) login collected', async () => {
    const app = await boot();
    app.post('/login', (ctx) => {
      ctx.setCookie('sid', 'grace', { path: '/' });
      return { content: 'ok' };
    });
    const api = client(app, { cookies: true });
    await api.post('/login');
    const conn = await socket(app, { cookies: api.cookies });
    asserts.assertObjectMatch(await conn.send('me'), {
      ok: true,
      data: { auth: { user: 'grace' } },
    });
    await app.stop();
  });

  it('lets client() serve an app with a socket command', async () => {
    const app = await boot();
    app.get('/ping', () => ({ content: 'pong' }));
    asserts.assertEquals((await client(app).get('/ping')).text, 'pong');
    await app.stop();
  });

  it('opens after a client() request on a channels-only app', async () => {
    const app = await Application.initialize({
      name: 'socket-channels',
      logger: { handlers: [] },
    });
    app.channel('news');
    app.post('/post', async () => {
      await app.publish('news', 'posted');
      return { content: 'ok' };
    });
    const api = client(app);
    await api.post('/post');
    const conn = await socket(app);
    await conn.subscribe('news');
    await api.post('/post');
    asserts.assertEquals(conn.messages, [{ channel: 'news', data: 'posted' }]);
    await app.stop();
  });

  it('rejects an app that mounts no socket', async () => {
    const app = await Application.initialize({
      name: 'socket-none',
      logger: { handlers: [] },
    });
    await asserts.assertRejects(
      () => socket(app),
      Error,
      'mounts no socket',
    );
    // client() left it alone too: the mount is still refused as unprepared.
    await client(app).get('/');
    await asserts.assertRejects(
      () => app.websocket(),
      Error,
      'after the first fetch()',
    );
    await app.stop();
  });

  it('rejects a refused upgrade', async () => {
    const app = await boot();
    await asserts.assertRejects(
      () => socket(app, { headers: { origin: 'https://evil.example' } }),
      Error,
      'upgrade was refused',
    );
    await app.stop();
  });

  it('collects what app.publish() pushes, until unsubscribed', async () => {
    const app = await boot();
    const conn = await socket(app);
    asserts.assertObjectMatch(await conn.subscribe('news'), {
      type: 'subscribed',
      channel: 'news',
    });
    await app.publish('news', { n: 1 });
    asserts.assertObjectMatch(await conn.unsubscribe('news'), {
      type: 'unsubscribed',
    });
    await app.publish('news', { n: 2 });
    asserts.assertEquals(conn.messages, [{ channel: 'news', data: { n: 1 } }]);
    await app.stop();
  });

  it('keeps two connections apart', async () => {
    const app = await boot();
    const one = await socket(app);
    const two = await socket(app);
    await two.subscribe('news');
    await one.send('announce');
    asserts.assertEquals(two.messages.map((m) => m.data), ['from a command']);
    asserts.assertEquals(one.messages, []);
    await one.subscribe('news');
    await two.send('announce');
    asserts.assertEquals(one.messages.map((m) => m.data), ['from a command']);
    await app.stop();
  });

  it('rejects, not hangs, when no reply frame comes', async () => {
    const app = await boot();
    const conn = await socket(app);
    // Over rpc's frame cap: answered without an id, so never as a reply.
    await asserts.assertRejects(
      () => conn.send('echo', 'x'.repeat(1_100_000)),
      Error,
      "command 'echo' got no reply",
    );
    await app.stop();
  });

  it('close() drops the connection and refuses later calls', async () => {
    const app = await boot();
    const dropped: string[] = [];
    app.channel('room', {
      onUnsubscribe: (connection) => void dropped.push(connection.id),
    });
    const conn = await socket(app);
    await conn.subscribe('room');
    await conn.subscribe('news');
    await conn.close();
    asserts.assertEquals(dropped.length, 1);
    await app.publish('news', 'late');
    asserts.assertEquals(conn.messages, []);
    for (
      const call of [
        () => conn.send('echo'),
        () => conn.subscribe('news'),
        () => conn.unsubscribe('news'),
        () => conn.close(),
      ]
    ) {
      await asserts.assertRejects(call, Error, 'closed');
    }
    await app.stop();
  });
});
