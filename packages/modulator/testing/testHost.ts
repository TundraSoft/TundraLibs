/**
 * @fileoverview {@link testHost} — a host for one test.
 *
 * @module
 */

import { Doctor } from '@tundralibs/doctor';
import { createHost } from '../Host.ts';
import type {
  ModuleEmittedEvent,
  ModuleFailure,
  ModuleTestHost,
  ModuleTestHostOptions,
} from '../types/mod.ts';

/**
 * Mount `modules` with `ports`, acting for `caller`, and record every event
 * and every failure. It takes the other options of `createHost` as well, and
 * does not start the host.
 *
 * @throws {HostError} As `createHost` does.
 */
export function testHost(
  { ports, caller, onFailure, ...options }: ModuleTestHostOptions,
): ModuleTestHost {
  const container = Doctor.createContainer();
  ports?.(container);
  const failures: ModuleFailure[] = [];
  const events: ModuleEmittedEvent[] = [];
  const host = createHost({
    ...options,
    container,
    onFailure: (failure) => {
      failures.push(failure);
      onFailure?.(failure);
    },
  });
  host.onEvent((event) => events.push(event));
  return {
    host,
    get: (target) => {
      const module = host.get(target);
      return caller === undefined ? module : module.as(caller);
    },
    command: (name, input) => host.command(name, input, caller),
    events,
    failures,
  };
}
