/**
 * @fileoverview The bridge over a real app and a real host: scoping per
 * request, refusals, form redraw, pages, files and shutdown.
 * @module
 */

import * as asserts from '@std/asserts';
import { readDir, readTextFile } from '@tundralibs/compat/file';
import { describe, it } from '@tundralibs/compat/test';
import { inject } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  file,
  Module,
  type ModuleCaller,
  ModuleError,
  type ModuleFile,
  type ModulePage,
  type ModulePaging,
  type ModuleRefusalCategory,
  one,
  page,
  paging,
} from '@tundralibs/modulator';
import { Application } from '../Application.ts';
import { param, payload } from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { client } from '../testing/mod.ts';
import type { RapidFormError, RapidRouteTemplate } from '../types/mod.ts';
import { each, html, template } from '../ui/mod.ts';
import { memoryStore } from '../utils/memoryStore.ts';
import { askedPage, modules, type ModulesOptions, use } from './mod.ts';

const text = Guardian.string();
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
const Item = Guardian.object({
  name: text.trim().minLength(1, 'Name it'),
  note: text.optional(),
});
type Item = { name: string; note?: string };

let stopped: string[] = [];

@Module({
  namespace: 't',
  name: 'Items',
  description: 'Under test',
  paging: { size: 3 },
})
class Items extends BaseModule {
  protected override async _stop(): Promise<void> {
    await later();
    stopped.push('module');
  }

  @AccessPoint({
    command: 't.whoami',
    permission: 'items.read',
    effect: 'read',
    summary: '',
    input: {},
    output: one(text),
  })
  async whoami(): Promise<string> {
    await later();
    return `${this.caller?.id}@${this.caller?.app}`;
  }

  acting(): ModuleCaller | undefined {
    return this.caller;
  }

  /** No permission. */
  anyone(): string {
    return this.caller?.id ?? 'nobody';
  }

  refuse(category: string): never {
    throw new ModuleError(
      category as ModuleRefusalCategory,
      'MY_CODE',
      `Refused ${category}`,
      category === 'LIMITED' ? { retryAfter: 1.2 } : {},
    );
  }

  @AccessPoint({
    command: 't.create',
    open: true,
    effect: 'change',
    summary: '',
    input: { item: Item },
    output: one(text),
  })
  async create({ name }: Item): Promise<string> {
    await later();
    if (name === 'taken') {
      throw new ModuleError('CONFLICT', 'NAME_TAKEN', 'taken is taken', {
        fields: { name: 'Already in use' },
      });
    }
    if (name === 'full') {
      throw new ModuleError('CONFLICT', 'SHELF_FULL', 'No room left');
    }
    return name;
  }

  @AccessPoint({
    command: 't.list',
    open: true,
    effect: 'read',
    summary: '',
    input: { window: paging() },
    output: page(text),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<string>> {
    const rows = Array.from({ length: size }, (_, i) => `row ${i + 1}`);
    return await Promise.resolve({ kind: 'page', rows, page, size, total: 99 });
  }

  @AccessPoint({
    command: 't.export',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: file(),
  })
  async export(): Promise<ModuleFile> {
    return await Promise.resolve({
      kind: 'file',
      name: 'prix é.csv',
      type: 'text/csv',
      body: 'a,b\n',
    });
  }
}

const Form = template<RapidFormError | { state: 'clean' }>(
  (form) =>
    html`<form>${
      form.state === 'error'
        ? html`<b>${form.message}</b>${
          each(Object.entries(form.fields), ([k, v]) => html`<i>${k}: ${v}</i>`)
        }${
          each(
            Object.entries(form.values),
            ([k, v]) => html`<input name="${k}" value="${v}">`,
          )
        }`
        : 'clean'
    }</form>`,
  'Form',
);
const FORM: RapidRouteTemplate = {
  render: Form as RapidRouteTemplate['render'],
  prefer: 'html',
};
const Rows = template<string[]>(
  (rows, view) =>
    html`${rows.length} of ${view.paging?.total}, page ${view.paging?.page}`,
  'Rows',
);

const register = (app: Application) => {
  app.get('/whoami', { bind: [use(Items)] }, async (items) => ({
    content: await items.whoami(),
  }));
  app.get('/anyone', { bind: [use(Items)] }, (items) => ({
    content: items.anyone(),
  }));
  app.get('/injected', () => ({ content: inject(Items).anyone() }));
  app.get(
    '/refuse/:category:',
    { bind: [use(Items), param('category')] },
    (items, category) => items.refuse(category),
  );
  app.post(
    '/form',
    { template: FORM, bind: [use(Items), payload()] },
    async (items, body) => {
      await items.create(body as Item);
      return { content: '', redirect: '/done' };
    },
  );
  app.post(
    '/checked',
    { template: FORM, bind: [use(Items), payload(Item)] },
    async (items, body) => {
      await items.create(body);
      return { content: '', redirect: '/done' };
    },
  );
  app.post('/json', { bind: [use(Items), payload()] }, async (items, body) => ({
    content: await items.create(body as Item),
  }));
  app.get(
    '/list',
    { bind: [use(Items), askedPage()] },
    (items, window) => items.list(window),
  );
  app.get('/rows', {
    template: {
      render: Rows as RapidRouteTemplate['render'],
      prefer: 'html',
    },
    bind: [use(Items), askedPage()],
  }, (items, window) => items.list(window));
  app.get('/export', { bind: [use(Items)] }, (items) => items.export());
  app.get('/untold', () => ({ kind: 'riddle' }));
};

const boot = async (
  { auth = true, options }: { auth?: boolean; options?: ModulesOptions } = {},
) => {
  const app = await Application.initialize({
    name: 'shop',
    mode: 'PRODUCTION',
    logger: { handlers: [] },
    server: {
      requireResponse: false,
      api: { prefix: '/api' },
    },
  });
  if (auth) {
    app.auth({
      authenticate: (ctx) => {
        const id = ctx.type === 'HTTP' ? ctx.headers.get('x-user') : null;
        return id === null ? undefined : {
          id,
          permissions: id === 'bob' ? [] : ['items.read'],
          token: 'secret',
        };
      },
      authorize: () => true,
    });
  }
  const host = createHost({ modules: [Items], container: app.container });
  await modules(app, host, options);
  register(app);
  return { app, http: client(app) };
};

type Refused = {
  code: string;
  message: string;
  details: { code: string; fields?: Record<string, string> };
};

describe('bridge', () => {
  describe('use', () => {
    it("scopes the module to each request's own caller", async () => {
      const { http } = await boot();
      const answers = await Promise.all(
        ['ada', 'eve', 'ada'].map((id) =>
          http.get('/whoami', { headers: { 'x-user': id } })
        ),
      );
      asserts.assertEquals(answers.map((a) => a.text), [
        'ada@shop',
        'eve@shop',
        'ada@shop',
      ]);
    });

    it('answers 401 without a caller and 403 without the permission', async () => {
      const { http } = await boot();
      const unsigned = await http.get<Refused>('/whoami');
      asserts.assertEquals(unsigned.status, 401);
      asserts.assertEquals(unsigned.body.details.code, 'CALLER_REQUIRED');
      const bob = { headers: { 'x-user': 'bob' } };
      const denied = await http.get<Refused>('/whoami', bob);
      asserts.assertEquals(denied.status, 403);
      asserts.assertEquals(denied.body.details.code, 'PERMISSION_DENIED');
    });

    it('needs no auth in an app without one, injected or bound', async () => {
      const { http } = await boot({ auth: false });
      asserts.assertEquals((await http.get('/anyone')).text, 'nobody');
      asserts.assertEquals((await http.get('/injected')).text, 'nobody');
    });

    it('maps the identity through `caller`, and refuses one it cannot read', async () => {
      const mapped = await boot({
        options: {
          caller: ({ id }) => ({
            id: `user:${id}`,
            app: 'web',
            permissions: ['items.read'],
          }),
        },
      });
      const headers = { 'x-user': 'bob' };
      asserts.assertEquals(
        (await mapped.http.get('/whoami', { headers })).text,
        'user:bob@web',
      );
      const app = await Application.initialize({
        name: 'odd',
        mode: 'DEVELOPMENT',
        logger: { handlers: [] },
        server: { requireResponse: false },
      });
      app.auth({
        authenticate: () => ({ subject: 'ada' }),
        authorize: () => true,
      });
      await modules(
        app,
        createHost({ modules: [Items], container: app.container }),
      );
      register(app);
      const odd = await client(app).get<Refused>('/anyone');
      asserts.assertEquals([odd.status, odd.body.code], [500, 'RAPID_CONFIG']);
    });

    it('takes the place of the identity too, and nothing else of it', async () => {
      const app = await Application.initialize({
        name: 'shop',
        logger: { handlers: [] },
        server: { requireResponse: false },
      });
      app.auth({
        authenticate: () => ({
          id: 'ada',
          permissions: [],
          tenant: 'acme',
          locale: 'fr',
          timeZone: 'Asia/Kolkata',
          token: 'secret',
        }),
        authorize: () => true,
      });
      await modules(app, createHost({ modules: [Items] }));
      app.get('/who', { bind: [use(Items)] }, (items) => ({
        content: { ...items.acting() },
      }));
      asserts.assertEquals((await client(app).get('/who')).body, {
        id: 'ada',
        permissions: [],
        app: 'shop',
        tenant: 'acme',
        locale: 'fr',
        timeZone: 'Asia/Kolkata',
      });
    });

    it('cannot sit on a cached route whose key ignores the caller', async () => {
      const { app } = await boot();
      app.cache(memoryStore());
      const error = asserts.assertThrows(
        () =>
          app.get(
            '/cached',
            { bind: [use(Items)], cache: { seconds: 60 } },
            async (items) => ({ content: await items.whoami() }),
          ),
        RapidError,
      );
      asserts.assertEquals(error.code, 'RAPID_CONFIG');
    });
  });

  describe('refusals', () => {
    it('answer with the status of their category and keep the module code', async () => {
      const { http } = await boot();
      const seen: Record<string, [number, string, string]> = {};
      for (
        const category of [
          'INVALID',
          'UNPROVEN',
          'FORBIDDEN',
          'NOT_FOUND',
          'CONFLICT',
          'LIMITED',
        ]
      ) {
        const { status, body } = await http.get<Refused>(`/refuse/${category}`);
        seen[category] = [status, body.details.code, body.message];
      }
      asserts.assertEquals(seen, {
        INVALID: [400, 'MY_CODE', 'Refused INVALID'],
        UNPROVEN: [401, 'MY_CODE', 'Refused UNPROVEN'],
        FORBIDDEN: [403, 'MY_CODE', 'Refused FORBIDDEN'],
        NOT_FOUND: [404, 'MY_CODE', 'Refused NOT_FOUND'],
        CONFLICT: [409, 'MY_CODE', 'Refused CONFLICT'],
        LIMITED: [429, 'MY_CODE', 'Refused LIMITED'],
      });
    });

    it('LIMITED says when to retry, in whole seconds', async () => {
      const { http } = await boot();
      const limited = await http.get('/refuse/LIMITED');
      asserts.assertEquals(limited.headers.get('retry-after'), '2');
    });

    it('keep the field problems on a JSON route', async () => {
      const { http } = await boot();
      const { status, body } = await http.post<Refused>('/json', {
        body: { name: ' ' },
      });
      asserts.assertEquals(status, 400);
      asserts.assertEquals(body.details, {
        code: 'INPUT_INVALID',
        fields: { name: 'Name it' },
      });
    });
  });

  describe('a refused form', () => {
    it('is redrawn with the problems and what was typed', async () => {
      const { http } = await boot();
      const { status, text } = await http.post('/form', {
        body: { name: 'taken', note: '<b>' },
      });
      asserts.assertEquals(status, 200);
      asserts.assertEquals(
        text,
        '<form><b>taken is taken</b><i>name: Already in use</i>' +
          '<input name="name" value="taken">' +
          '<input name="note" value="&lt;b&gt;"></form>',
      );
    });

    it('is redrawn too when payload(Schema) refuses it first', async () => {
      const { http } = await boot();
      const { status, text } = await http.post('/checked', {
        body: { name: ' ' },
      });
      asserts.assertEquals(status, 200);
      asserts.assertStringIncludes(text, '<i>name: Name it</i>');
    });

    it('leaves out the fields named in `omit`', async () => {
      const { http } = await boot({ options: { omit: ['note'] } });
      const { text } = await http.post('/form', {
        body: { name: 'taken', note: 'secret' },
      });
      asserts.assertStringIncludes(text, 'value="taken"');
      asserts.assertFalse(text.includes('secret'));
    });

    it('is an ordinary error on the api surface, and without field problems', async () => {
      const { http } = await boot();
      const api = await http.post<Refused>('/api/form', {
        body: { name: 'taken' },
      });
      asserts.assertEquals([api.status, api.body.details.code], [
        409,
        'NAME_TAKEN',
      ]);
      const full = await http.post<Refused>('/form', {
        body: { name: 'full' },
      });
      asserts.assertEquals([full.status, full.body.details.code], [
        409,
        'SHELF_FULL',
      ]);
    });
  });

  describe('module results', () => {
    it('page: rows as the body, headers from the module, its page size as default', async () => {
      const { http } = await boot();
      const first = await http.get('/list');
      asserts.assertEquals(first.body, ['row 1', 'row 2', 'row 3']);
      const second = await http.get('/list?page=2&limit=1');
      asserts.assertEquals(
        [first, second].map(({ headers }) => [
          headers.get('x-page-number'),
          headers.get('x-page-size'),
          headers.get('x-total-rows'),
        ]),
        [['1', '3', '99'], ['2', '1', '99']],
      );
    });

    it('page: reaches a template as its rows and view.paging', async () => {
      const { http } = await boot();
      asserts.assertEquals(
        (await http.get('/rows?page=4')).text,
        '3 of 99, page 4',
      );
    });

    it('file: a download with its type and name', async () => {
      const { http } = await boot();
      const { headers, text } = await http.get('/export');
      asserts.assertEquals(text, 'a,b\n');
      asserts.assertEquals(headers.get('content-type'), 'text/csv');
      asserts.assertEquals(
        headers.get('content-disposition'),
        `attachment; filename="prix _.csv"; filename*=UTF-8''prix%20%C3%A9.csv`,
      );
    });

    it('anything else with a kind is a server error', async () => {
      const { http } = await boot();
      const { status, body } = await http.get<Refused>('/untold');
      asserts.assertEquals([status, body.code], [
        500,
        'RAPID_RESPONSE_INVALID',
      ]);
    });
  });

  it('stops the host before every hook of the app, and the app stays stopped', async () => {
    stopped = [];
    const { app } = await boot();
    app.onStop(() => {
      stopped.push('registered later');
      throw new Error('hook failed');
    });
    await asserts.assertRejects(() => app.stop(), Error, 'hook failed');
    asserts.assertEquals(stopped, ['module', 'registered later']);
    await asserts.assertRejects(() => app.start(), RapidError);
  });

  it('is imported by nothing in rapid', async () => {
    const root = new URL('../', import.meta.url).pathname;
    const offenders: string[] = [];
    let read = 0;
    const walk = async (folder: string): Promise<void> => {
      for await (const { name, isDirectory } of readDir(root + folder)) {
        const path = folder + name;
        if (['bridge', 'examples', 'node_modules'].includes(path)) continue;
        if (isDirectory) await walk(`${path}/`);
        // A template is the text of a scaffolded app, not an import of rapid's.
        else if (
          path.endsWith('.ts') && !path.endsWith('.test.ts') &&
          path !== 'cli/templates.ts'
        ) {
          read++;
          if (
            /from '(@tundralibs\/modulator|[^']*\/bridge\/)/.test(
              await readTextFile(root + path),
            )
          ) offenders.push(path);
        }
      }
    };
    await walk('');
    asserts.assert(read > 100);
    asserts.assertEquals(offenders, []);
  });
});
