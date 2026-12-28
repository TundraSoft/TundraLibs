/**
 * @fileoverview {@link McpTool} — a tool as `tools/list` publishes it.
 *
 * @module
 */
import type { McpToolAnnotations } from './ToolAnnotations.ts';

/** A tool as the newest supported protocol version publishes it. */
export type McpTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
};
