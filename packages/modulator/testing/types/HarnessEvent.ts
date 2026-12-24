/** An event a module of a harness emitted. */
export type HarnessEvent = {
  /** The full name, `name:event`. */
  readonly name: string;
  /** What the module emitted it with. */
  readonly args: readonly unknown[];
};
