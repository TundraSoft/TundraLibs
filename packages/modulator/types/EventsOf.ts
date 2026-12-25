import type { ModuleClass } from './ModuleClass.ts';
import type { ModuleEvent } from './ModuleEvent.ts';

/** The events in `E` a module can emit. */
type Emitted<E> = {
  [
    K in keyof E & string as K extends `${string}:${string}` | '*' ? never : K
  ]: E[K];
};

/** Module name to the events that module can emit. */
type ByModule<C extends ModuleClass> = {
  [K in C as K['module']]: InstanceType<K> extends { eventTypes?: infer E }
    ? Emitted<E>
    : never;
};

/** `name:event` for each event in `M`, and `name:*` for a module with any. */
type Names<M> = {
  [N in keyof M & string]: [keyof M[N]] extends [never] ? never
    : `${N}:${(keyof M[N] & string) | '*'}`;
}[keyof M & string];

/** `[module, event]`: `K` split at its last colon, as at run time. */
type Split<K, Before extends string = ''> = K extends
  `${infer Head}:${infer Tail}`
  ? Tail extends `${string}:${string}` ? Split<Tail, `${Before}${Head}:`>
  : [`${Before}${Head}`, Tail]
  : never;

/** Any one event of the module `N`, whose events are `E`. */
type AnyOf<N extends string, E> = {
  [K in keyof E & string]-?: ModuleEvent<`${N}:${K}`, E[K]>;
}[keyof E & string];

/** The listener of `Event`, of `*` for a catch-all, of the module `N`. */
type Listener<N extends string, E, Event> = Event extends '*'
  ? (event: AnyOf<N, E>) => unknown
  : Event extends keyof E & string
    ? (event: ModuleEvent<`${N}:${Event}`, E[Event]>) => unknown
  : never;

/**
 * `L` itself. It tells the compiler that `L` is a listener while `C` is still
 * a type parameter, without which a manager of a generic `C` could not be held
 * as a `ModuleManager<ModuleClass>`.
 */
// deno-lint-ignore no-explicit-any
type AsListener<L> = L extends infer F extends (event: any) => unknown ? F
  : never;

/**
 * What a manager of the classes `C` can be subscribed to: full event name to
 * listener, `name:*` included. Any name when a class of `C` has no literal
 * `static module`.
 */
export type EventsOf<C extends ModuleClass> = string extends C['module']
  ? Record<string, (event: ModuleEvent) => unknown>
  // A listener is looked up from its name, one at a time. Intersecting the event
  // maps of all classes instead fails with TS2590 in a larger application.
  : {
    [K in Names<ByModule<C>>]: Split<K> extends
      [infer M extends keyof ByModule<C> & string, infer Event]
      ? AsListener<Listener<M, ByModule<C>[M], Event>>
      : never;
  };
