/**
 * @fileoverview {@link BaseModule}, the base class a module extends.
 *
 * @module
 */

import { emitterOf } from './emitter.ts';
import type { ModuleManager } from './ModuleManager.ts';

/**
 * `never` for an event name with a colon, the event being the last segment,
 * and for `*`, which subscribers use for every event of a module.
 */
type EventName<K> = K extends `${string}:${string}` | '*' ? never : K;

/** What follows the event name: nothing is needed for a payload of `void`. */
type Payload<D> = undefined extends D ? [data?: D] : [data: D];

/**
 * A module with an id and typed events. It declares its id once, on the class:
 * `public static readonly module = 'demo:Notes'`. Keep it `readonly`: one class
 * without it widens to `string` and turns off name checking for its whole
 * manager. The part after the last colon is the module name and
 * the part before it the namespace. It emits under short names, and the
 * {@link ModuleManager} that built it emits them as `name:event`; subscribe
 * with its `on`.
 *
 * A module that emits lists its events in `static events`: each name with a
 * line of text about it. The manager reads the table when it registers the
 * class, and an event that is not in it can be neither emitted nor subscribed
 * to. Annotated `Record<keyof E, string>`, it has to match `E`. At run time
 * names are matched ignoring case and reported as declared here.
 *
 * A module that reacts to the events of others lists them in `static hears`:
 * the name of a public method to one event or a list, typed with `Hears`. The
 * manager calls the method with each event, as it calls a listener.
 *
 * @typeParam E - Map of event names to payload types, `void` for an event
 *   without one. Without the map the module can emit nothing. `*` and a name
 *   with a colon cannot be emitted.
 *
 * @example
 * ```ts
 * type NotesEvents = { added: { id: string } };
 * class Notes extends BaseModule<NotesEvents> {
 *   public static readonly module = 'demo:Notes';
 *   public static readonly events: Record<keyof NotesEvents, string> = {
 *     added: 'A note was added',
 *   };
 *
 *   public add(id: string): void {
 *     this._emit('added', { id });
 *   }
 * }
 * ```
 */
export abstract class BaseModule<E extends object = Record<never, never>> {
  /**
   * Type only: carries `E`, from which {@link ModuleManager} types its events.
   * It never holds a value.
   */
  declare public readonly eventTypes?: E;

  /**
   * The manager that built this module, to reach other modules. Its type knows
   * no module names until the module lists those it calls, with type-only
   * imports: `declare protected readonly _app: ModuleManager<typeof Quota>;`.
   */
  protected readonly _app: ModuleManager<never>;

  /**
   * Keeps the manager as `_app`.
   *
   * @param app - The manager that builds the module.
   */
  // deno-lint-ignore no-explicit-any
  public constructor(app: ModuleManager<any>) {
    this._app = app;
  }

  /** The class's `static module`, e.g. `demo:Notes`. */
  public get name(): string {
    return (this.constructor as unknown as { readonly module: string }).module;
  }

  /** `name` before its last colon; `undefined` when it has none. */
  public get namespace(): string | undefined {
    const colon = this.name.lastIndexOf(':');
    return colon === -1 ? undefined : this.name.slice(0, colon);
  }

  /** `name` after its last colon. */
  public get moduleName(): string {
    return this.name.slice(this.name.lastIndexOf(':') + 1);
  }

  /**
   * Has the manager emit `event` as `name:event`, starting every listener at
   * once with the same {@link ModuleEvent}. A listener that throws or rejects is
   * reported and does not reach the module.
   *
   * @param data - The event's payload; left out when its type takes `undefined`.
   * @returns A promise that resolves when every listener, and an async
   *   {@link ModuleManager.onListenerError} handler told of an error, has
   *   settled. It never rejects, so it need not be awaited.
   * @throws {@link ModuleError} `INVALID_EVENT_NAME` for an event that is `*`
   *   or not a non-empty string without a colon, `EVENT_NOT_FOUND` for one that
   *   is not in the class's `static events`, and `MODULE_NOT_BUILT` from a
   *   module in its constructor or one no manager built.
   */
  protected _emit<K extends keyof E & string>(
    event: EventName<K>,
    ...data: Payload<E[K]>
  ): Promise<void> {
    return emitterOf(this._app, this).publish(this, event, data[0]);
  }

  /**
   * Like {@link BaseModule._emit}, but runs the listeners one after another,
   * awaiting each.
   *
   * @throws {@link ModuleError} As {@link BaseModule._emit} does.
   * @throws What a listener throws or rejects with; later listeners do not run.
   */
  protected async _emitSync<K extends keyof E & string>(
    event: EventName<K>,
    ...data: Payload<E[K]>
  ): Promise<this> {
    await emitterOf(this._app, this).publishSync(this, event, data[0]);
    return this;
  }
}
