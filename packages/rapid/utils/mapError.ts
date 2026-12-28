/**
 * @fileoverview The one place `app.mapError` runs: once per error and
 * invocation, whether the error is met by the middleware around an action, by
 * a composed part, by an `mcp()` action or by the disclosure.
 *
 * @module
 */
import type { Slogger } from '@tundralibs/slogger';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidContext,
  RapidContextState,
  RapidErrorMapper,
  RapidMiddleware,
} from '../types/mod.ts';
import { isThenable } from './isThenable.ts';

/** What mapping an error needs from the application. */
export type ErrorMapperHost<S extends RapidContextState = RapidContextState> = {
  readonly errorMapper: RapidErrorMapper<S> | undefined;
  readonly log: Slogger;
};

/** What an error became. Boxed, since a thrown value may itself be a promise. */
export type MappedError = { readonly error: unknown };

/** Per invocation, what each error became, also filed under the outcome. */
const MAPPED = new WeakMap<
  object,
  Map<unknown, MappedError | Promise<MappedError>>
>();

/**
 * What `app.mapError` makes of `error`. Not a promise unless the mapper
 * returned one.
 *
 * @param invocation - The context errors are counted against: a composed
 *   part's page, since the two may share one rejection.
 */
export function mapError<S extends RapidContextState>(
  host: ErrorMapperHost<S>,
  error: unknown,
  ctx: RapidContext<S>,
  invocation: object = ctx,
): MappedError | Promise<MappedError> {
  const mapper = host.errorMapper;
  if (mapper === undefined) return { error };
  let known = MAPPED.get(invocation);
  if (known === undefined) MAPPED.set(invocation, known = new Map());
  const before = known.get(error);
  if (before !== undefined) return before;

  const settle = (outcome: unknown): MappedError => {
    const mapped = { error: outcome };
    known.set(error, mapped).set(outcome, mapped);
    return mapped;
  };
  const returned = (value: unknown) =>
    settle(value instanceof Error ? value : error);
  const threw = (thrown: unknown) => {
    // The answer reports what the mapper threw, so this is the only trace of
    // the error it was given.
    if (!(thrown instanceof RapidError) && thrown !== error) {
      host.log.error('app.mapError threw — the error it was given', {
        requestId: ctx.requestId,
        action: ctx.action,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
    return settle(thrown);
  };

  let value: unknown;
  try {
    value = mapper(error, ctx);
  } catch (thrown) {
    return threw(thrown);
  }
  if (!isThenable(value)) return returned(value);
  const pending = Promise.resolve(value).then(returned, threw);
  known.set(error, pending);
  return pending;
}

/**
 * The middleware that maps whatever the rest of the chain throws. It sits
 * inside every `app.use()` middleware, so those see the mapped error.
 */
export const errorMapping = <S extends RapidContextState>(
  host: ErrorMapperHost<S>,
): RapidMiddleware =>
async (ctx, next) => {
  try {
    await next();
  } catch (error) {
    const mapped = await mapError(
      host,
      error,
      ctx as unknown as RapidContext<S>,
    );
    throw mapped.error;
  }
};
