/**
 * @fileoverview What an access point can answer with. The compiler checks
 * the method against it and the spec describes it; the answer itself is not
 * validated at run time.
 *
 * @module
 */

import type {
  ModuleFile,
  ModuleLink,
  ModuleOutput,
  ModulePage,
  ModuleSchema,
  ModuleStream,
} from './types/mod.ts';

/** One value. */
export const one = <T>(schema: ModuleSchema<T>): ModuleOutput<T> => ({
  kind: 'one',
  schema,
});

/** A complete, short list; `schema` describes one row. */
export const many = <T>(
  schema: ModuleSchema<T>,
): ModuleOutput<readonly T[]> => ({ kind: 'many', schema });

/** One page of a longer list; `schema` describes one row. */
export const page = <T>(
  schema: ModuleSchema<T>,
): ModuleOutput<ModulePage<T>> => ({ kind: 'page', schema });

/** Every row of a long list, one at a time; `schema` describes one row. */
export const stream = <T>(
  schema: ModuleSchema<T>,
): ModuleOutput<ModuleStream<T>> => ({ kind: 'stream', schema });

/** A file to save. */
export const file = (): ModuleOutput<ModuleFile> => ({ kind: 'file' });

/** The address of a file that outside storage holds. */
export const link = (): ModuleOutput<ModuleLink> => ({ kind: 'link' });

/** No answer beyond having worked. */
export const nothing = (): ModuleOutput<void> => ({ kind: 'nothing' });
