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

A module declares `name`. It raises events under short names with the protected
`_emit`, or `_emitSync` to await each listener. All modules publish on one shared
channel as `name:event`, and only a module can publish.

`namespace` and `moduleName` split `name` at its last colon:
`brevily:billing` and `Invoices` in `brevily:billing:Invoices`. An event name
cannot contain a colon.

```ts
import { BaseModule, moduleEvents, ModuleManager } from '@tundralibs/modulator';

type NotesEvents = { added: (id: string, text: string) => void };
class Notes extends BaseModule<NotesEvents> {
  public readonly name = 'demo:Notes';

  public add(id: string, text: string): void {
    this._emit('added', id, text);
  }
}

const events = moduleEvents<Notes>(); // or <Notes | Billing>
events.on('demo:Notes:added', (id, text) => console.log(id, text));
const app = new ModuleManager({ 'demo:Notes': Notes });
app.getModule('demo:Notes').add('1', 'bread');
```

`moduleEvents` has `on`, `once` and `off`, which needs the listener, and checks
names and arguments against the classes named. `import type` of a class is enough,
and without a type argument any name is accepted. Declare `name` as a literal. A
listener that throws under `_emit` is reported to `console.error`; under
`_emitSync` the module gets the error.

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
const wanted: string = 'demo:Notes';
if (app.hasModule(wanted)) app.getModule(wanted);
```

A module's fields live for the life of the app, so nothing tied to one request
belongs in them. `call` reaches public methods only: not a name starting with
`_`, a getter, or what `BaseModule` or `Object` provide, so give a private method
its `_`. The errors are `ModuleError`s, and what a constructor throws is passed
on, with the next use building again.

| Code                   | When                                             |
| ---------------------- | ------------------------------------------------ |
| `INVALID_MODULE_NAME`  | a key has an empty part, such as `a::b`          |
| `MODULE_NAME_MISMATCH` | a class declares another name than its key       |
| `MODULE_NOT_FOUND`     | no module under the name                         |
| `MODULE_BUILD_CYCLE`   | constructors ask for each other                  |
| `METHOD_NOT_FOUND`     | `call` got something that is not a public method |

## Calling another module

A module gets the manager as `_app`. Its type knows no names, so narrow it in the
app's base class, taking `App` with `import type` from a separate file. Modules
may call each other in methods, not while being built. Give such a method a
return type, or TypeScript may not be able to infer it.
`ModulesOf<typeof modules>` is the union of the modules, for `moduleEvents`.

## Shared items: the application base class

Modulator has no container: declare shared items in the app's base class, here
with [Doctor](https://github.com/TundraSoft/TundraLibs/wiki/Doctor). A
`SINGLETON`, such as config, can be a field. A `SCOPED` item, such as a database
connection per request, must be a getter read at each use, with the scope found
then, here with [Ambient](https://github.com/TundraSoft/TundraLibs/wiki/Ambient).
Never copy it into a field: built during a request, the module would keep that
request's item.

```ts
// Needs a separate install: deno add @tundralibs/ambient @tundralibs/doctor
import { ambient } from '@tundralibs/ambient';
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
const Db = label<{ id: string }>('Db');
Doctor.stock(Db, {
  mode: 'SCOPED',
  factory: () => ({ id: crypto.randomUUID() }),
});

abstract class AppModule extends BaseModule {
  protected get _db(): { id: string } {
    return inject(Db, ambient.get()?.requestId as string | undefined);
  }
}

// Around each request:
const requestId = crypto.randomUUID();
ambient.run({ requestId }, () => {/* call modules */});
Doctor.discharge(requestId); // after its work has finished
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
