/**
 * @fileoverview The TABLE entity type of the norm design file.
 * @module
 */
import type { DesignAudit } from './DesignAudit.ts';
import type { DesignEntityCommon } from './DesignEntityCommon.ts';
import type { DesignForeignKey } from './DesignForeignKey.ts';
import type { DesignHooks } from './DesignHooks.ts';
import type { DesignIndex } from './DesignIndex.ts';
import type { DesignTemporal } from './DesignTemporal.ts';

/** A TABLE entity (the default kind). */
export type DesignTableEntity = DesignEntityCommon & {
  readonly type?: 'TABLE';
  readonly dbSchema?: string;
  readonly renamedFrom?: string;
  readonly pk: readonly string[];
  readonly fk?: readonly DesignForeignKey[];
  readonly index?: readonly DesignIndex[];
  readonly unique?: readonly DesignIndex[];
  readonly insert?: readonly string[];
  readonly update?: readonly string[];
  readonly temporal?: DesignTemporal;
  readonly audit?: DesignAudit;
  readonly hooks?: DesignHooks;
};
