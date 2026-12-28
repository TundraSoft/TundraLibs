import { BaseModule } from '../BaseModule.ts';
import type { ModuleClass } from '../types/mod.ts';
import type { StubClass, StubEvent, StubMethods } from './types/mod.ts';

/**
 * A module class that stands in for `C` in a harness. Give `C` as a type
 * argument, from a type-only import: the real module is then not loaded.
 *
 * Only the own properties of `methods` are copied, so pass a plain object.
 * A method not given is not there: `call` refuses it with `METHOD_NOT_FOUND`,
 * and calling it on the instance is a `TypeError`, though it type-checks. The
 * same goes for events: one that is not listed can be neither emitted, nor
 * subscribed to, nor heard by another module, which throws `EVENT_NOT_FOUND`.
 * In the `replace` of a harness it has the events of the class it replaces, so
 * none need listing.
 *
 * @typeParam C - The class stood in for, as `typeof Quota`.
 * @param name - `C`'s `static module`.
 * @param methods - The methods the test needs, copied onto the instance.
 * @param events - The events the test emits or subscribes to by name, or that a
 *   module of the test hears.
 */
export function stub<C extends ModuleClass = never>(
  name: C['module'],
  methods: StubMethods<C>,
  events: readonly StubEvent<C>[] = [],
): StubClass<C> {
  class Stub extends BaseModule {
    public static readonly module: string = name;
    public static readonly events: Readonly<Record<string, string>> = Object
      .fromEntries(events.map((event) => [event, '']));

    public constructor(app: ConstructorParameters<typeof BaseModule>[0]) {
      super(app);
      Object.assign(this, methods);
    }
  }
  return Stub as unknown as StubClass<C>;
}
