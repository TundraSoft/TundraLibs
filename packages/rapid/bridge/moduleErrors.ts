/**
 * @fileoverview {@link moduleErrors} — a module's refusal as rapid's answer.
 *
 * @module
 */

import type { ModuleError, ModuleRefusalCategory } from '@tundralibs/modulator';
import type { HTTPContext } from '../context/mod.ts';
import {
  asValidationError,
  RapidError,
  type RapidErrorCode,
} from '../errors/mod.ts';
import type {
  RapidContextResponse,
  RapidFormError,
  RapidMiddleware,
} from '../types/mod.ts';
import { formState } from '../ui/formState.ts';
import { represent } from '../ui/represent.ts';
import { isSwap } from '../utils/mod.ts';

/** Options for {@link moduleErrors}. */
export type ModuleErrorsOptions = {
  /**
   * Form fields never sent back when a form is redrawn, `['password']`.
   * @default [] — every submitted text field is sent back
   */
  omit?: readonly string[];
};

const CODES: Readonly<Record<ModuleRefusalCategory, RapidErrorCode>> = {
  INVALID: 'RAPID_VALIDATION_FAILED',
  UNPROVEN: 'RAPID_UNAUTHENTICATED',
  FORBIDDEN: 'RAPID_ACCESS_DENIED',
  NOT_FOUND: 'RAPID_NOT_FOUND',
  CONFLICT: 'RAPID_CONFLICT',
  LIMITED: 'RAPID_RATE_LIMITED',
};

/** By shape, not `instanceof`: an app can hold two copies of a package. */
const isModuleError = (error: unknown): error is ModuleError =>
  error instanceof Error && error.name === 'ModuleError' &&
  Object.hasOwn(CODES, (error as Partial<ModuleError>).category ?? '');

const translate = (error: ModuleError): RapidError =>
  new RapidError(CODES[error.category], {
    message: error.message,
    details: {
      code: error.code,
      ...(error.fields === undefined ? {} : { fields: error.fields }),
    },
    cause: error,
  });

/**
 * A `ModuleError` as rapid's own error, `undefined` for any other: what
 * `app.adaptError` takes, for a refusal no middleware sees (a composed part).
 */
export const moduleRefusal = (error: unknown): RapidError | undefined =>
  isModuleError(error) ? translate(error) : undefined;

/**
 * Middleware that turns a thrown `ModuleError` into rapid's own error:
 * INVALID 400, UNPROVEN 401, FORBIDDEN 403, NOT_FOUND 404, CONFLICT 409,
 * LIMITED 429 with `retry-after`. The module's code and field problems are
 * kept in `details`.
 *
 * When a form posted to a templated route is refused with field problems and
 * the route would have answered HTML, the route's own template is rendered
 * again instead, with a {@link RapidFormError} (status 200, as with
 * `formState()`). A `payload(Schema)` failure on such a route is treated the
 * same way.
 */
export function moduleErrors(
  options: ModuleErrorsOptions = {},
): RapidMiddleware {
  return async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      const refusal = isModuleError(error)
        ? translate(error)
        : asValidationError(error) ?? error;
      if (ctx.type === 'HTTP' && refusal instanceof RapidError) {
        const form = await redraw(ctx, refusal, options.omit);
        if (form !== undefined) {
          ctx.response = form;
          return;
        }
        if (isModuleError(error) && error.retryAfter !== undefined) {
          ctx.setHeader('retry-after', String(Math.ceil(error.retryAfter)));
        }
      }
      throw refusal;
    }
  };
}

/** The refused form through the route's template, or `undefined` when this is no such request. */
async function redraw(
  ctx: HTTPContext,
  refusal: RapidError,
  omit: readonly string[] | undefined,
): Promise<RapidContextResponse | undefined> {
  const template = ctx.routeTemplate;
  const { code, fields } = (refusal.context.details ?? {}) as {
    code?: string;
    fields?: Record<string, string>;
  };
  if (
    template === undefined || fields === undefined ||
    ctx.method === 'GET' || ctx.method === 'HEAD' || ctx.surface !== 'ui' ||
    (!isSwap(ctx) && (template.prefer ?? ctx.app.uiPrefer) !== 'html')
  ) return undefined;
  // formState() builds the error arm from a failure its schema throws.
  const form = await formState(
    {
      parse: () => {
        throw new RapidError('RAPID_VALIDATION_FAILED', {
          details: { fields },
        });
      },
    },
    await ctx.payload,
    omit === undefined ? {} : { omit },
  );
  const { error } = form as { error: RapidFormError };
  // A module wrote its message for the user; rapid's own is generic, so there
  // the first field's message stands, as formState() chose it.
  const content = code === undefined
    ? error
    : { ...error, message: refusal.message };
  return represent({ content }, template, ctx);
}
