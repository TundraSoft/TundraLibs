/**
 * @fileoverview {@link fakeUnitOfWork} — a unit of work without a database.
 *
 * @module
 */

import type { ModuleFakeUnitOfWork } from '../types/mod.ts';

/**
 * A unit of work for tests. Give it `snapshot` to have an in-memory store
 * undone: it is called when a unit begins and returns what puts the store
 * back.
 *
 * @example
 * ```ts
 * const notes = new Map<string, string>();
 * const unitOfWork = fakeUnitOfWork(() => {
 *   const before = [...notes];
 *   return () => {
 *     notes.clear();
 *     for (const [id, note] of before) notes.set(id, note);
 *   };
 * });
 * ```
 */
export function fakeUnitOfWork(
  snapshot: () => () => void = () => () => {},
): ModuleFakeUnitOfWork {
  const log: ('kept' | 'undone')[] = [];
  return {
    log,
    run: async (work) => {
      const undo = snapshot();
      try {
        const result = await work(undefined);
        log.push('kept');
        return result;
      } catch (error) {
        undo();
        log.push('undone');
        throw error;
      }
    },
  };
}
