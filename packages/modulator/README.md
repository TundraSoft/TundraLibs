# Modulator

Business code as modules. A module is a class whose published methods carry a
command name, a permission and their input schemas. The same module runs
behind a web app, from a command line, on a schedule or as agent (MCP) tools,
because it never sees a request, a status code or a header.

[![JSR](https://jsr.io/badges/@tundralibs/modulator)](https://jsr.io/@tundralibs/modulator)
[![JSR Score](https://jsr.io/badges/@tundralibs/modulator/score)](https://jsr.io/@tundralibs/modulator)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

## Overview

| Term         | Meaning                                                             |
| ------------ | ------------------------------------------------------------------- |
| Module       | A class with `@Module`; one instance per host                       |
| Access point | A method with `@AccessPoint`: checked, and callable by command name |
| Host         | The modules of one app, mounted and wired by `createHost`           |
| Caller       | Who a call acts for: an id and the permissions they hold            |
| Port         | Something outside, such as a mailer, that a module `inject()`s      |
| Delivery     | What turns the host into an interface: a web app, a CLI, tools      |

## Modules

| Topic                                                                                    | What it covers                                       |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| [Access points](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Access-Points)   | Inputs, lists, uploads, results, refusals            |
| [Callers](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Callers)               | Permissions, trust between modules, acting as system |
| [Events and jobs](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Events-Jobs)   | Listeners, `onEvent`, schedules, the job lock        |
| [Host](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Host)                     | Ports, start and stop, units of work, `onRun`, spec  |
| [CLI](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-CLI) (`./cli`)             | A command line from the spec                         |
| [Tools](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Tools) (`./tools`)       | Agent tools from the spec                            |
| [Testing](https://github.com/TundraSoft/TundraLibs/wiki/Modulator-Testing) (`./testing`) | `testHost`, `fakeUnitOfWork`                         |

`./errors` and `./types` hold the error classes and every type.

## Installation

**Deno:**

```bash
deno add @tundralibs/modulator
```

**Bun:**

```bash
bunx jsr add @tundralibs/modulator
```

**Node.js:**

```bash
npx jsr add @tundralibs/modulator
```

## Quick Start

```ts
// Needs a separate install: deno add @tundralibs/guardian
import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  ModuleError,
  one,
} from '@tundralibs/modulator';

const Id = Guardian.string().minLength(1);
const Patch = Guardian.object({ text: Guardian.string().trim().minLength(1) });
type Patch = GuardianInfer<typeof Patch>;

@Module({ namespace: 'demo', name: 'Notes', description: 'Short notes' })
class Notes extends BaseModule {
  private readonly __notes = new Map([['1', 'milk']]);

  @AccessPoint({
    command: 'demo.notes.edit',
    permission: 'notes.edit', // or open: true
    effect: 'change',
    summary: 'Change a note',
    input: { id: Id, patch: Patch }, // one schema per parameter, in order
    output: one(Guardian.string()),
  })
  async edit(id: string, patch: Patch): Promise<string> {
    if (!this.__notes.has(id)) {
      throw new ModuleError('NOT_FOUND', 'NOTE_NOT_FOUND', `No note '${id}'`);
    }
    this.__notes.set(id, patch.text);
    return await Promise.resolve(`${this.caller?.id} wrote ${patch.text}`);
  }
}

const host = createHost({ modules: [Notes] });
const ada = { id: 'ada', permissions: ['notes.edit'] };

await host.get(Notes).as(ada).edit('1', { text: 'bread' });
await host.command('demo.notes.edit', { id: '1', patch: { text: 'tea' } }, ada);
```

Both calls judge the permission, validate the input and run the method.

A field assigned inside an access point is gone after the call. Keep shared
state in an object the field holds, such as the `Map` above, or in a port.

## Runtime support

| Capability             | Deno, Bun, Node.js | Cloudflare Workers        | Browser                         |
| ---------------------- | ------------------ | ------------------------- | ------------------------------- |
| Host, commands, events | Yes                | Yes                       | Yes                             |
| `runJob`               | Yes                | Yes, from a cron trigger  | Yes                             |
| `startJobs`            | Yes                | `UnsupportedRuntimeError` | While the tab is open and awake |
| `./tools`, `./testing` | Yes                | Yes                       | Yes                             |
| `./cli`                | Yes                | `UnsupportedRuntimeError` | `UnsupportedRuntimeError`       |

Every subpath loads on all five. `UnsupportedRuntimeError` comes from
`@tundralibs/compat`.

## License

MIT
