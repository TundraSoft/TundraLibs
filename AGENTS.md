# TundraLibs — agent guide

A monorepo of independent, cross-runtime TypeScript libraries (Deno + Bun +
Node.js), published to [JSR](https://jsr.io) under `@tundralibs`. This file is
the always-on baseline for any AI working **in** this repo. It is read
automatically by Claude Code, Cursor, and Codex (via `AGENTS.md`) and by GitHub
Copilot (via `.github/copilot-instructions.md`, which points here).

## Golden rules

- **Deno, Bun, Node, Cloudflare Workers, and the browser are all supported
  targets — every package must run on all five unless it explicitly documents
  otherwise.** Never use a runtime-only global directly; go through
  `@tundralibs/compat`. Keep code portable and imports side-effect-free so a
  package _loads_ cleanly on every target. "Supports all five" does **not**
  mean every capability runs on every runtime — raw TCP/UNIX sockets, the
  filesystem, `process`, and a port-listening HTTP server don't exist in the
  browser, and only the Fetch-style subset (plus a partial `nodejs_compat`
  builtin set) runs on Workers. It means: the package loads without error, and
  a capability the target lacks **degrades gracefully** — detect the runtime
  and reject with a clear, typed `UnsupportedRuntimeError`, never a raw
  `TypeError` on a missing builtin and never a silent wrong result. `compat`'s
  `runtime` (`isWorkers` / `isBrowser` / `detectRuntime`), `udpSocket`,
  `WebServer`, `file`, and `net` are the reference pattern. When a package
  genuinely cannot support a target, say so in its README and note which
  subpaths are affected — an undocumented break is a bug, not a scope choice.
- **One package per PR.** A change spanning packages needs the `multi-package`
  label and a clear reason. Conventional-commit PR titles (`feat(oql): …`,
  `docs(guardian): …`, `fix(compat): …`).
- **Never hand-edit versions or changelogs.** release-please owns them from
  conventional commits. `.release-please-manifest.json`,
  `release-please-config.json`, `.github/labeler.yml`, `.github/codecov.yml`,
  and the issue templates are **generated** by `deno task workspace:sync` — edit
  the generator (`.github/scripts/workspace.ts`), never the output.
- **Docs are shipped code and must be true.** README/`docs/*.md` travel in the
  JSR tarball to consumers. Every feature, behavior change, or breaking change
  must update `README.md`, relevant `docs/*.md` (check cross-doc anchors), and
  JSDoc — and flag breaking/migration impact in the PR description and squash
  commit message. Every `` ```ts `` block must compile (`deno check --doc-only`
  and `deno check --doc`); non-code blocks are tagged `` ```ts ignore ``.
  Examples use public specifiers (`@tundralibs/<pkg>`), never relative imports.
  Never document a capability the code does not have.
- **Verify, don't assert.** Before claiming a symbol/default/behavior, check it
  in source. This repo has been bitten repeatedly by confident-but-wrong claims.
- **No slop.** Every line you add — code, test, comment, or doc — must earn its
  place. Minimal diffs; no speculative abstractions, no filler prose, no
  restating what the type-checker already proves. Each task's instructions carry
  a concrete anti-slop rule (docs: a length budget; tests: a test must be able
  to fail; review: verify before reporting) — follow them.

## Commands

```bash
deno task test          # full suite (also: bun test packages/ , node --import tsx --test)
deno task check         # type-check every package barrel
deno task fmt           # format (check: deno fmt --check)
deno task lint          # lint
deno task workspace:add <Name>      # scaffold a package + regenerate config
deno task workspace:sync            # regenerate all generated files
```

Before opening or updating a PR, run tests across **all three local runtimes**
(Deno, Bun, and Node) plus the doc, bundle, and publish gates:

```bash
deno task fmt && deno task lint && deno task check && deno task test
bun test packages/<pkg> && node --import tsx --test 'packages/<pkg>/**/*.test.ts'
deno check --doc packages/<pkg>/mod.ts && deno check --doc-only packages/<pkg>/README.md packages/<pkg>/docs/*.md
deno task docs:links && deno task docs:wiki:check && deno task check:bundle && deno publish --dry-run --allow-dirty --config packages/<pkg>/deno.json
```

## Conventions

Coding standards live in [CONVENTIONS.md](CONVENTIONS.md) — read it before
writing new code. The load-bearing ones: privacy via `__`/`_` prefixes (not
`#`), one exported type per file under `types/`, errors under `errors/` extending
`BaseError`, module constants `UPPER_SNAKE_CASE`, imports through folder barrels.

## Task-specific instructions

When the task matches, read the matching file (Copilot auto-applies them via
`applyTo`; other tools: read them when the task calls for it):

| Task                                     | Read                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Writing/changing package source          | [.github/instructions/development.instructions.md](.github/instructions/development.instructions.md)       |
| Writing/editing docs or JSDoc            | [.github/instructions/documentation.instructions.md](.github/instructions/documentation.instructions.md)   |
| Writing/changing tests                   | [.github/instructions/testing.instructions.md](.github/instructions/testing.instructions.md)               |
| Reviewing a change or auditing a package | [.github/instructions/package-review.instructions.md](.github/instructions/package-review.instructions.md) |

Specialized subagent personas live in [.github/agents/](.github/agents/).

## Which package for which job

| Need                                                                                              | Package                                                                    |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| ORM / model layer over a schema                                                                   | `norm`                                                                     |
| Build a typed query, translate to SQL/Mongo                                                       | `oql`                                                                      |
| Connect/pool a database (SQL, Mongo, Redis, Memcached, edge HTTP)                                 | `drivers`                                                                  |
| HTTP router                                                                                       | `radrouter` · WebSocket RPC + pub/sub: `rpc` · REST client base: `restler` |
| Runtime shim (webserver, fetch, fs, net, runtime detect)                                          | `compat`                                                                   |
| Logging: `slogger` · tracing: `tracer` · metrics: `metro-man` · request-scoped context: `ambient` |                                                                            |
| Validation                                                                                        | `guardian` · schema at API boundaries                                      |
| Auth (bitmask authz + JWT/OAuth)                                                                  | `pact` · crypto primitives: `crypt`                                        |
| IDs (NanoID/CUID/ULID/ObjectID)                                                                   | `id` · caching: `cacher` · cron: `cronus` · DI: `doctor`                   |
| Options+Events base, BaseError, config/env/memoize/IP helpers                                     | `utils`                                                                    |
