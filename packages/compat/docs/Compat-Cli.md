# Compat-CLI

Cross-runtime CLI helpers — argument access, terminal info, line-based
interactive prompts, and in-place display widgets.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Table of Contents

- [Overview](#overview)
- [Installation](#installation)
- [API Reference](#api-reference)
  - [Argument access](#argument-access)
  - [Terminal info](#terminal-info)
  - [Interactive prompts](#interactive-prompts)
  - [Progress bar](#progress-bar)
  - [Spinner](#spinner)
- [Examples](#examples)

## Overview

The CLI module bundles the helpers commonly needed when building
command-line tools: pulling and parsing CLI args, asking the user
questions, and rendering progress/spinner UI. Everything lives behind
the single `@tundralibs/compat/cli` entry point but is split into
focused submodules under the hood.

### Features

| Feature             | Bun | Deno | Node.js |
| ------------------- | --- | ---- | ------- |
| `args()` raw tokens | ✅  | ✅   | ✅      |
| `argv()` parser     | ✅  | ✅   | ✅      |
| `isTTY()`           | ✅  | ✅   | ✅      |
| `consoleSize()`     | ✅  | ✅   | ✅      |
| `prompt()` plain    | ✅  | ✅   | ✅      |
| `prompt()` password | ✅  | ✅   | ✅      |
| `choose()`          | ✅  | ✅   | ✅      |
| `ProgressBar`       | ✅  | ✅   | ✅      |
| `Spinner`           | ✅  | ✅   | ✅      |

## Installation

**Deno:**

```bash
deno add @tundralibs/compat
```

**Bun:**

```bash
bunx jsr add @tundralibs/compat
```

**Node.js:**

```bash
npx jsr add @tundralibs/compat
```

## API Reference

### Argument access

#### `args()`

Returns the user-supplied CLI tokens. Node's `argv[0]` (the runtime
path) and `argv[1]` (the script path) are stripped automatically.

```typescript ignore
function args(): string[];
```

**Example:**

```typescript
import { args } from '@tundralibs/compat/cli';

// Invoked as: deno run script.ts --port 8080 input.txt
args(); // => ['--port', '8080', 'input.txt']
```

#### `argv()`

Parses CLI tokens into a structured object. Standard tier — covers
the shapes most scripts need without the surface area of a full
parser like yargs/cliffy.

```typescript ignore
type ArgValue = string | number | boolean;

type ParsedArgs = {
  _: string[]; // positional args
  [key: string]: ArgValue | ArgValue[]; // flag values; arrays for repeats
};

type ArgvOptions = {
  boolean?: readonly string[]; // switches, named without dashes
};

function argv(
  input?: readonly string[],
  options?: ArgvOptions,
): ParsedArgs;
```

**Supported shapes:**

| Input                          | Result                                   |
| ------------------------------ | ---------------------------------------- |
| `['--name=value']`             | `{ _: [], name: 'value' }`               |
| `['--name', 'value']`          | `{ _: [], name: 'value' }`               |
| `['--flag']`                   | `{ _: [], flag: true }`                  |
| `['-x']`                       | `{ _: [], x: true }`                     |
| `['-x', 'foo']`                | `{ _: [], x: 'foo' }`                    |
| `['--port=8080']`              | `{ _: [], port: 8080 }` (numeric coerce) |
| `['--id=abc123']`              | `{ _: [], id: 'abc123' }` (no coerce)    |
| `['--inc', 'a', '--inc', 'b']` | `{ _: [], inc: ['a', 'b'] }` (repeated)  |
| `['foo', 'bar']`               | `{ _: ['foo', 'bar'] }` (positional)     |

**Boolean flags:** the parser cannot tell a switch from a flag that takes a
value, so a switch before a positional swallows it. List switches in
`options.boolean` by name, without dashes. The bare form of a listed flag is
`true` and the next token is parsed on its own. `--name=true` and
`--name=false` give booleans; any other `=value` is parsed as usual.

```typescript
import { argv } from '@tundralibs/compat/cli';

argv(['init', '--norm', 'shop']); // => { _: ['init'], norm: 'shop' }
argv(['init', '--norm', 'shop'], { boolean: ['norm'] });
// => { _: ['init', 'shop'], norm: true }
```

**Not supported (out of scope):**

- Combined short flags (`-xyz`)
- `--no-flag` boolean negation
- `--` end-of-flags marker
- Negative numbers as positional (`-5` → `{ '5': true }`; pass via
  `--key=-5` instead)

If you need any of those, reach for [yargs], [commander], or [cliffy].

[yargs]: https://github.com/yargs/yargs
[commander]: https://github.com/tj/commander.js
[cliffy]: https://cliffy.io/

**Example:**

```typescript
import { argv } from '@tundralibs/compat/cli';

const opts = argv();
const port = typeof opts.port === 'number' ? opts.port : 8080;
const verbose = opts.verbose === true;
const includes = Array.isArray(opts.inc)
  ? opts.inc
  : opts.inc
  ? [opts.inc]
  : [];
const inputs = opts._;
```

### Terminal info

#### `isTTY()`

Reports whether one of the standard streams is connected to a
terminal. Use it to switch between rich output (colors, progress
bars) and plain output (log files, CI pipelines).

```typescript ignore
function isTTY(stream?: 'stdin' | 'stdout' | 'stderr'): boolean;
```

Defaults to `'stdout'`. On unknown runtimes always returns `false`.

**Example:**

```typescript
import { isTTY } from '@tundralibs/compat/cli';

if (isTTY()) {
  // interactive output
} else {
  console.log('progress: 50%');
}
```

#### `consoleSize()`

Terminal dimensions in characters. Falls back to `{ columns: 80, rows: 24 }`
when no terminal is attached.

```typescript ignore
function consoleSize(): { columns: number; rows: number };
```

**Example:**

```typescript
import { consoleSize } from '@tundralibs/compat/cli';

const { columns } = consoleSize();
console.log('-'.repeat(columns));
```

### Interactive prompts

#### `prompt()`

Reads a single line from the user. With `password: true` it switches
stdin to raw mode and masks input with `*`; with `password: 'silent'`
nothing is echoed (sudo-style). Falls back to a plain read when
stdin isn't a TTY (piped input).

```typescript ignore
type PromptOptions = {
  default?: string;
  password?: boolean | 'masked' | 'silent';
};

function prompt(message: string, options?: PromptOptions): Promise<string>;
```

> `prompt()` needs `node:readline` + `node:process` — present on Deno, Bun,
> and Node, but not in browsers or on Cloudflare Workers without the
> `nodejs_compat` flag. On those runtimes it throws
> `UnsupportedRuntimeError` (from `@tundralibs/compat`) instead of silently
> returning the default.

**Example:**

```typescript
import { prompt } from '@tundralibs/compat/cli';

const port = await prompt('Port', { default: '8080' });
const password = await prompt('Password', { password: true });
```

#### `choose()`

Numbered selection menu. Renders a list, asks for a number, validates,
re-prompts on invalid input. Pressing Enter on an empty line picks
the default if one was provided.

```typescript ignore
type ChooseOptions = {
  default?: number; // 0-based index of the default choice
};

function choose(
  message: string,
  choices: readonly string[],
  options?: ChooseOptions,
): Promise<string>;
```

Throws `RangeError` if `choices` is empty.

> Same runtime requirement as `prompt()` above — `choose()` throws
> `UnsupportedRuntimeError` outside Deno/Bun/Node (no `node:readline`/
> `node:process` to render the menu or read the answer).

**Example:**

```typescript
import { choose } from '@tundralibs/compat/cli';

const driver = await choose('Pick a driver', [
  'postgres',
  'mysql',
  'sqlite',
], { default: 0 });
```

### Progress bar

In TTY mode renders an in-place updating bar with carriage-return.
In non-TTY mode (CI, redirected output) emits one line per percent
change so logs stay readable. Rate-limits TTY renders to ~60fps so
tight update loops don't flood the terminal.

```typescript ignore
type WritableLike = { write(chunk: string): unknown };

type ProgressBarOptions = {
  total: number; // positive finite number
  label?: string;
  width?: number; // default 40
  fillChar?: string; // default '█'
  emptyChar?: string; // default '░'
  stream?: WritableLike; // default process.stdout
  tty?: boolean; // default isTTY('stdout')
};

class ProgressBar {
  constructor(options: ProgressBarOptions);
  readonly value: number;
  readonly total: number;
  update(value: number, label?: string): void; // clamps to [0, total]
  increment(by?: number): void; // default 1
  complete(label?: string): void; // forces a final render, then inert (TTY: + trailing newline)
  stop(): void; // TTY: emits a newline. Non-TTY: no-op — there's no in-place line to close out
}
```

> `complete()`'s trailing blank line and `stop()`'s newline only happen in
> TTY mode. In non-TTY mode `stop()` writes nothing at all — don't rely on
> it to terminate the last percent-line, that line was already written by
> the preceding `update()`/`increment()`.
>
> On runtimes without `node:process` (browsers, Workers without
> `nodejs_compat`) the default `stream` silently falls back to a no-op sink
> — pass your own `stream` there or nothing renders.

**Example:**

```typescript
import { ProgressBar } from '@tundralibs/compat/cli';

declare const items: string[];
declare function process(item: string): Promise<void>;

const bar = new ProgressBar({ total: items.length, label: 'Indexing' });
for (const item of items) {
  await process(item);
  bar.increment();
}
bar.complete('Done');
```

### Spinner

In TTY mode animates braille frames in place. In non-TTY mode `start()`
emits a single "label…" line (nothing if there's no label), and
`succeed()`/`fail()` each emit one final status line — no animation, no
✓/✗ symbol. `stop()` in non-TTY mode does neither: there's no in-place
frame to clear, so it just marks the spinner stopped and writes nothing.

```typescript ignore
const SPINNER_FRAMES_BRAILLE: readonly string[];
//   ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏']
const SPINNER_FRAMES_ASCII: readonly string[];
//   ['|','/','-','\\']

type SpinnerOptions = {
  label?: string;
  frames?: readonly string[]; // default SPINNER_FRAMES_BRAILLE
  intervalMs?: number; // default 80
  stream?: WritableLike;
  tty?: boolean;
};

class Spinner {
  constructor(options?: SpinnerOptions);
  readonly running: boolean;
  start(label?: string): void;
  tick(): void; // advance one frame manually (the timer drives this)
  setLabel(label: string): void;
  succeed(label?: string): void; // TTY: ✓ + label. Non-TTY: label only, no ✓
  fail(label?: string): void; // TTY: ✗ + label. Non-TTY: label only, no ✗
  stop(): void; // TTY: clears the line, no symbol. Non-TTY: no-op
}
```

> Same runtime requirement as `ProgressBar` — on runtimes without
> `node:process` (browsers, Workers without `nodejs_compat`) the default
> `stream` falls back to a no-op sink; pass your own `stream` or nothing
> renders.

For terminals that don't render Unicode well (legacy Windows cmd,
genuinely dumb terminals), opt into ASCII frames:

```typescript
import { Spinner, SPINNER_FRAMES_ASCII } from '@tundralibs/compat/cli';

const spin = new Spinner({ frames: SPINNER_FRAMES_ASCII });
```

**No auto-detection.** Picking between braille and ASCII based on
terminal heuristics (TERM, WT_SESSION, locale, …) tends to be wrong
in practice — opt-in keeps behavior predictable.

**Example:**

```typescript
import { Spinner } from '@tundralibs/compat/cli';

declare function connect(): Promise<void>;

const spin = new Spinner({ label: 'Connecting' });
spin.start();
try {
  await connect();
  spin.succeed('Connected');
} catch (err) {
  spin.fail(`Failed: ${(err as Error).message}`);
}
```

## Examples

### Wiring args + prompt + progress

```typescript
import { argv, isTTY, ProgressBar, prompt } from '@tundralibs/compat/cli';

declare function loadWork(host: string): Promise<string[]>;
declare function process(item: string): Promise<void>;

const opts = argv();
const concurrency = typeof opts.concurrency === 'number' ? opts.concurrency : 4;

const dbHost = await prompt('Database host', {
  default: typeof opts.host === 'string' ? opts.host : 'localhost',
});

const items = await loadWork(dbHost);
const bar = new ProgressBar({
  total: items.length,
  label: 'Migrating',
  tty: isTTY(),
});

await Promise.all(
  items.map((item) => process(item).then(() => bar.increment())),
);
bar.complete('Done');
```

### Falling back to non-interactive output

`isTTY()` lets the same binary work in a developer terminal _and_ in
CI without changing flags:

```typescript
import { isTTY, Spinner } from '@tundralibs/compat/cli';

declare function build(): Promise<void>;

if (isTTY()) {
  const spin = new Spinner({ label: 'Building' });
  spin.start();
  await build();
  spin.succeed('Built');
} else {
  console.log('Building...');
  await build();
  console.log('Done');
}
```

The `ProgressBar` and `Spinner` widgets already auto-degrade in
non-TTY mode — the explicit branch above is only useful when you
want different _content_, not just a different render.
