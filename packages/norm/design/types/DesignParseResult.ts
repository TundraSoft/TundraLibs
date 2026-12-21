/**
 * @fileoverview The result type of `parseDesign`.
 * @module
 */
import type { Design } from './Design.ts';
import type { DesignIssue } from './DesignIssue.ts';

/** `design` is present when no issue is an error. */
export type DesignParseResult = {
  readonly design?: Design;
  readonly issues: DesignIssue[];
};
