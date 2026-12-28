import type { BaseModule } from '../BaseModule.ts';

/** A class `ModuleManager.from` registers. */
export type ModuleClass =
  // deno-lint-ignore no-explicit-any
  & (abstract new (app: any) => BaseModule<any>)
  & {
    readonly module: string;
    /** The events the module emits, by name, each with a line of text. */
    readonly events?: Readonly<Record<string, string>>;
    /**
     * The events the module hears: the name of a public method to one event or
     * a list. An event is a full name, `name:*` for every event of that module,
     * or `*` for every event of every other registered module. The method is
     * called with the one `ModuleEvent`, once per event however many names cover
     * it. Annotate the table with `Hears` to have it checked by the compiler.
     *
     * `ModuleManager.from` reads it without building the module, so the method
     * has to be on the class: a field that holds a function is refused. A
     * subclass inherits the table; one with its own lists every event.
     */
    readonly hears?: Readonly<Record<string, string | readonly string[]>>;
  };
