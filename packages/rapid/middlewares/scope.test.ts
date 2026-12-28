/**
 * @fileoverview scope sugar — only* skips, guard* fails closed, the
 * metadata survives, and the boot diagnostic reads it.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import type { RapidContext, RapidMiddleware } from '../types/mod.ts';
import {
  guardHTTP,
  guardSOCKET,
  middlewareScope,
  onlyApi,
  onlyHTTP,
  onlySOCKET,
  onlyUi,
} from './scope.ts';
import { csrf } from './csrf.ts';
import { session } from './session.ts';

describe('rapid.middlewares.scope', () => {
  it('onlyHTTP runs on HTTP and SKIPS sockets (chain continues); onlySOCKET is the mirror', async () => {
    const app = await Application.initialize({
      name: 'sc1',
      server: { port: 0 },
      logger: { handlers: [] },
    });
    const ran: string[] = [];
    app.use(
      onlyHTTP(async (ctx, next) => {
        ran.push(`http:${ctx.method}`);
        await next();
      }),
      onlySOCKET(async (ctx, next) => {
        ran.push(`socket:${ctx.command}`);
        await next();
      }),
    );
    app.get('/s', () => ({ content: 'ok' }));
    app.socket('j', () => ({ content: 'ran' }));
    await withSocket(app, async (call) => {
      const http = await fetch(`http://localhost:${app.port}/s`);
      asserts.assertEquals(await http.text(), 'ok');
      asserts.assertEquals(await call('j'), { ok: true, content: 'ran' });
    });
    asserts.assertEquals(ran, ['http:GET', 'socket:j']);
  });

  it('guardHTTP REJECTS a socket frame (fail-closed); neither it nor the handler runs', async () => {
    const app = await Application.initialize({
      name: 'sc2',
      server: { port: 0 },
      logger: { handlers: [] },
    });
    const ran: string[] = [];
    app.use(guardHTTP(async (_ctx, next) => {
      ran.push('wrapped');
      await next();
    }));
    app.socket('j', () => {
      ran.push('handler');
      return { content: 'ran' };
    });
    asserts.assertEquals(await withSocket(app, (call) => call('j')), {
      ok: false,
      code: 'RAPID_ACCESS_DENIED',
    });
    asserts.assertEquals(ran, []);
  });

  it('scope metadata is readable; unscoped middleware are universal', () => {
    const scoped = onlyHTTP(async (_ctx, next) => await next());
    asserts.assertEquals(middlewareScope(scoped), ['HTTP']);
    // The cookie-bound factories declare HTTP like the rest of the catalog.
    asserts.assertEquals(middlewareScope(csrf({ secure: false })), ['HTTP']);
    asserts.assertEquals(middlewareScope(session({ secure: false })), ['HTTP']);
    asserts.assertEquals(
      middlewareScope(async (_ctx, next) => await next()),
      undefined,
    );
  });

  it('guardSOCKET REJECTS an HTTP invocation with a 403', async () => {
    const app = await Application.initialize({
      name: 'sc5',
      server: { port: 0, hostname: '127.0.0.1' },
    });
    let wrappedRan = false;
    app.use(guardSOCKET(async (_ctx, next) => {
      wrappedRan = true;
      await next();
    }));
    app.get('/s', () => ({ content: 'ok' }));
    const r = await app.fetch(new Request('http://app/s'));
    await r.text();
    asserts.assertEquals(r.status, 403);
    asserts.assertEquals(wrappedRan, false);
    await app.stop();
  });

  it('guardSOCKET carries its transport scope metadata', () => {
    const noop: RapidMiddleware = async (_ctx, next) => await next();
    asserts.assertEquals(
      middlewareScope(guardSOCKET(noop as never)),
      ['SOCKET'],
    );
  });

  it('R2-H3: boot emits NO scope-coverage warning (removed by design)', async () => {
    // The old warning asked only "does SOME middleware reach SOCKET",
    // which any unscoped middleware answers yes to — so it went silent
    // for exactly the hole below (an onlyHTTP'd guard beside a logger)
    // while firing for the fail-CLOSED guardHTTP case. It was removed;
    // coverage checking belongs to the auth-context design round, which
    // will know which middleware is security-relevant. This test pins
    // the removal so it cannot creep back as a heuristic.
    const app = await Application.initialize({
      name: 'scw',
      server: { port: 0 },
    });
    const warnings: string[] = [];
    (app.log as unknown as Record<string, unknown>)['warn'] = (
      msg: string,
    ) => {
      warnings.push(msg);
    };
    app.socket('cmd', () => ({ content: 'ok' }));
    app.use(onlyHTTP(async (_ctx, next) => await next()));
    await app.start();
    await app.stop();
    asserts.assertEquals(warnings, []);
  });
});

describe('rapid.middlewares.scope surfaces', () => {
  const make = () =>
    Application.initialize({
      name: 'sc-surface',
      server: { port: 0, hostname: '127.0.0.1', api: { prefix: '/api' } },
      logger: { handlers: [] },
    });

  it('onlyApi runs on api requests and SKIPS ui requests; onlyUi is the mirror', async () => {
    const app = await make();
    const ran: string[] = [];
    app.use(
      onlyApi(async (ctx, next) => {
        ran.push(`api:${ctx.action}`);
        await next();
      }),
      onlyUi(async (ctx, next) => {
        ran.push(`ui:${ctx.action}`);
        await next();
      }),
    );
    app.get('/x', () => ({ content: 'ok' }));
    await (await app.fetch(new Request('http://h/api/x'))).text();
    await (await app.fetch(new Request('http://h/x'))).text();
    asserts.assertEquals(ran, ['api:GET /x', 'ui:GET /x']);
    await app.stop();
  });

  it('off-HTTP (no surface) both wrappers RUN the middleware — fail-closed, unlike onlyHTTP', async () => {
    const app = await Application.initialize({
      name: 'sc-surface-socket',
      server: { port: 0 },
      logger: { handlers: [] },
    });
    const ran: string[] = [];
    app.use(
      onlyApi(async (ctx, next) => {
        ran.push(`api:${ctx.type}`);
        await next();
      }),
      onlyUi(async (ctx, next) => {
        ran.push(`ui:${ctx.type}`);
        await next();
      }),
    );
    app.socket('j', () => ({ content: 'ran' }));
    asserts.assertEquals((await withSocket(app, (call) => call('j'))).ok, true);
    asserts.assertEquals(ran, ['api:SOCKET', 'ui:SOCKET']);
  });

  it('carries transport-scope metadata through', () => {
    const inner = onlyHTTP(async (_ctx, next) => {
      await next();
    });
    asserts.assertEquals(middlewareScope(onlyApi(inner)), ['HTTP']);
    asserts.assertEquals(middlewareScope(onlyUi(inner)), ['HTTP']);
  });
});
