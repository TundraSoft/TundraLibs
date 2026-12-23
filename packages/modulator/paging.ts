/**
 * @fileoverview The standard paging input and the page sizes behind it.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import { HostError } from './errors/mod.ts';
import type {
  ModulePageSizes,
  ModulePaging,
  ModulePagingSchema,
  ModuleSchema,
} from './types/mod.ts';

const count = () =>
  Guardian.number().integer('Use a whole number').min(1, 'Start at 1');

const schemaFor = ({ size, maxSize }: Required<ModulePageSizes>) =>
  Guardian.object({
    page: count().optional(1),
    size: count().process((asked: number) => Math.min(asked, maxSize))
      .describe({ description: `More than ${maxSize} is served as ${maxSize}` })
      .optional(size),
  }).optional({ page: 1, size });

/** What applies when neither the module nor the host says. */
const SIZES = { size: 20, maxSize: 100 };

/**
 * The paging input of a list: `input: { window: paging() }`. The method
 * receives a page and a size, both filled: what the caller leaves out is page
 * 1 and the module's page size. A size above the module's maximum arrives as
 * the maximum, so answer with the `page` and `size` received.
 */
export const paging = (): ModulePagingSchema =>
  Object.assign(schemaFor(SIZES), { paging: true as const });

/** Whether an input was made by {@link paging}. */
export const isPaging = (
  schema: ModuleSchema,
): schema is ModulePagingSchema =>
  (schema as Partial<ModulePagingSchema>).paging === true;

/** The {@link paging} input with one module's sizes in it. */
export const pagingSchema = (
  sizes: Required<ModulePageSizes>,
): ModuleSchema<ModulePaging> => schemaFor(sizes);

/**
 * A module's page sizes: the host's, then the module's own, then the default.
 *
 * @throws {HostError} When they are not whole numbers with `size` at most
 *   `maxSize`.
 */
export function pageSizes(
  id: string,
  own: ModulePageSizes = {},
  host: ModulePageSizes = {},
): Required<ModulePageSizes> {
  const maxSize = host.maxSize ?? own.maxSize ?? SIZES.maxSize;
  const size = host.size ?? own.size ?? Math.min(SIZES.size, maxSize);
  if (
    !Number.isSafeInteger(size) || !Number.isSafeInteger(maxSize) ||
    size < 1 || size > maxSize
  ) {
    throw new HostError(
      `${id}: a page size of ${size} with a maximum of ${maxSize} cannot work`,
    );
  }
  return { size, maxSize };
}
