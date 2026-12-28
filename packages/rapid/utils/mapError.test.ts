/**
 * @fileoverview `app.mapError`: one function turns the app's own errors into
 * rapid's, wherever they are thrown, once per error and invocation.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { MemoryExporter } from '@tundralibs/tracer';
import { Application } from '../Application.ts';
import type { HTTPContext } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import type {
  RapidApplicationOptions,
  RapidComposeSlot,
  RapidErrorMapper,
  RapidHTTPMiddleware,
} from '../types/mod.ts';
import { html, template } from '../ui/mod.ts';

/** An error of the app's own, with its own codes. */
class ShopError extends Error {
  constructor(readonly code: 'SOLD_OUT') {
    super(code);
  }
}

const boot = async (
  mapper?: RapidErrorMapper,
  options: Partial<RapidApplicationOptions> = {},
) => {
  const app = await Application.initialize({
    name: 'map-error',
    mode: 'PRODUCTION',
    server: { port: 0, hostname: '127.0.0.1' },
    logger: { handlers: [] },
    ...options,
  });
  return mapper === undefined ? app : app.mapError(mapper);
};

/** What each error was, and the action it was mapped under. */
type Seen = [error: unknown, action: string][];

/** Maps the shop's errors, and marks each of rapid's so a second pass shows. */
const marking = (seen: Seen): RapidErrorMapper => (error, ctx) => {
  seen.push([error instanceof Error ? error.message : error, ctx.action]);
  return new RapidError('RAPID_CONFLICT', {
    message: `mapped ${error instanceof Error ? error.message : error}`,
  });
};

const get = async (
  app: Application,
  path: string,
  headers: Record<string, string> = {},
) => {
  const res = await app.fetch(
    new Request(`http://localhost${path}`, { headers }),
  );
  const body = await res.text();
  return {
    status: res.status,
    body: body.startsWith('{') ? JSON.parse(body) : body,
  };
};

/** The app's error lines, without those of the access log. */
const errorsOf = (app: Application) => {
  const lines: [string, Record<string, unknown>][] = [];
  app.log.error = ((message: string, meta: Record<string, unknown> = {}) => {
    if (meta['ms'] === undefined) lines.push([message, meta]);
  }) as typeof app.log.error;
  return lines;
};

const soldOut = () => {
  throw new ShopError('SOLD_OUT');
};

for (const traced of [false, true]) {
  const tracer = () =>
    traced ? { tracer: { exporter: new MemoryExporter() } } : {};

  describe(`rapid.mapError: where it applies, ${traced ? 'with' : 'without'} a tracer`, () => {
    const shop = async (mapper: (seen: Seen) => RapidErrorMapper = marking) => {
      const seen: Seen = [];
      /** The errors an `app.use()` middleware caught. */
      const outer: unknown[] = [];
      const app = await boot(mapper(seen), tracer());
      app.preAuth(async (ctx, next) => {
        if (ctx.type === 'HTTP' && ctx.headers.has('x-pre')) soldOut();
        await next();
      });
      app.auth({
        authenticate: (ctx) => {
          if (ctx.type === 'HTTP' && ctx.headers.has('x-token')) {
            throw new RapidError('RAPID_UNAUTHENTICATED', { message: 'stale' });
          }
          return undefined;
        },
        authorize: (_ctx, access) => access === 'broken' ? soldOut() : false,
      });
      app.use(async (ctx, next) => {
        try {
          await next();
        } catch (error) {
          outer.push((error as Error).message);
          throw error;
        }
        if (ctx.type === 'HTTP' && ctx.headers.has('x-use')) soldOut();
      });
      const refuse: RapidHTTPMiddleware = soldOut;
      app.get('/ok', () => ({ content: 'ok' }));
      app.get('/sync', soldOut);
      app.get('/async', async () => {
        await Promise.resolve();
        soldOut();
      });
      app.get('/own', refuse, () => ({ content: 'ok' }));
      app.get('/refused', { access: 'admin' }, () => ({ content: 'ok' }));
      app.get('/broken', { access: 'broken' }, () => ({ content: 'ok' }));
      app.get('/unsendable', () => ({ content: { n: 1n } }));
      return { app, seen, outer };
    };

    it('the access check, the own middleware and the handler are mapped inside app.use()', async () => {
      const cases: [string, string][] = [
        ['/sync', 'SOLD_OUT'],
        ['/async', 'SOLD_OUT'],
        ['/own', 'SOLD_OUT'],
        ['/refused', 'Authentication required'],
        ['/broken', 'SOLD_OUT'],
      ];
      for (const [path, thrown] of cases) {
        const { app, seen, outer } = await shop();
        const { status, body } = await get(app, path);
        asserts.assertEquals([status, body.code, body.message], [
          409,
          'RAPID_CONFLICT',
          `mapped ${thrown}`,
        ]);
        asserts.assertEquals(seen, [[thrown, `GET ${path}`]]);
        asserts.assertEquals(outer, [`mapped ${thrown}`]);
      }
    });

    it('what is thrown further out is mapped at the disclosure', async () => {
      const cases: [string, Record<string, string>, string, unknown[]][] = [
        ['/ok', { 'x-use': '1' }, 'SOLD_OUT', []],
        ['/ok', { 'x-pre': '1' }, 'SOLD_OUT', []],
        ['/ok', { 'x-token': '1' }, 'stale', []],
        ['/gone', {}, 'Not found', ['Not found']],
        [
          '/unsendable',
          {},
          'GET /unsendable: the reply could not be sent',
          [],
        ],
      ];
      for (const [path, headers, thrown, caught] of cases) {
        const { app, seen, outer } = await shop();
        const { status, body } = await get(app, path, headers);
        asserts.assertEquals([status, body.message], [409, `mapped ${thrown}`]);
        asserts.assertEquals(seen.map(([error]) => error), [thrown]);
        asserts.assertEquals(outer, caught);
      }
    });

    it('a socket command is mapped too', async () => {
      const { app, seen } = await shop();
      app.socket('buy', soldOut);
      await withSocket(app, async (call) => {
        asserts.assertEquals(await call('buy'), {
          ok: false,
          code: 'RAPID_CONFLICT',
        });
      });
      asserts.assertEquals(seen, [['SOLD_OUT', 'buy']]);
    });

    it('an async mapper is awaited, inside the chain and at the disclosure', async () => {
      const { app, seen, outer } = await shop((into) => async (error, ctx) => {
        await Promise.resolve();
        return marking(into)(error, ctx);
      });
      for (
        const [path, thrown] of [['/sync', 'SOLD_OUT'], [
          '/gone',
          'Not found',
        ]] as const
      ) {
        const { status, body } = await get(app, path);
        asserts.assertEquals([status, body.message], [409, `mapped ${thrown}`]);
      }
      asserts.assertEquals(seen.length, 2);
      asserts.assertEquals(outer, ['mapped SOLD_OUT', 'Not found']);
    });

    it('an error the mapper keeps is asked about once, and is what goes on', async () => {
      const { app, seen, outer } = await shop((into) => (error, ctx) => {
        into.push([(error as Error).message, ctx.action]);
      });
      const { status, body } = await get(app, '/sync');
      asserts.assertEquals([status, body.code], [500, 'RAPID_UNHANDLED']);
      asserts.assertEquals([seen.length, outer], [1, ['SOLD_OUT']]);
      // Counted per request, not per error object.
      await get(app, '/sync');
      asserts.assertEquals(seen.length, 2);
    });
  });
}

describe('rapid.mapError: what the mapper returns or throws', () => {
  /** One request whose handler throws `thrown`. */
  const answer = async (mapper: RapidErrorMapper, thrown: unknown) => {
    const app = await boot(mapper);
    const lines = errorsOf(app);
    app.get('/x', () => {
      throw thrown;
    });
    return { ...await get(app, '/x'), lines };
  };

  it('anything but an Error keeps the error it was given', async () => {
    const thrown = new RapidError('RAPID_CONFLICT', { message: 'taken' });
    for (
      const value of [undefined, null, false, 0, 'text', { content: 'x' }]
    ) {
      for (const returned of [value, Promise.resolve(value)]) {
        const { status, body } = await answer(() => returned, thrown);
        asserts.assertEquals([status, body.message], [409, 'taken']);
      }
    }
  });

  it('an error rapid does not know is a 500 like any other', async () => {
    const { status, body, lines } = await answer(
      () => new TypeError('still unknown'),
      new ShopError('SOLD_OUT'),
    );
    asserts.assertEquals([status, body.code], [500, 'RAPID_UNHANDLED']);
    asserts.assertEquals(lines.map(([, meta]) => meta['message']), [
      'still unknown',
    ]);
  });

  it('a thrown value that is no Error is mapped once as well', async () => {
    // A promise that never settles would hang a mapper that awaited it.
    for (const thrown of ['text', undefined, new Promise(() => {})]) {
      let calls = 0;
      const kept = await answer(() => void calls++, thrown);
      asserts.assertEquals([kept.status, calls], [500, 1]);
    }
  });

  it('what it throws is the error, and the one it was given is logged once', async () => {
    const fault = new TypeError('mapper broke');
    for (
      const mapper of [
        () => {
          throw fault;
        },
        () => Promise.reject(fault),
      ]
    ) {
      const { status, body, lines } = await answer(
        mapper,
        new ShopError('SOLD_OUT'),
      );
      asserts.assertEquals([status, body.message], [
        500,
        'Internal server error',
      ]);
      asserts.assertEquals(
        lines.map((
          [message, meta],
        ) => [message, meta['error'] ?? meta['message']]),
        [
          ['app.mapError threw — the error it was given', 'SOLD_OUT'],
          ['Internal server error', 'mapper broke'],
        ],
      );
      const [, given] = lines[0]!;
      asserts.assertEquals(given['action'], 'GET /x');
      asserts.assertEquals(typeof given['requestId'], 'string');
      asserts.assertStringIncludes(String(given['stack']), 'SOLD_OUT');
    }
  });

  it('throwing a RapidError, or the error itself, is a normal answer and logs nothing more', async () => {
    const refused = await answer(() => {
      throw new RapidError('RAPID_CONFLICT', { message: 'taken' });
    }, new ShopError('SOLD_OUT'));
    asserts.assertEquals([refused.status, refused.lines], [409, []]);
    const rethrown = await answer((error) => {
      throw error;
    }, new ShopError('SOLD_OUT'));
    asserts.assertEquals([rethrown.status, rethrown.lines.length], [500, 1]);
  });

  it("app.onError gets the mapped error, and the envelope is the mapped one's when its reply cannot be sent", async () => {
    const later: RapidErrorMapper = async (error, ctx) =>
      await marking([])(error, ctx);
    for (const mapper of [marking([]), later]) {
      const app = await boot(mapper);
      const codes: string[] = [];
      app.onError((error) => {
        codes.push(error.code);
        return { content: { n: 1n } };
      });
      app.get('/sync', soldOut);
      app.get('/unsendable', () => ({ content: { n: 1n } }));
      for (const path of ['/sync', '/unsendable']) {
        const { status, body } = await get(app, path);
        asserts.assertEquals([status, body.code], [409, 'RAPID_CONFLICT']);
      }
      asserts.assertEquals(codes, ['RAPID_CONFLICT', 'RAPID_CONFLICT']);
    }
  });
});

describe('rapid.mapError: composed parts', () => {
  type Data = { parts: Record<string, RapidComposeSlot> };
  const Page = template<Data>((d) =>
    html`${Object.values(d.parts).map((slot) => slot.html)}`
  );
  const Tile = template<{ broken?: boolean }>((d) => {
    if (d.broken) throw new Error('tile broke');
    return html`<i>ok</i>`;
  });

  it('each failure of a part is mapped once, under the part and its params', async () => {
    const seen: Seen = [];
    const app = await boot((error, ctx) => {
      if (ctx.type !== 'HTTP') return;
      seen.push([
        (error as Error).message,
        `${ctx.action} ${ctx.params['own']}`,
      ]);
      return new RapidError('RAPID_CONFLICT', { message: 'mapped' });
    }, {
      ui: { prefer: 'html', compose: { timeout: 0.05, maxParts: 8 } },
      server: { port: 0, api: { prefix: '/api' } },
    });
    app.auth({ authenticate: () => undefined, authorize: () => false });
    const refuse: RapidHTTPMiddleware = soldOut;
    app
      .get('/:own:/handler', { template: Tile }, soldOut)
      .get('/:own:/data', () => ({ content: { fine: true } }))
      .get('/:own:/own', { template: Tile }, refuse, () => ({ content: {} }))
      .get('/:own:/refused', { template: Tile, access: 'a' }, () => ({
        content: {},
      }))
      .get('/:own:/slow', { template: Tile }, async () => {
        await new Promise((r) => setTimeout(r, 100));
        return { content: {} };
      })
      .get(
        '/:own:/bytes',
        { template: { render: Tile, prefer: 'json' } },
        () => ({
          content: new Uint8Array(1),
        }),
      )
      .get('/:own:/template', { template: Tile }, () => ({
        content: { broken: true },
      }))
      .get('/:own:/hidden', { template: Tile, uiOnly: true }, () => ({
        content: {},
      }));
    const names = [
      'handler',
      'data',
      'own',
      'refused',
      'slow',
      'bytes',
      'template',
      'hidden',
    ];
    app.get('/page/:id:', {
      template: Page,
      compose: Object.fromEntries(names.map((name) => [name, {
        route: `/:own:/${name}`,
        params: { own: 'id' },
      }])),
    }, () => ({ content: {} }));

    const page = await get(app, '/page/7');
    asserts.assertEquals(page.status, 200);
    asserts.assertEquals(
      [...String(page.body).matchAll(/data-part="(\w+)" data-status="(\d+)"/g)]
        .map(([, name, status]) => [name, status]),
      // `data` has no template, so the page got its data and no markup.
      names.filter((name) => name !== 'data')
        .map((name) => [name, name === 'hidden' ? '200' : '409']),
    );
    const mapped = (rows: Seen) =>
      Object.fromEntries(rows.map(([error, action]) => [action, error]));
    asserts.assertEquals(seen.length, 6);
    asserts.assertEquals(mapped(seen), {
      'GET /:own:/handler 7': 'SOLD_OUT',
      'GET /:own:/own 7': 'SOLD_OUT',
      'GET /:own:/refused 7': 'Authentication required',
      'GET /:own:/slow 7': "part 'slow' exceeded 0.05s",
      'GET /:own:/bytes 7':
        'GET /:own:/bytes answers bytes — a part answers data',
      'GET /:own:/template 7': "template 'for this part' threw while rendering",
    });
    seen.length = 0;
    const { body } = await get(app, '/api/page/7');
    asserts.assertEquals(body.parts.hidden, {
      status: 409,
      content: {
        code: 'RAPID_CONFLICT',
        message: 'mapped',
        requestId: body.parts.hidden.content.requestId,
      },
    });
    asserts.assertEquals(mapped(seen)['GET /:own:/hidden 7'], 'Not found');
  });

  it('a rejection the page and its parts share is mapped once', async () => {
    for (const later of [false, true]) {
      let calls = 0;
      const map = () => {
        calls++;
        return new RapidError('RAPID_CONFLICT');
      };
      const app = await boot(later ? async () => await map() : map, {
        ui: { prefer: 'html' },
      });
      const stock = (ctx: HTTPContext) =>
        ctx.memo('stock', () => Promise.reject(new ShopError('SOLD_OUT')));
      const part: RapidHTTPMiddleware = async (ctx) => {
        await stock(ctx);
      };
      app.get('/a', part, () => ({ content: {} }));
      app.get('/b', part, () => ({ content: {} }));
      app.get('/page', { compose: { a: '/a', b: '/b' } }, async (ctx, next) => {
        stock(ctx).catch(() => {});
        await next();
      }, () => ({ content: {} }));
      const { body } = await get(app, '/page');
      asserts.assertEquals([body.parts.a.status, body.parts.b.status, calls], [
        409,
        409,
        1,
      ]);
    }
  });
});

describe('rapid.mapError: registration', () => {
  it('registers once, takes a function, and only before the app starts', async () => {
    const app = await boot();
    const refuse = (run: () => unknown, message: string) => {
      const error = asserts.assertThrows(run, RapidError, message);
      asserts.assertEquals(error.code, 'RAPID_CONFIG');
    };
    refuse(() => app.mapError(undefined as never), 'takes a function');
    app.mapError(() => undefined);
    refuse(() => app.mapError(() => undefined), 'registers once');
    const started = await boot();
    await started.fetch(new Request('http://localhost/'));
    refuse(() => started.mapError(() => undefined), 'app.mapError()');
  });

  it('adds nothing to a chain without one, nor to the chain of an unmatched URL', async () => {
    const app = await boot();
    asserts.assertEquals(app._chainFor([], undefined, 'GET /').length, 0);
    app.mapError(() => undefined);
    asserts.assertEquals(app._chainFor([], undefined, 'GET /').length, 1);
    asserts.assertEquals(app._chainFor([], undefined, '').length, 0);
  });
});
