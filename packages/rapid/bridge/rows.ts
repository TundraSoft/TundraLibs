/**
 * @fileoverview The rows of a route table: `GET('/products', Products, 'list')`,
 * and `PAGE('/products/new', { template })` for a page with nothing behind it.
 *
 * @module
 */

import type { HTTPMethod, StatusCode } from '@tundralibs/compat/http';
import type { BaseModule, ModuleClass } from '@tundralibs/modulator';
import type {
  RapidBinder,
  RapidHTTPMiddleware,
  RapidNotice,
  RapidRouteOpenApi,
  RapidRouteOptions,
} from '../types/mod.ts';

/**
 * The method names of `T` a row may name: the public ones that return a
 * promise. The compiler cannot see decorators, so an async method without
 * `@AccessPoint` passes here and is refused by `routes()`.
 */
export type OperationOf<T> =
  & {
    [K in keyof T]-?: T[K] extends (...args: never[]) => Promise<unknown> ? K
      : never;
  }[keyof T]
  & string;

/** What the operation resolves to. */
export type ResultOf<T, K extends keyof T> = T[K] extends
  (...args: never[]) => Promise<infer R> ? R : never;

/** What a row may add to its operation. `R` is the operation's result. */
export type RouteRowOptions<R = unknown> =
  & Pick<
    RapidRouteOptions,
    | 'template'
    | 'layout'
    | 'cache'
    | 'version'
    | 'apiOnly'
    | 'uiOnly'
    | 'partOnly'
    | 'compose'
  >
  & {
    /**
     * What the API document says in place of what the module says: its
     * `summary`, the command as `operationId`, the module as tag.
     */
    openapi?: Omit<RapidRouteOpenApi, 'binds' | 'response' | 'paging'>;
    /**
     * Take an input from somewhere else than its default source:
     * `{ language: header('accept-language') }`. An absent header or cookie
     * arrives as `undefined`. `rawBody()` is the body as it was sent.
     */
    from?: Readonly<Record<string, RapidBinder>>;
    /**
     * What a browser does with the file the operation returns. `'inline'`
     * shows it; a type that can carry a script, HTML, SVG or other XML, is
     * downloaded all the same.
     * @default 'download'
     */
    show?: 'inline' | 'download';
    /** Middleware for this row alone, `[rateLimit({ max: 10 })]`. */
    middleware?: readonly RapidHTTPMiddleware[];
    /**
     * The status of a success.
     * @default 200, or 204 when the operation returns nothing
     */
    status?: StatusCode;
    /** Headers of a success, fixed or made from the result. */
    headers?:
      | Readonly<Record<string, string>>
      | ((result: R) => Readonly<Record<string, string>>);
    /** Where a page goes after a success. The api surface ignores it. */
    redirect?: string | ((result: R) => string);
    /** What the next page says after a success. */
    notice?: RapidNotice | ((result: R) => RapidNotice);
  };

/** One row, as the verb functions make it. */
export type RouteRow = {
  readonly verb: HTTPMethod;
  readonly path: string;
  readonly module: ModuleClass;
  readonly operation: string;
  readonly options: RouteRowOptions<never>;
};

/** What a page with no operation behind it may set. */
export type PageRowOptions =
  & Required<Pick<RapidRouteOptions, 'template'>>
  & Pick<RapidRouteOptions, 'layout' | 'version' | 'compose' | 'partOnly'>
  & {
    /**
     * What the template is given.
     * @default {}
     */
    data?: Readonly<Record<string, unknown>>;
    /**
     * What a caller must hold to see the page, usually the permission of the
     * operation its form posts to. Without it anyone sees the page.
     */
    permission?: string;
  };

/** One page row, as {@link PAGE} makes it. */
export type PageRow = {
  readonly verb: 'GET';
  readonly path: string;
  readonly page: true;
  readonly options: PageRowOptions;
};

/** What `GET` and the other verbs are: `(path, Module, 'method', options?)`. */
export type RouteRowMaker = <T extends BaseModule, K extends OperationOf<T>>(
  path: string,
  module: ModuleClass<T>,
  operation: K,
  options?: RouteRowOptions<ResultOf<T, K>>,
) => RouteRow;

const verb = (verb: HTTPMethod): RouteRowMaker =>
(
  path,
  module,
  operation,
  options = {},
) => ({ verb, path, module, operation, options });

/** A row that reads. Refused for an operation that changes or removes. */
export const GET: RouteRowMaker = verb('GET');
/** A row for `POST`. */
export const POST: RouteRowMaker = verb('POST');
/** A row for `PUT`. */
export const PUT: RouteRowMaker = verb('PUT');
/** A row for `PATCH`. */
export const PATCH: RouteRowMaker = verb('PATCH');
/** A row for `DELETE`. */
export const DELETE: RouteRowMaker = verb('DELETE');
/**
 * A page that shows a template and runs no operation, such as an empty form.
 * It exists on the ui surface only.
 */
export const PAGE = (path: string, options: PageRowOptions): PageRow => ({
  verb: 'GET',
  path,
  page: true,
  options,
});
