import { ModulesError } from './Base.ts';

/**
 * A mistake in the code that wires modules: a duplicate command, a module
 * that is not mounted, a scoped view scoped again. Never the user's doing.
 */
export class HostError extends ModulesError {
  /** @ignore */
  static override readonly errorName: string = 'HostError';
}
