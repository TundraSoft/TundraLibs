# Access points

`@AccessPoint` publishes a method. Every call to it, direct ones included,
judges the permission, then validates each argument, then runs the method with
what the schemas returned. A method without it is ordinary code: unchecked,
absent from the spec and from commands.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

## Inputs

`input` has one guardian schema per parameter, in order. The compiler checks
that each parameter accepts some schema in it, but cannot see that two
parameters of the same type are swapped.

An omitted argument is validated as `undefined`, so a parameter with a default
needs a schema that takes it: `find(filter: Filter = {})` goes with
`input: { filter: Filter.optional({}) }`.

A field that `input` does not declare is refused, at any depth and on every
kind of call: `INPUT_INVALID`, with `fields: { nota: 'Not taken' }`. So a
misspelt optional field is an error, not a silent loss. For a sender you do
not control, a webhook for one, `extraFields: 'ignore'` drops them instead. An
object schema with `.passthrough()` keeps them.

The check reads the input's JSON schema. A `Guardian.oneOf()` puts no fields
there, so what is unknown inside one is dropped; use a `discriminatedUnion()`.

## Effect and permission

`effect` is `'read'`, `'change'` or `'remove'`. Deliveries use it: the command
line asks before a `remove`, and a [unit of work](Modulator-Host.md#units-of-work)
wraps the other two.

Every access point says `permission: 'notes.edit'` or `open: true`.
`createHost` throws for one that says neither, so a forgotten permission stops
the start. An app without sign-in passes `requirePermission: false` and may
leave both out. See [Callers](Modulator-Callers.md).

`unlisted: true` keeps an access point out of the
[command line](Modulator-CLI.md) and the [agent tools](Modulator-Tools.md),
which neither list nor run it: for one that only a machine calls, such as a
payment provider's webhook. Routes and `host.command()` still reach it, so it
is not a permission.

## Results

| `output`         | The method returns                                 |
| ---------------- | -------------------------------------------------- |
| `one(schema)`    | One value                                          |
| `many(schema)`   | A whole list, for one that stays short             |
| `page(schema)`   | `{ kind: 'page', rows, page, size, total }`        |
| `stream(schema)` | `{ kind: 'stream', rows }`, rows an async iterable |
| `file()`         | `{ kind: 'file', name, type, body }`               |
| `link()`         | `{ kind: 'link', url, name?, type?, expiresAt? }`  |
| `nothing()`      | Nothing                                            |

The compiler checks the method against it. The answer is not validated at run
time, so a method that returns more than its schema says leaks the rest.

Use `link()` when outside storage serves the file. Rows of a stream and the
body of a file are read after the method returned; an error there is the
delivery's to handle.

## Lists

A list takes `paging()` and answers with `page(schema)`. A `page()` output
without that input stops the start.

```ts
// Needs a separate install: deno add @tundralibs/guardian
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  type ModulePage,
  type ModulePaging,
  page,
  paging,
} from '@tundralibs/modulator';

@Module({
  namespace: 'demo',
  name: 'Words',
  description: 'A list of words',
  paging: { size: 25, maxSize: 200 },
})
class Words extends BaseModule {
  private readonly __words = ['ant', 'bee', 'cat'];

  @AccessPoint({
    command: 'demo.words.list',
    open: true,
    effect: 'read',
    summary: 'List the words',
    input: { window: paging() },
    output: page(Guardian.string()),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<string>> {
    const from = (page - 1) * size;
    const rows = this.__words.slice(from, from + size);
    const total = this.__words.length;
    return await Promise.resolve({ kind: 'page', rows, page, size, total });
  }
}

const host = createHost({ modules: [Words], paging: { size: 2 } });
await host.command('demo.words.list'); // page 1, 2 rows
await host.command('demo.words.list', { window: { size: 5000 } }); // size 200
```

The method always receives both numbers: page 1 and the module's `size` (20
unless set) when the caller leaves them out. A size above `maxSize` (100
unless set) is lowered to it, so answer with the `size` received, not the one
asked for. `createHost({ paging })` replaces either number for every module in
that app.

## Uploads

```ts
// Needs a separate install: deno add @tundralibs/guardian
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  bytesOf,
  createHost,
  Module,
  type ModuleUpload,
  one,
  upload,
} from '@tundralibs/modulator';

@Module({ namespace: 'demo', name: 'Photos', description: 'Photos' })
class Photos extends BaseModule {
  @AccessPoint({
    command: 'demo.photos.add',
    open: true,
    effect: 'change',
    summary: 'Add a photo',
    input: { photo: upload({ maxSize: 5_000_000, types: ['image/*'] }) },
    output: one(Guardian.number()),
  })
  async add(photo: ModuleUpload): Promise<number> {
    const bytes = await bytesOf(photo.body); // or read it chunk by chunk
    return bytes.byteLength;
  }
}

const host = createHost({ modules: [Photos] });
const photo = new File(['...'], 'cat.png', { type: 'image/png' });
await host.command('demo.photos.add', { photo }); // 3
```

A caller sends a web `File`, or `{ name, type, size?, body }` with a body of
text, bytes, a `ReadableStream` or an async iterable. The declared type and
size are judged before the method runs. The bytes are counted while the method
reads, and reading throws `INVALID` at the first one over `maxSize` or over
the declared `size`. The body can be read once.

`type` is what the sender claims; the content is not inspected. Never use
`name` as a path. `optional: true` lets the file be left out.

## Refusals

A module refuses by throwing `new ModuleError(category, code, message, options)`:

| Category    | Meaning                         |
| ----------- | ------------------------------- |
| `INVALID`   | The input is wrong              |
| `UNPROVEN`  | There is no caller              |
| `FORBIDDEN` | The caller may not              |
| `NOT_FOUND` | It does not exist               |
| `CONFLICT`  | It clashes with what is there   |
| `LIMITED`   | Too many or too much; try later |

`code` is the module's own (`SKU_TAKEN`). `options.fields` has one message per
input field and `options.retryAfter` is in seconds. Message and fields are
shown to the caller. Input that fails its schema is `INVALID`, code
`INPUT_INVALID`, with `fields`. Any other error is a fault, and deliveries let
it through.

---

[← Back to Modulator](../README.md)
