/** The events of one module class under their full names. */
type EventsOfModule<M> = M extends {
  eventTypes?: infer E;
  name: infer N extends string;
} ? {
    [
      K in keyof E & string as K extends `${string}:${string}` ? never
        : `${N}:${K}`
    ]: E[K];
  }
  : never;

/** Turns a union of types into their intersection. */
type UnionToIntersection<U> = (
  U extends unknown ? (member: U) => void : never
) extends (all: infer I) => void ? I : never;

/**
 * The events of a module class, or of a union of them, keyed by
 * `name:event`. A class must declare `name` as a literal, e.g.
 * `readonly name = 'demo:Notes'`, or the keys widen to `string`. Event names
 * with a colon are left out.
 *
 * @typeParam M - A module class type, or a union of them.
 */
export type ModuleEventsOf<M> = UnionToIntersection<EventsOfModule<M>>;
