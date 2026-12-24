# Modulator

`BaseModule`, a base class for a module with a `namespace:name` id and typed
events, for Deno, Bun and Node.js.

[![JSR](https://jsr.io/badges/@tundralibs/modulator)](https://jsr.io/@tundralibs/modulator)
[![JSR Score](https://jsr.io/badges/@tundralibs/modulator/score)](https://jsr.io/@tundralibs/modulator)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

The package holds the base class only. It has no host, registry, decorators,
permissions, input validation or jobs.

## Installation

```bash
deno add @tundralibs/modulator
bunx jsr add @tundralibs/modulator
npx jsr add @tundralibs/modulator
```

## Usage

A module sets `namespace` and `name`, and `id` joins them. It raises events with
the protected `_emit`, and callers subscribe with `on`, `once` and `off`, all
inherited from
[`Events` in utils](https://github.com/TundraSoft/TundraLibs/wiki/utils).

```ts
import { BaseModule } from '@tundralibs/modulator';

type NotesEvents = { added: (id: string, text: string) => void };

class Notes extends BaseModule<NotesEvents> {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';
  private readonly __notes = new Map<string, string>();

  public add(id: string, text: string): void {
    this.__notes.set(id, text);
    this._emit('added', id, text);
  }
}

const notes = new Notes();
notes.on('added', (id, text) => console.log(id, text));
notes.add('1', 'bread');
notes.id; // 'demo:Notes'
```

## License

MIT
