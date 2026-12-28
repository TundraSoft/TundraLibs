import type { StatusCode } from '@tundralibs/compat/http';
import { BaseError } from '@tundralibs/utils/BaseError';
import { RAPID_ERROR_CODES, type RapidErrorCode } from './RapidErrorCodes.ts';

/** Context carried by every {@link RapidError}. */
export type RapidErrorMeta = {
  /** The registered code — drives status mapping and default message. */
  code: RapidErrorCode;
  /** CLIENT-SAFE details, always rendered (e.g. which field failed). */
  details?: Record<string, unknown>;
  /**
   * Debug data — rendered only in DEVELOPMENT, always available to
   * logging. Never reaches a client in PRODUCTION.
   */
  debug?: Record<string, unknown>;
  /** Where a page goes instead of showing the error (see {@link RapidError.redirect}). */
  redirect?: string;
};

/**
 * The standardized framework error: code-first, transport-agnostic.
 * Handlers never throw "HTTP" errors — they throw codes; what a code
 * renders AS is the transport layer's business (see {@link payload}).
 *
 * Extends the suite's `BaseError`, so `${var}` message templating,
 * cause chains, and JSON serialization come along.
 */
export class RapidError extends BaseError<RapidErrorMeta> {
  /** @ignore */
  static override readonly errorName: string = 'RapidError';

  /** Raise `code`; `message` defaults to the registry's client-safe text. */
  constructor(
    code: RapidErrorCode,
    options: {
      /** Override the registry's default message. */
      message?: string;
      details?: Record<string, unknown>;
      debug?: Record<string, unknown>;
      cause?: Error;
      /** See {@link RapidError.redirect}. */
      redirect?: string;
    } = {},
  ) {
    super(
      options.message ?? RAPID_ERROR_CODES[code].message,
      {
        code,
        details: options.details,
        debug: options.debug,
        redirect: options.redirect,
      },
      options.cause,
    );
  }

  /** The registered error code. */
  public get code(): RapidErrorCode {
    return this.context.code;
  }

  /** The HTTP status the code maps to — also the SOCKET outcome status. */
  public get status(): StatusCode {
    return RAPID_ERROR_CODES[this.context.code].status;
  }

  /**
   * Where the browser goes instead of seeing the error: a 302 to this address,
   * checked like a handler's redirect, for a GET or HEAD that rapid would
   * answer with an error page, or whose `Accept` prefers `text/html`. Never for
   * a swap or on the `api` surface. Any other request gets the envelope, which
   * never names it.
   */
  public get redirect(): string | undefined {
    return this.context.redirect;
  }

  /**
   * The client-facing body under the app's disclosure mode:
   * - DEVELOPMENT — true message, `details`, and `debug`.
   * - PRODUCTION — a 500 collapses to "Internal server error" whatever
   *   its code (a misconfiguration must not announce itself), any other
   *   5xx to its registry default (`Request timed out`), and both drop
   *   `details`; 4xx keep message + `details` — they describe the
   *   client's own request and are PUBLIC by design, so write them as
   *   such; `debug` NEVER renders.
   */
  public payload(
    mode: 'DEVELOPMENT' | 'PRODUCTION',
  ): Record<string, unknown> {
    const { code, details, debug } = this.context;
    if (mode === 'DEVELOPMENT') {
      return {
        code,
        message: this.message,
        ...(details !== undefined ? { details } : {}),
        ...(debug !== undefined ? { debug } : {}),
      };
    }
    if (this.status >= 500) {
      return {
        code,
        message: this.status === 500
          ? RAPID_ERROR_CODES.RAPID_UNHANDLED.message
          : RAPID_ERROR_CODES[code].message,
      };
    }
    return {
      code,
      message: this.message,
      ...(details !== undefined ? { details } : {}),
    };
  }

  /**
   * Normalize anything thrown into an {@link RapidError}. Duck-types on
   * `context.code` rather than `instanceof` — both prior implementations
   * proved instanceof unreliable across realm/re-import boundaries.
   */
  public static from(error: unknown): RapidError {
    if (error instanceof RapidError) return error;
    const maybe = error as { context?: { code?: string } };
    const code = maybe?.context?.code;
    if (
      typeof code === 'string' && Object.hasOwn(RAPID_ERROR_CODES, code) &&
      error instanceof Error
    ) {
      const meta = (error as unknown as { context: RapidErrorMeta }).context;
      return new RapidError(code as RapidErrorCode, {
        message: error.message,
        details: meta.details,
        debug: meta.debug,
        redirect: meta.redirect,
        cause: error,
      });
    }
    // A @tundralibs/guardian validation failure — this repo's sanctioned
    // validator — maps to 400 automatically (structural, no guardian import).
    const validation = asValidationError(error);
    if (validation !== undefined) return validation;
    return new RapidError('RAPID_UNHANDLED', {
      debug: {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      },
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * Recognize a `@tundralibs/guardian` validation failure STRUCTURALLY — a
 * thrown `Error` exposing a `leafErrors()` method — and turn it into a
 * `RAPID_VALIDATION_FAILED` (400) carrying one client-safe message per
 * failing field. Returns `undefined` when `error` is not guardian-shaped,
 * so `RapidError.from` leaves anything else as an opaque 500.
 *
 * No runtime dependency on guardian (duck-typed, realm-safe): guardian is
 * the repo's validation layer, so its failures 400 by themselves; any OTHER
 * validator opts a throw into 400 via {@link validated}. The per-field
 * messages describe the CLIENT's own input, so they are safe to render on a
 * 4xx (which keeps `details` even in PRODUCTION).
 */
export function asValidationError(error: unknown): RapidError | undefined {
  if (
    !(error instanceof Error) ||
    typeof (error as { leafErrors?: unknown }).leafErrors !== 'function'
  ) {
    return undefined;
  }
  const fields: Record<string, string> = {};
  try {
    const leaves = (error as unknown as {
      leafErrors: () => Iterable<
        { path?: unknown[]; error?: { message?: string } }
      >;
    }).leafErrors();
    for (const leaf of leaves) {
      const key = Array.isArray(leaf?.path) && leaf.path.length > 0
        ? leaf.path.join('.')
        : '(root)';
      // Defined, not assigned: on Node and Bun `fields['__proto__'] = …`
      // calls the `__proto__` setter, and a strict guardian's leaf for
      // that key would vanish from the map.
      Object.defineProperty(fields, key, {
        value: leaf?.error?.message ?? 'Invalid value',
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  } catch {
    // A leafErrors() that throws / yields junk — fall back to the message.
    fields['(root)'] = error.message;
  }
  return new RapidError('RAPID_VALIDATION_FAILED', {
    details: { fields },
    cause: error,
  });
}
