# Bridge to `@tundralibs/modulator`

Serve business code written as `@tundralibs/modulator` classes. A route table
maps a verb and a path to a module's operation; `use()` hands a module to an
ordinary route that needs code of its own. rapid's core does not import the
bridge, and the modules do not import rapid.

---

```ts
// Needs a separate install: deno add @tundralibs/guardian @tundralibs/modulator
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  ModuleError,
  one,
} from '@tundralibs/modulator';
import { Application } from '@tundralibs/rapid';
import { listRoutes, PUT, routes, use } from '@tundralibs/rapid/bridge';
import { param } from '@tundralibs/rapid/binders';

const Name = Guardian.string().trim().minLength(1);

@Module({ namespace: 'demo', name: 'Tags', description: 'Tags' })
class Tags extends BaseModule {
  @AccessPoint({
    command: 'demo.tags.rename',
    permission: 'tags.edit',
    effect: 'change',
    summary: 'Rename a tag',
    input: { id: Name, name: Name },
    output: one(Name),
  })
  async rename(id: string, name: string): Promise<string> {
    if (name === 'taken') {
      throw new ModuleError('CONFLICT', 'TAG_TAKEN', 'That name is in use');
    }
    return await Promise.resolve(`${id}: ${name}`);
  }
}

const app = await Application.initialize({ name: 'tags' });
app.auth({
  authenticate: () => ({ id: 'ada', permissions: ['tags.edit'] }),
  authorize: () => true,
});

const host = createHost({ modules: [Tags], container: app.container });
await routes(app, host, {}, [
  PUT('/tags/:id:', Tags, 'rename'), // the body is { "name": "…" }
]);

// A route that reshapes something stays a function.
app.post(
  '/tags/:id:/reset',
  { bind: [use(Tags), param('id')] },
  async (tags, id) => ({ content: await tags.rename(id, 'untitled') }),
);

listRoutes(app); // [{ verb: 'PUT', path: '/tags/:id:', command: 'demo.tags.rename', … }, …]
```

## The route table

`await routes(app, host, { caller?, omit? }, rows)` checks every row, attaches
the host as `modules()` does, and registers the routes. A row is
`VERB(path, Module, 'method', options?)`; the method name is typed.

Each of the operation's inputs is found by its name:

1. what `from` says: `{ from: { language: header('accept-language') } }`, with
   any of rapid's binders;
2. the path parameter of that name;
3. for a `paging()` input, rapid's paging. A request that names no size gets
   the module's, not `server.paging.defaultSize`;
4. for `GET` and `DELETE`, the query parameter of that name. A single object
   input left over takes the whole query, the parameters it does not declare
   left out. An input called `sort` gets rapid's sorting as text,
   `price:desc`, spelt as the schema's enum spells it;
5. for `POST`, `PUT` and `PATCH`, the body's field of that name. A single
   object input left over is the whole body. An `upload()` input is the file of
   that name in a multipart form. Its size limit is the module's `maxSize`,
   whatever the app's `uploads.maxSize` says. The app must accept its extension
   in `uploads.allowedExtensions`: which files may be written to its disk at
   all is the app's to say.

A body field that no input takes goes to the module too, which refuses it with
a 400 naming the field, or drops it when the access point says
`extraFields: 'ignore'`. One named like an input that comes from elsewhere, an
`id` beside an `:id:` in the path, is refused as `body.id`.

A row adds nothing else to what the module checks. It may set:

| Option                                               | Meaning                                                                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `from`                                               | where an input comes from, by input name                                                                                                   |
| `show`                                               | for an operation that returns a file: `'inline'` shows it in the browser, `'download'` by default                                          |
| `status`                                             | of a success; 200 otherwise, or 204 when the operation returns nothing                                                                     |
| `headers`                                            | of a success: a record, or a function of the result, such as a `location` made from its id                                                 |
| `redirect`, `notice`                                 | for a page, after a success: a value or a function of the result. The api surface drops `redirect`, a page drops `location` for it         |
| `cache`                                              | seconds, and a key if you need more in it. The bridge puts in every input and, unless the operation is open, the caller                    |
| `middleware`                                         | a list that runs for this row alone, such as `[rateLimit({ max: 10 })]`                                                                    |
| `compose`, `partOnly`                                | makes a page of other routes, and a row that is only a part of one: [Composed pages](./Rapid-UI.md#composed-pages--one-request-many-tiles) |
| `openapi`                                            | what the API document says, over what the module says                                                                                      |
| `template`, `layout`, `version`, `apiOnly`, `uiOnly` | as on any route                                                                                                                            |

A cached row of an open operation serves one answer to everyone, so the module
is called without a caller. Put `auth()` in `cache.key` to keep the caller and
one answer for each.

With `show: 'inline'`, HTML, SVG and other XML are still downloaded: shown, they
could run a script in your app's origin.

`rawBody()` in `from` is the body as it was sent, for a module that checks a
webhook's signature. That row has no body fields left to check:

```ts ignore
POST('/hooks/payments', Payments, 'receive', {
  from: { body: rawBody(), signature: header('x-signature') },
});
```

`PAGE(path, { template, data?, permission?, compose? })` is a row with no
operation, for a page such as an empty form or a dashboard made of parts. `permission` is what a caller must hold to see
it.

What the operation returns decides the answer:

| Result    | Answer                                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------- |
| one, many | JSON                                                                                                                   |
| page      | its rows, with rapid's `paging`                                                                                        |
| nothing   | 204                                                                                                                    |
| file      | a download, or shown; see `show`                                                                                       |
| link      | a redirect to its `url`                                                                                                |
| stream    | `application/x-ndjson`, one JSON value a line, sent as the rows are read. A failure half way breaks the connection off |

A row that cannot work is `RAPID_CONFIG` before the host starts. The message
names the row, says what is wrong and what to change:

```text
GET /tags/:idd: (Tags.view): nothing takes the path parameter :idd:. The operation's inputs: id. Name the parameter after one, or map it: from: { input: param('idd') }
```

The API document is filled from the module: `summary` and `response` from the
access point, so `server.requireResponse` is met; the command as `operationId`,
which makes it the method's name in `rapid sdk`; the module as tag, with its
description, grouped by namespace. A second row of the same command gets its
verb and path added to the id. An upload is `multipart/form-data`, a stream is
`application/x-ndjson` with the schema of one line. A reply is not checked
against any of it.

The compiler cannot see decorators: naming a public async method that is not an
access point passes it and is refused here.

`listRoutes(app)` returns every route in order. A table's row carries its
module, command, permission and effect; a `PAGE` has `page: true`; any other
route only its verb, path and version.

## The parts

`await modules(app, host, { caller?, omit? })` starts the host, stops it after
the app has drained and before the app's own `onStop` hooks, so a module can
still use the database they close, and wires the parts below, for an app with no table.
Each is exported on its own.

- **`use(Module)`** binds the module, acting for the request's caller. What
  `authenticate` returned is the caller when it has `id` and `permissions`,
  with its `app`, `tenant`, `locale` and `timeZone`; pass `caller` to build one
  from anything else. With nobody signed in, or no
  `app.auth()`, the module is unscoped. With `container: app.container`,
  `inject(Module)` also gives the unscoped module.
- **`moduleErrors()`** is the middleware that turns a `ModuleError` into
  rapid's error: `INVALID` 400, `UNPROVEN` 401, `FORBIDDEN` 403, `NOT_FOUND`
  404, `CONFLICT` 409, `LIMITED` 429 with `retry-after`. The module's code and
  field problems are in `details`.
- **A refused form is redrawn.** When a non-GET templated route that answers
  HTML is refused with field problems, its own template is rendered again with
  a `RapidFormError`, status 200, as if the handler had used `formState()`. A
  failed `payload(Schema)` on such a route does the same. Name passwords in
  `omit`: every other submitted text field is sent back.
- **`moduleReply`** lets a handler return a module's page, file, link or stream
  as it is. Each is answered as in the table above.
- **`askedPage()`** binds the page a request asked for, for a module's
  `paging()` input. rapid's own `paging()` always carries a size, so with it
  the module's would never apply.

A function-style route that hands a module a whole form binds
`payload(Schema)`: a bare `payload()` still has the `_csrf` field in it, which
the module refuses.

`use()` reads `ctx.auth`, so a function-style route with `cache` needs `auth()`
in its `cache.key`.

## Live updates

`forwardEvents(app, { events, channel, data? })` publishes chosen module events
on the app's [live channels](./Rapid-UI.md#live-updates-uilive-true), where
`rapid.live.connect()` hears them. Call it after `routes()` or `modules()`.

```ts ignore
app.channel('stock:acme', { authorize: (connection) => mayWatch(connection) });
forwardEvents(app, {
  events: [StockMoved],
  channel: ({ caller }) => caller?.tenant && `stock:${caller.tenant}`,
});
```

Everyone on a channel gets the whole payload, so give each tenant its own and
shorten what is sent with `data`. An event of a unit of work is sent once the
unit is kept. Events of another process, a jobs runner for one, arrive only
when both bind the same `app.pubsub()` adapter and that process publishes them
itself.
