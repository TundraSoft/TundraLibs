/**
 * @fileoverview {@link runCli} — run one command from an argument list.
 *
 * @module
 */

import { args as processArgs } from '@tundralibs/compat/cli';
import { FileOperationError } from '@tundralibs/compat/file';
import { RUNTIME, type Runtime } from '@tundralibs/compat/runtime';
import { ModuleError } from '../errors/mod.ts';
import type { ModuleHost } from '../Host.ts';
import { refuseRuntime } from '../runtime.ts';
import type {
  ModuleCliIo,
  ModuleCliOptions,
  ModulePointSpec,
} from '../types/mod.ts';
import { type Flag, flagsOf, readLine, UsageError } from './flags.ts';
import { helpFor, helpForAll } from './help.ts';
import { nearest } from './nearest.ts';
import { writeResult } from './output.ts';
import { processIo } from './processIo.ts';

const HAS_PROCESS: readonly Runtime[] = ['DENO', 'BUN', 'NODE'];

/** The refusal, one line per field, each named by its flag. */
function tell(error: ModuleError, flags: readonly Flag[], io: ModuleCliIo) {
  io.err(error.message);
  for (const [field, problem] of Object.entries(error.fields ?? {})) {
    // The host names a field by its place inside an object, or by all of it.
    const inside = flags.filter(({ path }) => path[1] === field);
    const flag = flags.find(({ path }) => path.join('.') === field) ??
      (inside.length === 1 ? inside[0] : undefined);
    io.err(`  ${flag === undefined ? field : `--${flag.name}`}: ${problem}`);
  }
  if (error.retryAfter !== undefined) {
    io.err(`  Try again in ${Math.ceil(error.retryAfter)} seconds`);
  }
}

/**
 * Run the command the argument list names, and return the exit code: 0 when
 * it worked, 1 when the module refused, a file could not be written or the
 * question was answered no, 2 when the command line itself is wrong. The host
 * is used as it is; start and stop it yourself.
 *
 * Flags come from the command's inputs, and an object input gives one flag
 * per property. `--help` describes them. A `remove` command asks first unless
 * `--yes` is given, and refuses when there is no terminal to ask on. A `file`
 * or a `stream` goes to standard output or to `--output <path>`; rows are
 * written as one JSON value per line.
 *
 * @throws {UnsupportedRuntimeError} On Cloudflare Workers and in a browser,
 *   which have no arguments, terminal or files.
 * @throws Whatever a command throws that is no `ModuleError`: a fault in the
 *   module is not turned into a message.
 *
 * @example
 * ```ts ignore
 * await host.start();
 * const code = await runCli(host, { caller: SYSTEM, name: 'catalog' });
 * await host.stop();
 * exit(code);
 * ```
 */
export async function runCli(
  host: ModuleHost,
  options: ModuleCliOptions = {},
): Promise<number> {
  return await runOn(RUNTIME, host, options);
}

/** {@link runCli} on a stated runtime. */
export async function runOn(
  runtime: Runtime,
  host: ModuleHost,
  { args = processArgs(), caller, name = 'run', io: given }: ModuleCliOptions,
): Promise<number> {
  if (!HAS_PROCESS.includes(runtime)) {
    await refuseRuntime(
      'runCli',
      runtime,
      'it has no arguments, terminal or files',
    );
  }
  const io = { ...processIo, ...given };
  const points = host.spec().modules.flatMap(({ points }) => points)
    .filter(({ unlisted }) => !unlisted);
  const [command, ...rest] = args;
  if (command === undefined || command === 'help' || command === '--help') {
    const mine = points.filter(({ command }) => host.allows(command, caller));
    await io.out(`${helpForAll(name, mine)}\n`);
    return command === undefined ? 2 : 0;
  }
  const point = points.find((point) => point.command === command);
  if (point === undefined) {
    const meant = nearest(command, points.map(({ command }) => command));
    io.err(
      `There is no command '${command}'` +
        (meant === undefined ? '' : `. Did you mean ${meant}?`),
    );
    return 2;
  }
  return await runPoint(point, rest, { host, caller, name, io });
}

async function runPoint(
  point: ModulePointSpec,
  args: readonly string[],
  { host, caller, name, io }: {
    host: ModuleHost;
    caller: ModuleCliOptions['caller'];
    name: string;
    io: ModuleCliIo;
  },
): Promise<number> {
  const { command, summary, effect, output } = point;
  const flags = flagsOf(point);
  try {
    const line = await readLine(point, flags, args);
    if (line.help) {
      await io.out(`${helpFor(name, point, flags)}\n`);
      return 0;
    }
    // Refused by the host below, without a question first.
    const asks = effect === 'remove' && !line.yes &&
      host.allows(command, caller);
    if (asks) {
      const answer = await io.confirm(`${summary} (${command}). Go on?`);
      if (answer === undefined) {
        throw new UsageError(`${command} removes something: add --yes`);
      }
      if (!answer) return 1;
    }
    const result = await host.command(command, line.input, caller);
    await writeResult(output.kind, result, line.output, io);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      return 2;
    }
    if (error instanceof ModuleError) tell(error, flags, io);
    else if (error instanceof FileOperationError) io.err(error.message);
    else throw error;
    return 1;
  }
}
