/** The events of one module class under their full names. */
type EventsOfModule<M> = M extends {
  eventTypes?: infer E;
  namespace: infer N extends string;
  name: infer L extends string;
} ? { [K in keyof E & string as `${N}:${L}:${K}`]: E[K] }
  : never;

/** Turns a union of types into their intersection. */
type UnionToIntersection<U> = (
  U extends unknown ? (member: U) => void : never
) extends (all: infer I) => void ? I : never;

/**
 * The events of a module class, or of a union of them, keyed by
 * `namespace:name:event`. A class must declare `namespace` and `name` as
 * literals, e.g. `readonly namespace = 'demo'`, or the keys widen to `string`.
 *
 * @typeParam M - A module class type, or a union of them.
 */
export type ModuleEventsOf<M> = UnionToIntersection<EventsOfModule<M>>;
