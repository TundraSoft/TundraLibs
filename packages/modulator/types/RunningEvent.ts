/** An emit with listeners still running. */
export type RunningEvent = {
  /** The full name, `name:event`. */
  readonly event: string;
  /** `Date.now()` at the emit. */
  readonly since: number;
  /** How many of its listeners have not settled. */
  readonly pending: number;
};
