/**
 * @fileoverview {@link use} — bind a module as a handler's argument.
 *
 * @module
 */

import { inject } from '@tundralibs/doctor';
import type { BaseModule, ModuleClass } from '@tundralibs/modulator';
import type { RapidBinder } from '../types/mod.ts';
import { ATTACHED } from './attached.ts';

/**
 * Bind `target` from the host given to `modules()`, already acting for this
 * request's caller. A request nobody signed in to, and every request of an
 * app without `app.auth()`, gets the module unscoped.
 *
 * It reads `ctx.auth`, so a route with `cache` that uses it is refused at
 * registration unless `auth()` is in the `cache.key`.
 *
 * @throws {UnregisteredVialError} At invocation, when `modules()` was not
 *   called on the app.
 *
 * @example
 * ```ts ignore
 * app.patch(
 *   '/products/:id:',
 *   { bind: [use(Products), param('id'), payload(Patch)] },
 *   async (products, id, patch) => ({ content: await products.edit(id, patch) }),
 * );
 * ```
 */
export function use<T extends BaseModule>(
  target: ModuleClass<T>,
): RapidBinder<T> {
  return {
    source: 'auth',
    validate: (identity) => inject(ATTACHED).scope(target, identity),
  };
}
