/**
 * @fileoverview Tests for {@link startDesigner} on a real server in a temp
 * directory: the page and kit files, every API route, the token and
 * Origin checks, saves (409, atomic, check errors still save), an
 * unparseable file, the body limit, and the headers.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { assertExpressions } from '@tundralibs/oql/asserts';
import {
  makeTempDir,
  pathExists,
  readDir,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { type RunningDesigner, startDesigner } from './mod.ts';
import { FAKE_BODIES, fakeFetch, fakePins } from './test-fixtures/fakeKit.ts';

const DESIGN = {
  format: 1,
  name: 'Shop',
  entities: [{
    key: 'Items',
    name: 'items',
    columns: [
      { name: 'id', use: 'integer' },
      { name: 'title', use: 'varchar', length: 80 },
    ],
    pk: ['id'],
  }],
};

type Ctx = {
  dir: string;
  path: string;
  designer: RunningDesigner;
  base: string;
  /** Call the API with the token (and `headers` on top). */
  api: (
    method: string,
    route: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<Response>;
};

async function withDesigner(
  file: string | undefined,
  fn: (ctx: Ctx) => Promise<void>,
): Promise<void> {
  const dir = await makeTempDir({ prefix: 'norm-design-server-' });
  const path = `${dir}/norm.design.json`;
  if (file !== undefined) await writeTextFile(path, file);
  const designer = await startDesigner({
    path,
    fetch: fakeFetch(),
    uiKitFiles: await fakePins(),
  });
  const base = `http://127.0.0.1:${designer.port}`;
  try {
    await fn({
      dir,
      path,
      designer,
      base,
      api: (method, route, body, headers = {}) =>
        fetch(`${base}${route}`, {
          method,
          headers: {
            'x-norm-design-token': designer.token,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...headers,
          },
          body: body === undefined
            ? undefined
            : typeof body === 'string'
            ? body
            : JSON.stringify(body),
        }),
    });
  } finally {
    await designer.stop();
    await removeDir(dir, { recursive: true });
  }
}

describe('startDesigner', () => {
  it('prints a 127.0.0.1 URL with a long random token in its fragment', async () => {
    await withDesigner(undefined, async ({ designer }) => {
      asserts.assertMatch(
        designer.url,
        new RegExp(`^http://127\\.0\\.0\\.1:${designer.port}/#[0-9a-f]{64}$`),
      );
      asserts.assertEquals(designer.url.split('#')[1], designer.token);
    });
  });

  it('serves the page with the CSP, nosniff and no-store, and no CORS header', async () => {
    await withDesigner(undefined, async ({ base }) => {
      const res = await fetch(`${base}/`, {
        headers: { origin: 'http://evil.example' },
      });
      const html = await res.text();
      asserts.assertEquals(res.status, 200);
      asserts.assertStringIncludes(
        html,
        '<script type="module" src="/app.js">',
      );
      asserts.assertEquals(
        res.headers.get('content-security-policy'),
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      asserts.assertEquals(
        res.headers.get('x-content-type-options'),
        'nosniff',
      );
      asserts.assertEquals(res.headers.get('cache-control'), 'no-store');
      asserts.assertEquals(
        res.headers.get('access-control-allow-origin'),
        null,
      );
    });
  });

  it('serves the page scripts and stylesheet with their content types', async () => {
    await withDesigner(undefined, async ({ base }) => {
      for (
        const [file, type] of [
          ['app.js', 'text/javascript; charset=utf-8'],
          ['model.js', 'text/javascript; charset=utf-8'],
          ['app.css', 'text/css; charset=utf-8'],
        ]
      ) {
        const res = await fetch(`${base}/${file}`);
        await res.body?.cancel();
        asserts.assertEquals([file, res.status], [file, 200]);
        asserts.assertEquals(res.headers.get('content-type'), type);
        asserts.assertEquals(res.headers.get('content-security-policy'), null);
      }
    });
  });

  it('serves the three kit files it fetched, with their content types', async () => {
    await withDesigner(undefined, async ({ base }) => {
      for (
        const [file, type] of [
          ['ui.css', 'text/css; charset=utf-8'],
          ['ui.js', 'text/javascript; charset=utf-8'],
          ['icons.svg', 'image/svg+xml'],
        ]
      ) {
        const res = await fetch(`${base}/ui/${file}`);
        asserts.assertEquals(await res.text(), FAKE_BODIES[file]);
        asserts.assertEquals(res.headers.get('content-type'), type);
        asserts.assertEquals(res.headers.get('cache-control'), 'no-store');
      }
    });
  });

  it('refuses an API call without the token, with a wrong one, or from a foreign Origin', async () => {
    await withDesigner(undefined, async ({ base, api }) => {
      const none = await fetch(`${base}/api/catalogue`);
      await none.body?.cancel();
      asserts.assertEquals(none.status, 403);
      const wrong = await api('GET', '/api/catalogue', undefined, {
        'x-norm-design-token': 'f'.repeat(64),
      });
      await wrong.body?.cancel();
      asserts.assertEquals(wrong.status, 403);
      const foreign = await api('GET', '/api/catalogue', undefined, {
        origin: 'http://localhost:1',
      });
      asserts.assertEquals(foreign.status, 403);
      asserts.assertEquals(
        foreign.headers.get('access-control-allow-origin'),
        null,
      );
      await foreign.body?.cancel();
      const own = await api('GET', '/api/catalogue', undefined, {
        origin: base,
      });
      await own.body?.cancel();
      asserts.assertEquals(own.status, 200);
    });
  });

  it('GET /api/catalogue lists the factories, flags and design vocabularies', async () => {
    await withDesigner(undefined, async ({ api }) => {
      const res = await api('GET', '/api/catalogue');
      const body = await res.json();
      asserts.assertEquals(res.status, 200);
      asserts.assert(
        body.factories.some((f: { name: string }) => f.name === 'varchar'),
      );
      asserts.assert(
        body.flags.some((f: { name: string }) => f.name === 'encrypt'),
      );
      asserts.assertEquals(body.entityTypes, ['TABLE', 'VIEW', 'QUERY']);
      asserts.assert(body.fkActions.includes('CASCADE'));
      asserts.assert(body.digestAlgorithms.includes('SHA-256'));
      asserts.assert(body.reservedKeys.length > 0);
      asserts.assert(new RegExp(body.keyPattern).test('Users'));
      asserts.assertEquals(body.maxKeyLength, 64);
      asserts.assertEquals(body.literalDefaults.bigint, { form: 'bigint' });
      asserts.assertEquals(body.literalDefaults.number.form, 'value');
      asserts.assertEquals(body.literalDefaults.binary, null);
      for (const name of body.expressions) {
        assertExpressions({ $$_expression: name });
      }
    });
  });

  it('GET /api/design opens a missing file as the empty design', async () => {
    await withDesigner(undefined, async ({ api, path }) => {
      const body = await (await api('GET', '/api/design')).json();
      asserts.assertEquals(body, {
        design: { format: 1, name: 'App', entities: [] },
        issues: [],
        file: 'norm.design.json',
        etag: 'missing',
      });
      asserts.assertEquals(await pathExists(path), false);
    });
  });

  it('GET /api/design returns the design, its issues and an etag', async () => {
    await withDesigner(JSON.stringify(DESIGN), async ({ api }) => {
      const body = await (await api('GET', '/api/design')).json();
      asserts.assertEquals(body.design, DESIGN);
      asserts.assertEquals(body.issues, []);
      asserts.assertMatch(body.etag, /^[0-9a-f]{64}$/);
    });
  });

  it('GET /api/design opens a file that is not JSON as text with the problem', async () => {
    await withDesigner('{ "format": 1,', async ({ api }) => {
      const body = await (await api('GET', '/api/design')).json();
      asserts.assertEquals(body.text, '{ "format": 1,');
      asserts.assertEquals(body.design, undefined);
      asserts.assertStringIncludes(body.issues[0].message, 'not valid JSON');
    });
  });

  it('GET /api/design opens a file parseDesign rejects as text with its issues', async () => {
    const text = JSON.stringify({ format: 1, name: 'Shop', entities: 'none' });
    await withDesigner(text, async ({ api }) => {
      const body = await (await api('GET', '/api/design')).json();
      asserts.assertEquals(body.text, text);
      asserts.assertEquals(body.design, undefined);
      asserts.assert(
        body.issues.some((i: { path: string }) => i.path === 'entities'),
      );
    });
  });

  it('PUT /api/design creates the file pretty-printed, atomically, and returns the new etag', async () => {
    await withDesigner(undefined, async ({ api, path, dir }) => {
      const res = await api('PUT', '/api/design', { design: DESIGN }, {
        'if-match': 'missing',
      });
      const body = await res.json();
      asserts.assertEquals(res.status, 200);
      asserts.assertEquals(body.issues, []);
      asserts.assertEquals(
        await readTextFile(path),
        `${JSON.stringify(DESIGN, null, 2)}\n`,
      );
      const names: string[] = [];
      for await (const e of readDir(dir)) names.push(e.name);
      asserts.assertEquals(names, ['norm.design.json']);
      const again = await (await api('GET', '/api/design')).json();
      asserts.assertEquals(again.etag, body.etag);
    });
  });

  it('PUT /api/design answers 409 when the file changed on disk, and leaves it alone', async () => {
    await withDesigner(JSON.stringify(DESIGN), async ({ api, path }) => {
      const { etag } = await (await api('GET', '/api/design')).json();
      await writeTextFile(path, JSON.stringify({ ...DESIGN, name: 'Other' }));
      const res = await api('PUT', '/api/design', { design: DESIGN }, {
        'if-match': `"${etag}"`,
      });
      const body = await res.json();
      asserts.assertEquals(res.status, 409);
      asserts.assertNotEquals(body.etag, etag);
      asserts.assertStringIncludes(await readTextFile(path), '"Other"');
    });
  });

  it('PUT /api/design still saves a design that checkDesign flags, returning the issues', async () => {
    const flagged = {
      ...DESIGN,
      entities: [{ ...DESIGN.entities[0], pk: ['nope'] }],
    };
    await withDesigner(undefined, async ({ api, path }) => {
      const res = await api('PUT', '/api/design', { design: flagged }, {
        'if-match': 'missing',
      });
      const body = await res.json();
      asserts.assertEquals(res.status, 200);
      asserts.assert(
        body.issues.some((i: { severity: string }) => i.severity === 'error'),
      );
      asserts.assertEquals(JSON.parse(await readTextFile(path)), flagged);
    });
  });

  it('PUT /api/design refuses a design parseDesign rejects with 422 and writes nothing', async () => {
    await withDesigner(undefined, async ({ api, path }) => {
      const res = await api('PUT', '/api/design', { design: { format: 2 } }, {
        'if-match': 'missing',
      });
      const body = await res.json();
      asserts.assertEquals(res.status, 422);
      asserts.assert(body.issues.length > 0);
      asserts.assertEquals(await pathExists(path), false);
    });
  });

  it('POST /api/check returns the issues of a design', async () => {
    await withDesigner(undefined, async ({ api }) => {
      const ok = await (await api('POST', '/api/check', { design: DESIGN }))
        .json();
      asserts.assertEquals(ok, { issues: [] });
      const bad = await (await api('POST', '/api/check', {
        design: {
          ...DESIGN,
          entities: [{ ...DESIGN.entities[0], pk: ['nope'] }],
        },
      })).json();
      asserts.assert(
        bad.issues.some((i: { path: string }) =>
          i.path.startsWith('entities.Items')
        ),
      );
    });
  });

  it('POST /api/preview returns the generated files, or the parse issues', async () => {
    await withDesigner(undefined, async ({ api }) => {
      const res = await api('POST', '/api/preview', { design: DESIGN });
      const body = await res.json();
      asserts.assertEquals(res.status, 200);
      asserts.assert(Object.keys(body.files).length > 0);
      asserts.assert(Array.isArray(body.notes));
      const bad = await api('POST', '/api/preview', { design: { format: 2 } });
      asserts.assertEquals(bad.status, 422);
      asserts.assert((await bad.json()).issues.length > 0);
    });
  });

  it('answers 413 to a body over 5 MB and writes nothing', async () => {
    await withDesigner(undefined, async ({ api, path }) => {
      const big = JSON.stringify({
        design: { pad: 'x'.repeat(5 * 1024 * 1024) },
      });
      const res = await api('PUT', '/api/design', big, {
        'if-match': 'missing',
      });
      await res.body?.cancel();
      asserts.assertEquals(res.status, 413);
      asserts.assertEquals(await pathExists(path), false);
    });
  });

  it('refuses a large body sent without the token and keeps serving', async () => {
    await withDesigner(undefined, async ({ base, api }) => {
      const res = await fetch(`${base}/api/check`, {
        method: 'POST',
        body: 'x'.repeat(2 * 1024 * 1024),
      });
      await res.body?.cancel();
      asserts.assertEquals(res.status, 403);
      const after = await api('GET', '/api/catalogue');
      await after.body?.cancel();
      asserts.assertEquals(after.status, 200);
    });
  });
});
