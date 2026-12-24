import type { EventCallback } from '@tundralibs/utils';
import type { ModuleClass } from './ModuleClass.ts';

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

/** One event of `E`: its bare name and what it was emitted with. */
type Heard<E> = {
  [K in keyof E]: {
    readonly event: K;
    readonly args: E[K] extends EventCallback ? Parameters<E[K]> : never;
  };
}[keyof E];

/** The listener of `event`, of `*` for a catch-all, in the events `E`. */
type Listener<E, Event> = Event extends '*' ? (heard: Heard<E>) => unknown
  : Event extends keyof E ? Extract<E[Event], EventCallback>
  : never;

/**
 * What a manager of the classes `C` can be subscribed to: full event name to
 * listener, `name:*` included. Any name when a class of `C` has no literal
 * `static module`.
 */
export type EventsOf<C extends ModuleClass> = string extends C['module']
  ? Record<string, EventCallback>
  // A listener is looked up from its name, one at a time. Intersecting the event
  // maps of all classes instead fails with TS2590 in a larger application.
  : {
    [K in Names<ByModule<C>>]: Split<K> extends
      [infer M extends keyof ByModule<C>, infer Event]
      ? Listener<ByModule<C>[M], Event>
      : never;
  };
