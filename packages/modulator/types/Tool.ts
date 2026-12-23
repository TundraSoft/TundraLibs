/**
 * @fileoverview {@link ModuleTool} — a command described for an agent.
 *
 * @module
 */

/** One command as an agent tool, in the shape the Model Context Protocol lists. */
export type ModuleTool = {
  /** The command with every dot as `_`, `catalog_products_list`. */
  name: string;
  /** The access point's summary. */
  description: string;
  /** JSON schema of the input object. */
  inputSchema: Record<string, unknown>;
  annotations: {
    /** The command only reads. */
    readOnlyHint: boolean;
    /** The command removes something. */
    destructiveHint: boolean;
  };
};
