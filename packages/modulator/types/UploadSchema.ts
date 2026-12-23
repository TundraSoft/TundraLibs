/**
 * @fileoverview {@link ModuleUploadSchema} — what `upload()` returns.
 *
 * @module
 */

import type { ModuleSchema } from './Schema.ts';
import type { ModuleUpload } from './Upload.ts';
import type { ModuleUploadLimits } from './UploadLimits.ts';

/** An upload input, marked so a host and a transport can tell it from others. */
export type ModuleUploadSchema<
  T extends ModuleUpload | undefined = ModuleUpload | undefined,
> = ModuleSchema<T> & { readonly upload: ModuleUploadLimits };
