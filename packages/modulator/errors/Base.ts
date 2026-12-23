import { BaseError } from '@tundralibs/utils/BaseError';

/** Base of every error this package throws. */
export class ModulesError<
  M extends Record<string, unknown> = Record<string, unknown>,
> extends BaseError<M> {
  /** @ignore */
  static override readonly errorName: string = 'ModulesError';
}
