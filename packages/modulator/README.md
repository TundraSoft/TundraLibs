# Modulator

`BaseModule`, a base class for a named module with typed events, and
`ModuleError`, an error with its own codes, for Deno, Bun and Node.js.

[![JSR](https://jsr.io/badges/@tundralibs/modulator)](https://jsr.io/@tundralibs/modulator)
[![JSR Score](https://jsr.io/badges/@tundralibs/modulator/score)](https://jsr.io/@tundralibs/modulator)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

The package holds these two classes. It has no host, registry, decorators,
permissions, input validation or jobs. See the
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
cannot contain a colon, and a name with an empty part, such as `a::b`, throws
`INVALID_MODULE_NAME` when it is split or an event is emitted.

```ts
import { BaseModule, moduleEvents } from '@tundralibs/modulator';

type NotesEvents = { added: (id: string, text: string) => void };
class Notes extends BaseModule<NotesEvents> {
  public readonly name = 'demo:Notes';

  public add(id: string, text: string): void {
    this._emit('added', id, text);
  }
}

const events = moduleEvents<Notes>(); // or <Notes | Billing>
events.on('demo:Notes:added', (id, text) => console.log(id, text));
new Notes().add('1', 'bread');
```

`moduleEvents` has `on`, `once` and `off`, which needs the listener, and checks
names and arguments against the classes named. `import type` of a class is enough,
and without a type argument any name is accepted. Declare `name` as a literal. A
listener that throws under `_emit` is reported to `console.error`; under
`_emitSync` the module gets the error.

## Shared items: the application base class

Modulator has no container: declare your app's items in one abstract class and
extend it in every module, injecting them with
[Doctor](https://github.com/TundraSoft/TundraLibs/wiki/Doctor). A `SINGLETON` is
one object per process, such as config. A `SCOPED` item is one per scope, such as
a database connection. A `TRANSIENT` item is new at every `inject`. Whoever
builds the module names the scope: one request, one job run.

```ts
// Needs a separate install: deno add @tundralibs/doctor @tundralibs/utils
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import type { EventCallback } from '@tundralibs/utils';
const Db = label<{ id: string }>('Db');
Doctor.stock(Db, {
  mode: 'SCOPED',
  factory: () => ({ id: crypto.randomUUID() }),
});

abstract class AppModule<
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> extends BaseModule<E> {
  protected readonly _db = inject(Db);
}

class Notes extends AppModule {
  public readonly name = 'demo:Notes';
}
Doctor.resolve(Notes, 'request-1'); // its `_db` belongs to request-1
Doctor.discharge('request-1');
```

## Calling another module

Inject its class, registered with Doctor: `SCOPED` shares the caller's scope and
instance. Two modules cannot inject each other as fields.

```ts
import { Doctor, inject } from '@tundralibs/doctor'; // deno add @tundralibs/doctor
import { BaseModule } from '@tundralibs/modulator';
declare const Quota: new () => { allows(): boolean }; // another module
Doctor.prescribe(Quota, 'SCOPED');
class Notes extends BaseModule {
  public readonly name = 'demo:Notes';
  private readonly __quota = inject(Quota);
}
```

## Errors

An app has one `ModuleError` subclass for all its modules. Name its codes in the
type argument and set the message templates in `_codes`; a code the class does
not have does not compile. `ModulatorErrorCodes` holds the package's own,
`UNKNOWN_ERROR` and `INVALID_MODULE_NAME`, which `_codes` can reword.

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
