/**
 * @fileoverview `@tundralibs/modulator/cli` — run a host's commands from an
 * argument list. Deno, Bun and Node.js only; it loads elsewhere, and
 * `runCli` rejects with `UnsupportedRuntimeError`.
 *
 * @module
 */

export { runCli } from './runCli.ts';
export type { ModuleCliIo, ModuleCliOptions } from '../types/mod.ts';
