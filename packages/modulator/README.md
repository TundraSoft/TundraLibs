# Modulator

`BaseModule`, a base class for a named module with typed events,
`ModuleManager`, which builds modules on first use and reaches them by name, and
`ModuleError`, an error with its own codes, for Deno, Bun and Node.js.

[![JSR](https://jsr.io/badges/@tundralibs/modulator)](https://jsr.io/@tundralibs/modulator)
[![JSR Score](https://jsr.io/badges/@tundralibs/modulator/score)](https://jsr.io/@tundralibs/modulator)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

It has no host, decorators, permissions, input validation or jobs. See the
[runnable example](https://github.com/TundraSoft/TundraLibs/tree/main/packages/modulator/examples/notes).

## Installation

```bash
deno add @tundralibs/modulator
bunx jsr add @tundralibs/modulator
npx jsr add @tundralibs/modulator
```

## Usage

A module declares `name`, and a `ModuleManager` builds it. It raises the events
of its type argument with `_emit`, or `_emitSync` to await each listener, passing
only the event's own name, without a colon. The manager adds the name it built
the module under, so a module cannot emit as another. Subscribe on the manager,
before or after the build.
`namespace` and `moduleName` split `name` at its last colon.

```ts
import { BaseModule, ModuleManager } from '@tundralibs/modulator';

type NotesEvents = { added: (id: string, text: string) => void };
class Notes extends BaseModule<NotesEvents> {
  public readonly name = 'demo:Notes';

  public add(id: string, text: string): void {
    this._emit('added', id, text);
  }
}

const app = new ModuleManager({ 'demo:Notes': Notes });
app.on('demo:Notes:added', (id, text) => console.log(id, text));
app.getModule('demo:Notes').add('1', 'bread');
```

`on`, `once` and `off` check names and arguments against the map; `off` needs the
listener. A module with no events type can emit nothing, so your own base class
passes it on: `AppModule<E extends Record<string, EventCallback> = Record<never,
never>> extends BaseModule<E>`. A listener that throws under `_emit` is reported
to `console.error`; under `_emitSync` the module gets it.

## Module manager

Register every module once, under the `name` its class declares. The manager
builds a module on first use and keeps that instance.

```ts
import { BaseModule, ModuleManager } from '@tundralibs/modulator';

abstract class AppModule extends BaseModule {
  declare protected readonly _app: App;
}
class Quota extends AppModule {
  public readonly name = 'demo:Quota';
  public allows(count: number): boolean {
    return count < 10;
  }
}
class Notes extends AppModule {
  public readonly name = 'demo:Notes';
  public add(id: string): boolean {
    return this._app.getModule('demo:Quota').allows(1);
  }
}
const modules = { 'demo:Notes': Notes, 'demo:Quota': Quota };
type App = ModuleManager<typeof modules>;
const app: App = new ModuleManager(modules); // builds nothing

app.getModule('demo:Notes').add('1'); // builds Notes, then Quota
app.call('demo:Notes', 'add', '2'); // typed name, method, arguments, result
app.hasModule('demo:Nope'); // false; narrows a string to a registered name
```

A module's fields live for the life of the app, so nothing tied to one request
belongs in them. `call` reaches public methods only, so give a private method its
`_`. The errors are `ModuleError`s; what a constructor throws is passed on.

| Code                   | When                                             |
| ---------------------- | ------------------------------------------------ |
| `INVALID_MODULE_NAME`  | a key has an empty part, such as `a::b`          |
| `MODULE_NAME_MISMATCH` | a class declares another name than its key       |
| `MODULE_NOT_FOUND`     | no module under the name                         |
| `MODULE_BUILD_CYCLE`   | constructors ask for each other                  |
| `METHOD_NOT_FOUND`     | `call` got something that is not a public method |
| `INVALID_EVENT_NAME`   | an emitted name is empty or has a colon          |
| `MODULE_NOT_BUILT`     | an emit from a constructor, or a hand-built one  |

## Calling another module

A module gets the manager as `_app`, whose type knows no names until the app's
base class narrows it, taking `App` with `import type` from a separate file.
Modules may call each other in methods, not while being built; give such a method
a return type, or TypeScript may not be able to infer it.

## Shared items: the application base class

Modulator has no container: declare shared items as fields of the app's base
class, here with [Doctor](https://github.com/TundraSoft/TundraLibs/wiki/Doctor).

```ts
// Needs a separate install: deno add @tundralibs/doctor
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
const Db = label<{ notes: Map<string, string> }>('Db');
const Log = label<(line: string) => void>('Log');
const Settings = label<{ maxNotes: number }>('Settings');
Doctor.stock(Db, { notes: new Map() });
Doctor.stock(Log, (line) => console.log(line));
Doctor.stock(Settings, { maxNotes: 10 });

abstract class AppModule extends BaseModule {
  protected readonly _db = inject(Db);
  protected readonly _log = inject(Log);
  protected readonly _config = inject(Settings);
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

## Errors

An app has one `ModuleError` subclass for all its modules. Name its codes in the
type argument and set the message templates in `_codes`; a code the class does
not have does not compile. `ModulatorErrorCodes` holds the package's own, the
ones above and `UNKNOWN_ERROR`, which `_codes` can reword.

```ts
import { ModuleError, type ModuleErrorCodes } from '@tundralibs/modulator';

const ApplicationErrorCodes = {
  NOTE_NOT_FOUND: 'No note with id ${id}',
} as const satisfies ModuleErrorCodes;
class ApplicationError extends ModuleError<keyof typeof ApplicationErrorCodes> {
  protected static override readonly _codes = ApplicationErrorCodes;
}
// Inside a module, pass `module: this.name`.
throw new ApplicationError('NOTE_NOT_FOUND', { module: 'demo:Notes', id: '9' });
```

## License

MIT
