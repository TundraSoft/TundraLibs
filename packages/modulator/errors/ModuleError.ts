import type { ModuleRefusalCategory } from '../types/mod.ts';
import { ModulesError } from './Base.ts';

/** Context carried by every {@link ModuleError}. */
export type ModuleErrorMeta = {
  category: ModuleRefusalCategory;
  /** The module's own code, `SKU_TAKEN`. */
  code: string;
  /** One message per input field. */
  fields?: Readonly<Record<string, string>>;
  /** Seconds until a retry makes sense. */
  retryAfter?: number;
};

/**
 * A module refusing a call. The message and `fields` are written for the
 * caller, so they must be safe to show.
 */
export class ModuleError extends ModulesError<ModuleErrorMeta> {
  /** @ignore */
  static override readonly errorName: string = 'ModuleError';

  /** Refuse with a `category`, the module's own `code` and a `message`. */
  constructor(
    category: ModuleRefusalCategory,
    code: string,
    message: string,
    options: Pick<ModuleErrorMeta, 'fields' | 'retryAfter'> = {},
  ) {
    super(message, { category, code, ...options });
  }

  /** Why it was refused. */
  public get category(): ModuleRefusalCategory {
    return this.context.category;
  }

  /** The module's own code. */
  public get code(): string {
    return this.context.code;
  }

  /** One message per input field, when the refusal is about input. */
  public get fields(): Readonly<Record<string, string>> | undefined {
    return this.context.fields;
  }

  /** Seconds until a retry makes sense. */
  public get retryAfter(): number | undefined {
    return this.context.retryAfter;
  }
}
