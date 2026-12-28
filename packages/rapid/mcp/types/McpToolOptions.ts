/**
 * @fileoverview {@link McpToolOptions} — what a tool declares.
 *
 * @module
 */
import type { RapidSchema } from '../../types/mod.ts';
import type { McpToolAnnotations } from '../protocol/mod.ts';

/** What a tool declares. `I` is the input its handler gets. */
export type McpToolOptions<I = Record<string, never>> = {
  /** What the tool does and when to use it: what the model chooses by. */
  description: string;
  /** The name people see. */
  title?: string;
  /**
   * Checks the arguments, and is published through its `toJSONSchema()`, which
   * must describe an object. Without it the tool takes no arguments.
   */
  input?: RapidSchema<I>;
  /** Checks what the handler returns, and is published the same way. */
  output?: RapidSchema;
  annotations?: McpToolAnnotations;
  /** Who may run it, judged by `app.auth()`. Absent means public. */
  access?: string;
};
