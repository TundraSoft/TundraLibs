# The host

`createHost` constructs each module, checks what it declares and wires them
together. Whatever is wrong with a declaration throws a `HostError` there.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

| Option              | Meaning                                                  |
| ------------------- | -------------------------------------------------------- |
| `modules`           | Started in this order, stopped in reverse                |
| `container`         | A doctor container with the ports the modules `inject()` |
| `app`               | This app's name, carried by the system in audit trails   |
| `paging`            | Page sizes over each module's own                        |
| `requirePermission` | `false` for an app without sign-in                       |
| `onFailure`         | Told what threw where no caller could be                 |
| `onRun`             | Told about every command and job                         |
| `unitOfWork`        | Wraps each change                                        |

A module takes what it needs from outside as a port, with `inject(LABEL)` from
`@tundralibs/doctor`. [Events and jobs](Modulator-Events-Jobs.md) shows one. A label may not share its
name with a mounted module's class.

## Start and stop

`await host.start()` runs each module's optional `_start()`. When one throws,
those already started are stopped and the error is rethrown. `await
host.stop()` ends the schedule, waits for running jobs and runs `_stop()` in
reverse. It does not wait for commands.

## Units of work

Give the host a `unitOfWork` and a `change` or `remove` runs whole or not at
all, together with every command it calls:

```ts
// Needs a separate install: deno add @tundralibs/guardian
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  nothing,
} from '@tundralibs/modulator';

type Tx = { insert(row: string): Promise<void> };
/** Stands for any client that commits when `work` resolves, else rolls back. */
const db = {
  transaction: <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
    work({ insert: (row) => Promise.resolve(console.log(row)) }),
};

@Module({ namespace: 'demo', name: 'Orders', description: 'Orders' })
class Orders extends BaseModule {
  @AccessPoint({
    command: 'demo.orders.place',
    open: true,
    effect: 'change',
    summary: 'Place an order',
    input: {},
    output: nothing(),
  })
  async place(): Promise<void> {
    await this.unit<Tx>()!.insert('order');
  }
}

const host = createHost({
  modules: [Orders],
  unitOfWork: { run: (work) => db.transaction(work) },
});
await host.command('demo.orders.place');
```

- It opens after the permission and input are accepted, around the outermost
  `change` or `remove`. Commands called inside join it.
- Anything thrown out of the outermost command undoes it. An inner refusal
  that the outer command catches does not.
- `this.unit()` is what the port passed to `work`. Outside a unit it is the
  port's `outside`, or `undefined` when it has none.
- A `read` opens none. In a job, each command has its own.
- `@On` listeners run inside it. With a database that aborts a transaction on
  its first error, PostgreSQL for one, a listener whose query fails undoes the
  whole change even though the listener's error is not passed on.
- A stream or file body is read after the unit ended.
- A port may run `work` again, after a conflict for example. The method then
  runs again.

### One way to the database

A module that also holds the plain handle can use it inside a unit by mistake.
Its write is then not undone. On a database with one connection, SQLite for
one, it waits for the connection the unit holds, while the unit waits for it,
until the driver gives up.

So never `inject()` the database. Give the plain handle as `outside`, and
`this.unit<Db>()` is right everywhere, in a unit and out of one:

```ts
import type { ModuleUnitOfWork } from '@tundralibs/modulator';

type Db = { insert(row: string): Promise<void> };
type Pool = Db & { transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> };

export const transactions = (db: Pool): ModuleUnitOfWork<Db> => ({
  run: (work) => db.transaction(work),
  outside: db,
});
```

Take it anew in each method; a handle kept from one call is wrong in the next.
Modulator knows nothing of the client, so it cannot notice a handle that is
used in the wrong place. An app can, by wrapping `outside` to throw while a
unit is open in the same async context.

## Watching runs

```ts
import { createHost } from '@tundralibs/modulator';

createHost({
  modules: [],
  onRun:
    ({ kind, name, caller, effect, parent }) => ({ outcome, durationMs }) =>
      console.log(
        kind,
        name,
        effect,
        caller?.id,
        parent?.name,
        outcome,
        durationMs,
      ),
});
```

`onRun` is called when a command or job begins, inner ones included, with
`parent` set to the run it is part of. The function it returns is called at
the end with the outcome: `done`, `refused` (a `ModuleError`) or `failed`,
plus the `error`. Input values are not passed. It cannot change the result,
and what it throws goes to `onFailure`. For a `stream`, the run ends when the
method returns, not when the last row is read.

## Failures

`onFailure` receives `{ source, name, module, error }`, with `source` one of
`listener`, `job`, `lock` or `observer`. Without it they go to
`console.error`.

## The spec

`host.spec()` describes every module, access point, event and job as plain
JSON: what a delivery is built from. `version` is 1 and rises when a reader
would have to change. An access point has its command, permission or `open`,
effect, summary, `unlisted`, the JSON schema of its input, `paging` sizes, `uploads`
limits and output kind and schema.

The schemas show what guardian puts in JSON schema. Missing are `.test()`
checks, transforms, and the value of a default; a field with one is marked
`hasDefault: true`, which is not a JSON schema keyword.

The command line and the agent tools use only `spec()`, `allows()` and
`command()`. Another delivery can be built the same way; one that offers
commands to choose from leaves out the `unlisted` ones.

---

[← Back to Modulator](../README.md)
