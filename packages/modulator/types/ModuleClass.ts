import type { BaseModule } from '../BaseModule.ts';

/** A class `ModuleManager.from` registers. */
export type ModuleClass =
  // deno-lint-ignore no-explicit-any
  & (abstract new (app: any) => BaseModule<any>)
  & {
    readonly module: string;
    /** The events the module emits, by name, each with a line of text. */
    readonly events?: Readonly<Record<string, string>>;
  };
