/**
 * @fileoverview {@link modules} — attach a module host to an app.
 *
 * @module
 */

import type { ModuleCaller, ModuleHost } from '@tundralibs/modulator';
import type { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidContextState } from '../types/mod.ts';
import { ATTACHED } from './attached.ts';
import {
  moduleErrors,
  type ModuleErrorsOptions,
  moduleRefusal,
} from './moduleErrors.ts';
import { moduleReply } from './moduleReply.ts';

/** Options for {@link modules}. */
export type ModulesOptions = ModuleErrorsOptions & {
  /**
   * The caller a signed-in identity stands for: what the app's
   * `authenticate` returned. `undefined` leaves the module unscoped. A
   * caller without an `app` gets the app's name.
   * @default takes `id`, `permissions`, `app`, `tenant`, `locale` and
   *   `timeZone` from the identity, and fails the request (RAPID_CONFIG) when
   *   it has no `id` or `permissions`
   */
  caller?: (identity: Record<string, unknown>) => ModuleCaller | undefined;
};

const PLACE = ['app', 'tenant', 'locale', 'timeZone'] as const;

/** The default `caller`: only the known keys, never a whole session. */
const callerOf = (identity: Record<string, unknown>): ModuleCaller => {
  const { id, permissions } = identity;
  if (typeof id !== 'string' || !Array.isArray(permissions)) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'what `authenticate` returned has no text `id` and `permissions` list, so it is no module caller. Add them, or pass { caller } to modules() or routes() to build one',
    });
  }
  return {
    id,
    permissions,
    ...Object.fromEntries(
      PLACE.filter((key) => typeof identity[key] === 'string')
        .map((key) => [key, identity[key]]),
    ),
  };
};

/** Everything {@link modules} does except starting the host. */
export function attach<S extends RapidContextState>(
  app: Application<S>,
  host: ModuleHost,
  options: ModulesOptions,
): void {
  if (app.container.has(ATTACHED)) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'modules(): this app already has a module host. Put every module in one createHost(), and attach it once',
    });
  }
  const toCaller = options.caller ?? callerOf;
  const caller = (identity: unknown): ModuleCaller | undefined => {
    if (identity === undefined) return undefined;
    const made = toCaller(identity as Record<string, unknown>);
    return made && { ...made, app: made.app ?? app.option('name') };
  };
  app.container.stock(ATTACHED, {
    host,
    callerOf: caller,
    scope: (target, identity) => {
      const module = host.get(target);
      const acting = caller(identity);
      return acting === undefined ? module : module.as(acting);
    },
  });
  app.use(moduleErrors(options));
  app.adaptError(moduleRefusal);
  app.adaptReply(moduleReply);
  // Before the app's own hooks: a job or a `_stop` may still use what they close.
  app.onStop(() => host.stop(), { first: true });
}

/**
 * Attach `host` to `app`: start it now and stop it after the app has
 * drained and before the app's other `onStop` hooks, serve `use(Module)` binders from it, and install
 * {@link moduleErrors} and {@link moduleReply}. Call it before the app's own
 * `app.use()`, so that middleware sees rapid's errors.
 *
 * @throws {RapidError} RAPID_CONFIG when the app already has a host.
 * @throws whatever a module's `_start` throws.
 */
export async function modules<S extends RapidContextState>(
  app: Application<S>,
  host: ModuleHost,
  options: ModulesOptions = {},
): Promise<void> {
  attach(app, host, options);
  await host.start();
}
