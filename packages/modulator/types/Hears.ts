import type { EventsOf } from './EventsOf.ts';
import type { MethodName } from './MethodName.ts';
import type { ModuleClass } from './ModuleClass.ts';
import type { ModuleEvent } from './ModuleEvent.ts';

/** The events of `C` that `F` can take, and `*` when it can take any event. */
type Heard<F, C extends ModuleClass> = F extends (event: ModuleEvent) => unknown
  ? (keyof EventsOf<C> & string) | '*'
  // Only a method that can take some event is compared with each event of `C`,
  // which every method of every module otherwise is in a larger application.
  // deno-lint-ignore no-explicit-any
  : F extends (event: ModuleEvent<any, any>) => unknown ? {
      [E in keyof EventsOf<C> & string]: F extends EventsOf<C>[E] ? E : never;
    }[keyof EventsOf<C> & string]
  : never;

/**
 * The type of a `static hears`: each public method of `M` to the events it can
 * hear, one or a list. It takes the names that `on` takes for the classes `C`,
 * and `*`. A method can hear the events it could be a listener of: without a
 * parameter that is any, and `*` needs one that takes every {@link ModuleEvent}.
 *
 * A field that holds a function and a getter that returns one type-check too,
 * but `ModuleManager.from` refuses them. For a method its parent has, the table
 * of a subclass can name only events of the parent's `C`.
 *
 * @typeParam M - The module that hears, as its instance type: `Stats`.
 * @typeParam C - The classes it hears, as `typeof Notes | typeof Quota`, from
 *   type-only imports; `never` for a table with only `*`.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule<{ added: { id: string } }> {
 *   public static readonly module = 'demo:Notes';
 *   public static readonly events = { added: 'A note was added' };
 * }
 * class Stats extends BaseModule {
 *   public static readonly module = 'demo:Stats';
 *   public static readonly hears: Hears<Stats, typeof Notes> = {
 *     onAdded: 'demo:Notes:added',
 *   };
 *
 *   public onAdded({ data }: ModuleEvent<string, { id: string }>): void {
 *     console.log(data.id);
 *   }
 * }
 * ```
 */
export type Hears<M, C extends ModuleClass> =
  // Without a method the table is empty: `{}` would take any key.
  [MethodName<M>] extends [never] ? Record<string, never>
    : {
      readonly [K in MethodName<M>]?:
        | Heard<M[K], C>
        | readonly Heard<M[K], C>[];
    };
