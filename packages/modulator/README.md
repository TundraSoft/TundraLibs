# Modulator

`BaseModule`, a base class for a module with a `namespace:name` id and typed
events, and `ModuleError`, an error with its own codes, for Deno, Bun and
Node.js.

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

A module sets `namespace` and `name`, and `id` joins them. It raises events
under short names with the protected `_emit`, or `_emitSync` to await each
listener. All modules publish on one shared channel as `namespace:name:event`,
and only a module can publish.

```ts
import { BaseModule, moduleEvents } from '@tundralibs/modulator';

type NotesEvents = { added: (id: string, text: string) => void };

class Notes extends BaseModule<NotesEvents> {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';

  public add(id: string, text: string): void {
    this._emit('added', id, text);
  }
}

const events = moduleEvents<Notes>(); // or <Notes | Billing>
events.on('demo:Notes:added', (id, text) => console.log(id, text));
new Notes().add('1', 'bread');
```

`moduleEvents` has `on`, `off` and `once`, and type-checks names and listener
arguments against the classes named, so `import type` of a class is enough.
Without a type argument it accepts any name. `off` needs the listener to remove. Declare `namespace` and `name` as
literals, or the names widen to `string`. A listener that throws under `_emit` is
reported to `console.error`; under `_emitSync` the module gets the error.

## Errors

An app has one `ModuleError` subclass for all its modules. Name its codes in the
type argument and set the message templates in `_codes`; a code the class does
not have does not compile. `meta.module` records which module raised the error.
`ModulatorErrorCodes` holds the package's own codes, today `UNKNOWN_ERROR`, and
an entry of the same name in `_codes` rewords one.

```ts
import {
  BaseModule,
  ModuleError,
  type ModuleErrorCodes,
} from '@tundralibs/modulator';

const ApplicationErrorCodes = {
  NOTE_NOT_FOUND: 'No note with id ${id}',
} as const satisfies ModuleErrorCodes;

class ApplicationError extends ModuleError<keyof typeof ApplicationErrorCodes> {
  protected static override readonly _codes = ApplicationErrorCodes;
}

class Notes extends BaseModule {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';

  public read(id: string): never {
    throw new ApplicationError('NOTE_NOT_FOUND', { module: this.id, id });
  }
}

try {
  new Notes().read('9');
} catch (error) {
  if (error instanceof ApplicationError) console.log(error.code, error.module);
}
```

## License

MIT
