/**
 * @fileoverview Configuration options for `D1Engine`.
 *
 * @module
 */

import type { SQLEngineOptions } from '../../../types/mod.ts';
import type { D1Binding } from './D1Binding.ts';

/** Connect over D1's REST query API. */
type D1RestOptions = {
  /**
   * Cloudflare account ID that owns the D1 database. Forms the
   * `/accounts/{accountId}/…` segment of the request path.
   */
  accountId: string;

  /**
   * D1 database ID (the UUID Cloudflare assigns the database). Forms the
   * `/d1/database/{databaseId}/…` segment of the request path.
   */
  databaseId: string;

  /**
   * Cloudflare API token with D1 access, sent as
   * `Authorization: Bearer <apiToken>`. It lives only on the HTTP
   * client (RESTler's closure-backed options store) and is never copied onto a
   * wrapped error.
   */
  apiToken: string;

  /**
   * Full base URL to POST the query path against — e.g. `http://localhost:1234`
   * — used **verbatim** as the HTTP base URL in place of Cloudflare's
   * `https://api.cloudflare.com/client/v4` (the path stays
   * `/accounts/{accountId}/d1/database/{databaseId}/query`). For pointing the
   * engine at a **Cloudflare-compatible gateway** or a **local test proxy**
   * rather than Cloudflare's cloud; leave unset for real D1. Non-breaking /
   * additive.
   */
  endpoint?: string;

  /**
   * Per-request timeout in seconds (1–120), passed through to the HTTP
   * transport (RESTler).
   * @default 30
   */
  timeout?: number;
  binding?: never;
};

/** Connect through a Workers binding. */
type D1BindingOptions = {
  /**
   * The Worker's D1 binding (`env.DB`), or a session from
   * `env.DB.withSession()`. Statements then run through the binding instead
   * of the REST API, so no account, database id or API token is needed. Only
   * available inside a Worker; cannot be combined with the REST options.
   */
  binding: D1Binding;
  accountId?: never;
  databaseId?: never;
  apiToken?: never;
  endpoint?: never;
  timeout?: never;
};

/**
 * Configuration options for `D1Engine` — SQLite on Cloudflare D1, reached
 * either over D1's REST query API or through a Workers binding.
 *
 * Over REST, every request is addressed to a specific database
 * (`/accounts/{accountId}/d1/database/{databaseId}/query`) and authenticated
 * with a bearer API token, so `accountId`, `databaseId` and `apiToken` are all
 * required. Inside a Worker, pass `binding` instead. The constructor throws
 * `MISSING_CONFIG_VALUE` when neither set is complete, and
 * `INVALID_CONFIG_VALUE` when `binding` is combined with a REST option.
 *
 * The pool-related fields on {@link SQLEngineOptions} (`pool`) are inert: this
 * engine is pool-free, and every statement is its own request.
 *
 * @extends SQLEngineOptions
 */
export type D1EngineOptions =
  & SQLEngineOptions
  & (D1RestOptions | D1BindingOptions);
