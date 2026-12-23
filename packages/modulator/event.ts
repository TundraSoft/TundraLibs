/**
 * @fileoverview {@link event} — declare a typed event.
 *
 * @module
 */

import type { ModuleEvent, ModuleSchema } from './types/mod.ts';

/**
 * Declare an event. `schema` types the payload and documents it in the
 * spec; the payload is not validated when emitted.
 */
export const event = <T>(
  name: string,
  schema: ModuleSchema<T>,
): ModuleEvent<T> => ({ name, schema });
