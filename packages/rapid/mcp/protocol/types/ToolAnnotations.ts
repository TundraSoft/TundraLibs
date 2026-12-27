/**
 * @fileoverview {@link McpToolAnnotations} — hints about what a tool does.
 *
 * @module
 */

/** Hints a client may show or act on. They are not enforced: guard a tool with `access`. */
export type McpToolAnnotations = {
  title?: string;
  /** The tool changes nothing. */
  readOnlyHint?: boolean;
  /** The tool may delete or overwrite. Read only when `readOnlyHint` is not `true`. */
  destructiveHint?: boolean;
  /** Calling it again with the same input changes nothing more. */
  idempotentHint?: boolean;
  /** The tool reaches systems outside this application. */
  openWorldHint?: boolean;
};
