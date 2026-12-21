/**
 * @fileoverview The entity union of the norm design file.
 * @module
 */
import type { DesignQueryEntity } from './DesignQueryEntity.ts';
import type { DesignTableEntity } from './DesignTableEntity.ts';
import type { DesignViewEntity } from './DesignViewEntity.ts';

/** One entity, discriminated by `type` (`'TABLE'` when absent). */
export type DesignEntity =
  | DesignTableEntity
  | DesignViewEntity
  | DesignQueryEntity;
