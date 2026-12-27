/**
 * @fileoverview `mcp(app, options)` — a Model Context Protocol server as one
 * route of the app, whose tools and prompts are actions of their own: each has
 * its `access`, its row in `app.accessReport()`, and its name on the access
 * line, the metrics and the span of the request that runs it.
 *
 * @module
 */
import type { Application } from '../Application.ts';
import type { HTTPContext } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidContextResponse,
  RapidContextState,
  RapidHTTPMiddleware,
  RapidSchema,
} from '../types/mod.ts';
import {
  assertAccess,
  enforceAccess,
  isStreamBody,
  toReadableStream,
  validated,
} from '../utils/mod.ts';
import {
  builtInHandler,
  responseContractError,
} from '../utils/routeResponse.ts';
import {
  answer,
  errorMessage,
  failure,
  isName,
  isRecord,
  type McpHost,
  type McpPrompt,
  type McpPromptResult,
  type McpReply,
  type McpTool,
  type McpToolResult,
  readArguments,
  readRequest,
  refuseInputSchema,
  RPC_CODES,
} from './protocol/mod.ts';
import type { McpOptions, McpServer } from './types/mod.ts';

/** What every registered tool and prompt has: how it is published and who may run it. */
type Entry<D> = { definition: D; access?: string };

type Tool<S extends RapidContextState> = Entry<McpTool> & {
  input: RapidSchema;
  output?: RapidSchema;
  // deno-lint-ignore no-explicit-any -- the input type is the registration's; the registry holds them all.
  handler: (input: any, ctx: HTTPContext<S>) => unknown;
};

type Prompt<S extends RapidContextState> = Entry<McpPrompt> & {
  handler: Parameters<McpServer<S>['prompt']>[2];
};

const fail = (
  message: string,
  details: Record<string, unknown> = {},
): never => {
  throw new RapidError('RAPID_CONFIG', { message, details });
};

/** The JSON Schema `schema` publishes under `what`. */
function publish(what: string, schema: RapidSchema): Record<string, unknown> {
  const published = typeof schema?.parse === 'function'
    ? schema.toJSONSchema?.()
    : undefined;
  return isRecord(published) ? published : fail(
    `${what} must be a schema with parse() and toJSONSchema()`,
  );
}

/** The `input` of a tool that declares none: it takes no arguments. */
const NO_INPUT: RapidSchema = {
  parse(value) {
    const [extra] = Object.keys(value as Record<string, unknown>);
    if (extra !== undefined) throw new Error(`Unknown argument: ${extra}`);
    return value;
  },
  toJSONSchema: () => ({ type: 'object', additionalProperties: false }),
};

/** `value` as JSON, or the 500 for one JSON cannot carry. */
function toJson(action: string, value: unknown): string {
  const refuse = (cause?: unknown): never => {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message: `'${action}' returned a value JSON cannot carry`,
      cause: cause instanceof Error ? cause : undefined,
    });
  };
  const content = value as RapidContextResponse['content'];
  if (isStreamBody(content)) {
    toReadableStream(content).cancel().catch(() => {});
    return refuse();
  }
  if (content instanceof Uint8Array) return refuse();
  try {
    return JSON.stringify(value) ?? refuse();
  } catch (cause) {
    return refuse(cause);
  }
}

/** The JSON-RPC body of an error rapid answers under its own HTTP status. */
const refusal = (id?: string | number) =>
(
  status: number,
  payload: Record<string, unknown>,
): Record<string, unknown> =>
  errorMessage(
    id,
    status >= 500 ? RPC_CODES.INTERNAL_ERROR : status,
    String(payload.message),
    payload,
  );

/**
 * Serve a Model Context Protocol server at one address of `app`, for AI
 * clients to list and run what is registered on the object it returns.
 *
 * Every message is one POST answered with JSON; there are no sessions and no
 * streams. `middlewares` run for the address, after its `access`. A second call
 * with another `path` is a separate server.
 *
 * @throws {RapidError} RAPID_CONFIG for a missing `path`, a bad `ttl`, `filter`
 *   or origin, or an app that has started.
 */
export function mcp<S extends RapidContextState = RapidContextState>(
  app: Application<S>,
  options: McpOptions,
  ...middlewares: RapidHTTPMiddleware[]
): McpServer<S> {
  if (typeof options?.path !== 'string') fail('mcp() needs a path');
  const { instructions, access, filter, ttl = 300, mapError } = options;
  if (filter !== undefined && filter !== 'access') {
    fail("mcp() filter must be 'access'", { filter });
  }
  if (!Number.isFinite(ttl) || ttl < 0) {
    fail('mcp() ttl must be a number of seconds, 0 or more', { ttl });
  }
  const origins = new Set(options.origins);
  for (const origin of origins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
      fail(
        `mcp() origins entry '${origin}' is not a serialized origin (scheme://host[:port])`,
        { origin },
      );
    }
  }
  const about = {
    name: options.name ?? app.option('name')!,
    version: options.version ?? '1.0.0',
    ...(instructions === undefined ? {} : { instructions }),
    ttlMs: Math.round(ttl * 1000),
    // A shared cache may hand a public list to anybody.
    cacheScope: filter === undefined && access === undefined
      ? 'public'
      : 'private',
  } as const;
  const tools = new Map<string, Tool<S>>();
  const prompts = new Map<string, Prompt<S>>();

  /** The definitions this caller may see, in registration order. */
  const visible = async <D>(
    ctx: HTTPContext<S>,
    entries: Iterable<Entry<D>>,
  ): Promise<D[]> => {
    const all = [...entries];
    const shown = await Promise.all(all.map(async (entry) => {
      if (filter === undefined || entry.access === undefined) return true;
      // A list cut short by an outage would be kept as if it were the answer.
      if (ctx.authFailed !== undefined) {
        throw new RapidError('RAPID_AUTH_UNAVAILABLE');
      }
      return await app.authBinding?.authorize(
        ctx as unknown as HTTPContext,
        entry.access,
      ) === true;
    }));
    return all.filter((_, i) => shown[i]).map((entry) => entry.definition);
  };

  /** What `mapError` makes of an error, which stands when it returns nothing. */
  const mapped = async (thrown: unknown): Promise<unknown> => {
    try {
      return await mapError?.(thrown) ?? thrown;
    } catch (error) {
      return error;
    }
  };

  /**
   * Run a registered action as one: named on everything the request records,
   * judged by its `access`, then run. A refused `access` is the request's own
   * error; what `run` throws is `failed`'s to answer.
   */
  const act = async <T>(
    ctx: HTTPContext<S>,
    name: string,
    entry: Entry<unknown>,
    run: (action: string) => Promise<T>,
    failed: (error: RapidError, payload: Record<string, unknown>) => T,
  ): Promise<T> => {
    const action = `${path} ${name}`;
    ctx._enter(action);
    let admitted = false;
    const judged = async () => {
      if (entry.access !== undefined) {
        await enforceAccess(
          ctx as unknown as HTTPContext,
          entry.access,
          app.authBinding,
          action,
        );
      }
      admitted = true;
      return await run(action);
    };
    try {
      return await (app.tracer === undefined
        ? judged()
        : app.tracer.startActiveSpan(action, judged));
    } catch (thrown) {
      if (!admitted) throw thrown;
      const error = RapidError.from(await mapped(thrown));
      const server = error.status >= 500;
      app.meter?.error(error.code, ctx.type);
      app.log[server ? 'error' : 'warn'](
        `${action} ${server ? 'failed' : 'refused'}: ${error.message}`,
        {
          code: error.code,
          status: error.status,
          requestId: ctx.requestId,
          ...(server ? { stack: error.stack, ...error.context.debug } : {}),
        },
      );
      return failed(error, {
        ...error.payload(app.mode),
        requestId: ctx.requestId,
      });
    }
  };

  const callTool = async (
    ctx: HTTPContext<S>,
    name: string,
    input: Record<string, unknown>,
  ): Promise<McpToolResult | undefined> => {
    const tool = tools.get(name);
    if (tool === undefined) return undefined;
    return await act<McpToolResult>(ctx, name, tool, async (action) => {
      const value = await tool.handler(
        await validated(tool.input)(input),
        ctx,
      );
      if (tool.output !== undefined) {
        try {
          await tool.output.parse(value);
        } catch (cause) {
          throw responseContractError(action, cause);
        }
      } else {
        if (value === undefined) return {};
        if (typeof value === 'string') return { text: value };
      }
      const json = toJson(action, value);
      return { text: typeof value === 'string' ? value : json, data: value };
    }, (_, payload) => ({ text: JSON.stringify(payload), isError: true }));
  };

  const getPrompt = async (
    ctx: HTTPContext<S>,
    name: string,
    sent: Record<string, unknown>,
  ): Promise<McpPromptResult | undefined> => {
    const prompt = prompts.get(name);
    if (prompt === undefined) return undefined;
    const { description, arguments: declared = [] } = prompt.definition;
    return await act<McpPromptResult>(ctx, name, prompt, async (action) => {
      const read = readArguments(declared, sent);
      if ('refused' in read) {
        return {
          error: { code: RPC_CODES.INVALID_PARAMS, message: read.refused },
        };
      }
      const text: unknown = await prompt.handler(read.args, ctx);
      if (typeof text !== 'string') {
        throw new RapidError('RAPID_RESPONSE_INVALID', {
          message: `'${action}' must return a string`,
        });
      }
      return { description, text };
    }, (error, payload) => ({
      error: {
        code: error.status >= 500
          ? RPC_CODES.INTERNAL_ERROR
          : RPC_CODES.INVALID_PARAMS,
        message: String(payload.message),
        data: payload,
      },
    }));
  };

  const hostFor = (ctx: HTTPContext<S>): McpHost => ({
    ...about,
    ...(tools.size === 0 ? {} : {
      tools: {
        list: () => visible(ctx, tools.values()),
        call: (name, input) => callTool(ctx, name, input),
      },
    }),
    ...(prompts.size === 0 ? {} : {
      prompts: {
        list: () => visible(ctx, prompts.values()),
        get: (name, args) => getPrompt(ctx, name, args),
      },
    }),
  });

  /** One message in, its reply out. */
  const converse = async (ctx: HTTPContext<S>): Promise<McpReply> => {
    if (
      !/^application\/json\s*(;|$)/i.test(ctx.headers.get('content-type') ?? '')
    ) {
      throw new RapidError('RAPID_UNSUPPORTED_MEDIA', {
        message: 'Content-Type must be application/json',
      });
    }
    let message: unknown;
    try {
      message = await ctx.payload;
    } catch (thrown) {
      const error = RapidError.from(thrown);
      if (error.code !== 'RAPID_VALIDATION_FAILED') throw error;
      return failure(400, undefined, RPC_CODES.PARSE_ERROR, error.message);
    }
    const request = readRequest(message, ctx.headers);
    if (!('method' in request)) return request;
    ctx._errorBody = refusal(request.id);
    return await answer(request, hostFor(ctx));
  };

  app.post(
    options.path,
    access === undefined ? {} : { access },
    ...middlewares,
    builtInHandler(async (ctx: HTTPContext<S>) => {
      const { status, body } = await converse(ctx);
      ctx.response = { status, content: body ?? '' };
    }),
  );
  const route = app.routes.at(-1)!;
  const path = route.path;
  route.gate = async (ctx, next) => {
    ctx._errorBody = refusal();
    const origin = ctx.headers.get('origin');
    if (origin !== null && !origins.has(origin)) {
      throw new RapidError('RAPID_ACCESS_DENIED', {
        message: 'Origin not allowed',
      });
    }
    await next();
  };

  /** What both registrations check, then record the action. */
  const register = <
    E extends Entry<{ name: string }> & { handler: unknown },
  >(
    kind: 'TOOL' | 'PROMPT',
    registry: Map<string, E>,
    entry: E,
  ): McpServer<S> => {
    const { definition: { name } } = entry;
    const what = `${path} ${kind.toLowerCase()} '${name}'`;
    if (typeof entry.handler !== 'function') fail(`${what} needs a handler`);
    if (!isName(name)) {
      fail(`${what}: a name is 1 to 128 letters, digits, '_', '-' or '.'`);
    }
    if (registry.has(name)) fail(`${what} is registered twice`);
    if (entry.access !== undefined) assertAccess(what, entry.access);
    // An address guarded as a whole has no public action in it.
    const judged = entry.access ?? access;
    app._declareAction(what, {
      kind,
      action: `${path} ${name}`,
      ...(judged === undefined ? {} : { access: judged }),
    });
    registry.set(name, entry);
    return server;
  };

  const server: McpServer<S> = {
    tool(
      name,
      { title, description, input = NO_INPUT, output, annotations, access },
      handler,
    ) {
      const what = `${path} tool '${name}'`;
      const inputSchema = publish(`${what} input`, input);
      const refused = refuseInputSchema(inputSchema);
      if (refused !== undefined) fail(`${what} input ${refused}`);
      return register('TOOL', tools, {
        definition: {
          name,
          title,
          description,
          inputSchema,
          outputSchema: output && publish(`${what} output`, output),
          annotations,
        },
        input,
        output,
        access,
        handler,
      });
    },
    prompt(name, { title, description, arguments: args, access }, handler) {
      const names = args?.map((argument) => argument.name) ?? [];
      const repeated = names.find((own, i) => names.indexOf(own) !== i);
      if (repeated !== undefined) {
        fail(`${path} prompt '${name}' lists argument '${repeated}' twice`);
      }
      return register('PROMPT', prompts, {
        definition: { name, title, description, arguments: args },
        access,
        handler,
      });
    },
  };
  return server;
}
