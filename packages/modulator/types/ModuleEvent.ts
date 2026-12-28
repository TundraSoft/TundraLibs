/**
 * One emit, as every listener of it gets it. The object is frozen; `data` is
 * the emitted value itself and is not.
 *
 * @typeParam N - The full event name.
 * @typeParam D - The payload.
 */
export type ModuleEvent<N extends string = string, D = unknown> = {
  /** The full name, `name:event`, also for a listener of `name:*`. */
  readonly name: N;
  /** What the module emitted; `undefined` for an event without a payload. */
  readonly data: D;
  /** `Date.now()` at the emit. */
  readonly timestamp: number;
};
