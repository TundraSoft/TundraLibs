/**
 * @fileoverview What `route()`, `socket()` and `group()` share: splitting the
 * options from the chain, joining prefixes to paths, and the checks a wrong
 * registration fails at once.
 *
 * @module
 */

import { RapidError } from '../errors/mod.ts';
import type {
  RapidRouteGroupOptions,
  RapidRouteOptions,
} from '../types/mod.ts';

/**
 * Every middleware must be a function: a factory nobody called, or a wrong
 * import, fails here instead of on the first request.
 *
 * @throws {RapidError} RAPID_CONFIG naming `where` and the index.
 */
export function assertMiddlewareList(
  where: string,
  middleware: readonly unknown[] | undefined,
): void {
  middleware?.forEach((m, i) => {
    if (typeof m !== 'function') {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `${where} middleware[${i}] is not a function (got ${typeof m}) — ` +
          'did you forget to call the factory?',
        details: { index: i },
      });
    }
  });
}

/**
 * An `access` option must be a non-empty string.
 *
 * @throws {RapidError} RAPID_CONFIG naming `where`.
 */
export function assertAccess(where: string, access: unknown): void {
  if (typeof access !== 'string' || access.trim() === '') {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${where} access must be a non-empty string (the auth binding's grammar, e.g. 'Posts:READ') — omit it for a public action`,
      details: { access },
    });
  }
}

/**
 * Split a registration's arguments: an options object first, when there is
 * one, then middleware, then the handler.
 *
 * @throws {RapidError} RAPID_CONFIG when there is no handler, or a
 *   middleware is not a function.
 */
export function splitChain<O extends object>(
  where: string,
  args: readonly unknown[],
): {
  options: O | undefined;
  middlewares: unknown[];
  handler: (...args: unknown[]) => unknown;
} {
  const options = typeof args[0] === 'object' && args[0] !== null
    ? args[0] as O
    : undefined;
  const chain = options === undefined ? args : args.slice(1);
  const handler = chain.at(-1);
  if (typeof handler !== 'function') {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${where} needs a handler (the last argument must be a function)`,
    });
  }
  const middlewares = chain.slice(0, -1);
  assertMiddlewareList(where, middlewares);
  return {
    options,
    middlewares,
    handler: handler as (...args: unknown[]) => unknown,
  };
}

/**
 * One path or a list of them, checked: not empty, no repeats, each starting
 * with `/`, or empty under a prefix. Every prefix takes every path; `/` and an
 * empty path are the prefix itself.
 *
 * @throws {RapidError} RAPID_CONFIG naming the offending path or prefix.
 */
export function joinPaths(
  where: string,
  prefix: string | readonly string[],
  path: string | readonly string[],
): string[] {
  const refuse = (message: string): never => {
    throw new RapidError('RAPID_CONFIG', { message, details: { where } });
  };
  const list = (what: string, value: string | readonly string[]) => {
    const all = typeof value === 'string' ? [value] : [...value];
    if (all.length === 0) refuse(`${where}: the ${what} list is empty`);
    return all;
  };
  const prefixes = list('prefix', prefix);
  const bad = prefixes.find((p) => p !== '' && !p.startsWith('/'));
  if (bad !== undefined) {
    refuse(`${where}: prefix '${bad}' must be empty or start with '/'`);
  }
  const paths = list('path', path);
  const loose = paths.find((p) => p !== '' && !p.startsWith('/'));
  if (loose !== undefined) {
    const under = prefixes.find((p) => p !== '');
    refuse(
      `${where}: route path '${loose}' must start with '/'` +
        (under === undefined ? '' : ` to join the prefix '${under}'`),
    );
  }
  // A doubled separator would be recorded, and documented, as a URL the
  // router never matches.
  const joined = prefixes.flatMap((p) =>
    paths.map((own) =>
      (p !== '' && own === '/' ? p : p + own).replace(/\/{2,}/g, '/')
    )
  );
  if (joined.some((p) => !p.startsWith('/'))) {
    refuse(`${where}: route path must start with '/'`);
  }
  const repeated = joined.find((p, i) => joined.indexOf(p) !== i);
  if (repeated !== undefined) {
    refuse(`${where}: path '${repeated}' is listed twice`);
  }
  return joined;
}

/**
 * A route's options over its group's. Tags add up; a group's `layout` is
 * for templated routes only. A route cannot turn a group's option off by
 * passing `undefined`, so an unset `access` never opens a guarded group.
 */
export function mergeOptions(
  group: RapidRouteGroupOptions,
  own: RapidRouteOptions = {},
): RapidRouteOptions {
  const set = Object.fromEntries(
    Object.entries(own).filter(([, value]) => value !== undefined),
  ) as RapidRouteOptions;
  const { layout, openapi, ...rest } = group;
  const tags = [
    ...new Set([...openapi?.tags ?? [], ...set.openapi?.tags ?? []]),
  ];
  return {
    ...rest,
    ...(layout !== undefined && set.template !== undefined ? { layout } : {}),
    ...set,
    ...(openapi === undefined ? {} : {
      openapi: {
        ...openapi,
        ...set.openapi,
        ...(tags.length > 0 ? { tags } : {}),
      },
    }),
  };
}

/**
 * A path reduced to an operationId-safe suffix: parameters unwrapped,
 * every other run of non-alphanumerics collapsed to `_`. `/users` →
 * `users`, `/:orgCode:/users` → `orgCode_users`, `/` → `root`. Derived
 * from the path rather than a counter so the id is stable when the list
 * is reordered.
 */
export function pathSlug(path: string): string {
  const slug = path
    .replace(/:([^:/]+):/g, '$1')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug === '' ? 'root' : slug;
}
