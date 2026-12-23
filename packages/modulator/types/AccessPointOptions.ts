/**
 * @fileoverview {@link ModuleAccessPointOptions} — what `@AccessPoint` takes.
 *
 * @module
 */

import type { ModuleOutput } from './Output.ts';
import type { ModuleSchema } from './Schema.ts';

/** The description of one access point. */
export type ModuleAccessPointOptions<
  I extends Record<string, ModuleSchema> = Record<string, ModuleSchema>,
  O = unknown,
> = {
  /** The stable public name, `catalog.products.create`. Unique in a host. */
  readonly command: string;
  /** What the caller must hold. Give this or `open`. */
  readonly permission?: string;
  /**
   * Anyone may call, with or without a caller. A host refuses to start with
   * an access point that has neither `permission` nor `open`, unless it was
   * created with `requirePermission: false`.
   */
  readonly open?: true;
  /** `change` and `remove` run in the host's unit of work. */
  readonly effect: 'read' | 'change' | 'remove';
  readonly summary: string;
  /** One schema per positional parameter, in the method's order. */
  readonly input: I;
  readonly output: ModuleOutput<O>;
  /**
   * What to do with a field, at any depth, that `input` does not declare.
   * `ignore` drops it: for a sender you do not control, such as a webhook.
   * @default 'refuse'
   */
  readonly extraFields?: 'refuse' | 'ignore';
  /**
   * Leave this out of the command line and the agent tools, which then
   * neither list nor run it. `host.command()` and a route still do.
   */
  readonly unlisted?: true;
};
