/**
 * @fileoverview The QUERY entity type of the norm design file.
 * @module
 */
import type { DesignCode } from './DesignCode.ts';
import type { DesignEntityCommon } from './DesignEntityCommon.ts';
import type { DesignHooks } from './DesignHooks.ts';

/** A QUERY entity: a client-side stored SELECT. */
export type DesignQueryEntity = DesignEntityCommon & {
  readonly type: 'QUERY';
  /** An OQL SELECT as plain JSON, or code. */
  readonly query: Readonly<Record<string, unknown>> | DesignCode;
  readonly hooks?: Pick<DesignHooks, 'afterRead'>;
};
