import { ambient } from '@tundralibs/ambient';
import { SpanKind } from '@tundralibs/tracer';
import { SyslogSeverities } from '@tundralibs/utils';
import type { Application } from '../Application.ts';
import type { Context } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { isThenable } from '../utils/isThenable.ts';
import { representError } from '../ui/represent.ts';
import type { HTTPContext } from '../context/HTTPContext.ts';
import type { JOBContext } from '../context/JOBContext.ts';
import { type Meter, meterAction } from '../utils/Meter.ts';
import { attachContainer } from '../utils/requestContainer.ts';
import type {
  RapidContext,
  RapidContextResponse,
  RapidContextState,
} from '../types/mod.ts';

/** Representation headers a disclosure envelope must not inherit from the body it replaces. */
const REPLACED_BODY_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-range',
  'etag',
  'last-modified',
] as const;

/**
 * The invariant slice of every invocation, whatever the trigger. The
 * scratch-repo audit's D5 finding is the reason this is BASE-owned:
 * its predecessor implemented the cycle four times with four different
 * semantics (HTTP validated, cron didn't). Here it exists once.
 *
 * Transports own their trigger machinery (listener, scheduler) and
 * their context construction; the cycle they run it through is shared.
 */
export abstract class Transport<
  S extends RapidContextState = RapidContextState,
> {
  constructor(protected readonly _app: Application<S>) {}

  public abstract start(): Promise<void>;
  public abstract stop(): Promise<void>;

  /** Span kind for this transport's invocations (HTTP overrides). */
  protected _spanKind: SpanKind = SpanKind.INTERNAL;

  /**
   * Run one invocation: ambient scope (log correlation) → optional
   * span (joins `parent` when the transport extracted one) → the
   * middleware onion → `dispatch` innermost → optional `finalize`.
   * Anything thrown lands as a response OVERRIDE under the disclosure
   * mode — full detail is logged server-side, the context is ALWAYS
   * respondable afterwards.
   *
   * `chain` is a PRE-COMPOSED onion (`compose(middlewares)`), not the
   * raw middleware array — composing allocates a fresh runner closure
   * per call, and the middleware LIST for a given route/command/job
   * never changes between invocations, so every transport composes
   * once (at registration) and passes the same runner every time.
   *
   * `finalize`, when given, runs LAST — still inside this call's ONE
   * ambient scope, whether or not the onion threw — and its result
   * becomes `_invoke`'s own return value. This exists so a transport
   * whose finalization step (materializing a response, cleanup) also
   * needs correlated logging doesn't have to open a SECOND
   * `ambient.run()` around it after `_invoke` returns (HTTP used to;
   * the two scopes always carried the identical, already-immutable
   * `requestId`/`action`, so nesting inside one call is free of any
   * behavior change). Callers that don't need this (JOB, SOCKET —
   * their post-invoke logging isn't ambient-correlated today, and
   * this doesn't change that) simply omit it.
   */
  /**
   * The invocation cycle, bracketed by metrics when `server.metrics` is
   * on: in-flight up, run, in-flight down + count + latency. Off → the
   * inner call directly, no allocation.
   */
  protected _invoke<C extends Context<S, unknown>, R = void>(
    ctx: C,
    chain:
      | ((ctx: C, next: () => void | Promise<void>) => void | Promise<void>)
      | undefined,
    dispatch: () => void | Promise<void>,
    parent?: unknown,
    attributes?: Record<string, string | number | boolean>,
    finalize?: (ctx: C, started: number) => R | Promise<R>,
    /** The arrival clock — HTTP passes its own so `ms` matches `headers.responseTime`. */
    started?: number,
  ): R | Promise<R> {
    const meter: Meter | undefined = this._app.meter;
    if (meter === undefined) {
      return this.__runInvoke(
        ctx,
        chain,
        dispatch,
        parent,
        attributes,
        finalize,
        started,
      );
    }
    const transport = ctx.type;
    const start = meter.begin(transport, started);
    let result: R | Promise<R>;
    try {
      result = this.__runInvoke<C, R>(
        ctx,
        chain,
        dispatch,
        parent,
        attributes,
        finalize,
        started,
      );
    } catch (error) {
      // A synchronous throw from `__runInvoke` (e.g. a logging handler in
      // `disclose` that itself throws) must still close the in-flight
      // gauge — `begin()` already incremented it.
      meter.endValues(transport, this.__identity(ctx), ctx.status, start);
      throw error;
    }
    if (
      result !== undefined && typeof (result as Promise<R>).then === 'function'
    ) {
      return (result as Promise<R>).then(
        (r) => {
          meter.endValues(transport, this.__identity(ctx), ctx.status, start);
          return r;
        },
        (e) => {
          meter.endValues(transport, this.__identity(ctx), ctx.status, start);
          throw e;
        },
      );
    }
    meter.endValues(transport, this.__identity(ctx), ctx.status, start);
    return result;
  }

  /**
   * The low-cardinality identity used for metric labels and the span name.
   * An unmatched HTTP request's `action` is the raw request path — which is
   * attacker-controlled (see `HTTPContext.matched`) and would mint a fresh
   * metric time-series per distinct 404 URL (a memory-exhaustion vector).
   * Collapse it to `<METHOD> <unmatched>` so metric cardinality stays
   * bounded by real routes. SOCKET/JOB actions are already bounded (command
   * / job names), so they pass through unchanged.
   */
  private __identity(ctx: Context<S, unknown>): string {
    return meterAction(
      ctx as { type: string; action: string; matched?: boolean },
    );
  }

  /**
   * The access line — after finalize, so an HTTP line reports the status
   * and size actually sent (finalize-time failures included). Level by
   * outcome; `slow` lifts an `info` to `warn`. Never throws into the
   * cycle: a logging failure is slogger's to report.
   */
  private __access(
    ctx: Context<S, unknown>,
    started: number,
    sent: unknown,
    thrown: RapidError | undefined,
  ): void {
    const policy = this._app._accessLog;
    if (!policy.enabled) return;
    const http = ctx.type === 'HTTP'
      ? ctx as unknown as HTTPContext<S>
      : undefined;
    if (http !== undefined) {
      const path = http.path;
      if (policy.skipExact.size > 0 && policy.skipExact.has(path)) return;
      const prefixes = policy.skipPrefixes;
      for (let i = 0; i < prefixes.length; i++) {
        if (path.startsWith(prefixes[i]!)) return;
      }
    }
    const status = sent instanceof Response ? sent.status : ctx.status;
    const ms = Math.round(performance.now() - started);
    const slow = policy.slowMs !== undefined && ms > policy.slowMs;
    const level = status >= 500
      ? SyslogSeverities.ERROR
      : (status >= 400 && !(status === 404 && http?.matched === false)) || slow
      ? SyslogSeverities.WARNING
      : SyslogSeverities.INFO;
    const log = this._app.log;
    if (level > log.level) return;

    const line: Record<string, unknown> = {
      type: ctx.type,
      action: ctx.action,
      status,
      ms,
    };
    if (thrown !== undefined) line['code'] = thrown.code;
    if (http !== undefined) {
      line['matched'] = http.matched;
      line['surface'] = http.surface;
      if (policy.client) {
        line['remoteAddress'] = http.remoteAddress;
        line['userAgent'] = http.headers.get('user-agent');
        line['referer'] = http.headers.get('referer');
      }
    } else if (ctx.type === 'JOB') {
      line['drift'] = (ctx as unknown as JOBContext<S>).drift;
    }
    if (slow) line['slow'] = true;
    // The message is the whole story on a plain console (`GET /users 200
    // 12ms`); structured handlers (logfmt, JSON) get the fields too.
    const message = `${
      http !== undefined ? '' : `${ctx.type} `
    }${ctx.action} ${status} ${ms}ms${slow ? ' slow' : ''}`;
    if (level === SyslogSeverities.ERROR) log.error(message, line);
    else if (level === SyslogSeverities.WARNING) log.warn(message, line);
    else log.info(message, line);
  }

  /**
   * Turn any throw from the onion into the disclosure override — legal
   * right up to respond(); echo headers survive. Synchronous (no await),
   * so it runs on both the sync and async paths without allocating a
   * per-request closure on the happy path.
   */
  private __disclose<C extends Context<S, unknown>>(
    ctx: C,
    error: unknown,
  ): RapidError {
    const err = RapidError.from(error);
    this._app.meter?.error(err.code, ctx.type);
    // A 5xx is the server's bug report: error level, stack, debug
    // context. A 4xx is the CLIENT's error — the access line records
    // it at warn; here it is a debug breadcrumb with no stack, so a
    // scanner's 404s cannot flood the error log (or make the server
    // capture a stack per probe).
    if (err.status >= 500) {
      this._app.log.error(err.message, {
        code: err.code,
        requestId: ctx.requestId,
        stack: err.stack,
        ...err.context.debug,
      });
    } else {
      this._app.log.debug(err.message, {
        code: err.code,
        requestId: ctx.requestId,
      });
    }
    // The payload carries `requestId` so it appears in the BODY
    // too, consistent with the 404 shape (the header always has it).
    try {
      // app.onError may override the envelope. It runs in THIS ambient
      // scope (its logs correlate). A hook that throws never breaks
      // disclosure — it's logged and the default envelope is used.
      let override: RapidContextResponse | void = undefined;
      try {
        override = this._app.errorHook?.(
          err,
          ctx as unknown as RapidContext<S>,
        );
      } catch (hookError) {
        this._app.log.error(
          'app.onError handler threw — using the default disclosure',
          {
            requestId: ctx.requestId,
            error: hookError instanceof Error
              ? hookError.message
              : String(hookError),
          },
        );
      }
      if (override !== undefined && override !== null) {
        ctx.response = override;
      } else {
        const payload = err.payload(this._app.mode);
        const content = typeof payload === 'object' && payload !== null
          ? { ...payload, requestId: ctx.requestId }
          : payload;
        // HTML error page/fragment when `app.ui({ errorTemplate })`
        // is set AND the representation resolves to HTML for this
        // request — same disclosure payload, themed; the JSON
        // envelope otherwise (and always off-HTTP). Isolated like
        // the errorHook above: a throwing errorTemplate/layout/
        // view projection must never break disclosure — logged,
        // and the JSON envelope goes out instead (the outer catch
        // would otherwise swallow it into an empty 204).
        let htmlError: RapidContextResponse | undefined;
        if (
          ctx.type === 'HTTP' && typeof content === 'object' &&
          content !== null
        ) {
          try {
            htmlError = representError(
              err.status,
              content as Record<string, unknown>,
              ctx as unknown as HTTPContext<S>,
              this._app.mode,
            );
          } catch (templateError) {
            this._app.log.error(
              'errorTemplate render failed — using the JSON envelope',
              {
                requestId: ctx.requestId,
                error: templateError instanceof Error
                  ? templateError.message
                  : String(templateError),
              },
            );
          }
        }
        // The envelope replaces whatever body was committed — its
        // representation headers (a file's type, compress's
        // encoding, a range, an etag) describe bytes that are gone.
        if (ctx.type === 'HTTP') {
          const http = ctx as unknown as HTTPContext<S>;
          for (const name of REPLACED_BODY_HEADERS) {
            http.deleteHeader(name);
          }
        }
        ctx.response = htmlError ?? { status: err.status, content };
      }
    } catch {
      // The context was already finalized (a middleware called
      // respond() early), or the override was malformed. The committed
      // response stands; the failure is already logged above.
    }
    return err;
  }

  /** Run optional finalization and emit the access log line. */
  private __finish<C extends Context<S, unknown>, R>(
    ctx: C,
    started: number,
    thrown: RapidError | undefined,
    finalize?: (ctx: C, started: number) => R | Promise<R>,
  ): R | Promise<R> {
    const out = finalize !== undefined
      ? finalize(ctx, started)
      : (undefined as R);
    if (isThenable(out)) {
      return (out as Promise<R>).then((sent) => {
        this.__access(ctx, started, sent, thrown);
        return sent;
      });
    }
    this.__access(ctx, started, out, thrown);
    return out;
  }

  private __runInvoke<C extends Context<S, unknown>, R = void>(
    ctx: C,
    chain:
      | ((ctx: C, next: () => void | Promise<void>) => void | Promise<void>)
      | undefined,
    dispatch: () => void | Promise<void>,
    parent?: unknown,
    attributes?: Record<string, string | number | boolean>,
    finalize?: (ctx: C, started: number) => R | Promise<R>,
    started: number = performance.now(),
  ): R | Promise<R> {
    return ambient.run(
      { requestId: ctx.requestId, action: ctx.action },
      (): R | Promise<R> => {
        // Pin the app container so a handler's inject() — even after an
        // await — resolves against THIS app, not the global Doctor.
        attachContainer(this._app.container);

        const tracer = this._app.tracer;
        if (tracer !== undefined) {
          // Tracing is not the hot path — keep it fully async (the span
          // wraps ONLY the onion; finalize runs after, still in scope).
          return (async () => {
            let thrown: RapidError | undefined;
            try {
              await tracer.startActiveSpan(this.__identity(ctx), {
                kind: this._spanKind,
                // deno-lint-ignore no-explicit-any
                parent: parent as any,
              }, async (span) => {
                // A named span alone is thin — stamp the low-cardinality
                // request attributes the recipes expect.
                if (attributes !== undefined) span.setAttributes(attributes);
                await (chain !== undefined ? chain(ctx, dispatch) : dispatch());
              });
            } catch (error) {
              thrown = this.__disclose(ctx, error);
            }
            return await this.__finish(ctx, started, thrown, finalize);
          })();
        }

        // No tracer: run the onion SYNCHRONOUSLY unless it (or the
        // handler) actually returns a promise. A bare sync handler with
        // no middleware finalizes without allocating a single request
        // promise — the whole point of R1.
        let thrown: RapidError | undefined;
        try {
          const ran = chain !== undefined ? chain(ctx, dispatch) : dispatch();
          if (
            ran !== undefined &&
            typeof (ran as Promise<void>).then === 'function'
          ) {
            return (ran as Promise<void>).then(
              () => this.__finish(ctx, started, undefined, finalize),
              (error) => {
                const err = this.__disclose(ctx, error);
                return this.__finish(ctx, started, err, finalize);
              },
            );
          }
        } catch (error) {
          thrown = this.__disclose(ctx, error);
        }
        return this.__finish(ctx, started, thrown, finalize);
      },
    );
  }
}
