# Modulator

`BaseModule`, a base class for a named module with typed events,
`ModuleManager`, which builds modules on first use and reaches them by name, and
`ModuleError`, an error with its own codes. It runs on Deno, Bun, Node.js,
Cloudflare Workers and in the browser, and uses no runtime-specific API.

[![JSR](https://jsr.io/badges/@tundralibs/modulator)](https://jsr.io/@tundralibs/modulator)
[![JSR Score](https://jsr.io/badges/@tundralibs/modulator/score)](https://jsr.io/@tundralibs/modulator)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browsers](https://img.shields.io/badge/Browsers-4285F4?logo=googlechrome&logoColor=white)

It has no host, decorators, permissions, input validation or jobs. See the [runnable example](https://github.com/TundraSoft/TundraLibs/tree/main/packages/modulator/examples/notes) and the [full-stack architecture guide](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Architecture).

## Installation

```bash
deno add @tundralibs/modulator
bunx jsr add @tundralibs/modulator
npx jsr add @tundralibs/modulator
```

Or let the CLI write a workspace of several apps over one shared `core/`:

```bash
deno run -A jsr:@tundralibs/modulator/cli init my-product --rapid --worker --docker
```

## CLI

`@tundralibs/modulator/cli` writes a workspace and maintains it. The domain is
in `core/`, as modules, and each app in `apps/` boots it: an HTTP API or a web
app on `@tundralibs/rapid`, or a worker on `@tundralibs/cronus`. It runs on
Deno, Bun and Node. The other entry points do not import it.

| Command                                                                                           | Does                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init [name] [--norm] [--rapid] [--ui] [--worker] [--docker] [--runtime deno\|bun\|node] [--yes]` | Writes `core/`, the apps asked for and `modulator.agent.md`. Asks for what is not given. `--yes` takes the defaults: an API, without a database or Docker files.                                                                             |
| `add <app-name> [--type api\|ui\|worker] [--dir .]`                                               | Adds an app on a port of its own, with its package and `dev:<app-name>` task in `deno.json` and `package.json`, and its service in `docker-compose.yml` if there is one.                                                                     |
| `upgrade [--dir .]`                                                                               | Raises `@tundralibs/*` in `deno.json` and `package.json` to the latest release (on Deno, the latest that is a day old: Deno installs none younger), and refreshes `modulator.agent.md` and the sections in the agent files that point to it. |

With `--norm` the example module keeps its data in a database through
`@tundralibs/norm`, SQLite in `data/` unless `configs/Norm.yaml` names another.
The schema is `core/norm.design.json`: `db:design` edits it in a browser,
`db:generate` writes the models from it, and `db:snapshot` writes the migration
that each app applies when it boots.

With `--docker` one `Dockerfile` builds any of the apps, on the runtime that
`--runtime` names, and `docker-compose.yml` runs them all. It builds on
`tundrasoft/deno`, `tundrasoft/bun` or `tundrasoft/node`, which run the app as
the user `tundra` and start it again if it crashes. With SQLite they share one
volume, so keep them on one host.

## Usage

A module declares its name once, as `static module`, and
`ModuleManager.from` registers its class. Its type argument maps each event to
the type of its payload, `void` for none, and `static events` lists the same
names, each with a line of text. It raises them with `_emit` or `_emitSync`,
passing only the event's own name, without a colon, and the payload. The manager
adds the module's name, so a module cannot emit as another. Subscribe on the
manager, before or after the build, or
[in a module](#hearing-other-modules). `name` reads the static; `namespace` and
`moduleName` split it at its last colon.

```ts
import { BaseModule, ModuleManager } from '@tundralibs/modulator';

type NotesEvents = { added: { id: string; text: string }; cleared: void };
class Notes extends BaseModule<NotesEvents> {
  public static readonly module = 'demo:Notes';
  public static readonly events: Record<keyof NotesEvents, string> = {
    added: 'A note was added',
    cleared: 'Every note was removed',
  };

  public add(id: string, text: string): void {
    this._emit('added', { id, text });
  }

  public clear(): void {
    this._emit('cleared');
  }
}

const app = ModuleManager.from([Notes]);
app.on('demo:Notes:added', ({ data }) => console.log(data.id, data.text));
app.getModule('demo:Notes').add('1', 'bread');
```

`on`, `once` and `off` check names and payloads against the registered classes;
`off` needs the listener. A module with no events type can emit nothing, so your
own base class passes it on:
`AppModule<E extends object = Record<never, never>> extends BaseModule<E>`. The
events type may be a `type` or an `interface`. Keep `static module` `readonly`:
one class without it turns off name checking for its whole manager.

### The table of events

The types are gone at run time, so `static events` is what the manager checks an
event name against. With the annotation above, the compiler refuses a table that
misses an event or has one too many.

- Subscribing to an event that is not in the module's table throws
  `EVENT_NOT_FOUND`, and so does emitting one, even with no listener.
  `name:*` is accepted for every registered module.
- A module without a table can emit nothing. The compiler does not notice an
  events type without a table; the first emit does, or the first subscription
  to one of its events.
- The manager reads the table once, when it registers the class, without
  building the module. It then refuses a key that is empty, has a colon or is
  `*` with `INVALID_EVENT_NAME`.
- A subclass inherits the table. One with a table of its own lists every event,
  its parent's too.

### Names in any case

At run time the names of modules and events are matched ignoring case, wherever
one is given: `hasModule`, `getModule`, `call`, `on`, `once`, `off`, `_emit`,
`_emitSync`, `static hears` and the `emit` of a test harness. What comes back is
the name as declared, in `module.name`, in an event's `name` and in errors; only
a name that matches nothing is reported as it was given. Two classes, or two
events of one table, whose names differ only in case are refused when
registering. Method names are matched exactly.

This helps only a name held as a plain `string`, on a loosely typed manager. The
compiler compares names as they are written, so typed code has to use the
declared one.

```ts
import type { ModuleClass, ModuleManager } from '@tundralibs/modulator';
declare const loose: ModuleManager<ModuleClass>;
const wanted: string = 'DEMO:NOTES'; // from a URL, a queue or a file
if (loose.hasModule(wanted)) console.log(loose.getModule(wanted).name); // demo:Notes
```

### What a listener gets

Every listener gets one object, a `ModuleEvent`:

| Key         | Holds                                             |
| ----------- | ------------------------------------------------- |
| `name`      | the full name, such as `demo:Notes:added`         |
| `data`      | the payload; `undefined` for an event without one |
| `timestamp` | `Date.now()` at the emit, in milliseconds         |

All listeners of one emit get the same object, and it is frozen. The freeze is
shallow: `data` is what the module passed, so a listener that changes it changes
it for the others and for the module.

### Every event of a module

A `name:*` listener hears every event of that one module, after the exact
listeners. Checking `name` narrows `data`. `*` is not an event name.

```ts
import { BaseModule, ModuleManager } from '@tundralibs/modulator';

class Cart extends BaseModule<{ added: { id: string }; cleared: number }> {
  public static readonly module = 'demo:Cart';
  public static readonly events = { added: 'Item added', cleared: 'Emptied' };
}

ModuleManager.from([Cart]).on('demo:Cart:*', ({ name, data }) => {
  if (name === 'demo:Cart:added') console.log(data.id.toUpperCase());
  else console.log(data.toFixed());
});
```

### Waiting for listeners

`_emit` starts every listener at once and returns a promise that resolves when
all have settled. It never rejects, so a module awaits it only when it needs the
listeners done. `_emitSync` runs them one after another and throws the first
error into the module.

```ts
import { BaseModule } from '@tundralibs/modulator';

class Orders extends BaseModule<{ placed: { id: string } }> {
  public static readonly module = 'demo:Orders';
  public static readonly events = { placed: 'An order was placed' };

  public async place(id: string): Promise<void> {
    await this._emit('placed', { id }); // every listener has settled
  }
}
```

### Listener errors

A listener that throws or rejects under `_emit` is reported to `console.error`,
or to the handler the application sets; under `_emitSync` the module gets it.

```ts
import type { ModuleManager } from '@tundralibs/modulator';
declare const app: ModuleManager<never>;
app.onListenerError((event, error) => console.warn(event, error));
```

### Running events

`app.running()` lists the emits whose listeners have not finished, as
`{ event, since, pending }`. `app.idle(limit)` resolves when none are left, or
after `limit` milliseconds with those still running. A server calls it at
shutdown, before closing what listeners write to:

```ts
import type { ModuleManager } from '@tundralibs/modulator';
declare const app: ModuleManager<never>;
declare function closeDatabase(): Promise<void>;
for (const { event, pending } of await app.idle(5_000)) {
  console.warn(`${event}: ${pending} still running`);
}
await closeDatabase();
```

A test awaits it before asserting. On Cloudflare Workers, hand it to
`waitUntil`, so the listeners may finish after the response:

```ts ignore
ctx.waitUntil(app.idle(25_000));
```

- Always pass a limit in production: a hung listener otherwise never resolves it.
- It waits for the whole application, not for one request.
- It sees only work a listener returns or awaits.
- Never await it in a listener or in the error handler.
- It is best effort, not a delivery guarantee.

## Module manager

`ModuleManager.from` takes a list of classes, or a barrel:

```ts ignore
// modules/mod.ts
export { Notes } from './Notes.ts';
export { Quota } from './Quota.ts';
// app.ts
import { ModuleManager } from '@tundralibs/modulator';
import * as modules from './modules/mod.ts';

export const app = ModuleManager.from(modules); // builds nothing
```

From a barrel it takes every export that extends `BaseModule` and has a string
`static module`, under that name, whatever the export is called; `export *` of a
sub-barrel too. **A module left out of the barrel is unknown to the
manager, and a class that extends the base without the static is skipped.** A
subclass inherits the static, so registering it beside its parent is a
duplicate. Importing the barrel loads every module file; each instance is still
built on first use and kept.

`app.getModule(name)` and `app.call(name, method, ...args)` are typed from the
registered classes. A manager held as `ModuleManager<ModuleClass>` takes any
name and method, and `call` then returns `unknown`. `app.hasModule(name)` says
whether a name is registered.
A module's fields live for the life of the app, so nothing tied to one request
belongs in them. `call` reaches public methods only, so give a private method its
`_`. The errors are `ModuleError`s; what a constructor throws is passed on.

| Code                    | When                                             |
| ----------------------- | ------------------------------------------------ |
| `INVALID_MODULE_NAME`   | a name has an empty part, such as `a::b`         |
| `DUPLICATE_MODULE_NAME` | two classes have the same name, ignoring case    |
| `MODULE_NOT_FOUND`      | no module under the name                         |
| `MODULE_BUILD_CYCLE`    | constructors ask for each other                  |
| `METHOD_NOT_FOUND`      | `call` or `hears` names no public method         |
| `INVALID_EVENT_NAME`    | something no event can be named, such as `a:b`   |
| `DUPLICATE_EVENT_NAME`  | two events of a table differ only in case        |
| `EVENT_NOT_FOUND`       | the event is not in the module's `static events` |
| `MODULE_NOT_BUILT`      | an emit from a constructor, or a hand-built one  |

## Calling another module

A module gets the manager as `_app`, which knows no names until the module
lists the classes it calls. Import them with `import type`, so two modules can
list each other. Modules may call each other in methods, not while being built;
give such a method a return type, or TypeScript may not be able to infer it.

```ts
import { BaseModule, ModuleManager } from '@tundralibs/modulator';

class Quota extends BaseModule {
  public static readonly module = 'demo:Quota';
  public allows(count: number): boolean {
    return count < 10;
  }
}
class Notes extends BaseModule {
  public static readonly module = 'demo:Notes';
  declare protected readonly _app: ModuleManager<typeof Quota>;
  public add(): boolean {
    return this._app.getModule('demo:Quota').allows(1); // no other name compiles
  }
}
```

## Hearing other modules

A module that reacts to events lists them in `static hears`: the name of a
public method to one event, or to a list. `ModuleManager.from` subscribes the
method, and each event calls it with the `ModuleEvent`.

```ts
import {
  BaseModule,
  type Hears,
  type ModuleEvent,
  ModuleManager,
} from '@tundralibs/modulator';

class Notes extends BaseModule<{ added: { id: string }; cleared: void }> {
  public static readonly module = 'demo:Notes';
  public static readonly events = { added: 'Note added', cleared: 'Emptied' };
  public add(id: string): void {
    this._emit('added', { id });
  }
}
class Stats extends BaseModule {
  public static readonly module = 'demo:Stats';
  public static readonly hears: Hears<Stats, typeof Notes> = {
    onAdded: 'demo:Notes:added',
    audit: ['demo:Notes:*'],
  };
  public onAdded({ data }: ModuleEvent<string, { id: string }>): void {
    console.log('added', data.id);
  }
  public audit({ name }: ModuleEvent): void {
    console.log('heard', name);
  }
}
const app = ModuleManager.from([Stats, Notes]); // in any order, builds nothing
app.getModule('demo:Notes').add('1'); // builds Stats too
```

`Hears<Stats, typeof Notes | typeof Quota>` checks the methods, the events of
those classes and the payloads. Import the classes with `import type`.

- An event is a full name, `name:*`, or `*` for every event of every other
  registered module. A method hears an event once, however many of its names
  cover it.
- The hearing module is built at its first event.
- `from` throws for a wrong method, module or event, and the message names the
  module that hears. A field that holds a function is not a method here, since
  nothing is built yet.
- The methods run before the listeners added with `on`, and `off` does not
  remove them. In [errors](#listener-errors), `running` and `idle` they count as
  listeners.
- A subclass inherits the table. One with a table of its own lists every event,
  its parent's too.
- The method is public, so other modules can call it too: its argument does not
  prove that the event happened.

`app.wrapHearers(wrap)` runs all these methods, and no other listener, through
one function of the application, for example to give them a context of their own.
The emit waits for the promise `wrap` returns. A method whose `run` it does not
call is skipped.

```ts
import type { ModuleManager } from '@tundralibs/modulator';
declare const app: ModuleManager<never>;
declare function inJobContext<R>(work: () => R): R; // the application's own
app.wrapHearers((run) => inJobContext(run));
```

## Shared items: the application base class

Modulator has no container: declare shared items as fields of the app's base
class, here with [Doctor](https://github.com/TundraSoft/TundraLibs/wiki/Doctor).

```ts
// Needs a separate install: deno add @tundralibs/doctor
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
const Db = label<{ notes: Map<string, string> }>('Db');
Doctor.stock(Db, { notes: new Map() });

abstract class AppModule extends BaseModule {
  protected readonly _db = inject(Db);
}
```

### An item per request

Read a `SCOPED` item in a getter: a field would keep the first request's item.
`@tundralibs/ambient` can give the id. See [lifetimes](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Lifetimes).

```ts
import { inject, label } from '@tundralibs/doctor'; // deno add @tundralibs/doctor
declare function currentRequestId(): string;
const Tx = label<{ id: string }>('Tx');
class AppModule { // your base class
  protected get _tx(): { id: string } {
    return inject(Tx, currentRequestId());
  }
}
```

## Access

Modulator never knows who is calling, so the application checks access on its
own base class. See [handling access](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Access).

```ts
declare class AppModule { // your base class
  protected _require(need: string): void;
}
class Notes extends AppModule {
  public add(): void {
    this._require('notes:write');
  }
}
```

## Testing

`harness(classes)` from `@tundralibs/modulator/testing` gives a new manager,
`app`, and the `events` its modules emit, as the objects listeners get.
`await h.emit('demo:Notes:added', { id: '1', text: 'bread' })` has the module
emit, to test its subscribers, and waits for them. Await `h.app.idle()` before
asserting on async listeners of anything else.

Pass every module of the app, for a barrel `Object.values(modules)`: nothing is
built until it is used. `replace` puts a stand-in in the place of the module with
its name.

```ts
import { BaseModule } from '@tundralibs/modulator';
import { harness, stub } from '@tundralibs/modulator/testing';

class Quota extends BaseModule<{ refused: number }> {
  public static readonly module = 'demo:Quota';
  public static readonly events = { refused: 'There was no room' };
  public allows(): boolean {
    return false;
  }
}
const MODULES = [Quota]; // and the others
const h = harness(MODULES, {
  replace: [stub<typeof Quota>('demo:Quota', { allows: () => true })],
});
console.log(h.app.getModule('demo:Quota').allows()); // true
```

- A replacement is a `stub`, with the methods the test needs, or any module
  class, such as a fake that extends the real one.
- It keeps the events of the class it replaces, beside its own.
- What the replaced class hears is not kept: a `stub` hears nothing, and a fake
  hears what its own `static hears`, inherited or not, lists.
- A name that no class has throws `MODULE_NOT_FOUND`, and two replacements of one
  name `DUPLICATE_MODULE_NAME`.

A test can also pass only the modules it needs. What a `static hears` says of a
module that is not there is then left out, while a wrong method, or a wrong
event of a module that is there, still throws. A `stub` in such a list has only
the events it is given, as in `stub<typeof Quota>('demo:Quota', {}, ['refused'])`;
any other throws `EVENT_NOT_FOUND`.

To replace a shared item, stock it in a child container for the test.

```ts
// Needs a separate install: deno add @tundralibs/doctor
import { Doctor, label, setContainerProvider } from '@tundralibs/doctor';
import type { BaseModule } from '@tundralibs/modulator';
import { harness } from '@tundralibs/modulator/testing';
const Db = label<Set<string>>('Db'); // the app's item
declare class Notes extends BaseModule { // and a module that injects it
  public static readonly module: 'demo:Notes';
  public add(id: string): void;
}
const test = Doctor.createContainer();
test.stock(Db, new Set<string>());
setContainerProvider(() => test);
try {
  harness([Notes]).app.getModule('demo:Notes').add('1'); // uses the test's set
} finally {
  setContainerProvider(undefined);
}
```

## Errors

An app has one `ModuleError` subclass for all its modules. Keep its codes in a
plain variable, pass `keyof typeof` that variable as the type argument, and set
`_codes` to it; a code the class does not have does not compile.
`ModulatorErrorCodes` holds the package's own, the ones above and
`UNKNOWN_ERROR`, which `_codes` can reword.

```ts
import { ModuleError } from '@tundralibs/modulator';
const CODES = {
  NOTE_NOT_FOUND: 'No note with id ${id}',
};
class ApplicationError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}
// Inside a module, pass `module: this.name`.
throw new ApplicationError('NOTE_NOT_FOUND', { module: 'demo:Notes', id: '9' });
```

Three keys beside `module` have a meaning of their own; every other key is a
template value.

| Key       | Type                     | Effect                                            |
| --------- | ------------------------ | ------------------------------------------------- |
| `message` | `string`                 | replaces the code's text; `code` stays the same   |
| `fields`  | `Record<string, string>` | field name to its problem, read as `error.fields` |
| `debug`   | `unknown`                | details for the developer, read as `error.debug`  |

A `message` is used as written: a `${...}` in it is not filled in, so text from
outside cannot pull in `debug`. Modulator filters nothing out of an error.
`fields` and `debug` are in `error.context` and in `toJSON()`, so the transport
that sends an error to a caller decides what it shows.

```ts
import { ModuleError } from '@tundralibs/modulator';
const error = new ModuleError('UNKNOWN_ERROR', {
  module: 'demo:Notes',
  message: 'The note was not saved',
  fields: { title: 'Too long' },
  debug: { table: 'notes' },
});
console.log(error.message, error.fields?.title); // The note was not saved Too long
```

## License

MIT
