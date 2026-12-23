# Command line

`runCli` from `@tundralibs/modulator/cli` runs a host's commands from the
process arguments. Flags, help and checks all come from the spec, so there is
nothing to write per command.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

Not available on Cloudflare Workers and in browsers: it loads there, and
`runCli` rejects with `UnsupportedRuntimeError`.

```ts
import process from 'node:process';
import { createHost, SYSTEM } from '@tundralibs/modulator';
import { runCli } from '@tundralibs/modulator/cli';

const host = createHost({ modules: [] });

await host.start();
try {
  process.exitCode = await runCli(host, { caller: SYSTEM, name: 'catalog' });
} finally {
  await host.stop();
}
```

```bash
catalog --help
catalog catalog.products.edit --help
catalog catalog.products.edit --id 7 --price 12.5 --no-note
catalog catalog.products.export --output products.jsonl
```

`caller` decides what may run. Left out, only open commands do. `--help` lists
what the caller may run. An access point with `unlisted: true` is no command here.

## Flags

| Input              | Flag                                             |
| ------------------ | ------------------------------------------------ |
| A string or number | `--id 7` or `--id=7`                             |
| An object          | One flag per property: `--price 12.5`            |
| A boolean          | `--live`, `--no-live`                            |
| A list             | Repeated: `--tag a --tag b`                      |
| A nullable value   | `--no-note` sends `null`                         |
| Anything deeper    | JSON                                             |
| An upload          | A path; the type comes from the file's extension |

When two inputs share a property name, the property's flag carries its input's
name, `--patch.name`. When a name is taken by `--yes`, `--output` or `--help`,
it is `--input.yes`. Names are matched exactly and a misspelt one is refused
with the nearest suggestion. There are no short flags.

## Output

Rows and values are JSON, one per line, on standard output; plain text is
printed as it is. The position of a page goes to standard error. A `file` or a
`stream` takes `--output <path>`, which replaces the file only once all of it
is written.

A `remove` command asks first. `--yes` skips the question, and without a
terminal it is required.

| Exit code | Meaning                                                           |
| --------- | ----------------------------------------------------------------- |
| 0         | Done                                                              |
| 1         | The module refused, the file could not be written, or answered no |
| 2         | The command line is wrong                                         |

An error that is no `ModuleError` is thrown, not printed.

Pass `args` and `io` to run it without a process, as a test does.

---

[← Back to Modulator](../README.md)
