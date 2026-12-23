/**
 * @fileoverview Running a change inside the host's unit of work.
 *
 * @module
 */

import type { Frame, Unit } from './BaseModule.ts';
import type { ModuleUnitOfWork } from './types/mod.ts';

/**
 * Run `work` in a unit of `port`, or in the open one `frame` is already in.
 * What waits for the unit to be kept runs after it, and never when it is
 * undone.
 */
export async function inUnit<T>(
  port: ModuleUnitOfWork | undefined,
  frame: Frame,
  work: (frame: Frame) => Promise<T>,
): Promise<T> {
  if (port === undefined || frame.unit?.open) return await work(frame);
  const units: Unit[] = [];
  const close = () => {
    for (const unit of units) unit.open = false;
  };
  const result = await port.run((context) => {
    // Made anew each time: an adapter may run the work again after a conflict.
    close();
    const unit: Unit = { context, open: true, after: [] };
    units.push(unit);
    return work({ ...frame, unit });
  }).finally(close);
  const kept = units.at(-1);
  const waiting = kept?.after ?? [];
  if (kept !== undefined) kept.after = undefined;
  for (const act of waiting) await act();
  return result;
}
