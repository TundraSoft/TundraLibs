/**
 * @fileoverview The system caller, the permission rule, and the sealing
 * that keeps a caller from being changed after a module took it.
 *
 * @module
 */

import { HostError } from './errors/mod.ts';
import type { ModuleCaller, ModulePlace } from './types/mod.ts';

/**
 * The caller of every job. It holds every permission by being this very
 * object: a copy, or another caller whose id is `system`, holds none.
 */
export const SYSTEM: ModuleCaller = Object.freeze({
  id: 'system',
  permissions: Object.freeze([]),
});

const sealed = new WeakSet<ModuleCaller>([SYSTEM]);
const systems = new WeakSet<ModuleCaller>([SYSTEM]);

/** Whether `caller` holds every permission. */
export const _isSystem = (caller: ModuleCaller): boolean => systems.has(caller);

/**
 * `SYSTEM` in the place of `caller`: every permission, but still in the
 * caller's app, tenant, language and time zone.
 */
export function _systemFor(
  caller: ModuleCaller | ModulePlace | undefined,
): ModuleCaller {
  if (caller === undefined) return SYSTEM;
  if (systems.has(caller as ModuleCaller)) return caller as ModuleCaller;
  const { id: _id, permissions: _permissions, ...place } =
    caller as ModuleCaller;
  const raised = Object.freeze({ ...place, ...SYSTEM });
  systems.add(raised);
  sealed.add(raised);
  return raised;
}

/**
 * {@link SYSTEM} in one place: it holds every permission and carries the
 * tenant and the app it acts for. For scripts, a command line and tests;
 * inside a module use `askAsSystem(target, place)`.
 *
 * @example
 * ```ts
 * const cli = systemCaller({ app: 'cli', tenant: 'north' });
 * ```
 */
export const systemCaller = (place: ModulePlace): ModuleCaller =>
  _systemFor({ ...place });

/**
 * A frozen copy, so a later change to the app's object changes no rights.
 *
 * @throws {HostError} When `caller` has no `id` or no `permissions` list.
 */
export function _seal(caller: ModuleCaller): ModuleCaller {
  if (sealed.has(caller)) return caller;
  if (
    typeof caller?.id !== 'string' || caller.id === '' ||
    !Array.isArray(caller.permissions)
  ) {
    throw new HostError('A caller needs an id and a list of permissions');
  }
  const copy = Object.freeze({
    ...caller,
    permissions: Object.freeze([...caller.permissions]),
  });
  sealed.add(copy);
  return copy;
}

/** Whether `caller` holds `permission`. A system caller holds every one. */
export function permits(caller: ModuleCaller, permission: string): boolean {
  return systems.has(caller) || caller.permissions.includes(permission);
}
