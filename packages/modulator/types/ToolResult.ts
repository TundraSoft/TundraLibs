/**
 * @fileoverview {@link ModuleToolResult} — what `callTool` answers.
 *
 * @module
 */

import type { ModuleToolContent } from './ToolContent.ts';

/** A tool's answer. */
export type ModuleToolResult = {
  content: ModuleToolContent[];
  /** The module refused; `content` says why, for the agent to correct. */
  isError?: true;
};
