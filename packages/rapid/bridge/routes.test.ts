/**
 * @fileoverview The route table: where inputs come from, what a row adds, and
 * what is refused before the app starts.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  bytesOf,
  createHost,
  file,
  link,
  many,
  Module,
  ModuleError,
  type ModuleFile,
  type ModuleLink,
  type ModulePage,
  type ModulePaging,
  type ModuleSchema,
  type ModuleStream,
  type ModuleUpload,
  nothing,
  one,
  page,
  paging,
  stream,
  upload,
} from '@tundralibs/modulator';
import { Application } from '../Application.ts';
import { auth, header, param, payload } from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { openapi } from '../endpoints/mod.ts';
import { client } from '../testing/mod.ts';
import type {
  RapidComposeSlot,
  RapidFormError,
  RapidTemplate,
} from '../types/mod.ts';
import { html, template } from '../ui/mod.ts';
import { csrf, rateLimit } from '../middlewares/mod.ts';
import { memoryStore } from '../utils/memoryStore.ts';
import {
  DELETE,
  GET,
  listRoutes,
  modules,
  PAGE,
  type PageRow,
  PATCH,
  POST,
  PUT,
  rawBody,
  type RouteRow,
  routes,
  use,
} from './mod.ts';

const text = Guardian.string();
const Body = Guardian.object({
  name: text.minLength(1, 'Name it'),
  unitPrice: Guardian.number().optional(),
});
type Body = { name: string; unitPrice?: number };
const Filter = Guardian.object({
  status: text.optional(),
  soldBy: text.optional(),
});
type Filter = { status?: string; soldBy?: string };
type Got = Record<string, unknown>;
const Got = Guardian.record(Guardian.unknown()) as unknown as ModuleSchema<
  Got
>;

let calls = 0;
let read = 0;
let started = false;
const Blank = template<{ state?: string }>(
  ({ state }) => html`<form>${state ?? 'blank'}</form>`,
  'Blank',
) as RapidTemplate;

const echo = (got: Got): Promise<Got> => Promise.resolve(got);

@Module({
  namespace: 't',
  name: 'Things',
  description: 'Echoes what reached it',
  paging: { size: 4, maxSize: 9 },
})
class Things extends BaseModule {
  @AccessPoint({
    command: 't.search',
    open: true,
    effect: 'read',
    summary: 'Search',
    input: { filter: Filter },
    output: one(Got),
  })
  search(filter: Filter): Promise<Got> {
    return echo({ filter });
  }

  @AccessPoint({
    command: 't.view',
    open: true,
    effect: 'read',
    summary: '',
    input: { id: text, soldBy: text.optional(), language: text.optional() },
    output: one(Got),
  })
  view(id: string, soldBy?: string, language?: string): Promise<Got> {
    return echo({ id, soldBy, language });
  }

  @AccessPoint({
    command: 't.list',
    open: true,
    effect: 'read',
    summary: '',
    input: { window: paging(), q: text.optional() },
    output: page(text),
  })
  async list(window: ModulePaging, q?: string): Promise<ModulePage<string>> {
    return await Promise.resolve({
      kind: 'page',
      rows: [q ?? '-'],
      ...window,
      total: 12,
    });
  }

  @AccessPoint({
    command: 't.create',
    open: true,
    effect: 'change',
    summary: '',
    input: { thing: Body },
    output: one(Got),
  })
  create(thing: Body): Promise<Got> {
    if (thing.name === 'taken') {
      throw new ModuleError('CONFLICT', 'TAKEN', 'Taken', {
        fields: { name: 'In use' },
      });
    }
    return echo({ id: 'n1', ...thing });
  }

  @AccessPoint({
    command: 't.loose',
    open: true,
    effect: 'change',
    summary: '',
    input: { name: text },
    output: one(Got),
    extraFields: 'ignore',
  })
  loose(name: string): Promise<Got> {
    return echo({ name });
  }

  @AccessPoint({
    command: 't.tag',
    open: true,
    effect: 'change',
    summary: '',
    input: { id: text, tag: text },
    output: one(Got),
  })
  tag(id: string, tag: string): Promise<Got> {
    return echo({ id, tag });
  }

  @AccessPoint({
    command: 't.rename',
    permission: 'things.rename',
    effect: 'change',
    summary: '',
    input: { id: text, name: text },
    output: one(Got),
  })
  rename(id: string, name: string): Promise<Got> {
    return echo({ id, name, by: this.caller?.id });
  }

  @AccessPoint({
    command: 't.move',
    open: true,
    effect: 'change',
    summary: '',
    input: { thing: Body, to: text },
    output: one(Got),
  })
  move(thing: Body, to: string): Promise<Got> {
    return echo({ thing, to });
  }

  @AccessPoint({
    command: 't.remove',
    open: true,
    effect: 'remove',
    summary: '',
    input: { id: text, reason: text.optional() },
    output: nothing(),
  })
  async remove(id: string, reason?: string): Promise<void> {
    if (id === 'missing') {
      throw new ModuleError('NOT_FOUND', 'GONE', `No '${id}' ${reason}`);
    }
    await Promise.resolve();
  }

  @AccessPoint({
    command: 't.count',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: one(Guardian.number()),
  })
  count(): Promise<number> {
    return Promise.resolve(3);
  }

  @AccessPoint({
    command: 't.names',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: many(text),
  })
  names(): Promise<string[]> {
    return Promise.resolve(['a', 'b']);
  }

  @AccessPoint({
    command: 't.sheet',
    open: true,
    effect: 'read',
    summary: '',
    input: { id: text },
    output: file(),
  })
  sheet(id: string): Promise<ModuleFile> {
    return Promise.resolve({
      kind: 'file',
      name: `${id}.txt`,
      type: 'text/plain',
      body: 'x',
    });
  }

  @AccessPoint({
    command: 't.ordered',
    open: true,
    effect: 'read',
    summary: '',
    input: {
      sort: Guardian.enum(['soldBy', 'soldBy:desc', 'name']).optional(),
    },
    output: one(text),
  })
  ordered(sort?: string): Promise<string> {
    return Promise.resolve(sort ?? 'unsorted');
  }

  @AccessPoint({
    command: 't.limited',
    open: true,
    effect: 'read',
    summary: '',
    input: { limit: text },
    output: one(text),
  })
  limited(limit: string): Promise<string> {
    return Promise.resolve(limit);
  }

  @AccessPoint({
    command: 't.measure',
    open: true,
    effect: 'read',
    summary: '',
    input: {
      sheet: upload({ maxSize: 8, types: ['text/*'], optional: true }),
      note: text.optional(),
    },
    output: one(Got),
  })
  async measure(sheet?: ModuleUpload, note?: string): Promise<Got> {
    if (sheet === undefined) return { note };
    const { name, type, size } = sheet;
    const read = new TextDecoder().decode(await bytesOf(sheet.body));
    return { name, type, size, read, note };
  }

  @AccessPoint({
    command: 't.hook',
    open: true,
    effect: 'change',
    summary: '',
    input: { body: text, signature: text },
    output: one(Got),
  })
  hook(body: string, signature: string): Promise<Got> {
    return echo({ body, signature });
  }

  @AccessPoint({
    command: 't.order',
    open: true,
    effect: 'change',
    summary: '',
    input: {
      lines: Guardian.array(Guardian.object({ sku: text })),
      note: text.optional(),
    },
    output: one(Got),
  })
  order(lines: unknown[], note?: string): Promise<Got> {
    return echo({ lines, note });
  }

  @AccessPoint({
    command: 't.mine',
    permission: 'things.rename',
    effect: 'read',
    summary: '',
    input: { q: text.optional() },
    output: one(Got),
  })
  mine(q?: string): Promise<Got> {
    calls++;
    return echo({ q, by: this.caller?.id, calls });
  }

  @AccessPoint({
    command: 't.shared',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: one(Got),
  })
  shared(): Promise<Got> {
    calls++;
    return echo({ by: this.caller?.id ?? 'nobody', calls });
  }

  @AccessPoint({
    command: 't.drawing',
    open: true,
    effect: 'read',
    summary: '',
    input: { type: text },
    output: file(),
  })
  drawing(type: string): Promise<ModuleFile> {
    return Promise.resolve({ kind: 'file', name: 'd', type, body: 'x' });
  }

  @AccessPoint({
    command: 't.photo',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: link(),
  })
  photo(): Promise<ModuleLink> {
    return Promise.resolve({ kind: 'link', url: 'https://files.test/p?sig=1' });
  }

  @AccessPoint({
    command: 't.everything',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: stream(Got),
  })
  everything(): Promise<ModuleStream<Got>> {
    const rows = async function* () {
      for (let id = 1; id <= 1000; id++) {
        read = id;
        yield await Promise.resolve({ id });
      }
    };
    return Promise.resolve({ kind: 'stream', rows: rows() });
  }

  protected override _start(): void {
    started = true;
  }

  @AccessPoint({
    command: 't.mixed',
    open: true,
    effect: 'read',
    summary: '',
    input: { filter: Filter, q: text },
    output: one(Got),
  })
  mixed(filter: Filter, q: string): Promise<Got> {
    return echo({ filter, q });
  }

  /** Public and async, but published nowhere. */
  internal(): Promise<string> {
    return Promise.resolve('internal');
  }

  notAsync(): string {
    return '';
  }
}

@Module({ namespace: 't', name: 'Absent', description: 'Never mounted' })
class Absent extends Things {}

const boot = async (
  rows: readonly (RouteRow | PageRow)[],
  uploads?: string[],
) => {
  const app = await Application.initialize({
    name: 'table',
    mode: 'PRODUCTION',
    secret: 'a-test-secret-of-at-least-32-characters',
    logger: { handlers: [] },
    server: { requireResponse: false, api: { prefix: '/api' } },
    ...(uploads === undefined
      ? {}
      : { uploads: { allowedExtensions: uploads } }),
  });
  app.auth({
    authenticate: (ctx) =>
      ctx.type === 'HTTP' && ctx.headers.has('x-user')
        ? { id: ctx.headers.get('x-user'), permissions: ['things.rename'] }
        : undefined,
    authorize: () => true,
  });
  app.cache(memoryStore());
  const host = createHost({ modules: [Things], container: app.container });
  await routes(app, host, {}, rows);
  return { app, host, http: client(app) };
};

describe('a route table', () => {
  describe('finds each input', () => {
    it('in the path, and the rest of a GET or DELETE in the query by name', async () => {
      const { http } = await boot([
        GET('/things/:id:', Things, 'view'),
        DELETE('/things/:id:', Things, 'remove'),
      ]);
      const { body } = await http.get('/things/7?soldBy=ann&language=fr');
      asserts.assertEquals(body, { id: '7', soldBy: 'ann', language: 'fr' });
      const gone = await http.delete<{ message: string }>(
        '/things/missing?reason=old',
      );
      asserts.assertEquals(gone.body.message, "No 'missing' old");
    });

    it('in the whole query for a single object', async () => {
      const { http } = await boot([GET('/things', Things, 'search')]);
      asserts.assertEquals(
        (await http.get('/things?status=new&soldBy=ann&other=1')).body,
        { filter: { status: 'new', soldBy: 'ann' } },
      );
    });

    it("in rapid's paging, leaving the size to the module", async () => {
      const { http } = await boot([GET('/things', Things, 'list')]);
      const sizes = async (path: string) => {
        const { headers } = await http.get(path);
        return ['x-page-number', 'x-page-size', 'x-total-rows'].map((name) =>
          headers.get(name)
        );
      };
      asserts.assertEquals(await sizes('/things'), ['1', '4', '12']);
      asserts.assertEquals(await sizes('/things?page=2'), ['2', '4', '12']);
      asserts.assertEquals(await sizes('/things?limit=9'), ['1', '9', '12']);
      asserts.assertEquals(await sizes('/things?limit=10'), ['1', '9', '12']);
      asserts.assertEquals((await http.get('/things?q=ant')).body, ['ant']);
    });

    it('in the whole body for a single object', async () => {
      const { http } = await boot([POST('/things', Things, 'create')]);
      const { body } = await http.post('/things', {
        body: { name: 'Mug', unitPrice: 5 },
      });
      asserts.assertEquals(body, { id: 'n1', name: 'Mug', unitPrice: 5 });
    });

    it('in the body by name otherwise', async () => {
      const { http } = await boot([
        PATCH('/things/:id:', Things, 'rename'),
        PUT('/things', Things, 'move'),
      ]);
      const renamed = await http.patch('/things/7', {
        body: { name: 'Cup' },
        headers: { 'x-user': 'ann' },
      });
      asserts.assertEquals(renamed.body, { id: '7', name: 'Cup', by: 'ann' });
      const moved = await http.put('/things', {
        body: { thing: { name: 'Mug' }, to: 'shelf' },
      });
      asserts.assertEquals(moved.body, { thing: { name: 'Mug' }, to: 'shelf' });
    });

    it('where `from` says, an absent header being no value', async () => {
      const { http } = await boot([
        GET('/things/:thing:', Things, 'view', {
          from: { id: param('thing'), language: header('accept-language') },
        }),
      ]);
      asserts.assertEquals(
        (await http.get('/things/7?language=de', {
          headers: { 'accept-language': 'fr' },
        })).body,
        { id: '7', language: 'fr' },
      );
      asserts.assertEquals((await http.get('/things/7')).body, { id: '7' });
    });

    it('and leaves a query operator for the schema to refuse', async () => {
      const { http } = await boot([GET('/things', Things, 'search')]);
      asserts.assertEquals(
        (await http.get('/things?status=ne:new')).status,
        400,
      );
    });
  });

  describe('answers', () => {
    it("with the module's refusals, and no row-level way around them", async () => {
      const { http } = await boot([PATCH('/things/:id:', Things, 'rename')]);
      const { status } = await http.patch('/things/7', { body: { name: 'x' } });
      asserts.assertEquals(status, 401);
    });

    it('204 for nothing, JSON for a number, the rows of many, a download for a file', async () => {
      const { http } = await boot([
        DELETE('/things/:id:', Things, 'remove'),
        GET('/count', Things, 'count'),
        GET('/names', Things, 'names'),
        GET('/things/:id:/sheet', Things, 'sheet', {
          headers: { 'cache-control': 'private, max-age=30' },
        }),
      ]);
      asserts.assertEquals((await http.delete('/things/7')).status, 204);
      const count = await http.get('/count');
      asserts.assertEquals(count.body, 3);
      asserts.assertEquals((await http.get('/names')).body, ['a', 'b']);
      const { headers } = await http.get('/things/7/sheet');
      asserts.assertStringIncludes(
        headers.get('content-disposition')!,
        '7.txt',
      );
      asserts.assertEquals(headers.get('cache-control'), 'private, max-age=30');
    });

    it('with the status and headers of the row, fixed or from the result', async () => {
      const { http } = await boot([
        POST('/things', Things, 'create', {
          status: 201,
          headers: ({ id }) => ({ location: `/things/${id}` }),
        }),
        GET('/things', Things, 'list', { headers: { 'x-kind': 'thing' } }),
      ]);
      const created = await http.post('/things', { body: { name: 'Mug' } });
      asserts.assertEquals(
        [created.status, created.headers.get('location')],
        [201, '/things/n1'],
      );
      const refused = await http.post('/things', { body: { name: 'taken' } });
      asserts.assertEquals(
        [refused.status, refused.headers.get('location')],
        [409, null],
      );
      asserts.assertEquals(
        (await http.get('/things')).headers.get('x-kind'),
        'thing',
      );
    });

    it('a page with the redrawn form, or a redirect and its notice', async () => {
      const Form = template<RapidFormError>(
        ({ fields, values }) => html`${fields.name}|${values.name}`,
        'Form',
      );
      const { app, http } = await boot([
        POST('/things', Things, 'create', {
          status: 201,
          headers: ({ id }) => ({ location: `/api/things/${id}` }),
          template: { render: Form as never, prefer: 'html' },
          redirect: ({ id }) => `/things/${id}`,
          notice: ({ name }) => ({ text: `${name} made` }),
        }),
      ]);
      const refused = await http.post('/things', { body: { name: 'taken' } });
      asserts.assertEquals([refused.status, refused.text], [
        200,
        'In use|taken',
      ]);
      const made = await http.post('/things', { body: { name: 'Mug' } });
      asserts.assertEquals(
        [made.status, made.headers.get('location')],
        [302, '/things/n1'],
      );
      asserts.assertStringIncludes(made.headers.get('set-cookie')!, 'Mug');
      const api = await client(app).post('/api/things', {
        body: { name: 'Mug' },
      });
      asserts.assertEquals([api.status, api.headers.get('location')], [
        201,
        '/api/things/n1',
      ]);
    });

    it('one path twice under two versions', async () => {
      const { app, http } = await boot([
        GET('/x', Things, 'names'),
        GET('/x', Things, 'count', { version: 'v2' }),
      ]);
      asserts.assertEquals((await http.get('/x')).body, ['a', 'b']);
      const v2 = { headers: { 'x-api-version': 'v2' } };
      asserts.assertEquals((await http.get('/x', v2)).body, 3);
      asserts.assertEquals(listRoutes(app).map(({ version }) => version), [
        undefined,
        'v2',
      ]);
    });

    it('beside a function-style route over the same host', async () => {
      const { app, host, http } = await boot([]);
      app.patch(
        '/things/:id:',
        { bind: [use(Things), param('id'), payload(Body)] },
        async (things, id, { name }) => ({
          content: await things.rename(id, name.toUpperCase()),
        }),
      );
      await routes(app, host, {}, [GET('/names', Things, 'names')]);
      const { body } = await http.patch('/things/7', {
        body: { name: 'cup' },
        headers: { 'x-user': 'ann' },
      });
      asserts.assertEquals(body, { id: '7', name: 'CUP', by: 'ann' });
      asserts.assertEquals((await http.get('/names')).body, ['a', 'b']);
    });
  });

  describe('is refused before the host starts', () => {
    // Whole messages: each has to tell a stranger what to change.
    const cases: [string, (RouteRow | PageRow)[], string][] = [
      [
        'a method that is no access point',
        [GET('/x', Things, 'internal')],
        "GET /x (Things.internal): 'internal' is not an access point. Put @AccessPoint on it, or name a method that has it",
      ],
      [
        'a module the host does not hold',
        [GET('/x', Absent, 'names')],
        'GET /x (Absent.names): Absent is not mounted in the host. Add it to createHost({ modules })',
      ],
      [
        'a path parameter no input takes',
        [GET('/x/:idd:', Things, 'view')],
        "GET /x/:idd: (Things.view): nothing takes the path parameter :idd:. The operation's inputs: id, soldBy, language. Name the parameter after one, or map it: from: { input: param('idd') }",
      ],
      [
        'a path parameter whose input `from` takes elsewhere',
        [GET('/x/:id:', Things, 'view', { from: { id: header('x-id') } })],
        'nothing takes the path parameter :id:',
      ],
      [
        'an input taken from the path, which lacks it',
        [GET('/x', Things, 'view', { from: { id: param('id') } })],
        "GET /x (Things.view): `from` takes 'id' from the path parameter :id:, which the path does not have. Add it to the path, or take 'id' from somewhere else",
      ],
      [
        'a `from` for no input',
        [GET('/x', Things, 'names', { from: { q: header('q') } })],
        "GET /x (Things.names): `from` sets 'q', which is no input. The operation's inputs: none",
      ],
      [
        'the body of a GET',
        [GET('/x', Things, 'view', { from: { id: rawBody() } })],
        "GET /x (Things.view): `from` takes 'id' from the body, which a GET does not have. Use POST, PUT or PATCH",
      ],
      [
        'a GET that changes',
        [GET('/x', Things, 'create')],
        "GET /x (Things.create): the operation's effect is 'change', and a GET may only read. Use POST, PUT or PATCH",
      ],
      [
        'a GET that removes',
        [GET('/x/:id:', Things, 'remove')],
        "the operation's effect is 'remove', and a GET may only read. Use DELETE or POST",
      ],
      [
        'two rows with one verb and path',
        [
          GET('/x/:id:', Things, 'view'),
          GET('/x/:thing:', Things, 'view', { from: { id: param('thing') } }),
        ],
        'GET /x/:thing: (Things.view): GET /x/:id: (Things.view) already answers this verb and path. Change one path, or give one a `version`',
      ],
      [
        'a page where a row already is',
        [GET('/x', Things, 'names'), PAGE('/x', { template: Blank })],
        'GET /x (page): GET /x (Things.names) already answers',
      ],
      [
        'one verb and path split by surface, which rapid cannot route',
        [
          GET('/x', Things, 'names', { apiOnly: true }),
          GET('/x', Things, 'count', { uiOnly: true }),
        ],
        'GET /x (Things.names) already answers',
      ],
      [
        'a query name rapid keeps',
        [GET('/x', Things, 'limited')],
        "GET /x (Things.limited): rapid keeps the query name 'limit' for paging and sorting, so the input would never get it. Rename the input, or give it another source with `from`",
      ],
      [
        'an object among other query inputs',
        [GET('/x', Things, 'mixed')],
        "GET /x (Things.mixed): 'filter' is an object, and q share the query with it, so its fields have no place. Put them in one object, or give one another source with `from`",
      ],
      [
        'an upload in a GET',
        [GET('/x', Things, 'measure')],
        "GET /x (Things.measure): 'sheet' takes a file, and a GET has no body. Use POST, PUT or PATCH",
      ],
      [
        'an upload in an app that takes no files',
        [POST('/x', Things, 'measure')],
        "POST /x (Things.measure): 'sheet' takes a file, and this app accepts none. Set the app option uploads.allowedExtensions, for example ['.png']",
      ],
      [
        '`show` without a file',
        [GET('/x', Things, 'names', { show: 'inline' })],
        "GET /x (Things.names): `show` is for an operation that returns a file, and this one returns 'many'. Remove it",
      ],
      [
        'what rapid itself refuses, with the row in front',
        [POST('/x', Things, 'create', { cache: { seconds: 5 } })],
        'POST /x (Things.create): POST /x: cache is for GET routes',
      ],
    ];
    for (const [what, rows, message] of cases) {
      it(what, async () => {
        started = false;
        const error = await asserts.assertRejects(
          () => boot(rows),
          RapidError,
          message,
        );
        asserts.assertEquals(error.code, 'RAPID_CONFIG');
        asserts.assertFalse(started);
      });
    }

    it('and a second host, or options that come too late', async () => {
      const { app, host } = await boot([]);
      const other = createHost({ modules: [Things] });
      await asserts.assertRejects(
        () => routes(app, other, {}, []),
        RapidError,
        'already has a module host',
      );
      await asserts.assertRejects(
        () => routes(app, host, { omit: ['x'] }, []),
        RapidError,
      );
    });
  });

  describe('a body field nothing declares', () => {
    const problems = async (
      row: RouteRow,
      path: string,
      body: unknown,
    ) => {
      const { http } = await boot([row]);
      const answer = await http.post<{
        details?: { fields: Record<string, string> };
      }>(path, { body });
      return [answer.status, Object.keys(answer.body.details?.fields ?? {})];
    };

    it('is refused by its name, beside a whole body or named fields', async () => {
      asserts.assertEquals(
        await problems(POST('/things', Things, 'create'), '/things', {
          name: 'Mug',
          unitprice: 5,
        }),
        [400, ['unitprice']],
      );
      asserts.assertEquals(
        await problems(POST('/order', Things, 'order'), '/order', {
          lines: [],
          nota: 'x',
        }),
        [400, ['nota']],
      );
    });

    it('is refused inside a nested object, as host.command() refuses it', async () => {
      const row = POST('/order', Things, 'order');
      const body = { lines: [{ sku: 'a' }, { sku: 'b', quantity: 2 }] };
      asserts.assertEquals(await problems(row, '/order', body), [
        400,
        ['lines.1.quantity'],
      ]);
      const { host } = await boot([]);
      const { fields } = await asserts.assertRejects(
        () => host.command('t.order', body),
        ModuleError,
      );
      asserts.assertEquals(fields, { 'lines.1.quantity': 'Not taken' });
    });

    it('is refused when it is named like an input the path gives', async () => {
      const { http } = await boot([PATCH('/things/:id:', Things, 'tag')]);
      const { status, body } = await http.patch<{
        details: { fields: Record<string, string> };
      }>('/things/7', { body: { id: '8', tag: 'x' } });
      asserts.assertEquals([status, body.details.fields], [400, {
        'body.id': 'Not taken',
      }]);
    });

    it('is dropped where the access point ignores extras', async () => {
      const { http } = await boot([POST('/things', Things, 'loose')]);
      const { body } = await http.post('/things', {
        body: { name: 'Mug', unitprice: 5 },
      });
      asserts.assertEquals(body, { name: 'Mug' });
    });

    it("is not the form's own CSRF token, but is a stranger's", async () => {
      const app = await Application.initialize({
        name: 'forms',
        mode: 'PRODUCTION',
        secret: 'a-test-secret-of-at-least-32-characters',
        logger: { handlers: [] },
        server: { requireResponse: false },
      });
      app.use(csrf({ secure: false }));
      await routes(app, createHost({ modules: [Things] }), {}, [
        GET('/names', Things, 'names'),
        POST('/things', Things, 'create'),
      ]);
      const first = await app.fetch(new Request('http://t/names'));
      const token = first.headers.get('set-cookie')!.match(/csrf=([^;]+)/)![1]!;
      const post = (fields: Record<string, string>) =>
        app.fetch(
          new Request('http://t/things', {
            method: 'POST',
            headers: { cookie: `csrf=${token}` },
            body: new URLSearchParams({
              _csrf: decodeURIComponent(token),
              name: 'Mug',
              ...fields,
            }),
          }),
        );
      const made = await post({});
      asserts.assertEquals([made.status, await made.json()], [200, {
        id: 'n1',
        name: 'Mug',
      }]);
      const refused = await post({ other: 'x' });
      asserts.assertEquals(refused.status, 400);
      asserts.assertStringIncludes(await refused.text(), '"other"');
    });
  });

  describe('an upload', () => {
    const send = async (form: FormData) => {
      const { app } = await boot([POST('/m', Things, 'measure')], ['.txt']);
      const answer = await app.fetch(
        new Request('http://t/m', { method: 'POST', body: form }),
      );
      return { status: answer.status, body: await answer.json() };
    };
    const form = (content: string) => {
      const data = new FormData();
      data.set('sheet', new File([content], 'a.txt', { type: 'text/plain' }));
      data.set('note', 'hi');
      return data;
    };

    it('reaches the module with its name, type, size and content', async () => {
      const { body } = await send(form('12345678'));
      asserts.assertEquals(body, {
        name: 'a.txt',
        // rapid's own reading of the extension.
        type: 'text/plain; charset=UTF-8',
        size: 8,
        read: '12345678',
        note: 'hi',
      });
    });

    it("is held to the module's limits, and may be absent when optional", async () => {
      const large = await send(form('123456789'));
      asserts.assertEquals(large.status, 400);
      asserts.assertEquals(large.body.details.fields, {
        sheet: 'Send at most 8 bytes',
      });
      const none = new FormData();
      none.set('note', 'alone');
      asserts.assertEquals((await send(none)).body, { note: 'alone' });
    });

    it('cannot be a path a JSON body made up', async () => {
      const { http } = await boot([POST('/m', Things, 'measure')], ['.txt']);
      const { status, body } = await http.post<{
        details: { fields: Record<string, string> };
      }>('/m', {
        body: {
          sheet: {
            name: 'a.txt',
            type: 'text/plain',
            size: 1,
            path: new URL(import.meta.url).pathname,
          },
        },
      });
      asserts.assertEquals([status, body.details.fields], [400, {
        sheet: 'Send one file, in a multipart form',
      }]);
    });
  });

  it('rawBody() is the body to the byte, whatever its type says', async () => {
    const { app } = await boot([
      POST('/hook', Things, 'hook', {
        from: { body: rawBody(), signature: header('x-signature') },
      }),
    ]);
    const sent = '\uFEFF{ "a":1,\n  "é": 2 }  ';
    const answer = await app.fetch(
      new Request('http://t/hook', {
        method: 'POST',
        body: sent,
        headers: { 'content-type': 'application/json', 'x-signature': 's' },
      }),
    );
    asserts.assertEquals(await answer.json(), { body: sent, signature: 's' });
  });

  it('an input called sort gets what rapid parsed, spelt as its enum', async () => {
    const { http } = await boot([GET('/x', Things, 'ordered')]);
    const seen = async (query: string) => (await http.get(`/x${query}`)).text;
    asserts.assertEquals(
      [
        await seen(''),
        await seen('?sort=soldBy'),
        await seen('?sort=soldby:asc'),
        await seen('?sort=soldBy:desc'),
      ],
      ['unsorted', 'soldBy', 'soldBy', 'soldBy:desc'],
    );
    asserts.assertEquals((await http.get('/x?sort=price')).status, 400);
  });

  describe('a cached row', () => {
    const as = (id: string) => ({ headers: { 'x-user': id } });

    it('has the caller and every input in its key', async () => {
      const { http } = await boot([
        GET('/mine', Things, 'mine', { cache: { seconds: 5 } }),
      ]);
      calls = 0;
      const seen = [];
      for (
        const [path, id] of [
          ['/mine', 'ann'],
          ['/mine', 'bob'],
          ['/mine', 'ann'],
          ['/mine?q=1', 'ann'],
        ] as const
      ) seen.push((await http.get(path, as(id))).body);
      asserts.assertEquals(seen, [
        { by: 'ann', calls: 1 },
        { by: 'bob', calls: 2 },
        { by: 'ann', calls: 1 },
        { q: '1', by: 'ann', calls: 3 },
      ]);
    });

    it('of an open operation is made for nobody and serves everybody', async () => {
      const { http } = await boot([
        GET('/x', Things, 'shared', { cache: { seconds: 5 } }),
      ]);
      calls = 0;
      asserts.assertEquals((await http.get('/x', as('ann'))).body, {
        by: 'nobody',
        calls: 1,
      });
      asserts.assertEquals((await http.get('/x', as('bob'))).body, {
        by: 'nobody',
        calls: 1,
      });
    });

    it('of an open operation keeps the caller once the key has auth()', async () => {
      const { http } = await boot([
        GET('/x', Things, 'shared', { cache: { seconds: 5, key: [auth()] } }),
      ]);
      const by = async (id: string) =>
        (await http.get<Got>('/x', as(id))).body['by'];
      asserts.assertEquals([await by('ann'), await by('bob')], ['ann', 'bob']);
    });
  });

  it("a row's middleware runs for that row alone", async () => {
    const { http } = await boot([
      GET('/names', Things, 'names', {
        middleware: [rateLimit({ max: 1, window: 60 })],
      }),
      GET('/count', Things, 'count'),
    ]);
    const statuses = [];
    for (const path of ['/names', '/names', '/count', '/count']) {
      statuses.push((await http.get(path)).status);
    }
    asserts.assertEquals(statuses, [200, 429, 200, 200]);
  });

  it('a file is shown only when the row says so and its type is harmless', async () => {
    const { http } = await boot([
      GET('/save', Things, 'drawing'),
      GET('/show', Things, 'drawing', { show: 'inline' }),
    ]);
    const how = async (path: string) => {
      const { headers } = await http.get(path);
      return headers.get('content-disposition')!.split(';')[0];
    };
    asserts.assertEquals(
      [
        await how('/save?type=image/png'),
        await how('/show?type=image/png'),
        await how('/show?type=image/svg%2Bxml'),
        await how('/show?type=text/html'),
      ],
      ['attachment', 'inline', 'attachment', 'attachment'],
    );
  });

  it('a link is a redirect to its url', async () => {
    const { http } = await boot([GET('/photo', Things, 'photo')]);
    const { status, headers } = await http.get('/photo');
    asserts.assertEquals([status, headers.get('location')], [
      302,
      'https://files.test/p?sig=1',
    ]);
  });

  it('a stream is one JSON value a line, read as the client takes it', async () => {
    const { app } = await boot([GET('/all', Things, 'everything')]);
    const answer = await app.fetch(new Request('http://t/all'));
    asserts.assertEquals(
      answer.headers.get('content-type'),
      'application/x-ndjson',
    );
    const reader = answer.body!.getReader();
    const { value } = await reader.read();
    asserts.assertEquals(new TextDecoder().decode(value), '{"id":1}\n');
    asserts.assert(read < 50, `${read} rows were read for the first one`);
    let lines = 1;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      lines += new TextDecoder().decode(value).split('\n').length - 1;
    }
    asserts.assertEquals(lines, 1000);
  });

  describe('PAGE', () => {
    it('shows its template with no operation, on the ui surface only', async () => {
      const { http } = await boot([
        PAGE('/new', { template: Blank }),
        PAGE('/again', { template: Blank, data: { state: 'again' } }),
      ]);
      asserts.assertStringIncludes((await http.get('/new')).text, 'blank');
      asserts.assertStringIncludes((await http.get('/again')).text, 'again');
      asserts.assertEquals((await http.get('/api/new')).status, 404);
    });

    it('asks for a permission when it has one, and lists it', async () => {
      const { app, http } = await boot([
        PAGE('/new', { template: Blank, permission: 'things.rename' }),
        PAGE('/secret', { template: Blank, permission: 'things.other' }),
      ]);
      const ann = { headers: { 'x-user': 'ann' } };
      asserts.assertEquals(
        [
          (await http.get('/new')).status,
          (await http.get('/new', ann)).status,
          (await http.get('/secret', ann)).status,
        ],
        [401, 200, 403],
      );
      asserts.assertEquals(listRoutes(app)[0], {
        verb: 'GET',
        path: '/new',
        page: true,
        permission: 'things.rename',
      });
    });
  });

  it('declares its response, so a DEVELOPMENT boot passes and OpenAPI shows it', async () => {
    const app = await Application.initialize({
      name: 'table',
      mode: 'DEVELOPMENT',
      logger: { handlers: [] },
      server: { port: 0 },
      uploads: { allowedExtensions: ['.txt'] },
    });
    await routes(app, createHost({ modules: [Things] }), {}, [
      GET('/things', Things, 'list'),
      POST('/things', Things, 'create', { status: 201 }),
      DELETE('/things/:id:', Things, 'remove'),
      GET('/things/:id:/sheet', Things, 'sheet'),
      GET('/hidden', Things, 'count', { uiOnly: true }),
      GET('/count', Things, 'count'),
      GET('/total', Things, 'count'),
      GET('/named', Things, 'count', {
        openapi: { operationId: 'howMany', tags: ['Numbers'], summary: 'Own' },
      }),
      GET('/feed', Things, 'everything'),
      POST('/measure', Things, 'measure'),
      POST('/order', Things, 'order'),
    ]);
    app.get('/openapi.json', openapi());
    await app.start();
    const { body } = await client(app).get<{
      // deno-lint-ignore no-explicit-any -- a JSON document read by path
      paths: Record<string, any>;
      tags: { name: string; description: string }[];
      'x-tagGroups': { name: string; tags: string[] }[];
    }>('/openapi.json');
    await app.stop();
    const { paths } = body;
    const json = (path: string, verb: string, status: number) =>
      paths[path][verb].responses[status].content['application/json'].schema;
    asserts.assertEquals(json('/things', 'get', 200).items.type, 'string');
    asserts.assertExists(json('/things', 'post', 201));
    asserts.assertEquals(json('/count', 'get', 200).type, 'number');
    asserts.assertExists(paths['/things/{id}'].delete.responses[204]);
    asserts.assertExists(
      paths['/things/{id}/sheet'].get.responses[200]
        .content['application/octet-stream'],
    );
    asserts.assertEquals(
      paths['/things'].post.requestBody.content['application/json'].schema
        .properties.name.type,
      'string',
    );
    const order = paths['/order'].post.requestBody.content['application/json']
      .schema;
    asserts.assertEquals(
      [Object.keys(order.properties), order.required],
      [['lines', 'note'], ['lines']],
    );

    // One name per command and one group per module, unless the row says so.
    const named = (
      path: string,
    ) => [paths[path].get.operationId, paths[path].get.tags];
    asserts.assertEquals(named('/count'), ['t.count', ['t.Things']]);
    asserts.assertEquals(named('/total'), ['t.count_get_total', ['t.Things']]);
    asserts.assertEquals(named('/named'), ['howMany', ['Numbers']]);
    asserts.assertEquals(paths['/named'].get.summary, 'Own');
    asserts.assertEquals(
      body.tags.find(({ name }) => name === 't.Things')?.description,
      'Echoes what reached it',
    );
    asserts.assertEquals(body['x-tagGroups'][0]?.name, 't');

    const { content } = paths['/measure'].post.requestBody;
    asserts.assertEquals(Object.keys(content), ['multipart/form-data']);
    asserts.assertEquals(
      content['multipart/form-data'].schema.properties.sheet,
      { type: 'string', format: 'binary' },
    );
    const feed = paths['/feed'].get.responses[200];
    asserts.assertEquals(feed['x-stream'], true);
    asserts.assertEquals(
      feed.content['application/x-ndjson'].schema.type,
      'object',
    );
  });

  it('takes the upload limit from the module, over what the app sets', async () => {
    const app = await Application.initialize({
      name: 'table',
      logger: { handlers: [] },
      server: { requireResponse: false },
      uploads: { allowedExtensions: ['.txt'], maxSize: 2 },
    });
    await routes(app, createHost({ modules: [Things] }), {}, [
      POST('/m', Things, 'measure'),
    ]);
    const body = new FormData();
    body.set('sheet', new File(['12345678'], 'a.txt'));
    const reply = await app.fetch(
      new Request('http://t/m', { method: 'POST', body }),
    );
    asserts.assertEquals((await reply.json()).read, '12345678');
  });

  it('is a page of parts, one of them part-only and one deferred', async () => {
    const Page = template<{ parts: Record<string, RapidComposeSlot> }>(
      ({ parts }) =>
        html`<main>${parts['one']?.html}|${parts['two']?.html}</main>`,
      'Page',
    ) as RapidTemplate;
    const { http } = await boot([
      PAGE('/page', {
        template: Page,
        compose: { one: '/one', two: { route: '/two', defer: true } },
      }),
      GET('/one', Things, 'mine', { partOnly: true, template: Blank }),
      GET('/two', Things, 'mine', { partOnly: true, template: Blank }),
    ]);
    const ann = { headers: { 'x-user': 'ann' } };
    const page = await http.get('/page', ann);
    asserts.assertEquals(page.text.match(/<form>/g)?.length, 1);
    asserts.assertStringIncludes(
      (await http.get('/page?parts=two', ann)).text,
      '<form>blank</form>',
    );
    // The module still judges a part's caller.
    asserts.assertFalse((await http.get('/page')).text.includes('<form>'));
    asserts.assertEquals((await http.get('/one', ann)).status, 404);
  });

  it('uses a host modules() attached', async () => {
    const app = await Application.initialize({
      name: 'table',
      logger: { handlers: [] },
      server: { requireResponse: false },
    });
    const host = createHost({ modules: [Things], container: app.container });
    await modules(app, host);
    await routes(app, host, {}, [GET('/names', Things, 'names')]);
    asserts.assertEquals((await client(app).get('/names')).body, ['a', 'b']);
  });

  it('listRoutes names what each row runs, and shows other routes bare', async () => {
    const { app } = await boot([
      GET('/names', Things, 'names'),
      PATCH('/things/:id:', Things, 'rename'),
    ]);
    app.get('/other', () => ({ content: '' }));
    asserts.assertEquals(listRoutes(app), [
      {
        verb: 'GET',
        path: '/names',
        module: 't.Things',
        command: 't.names',
        effect: 'read',
      },
      {
        verb: 'PATCH',
        path: '/things/:id:',
        module: 't.Things',
        command: 't.rename',
        permission: 'things.rename',
        effect: 'change',
      },
      { verb: 'GET', path: '/other' },
    ]);
  });

  it('checks the operation name and the result at compile time', () => {
    GET('/x', Things, 'names');
    // @ts-expect-error -- no such method
    GET('/x', Things, 'nmaes');
    // @ts-expect-error -- not async, so no access point
    GET('/x', Things, 'notAsync');
    // @ts-expect-error -- `as` is no operation
    GET('/x', Things, 'as');
    // @ts-expect-error -- the result of `count` is a number
    GET('/x', Things, 'count', { headers: ({ id }) => ({ id }) });
  });
});
