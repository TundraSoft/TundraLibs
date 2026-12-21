/**
 * @fileoverview The VIEW entity type of the norm design file.
 * @module
 */
import type { DesignCode } from './DesignCode.ts';
import type { DesignEntityCommon } from './DesignEntityCommon.ts';
import type { DesignForeignKey } from './DesignForeignKey.ts';
import type { DesignHooks } from './DesignHooks.ts';

/** A VIEW entity. Its foreign keys take no referential actions. */
export type DesignViewEntity = DesignEntityCommon & {
  readonly type: 'VIEW';
  readonly dbSchema?: string;
  /** An OQL SELECT as plain JSON, or code. */
  readonly query: Readonly<Record<string, unknown>> | DesignCode;
  readonly materialized?: true;
  readonly fk?: readonly Omit<DesignForeignKey, 'onDelete' | 'onUpdate'>[];
  readonly hooks?: Pick<DesignHooks, 'afterRead'>;
};
