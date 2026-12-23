/**
 * @fileoverview {@link ModuleHost} — mounts modules and offers what they
 * declare: scoped instances, commands, jobs and a spec.
 *
 * @module
 */

import { RUNTIME, type Runtime } from '@tundralibs/compat/runtime';
import { Cronus, isValidSchedule } from '@tundralibs/cronus';
import { Doctor } from '@tundralibs/doctor';
import {
  _attach,
  _scopeOf,
  _view,
  type BaseModule,
  type Frame,
} from './BaseModule.ts';
import { _systemFor, permits, SYSTEM } from './callers.ts';
import { methodsOf, moduleOf } from './decorators/mod.ts';
import { HostError, ModuleError } from './errors/mod.ts';
import { guard, inputOf, type Invoke, methodOf } from './guard.ts';
import { memoryLock, underLock } from './jobs.ts';
import { observed } from './observe.ts';
import { isPaging, pageSizes } from './paging.ts';
import { refuseRuntime } from './runtime.ts';
import type {
  ModuleAccessPointOptions,
  ModuleCaller,
  ModuleClass,
  ModuleEmittedEvent,
  ModuleEvent,
  ModuleFailure,
  ModuleHostOptions,
  ModuleHostSpec,
  ModuleJobSpec,
  ModuleOperation,
  ModuleOptions,
  ModulePageSizes,
  ModulePointSpec,
  ModuleRun,
  ModuleSchema,
  ModuleStartJobsOptions,
} from './types/mod.ts';
import { isUpload } from './uploads.ts';
import { inUnit } from './unitOfWork.ts';

/** One decorated method of one mounted module. */
type Entry = { instance: BaseModule; module: string; method: string };

type Mounted = {
  id: string;
  instance: BaseModule;
  options: ModuleOptions;
};

/** One access point, ready to run and to describe. */
type Point = Entry & {
  point: ModuleAccessPointOptions;
  input: ModuleSchema<Record<string, unknown>>;
  sizes: Required<ModulePageSizes>;
  invoke: Invoke;
};

type Listener = (event: ModuleEmittedEvent) => unknown;

/** The start and stop hooks, protected on the module. */
type Hooks = { _start?(): unknown; _stop?(): unknown };

const plainSchema = (
  schema: { toJSONSchema(): Record<string, unknown> },
): Record<string, unknown> => {
  const { $schema: _, ...rest } = JSON.parse(
    JSON.stringify(schema.toJSONSchema()),
  );
  return rest;
};

const pointSpec = ({ point, input, sizes }: Point): ModulePointSpec => {
  const { command, permission, open, unlisted, effect, summary, output } =
    point;
  const inputs = Object.entries(point.input);
  const window = inputs.find(([, schema]) => isPaging(schema))?.[0];
  const uploads = inputs.flatMap(([name, schema]) => {
    if (!isUpload(schema)) return [];
    const { maxSize, types } = schema.upload;
    const limits = { maxSize, types: [...types] };
    return [[name, limits] as [string, typeof limits]];
  });
  const described = plainSchema(input) as {
    properties?: Record<string, unknown>;
  };
  for (const [name] of uploads) {
    described.properties![name] = { type: 'string', format: 'binary' };
  }
  return {
    command,
    ...(permission === undefined ? {} : { permission }),
    ...(open === true ? { open } : {}),
    ...(unlisted === true ? { unlisted } : {}),
    effect,
    summary,
    input: described,
    ...(window === undefined ? {} : { paging: { input: window, ...sizes } }),
    ...(uploads.length === 0 ? {} : { uploads: Object.fromEntries(uploads) }),
    output: {
      kind: output.kind,
      ...(output.schema === undefined
        ? {}
        : { schema: plainSchema(output.schema) }),
    },
  };
};

const reportToConsole = ({ source, module, name, error }: ModuleFailure) =>
  console.error(`${module}: the ${source} for '${name}' failed`, error);

/** Holds one instance of each module. Made by {@link createHost}. */
export class ModuleHost {
  private readonly __modules = new Map<ModuleClass, Mounted>();
  private readonly __points = new Map<string, Point>();
  private readonly __jobs = new Map<string, Entry & { spec: ModuleJobSpec }>();
  private readonly __listeners = new Map<string, Entry[]>();
  private readonly __keptListeners = new Map<string, Entry[]>();
  private readonly __everywhere = new Set<Listener>();
  private readonly __options: ModuleHostOptions;
  private readonly __report: (failure: ModuleFailure) => void;
  private readonly __running = new Set<Promise<unknown>>();
  private __started: Mounted[] = [];
  private __cron: Cronus | undefined;

  /** A test replaces it. */
  private readonly __runtime: Runtime = RUNTIME;

  /**
   * Construct and check every module. Nothing starts.
   *
   * @throws {HostError} On a class without `@Module`, a repeated module,
   *   command, job or event name, a bad cron schedule, page sizes or upload
   *   limits that cannot work, an `input` that does not describe its method,
   *   an access point without `permission` or `open`, or a module that asks
   *   one not mounted; and whatever `inject()` throws for a port the container
   *   does not have.
   */
  constructor(options: ModuleHostOptions) {
    this.__report = options.onFailure ?? reportToConsole;
    this.__options = options;
    const container = options.container ?? Doctor.createContainer();
    const ids = new Set<string>();
    const events = new Set<string>();
    for (const target of options.modules) {
      const described = moduleOf(target);
      if (described === undefined) {
        throw new HostError(`${target.name} has no @Module of its own`);
      }
      const id = `${described.namespace}.${described.name}`;
      claim(ids, id, 'module');
      for (const { name } of described.events ?? []) {
        claim(events, name, 'event');
      }
      if (!container.knows(target)) {
        container.prescribe(target, {
          mode: 'SINGLETON',
          factory: () => new target(),
        });
      }
      const instance = container.dispense(target);
      const mounted = { id, instance, options: described };
      _attach(instance, {
        get: (other) => this.get(other),
        emit: (from, event, payload) =>
          this.__emit(mounted, from, event, payload),
        outside: options.unitOfWork?.outside,
        app: options.app,
      });
      this.__modules.set(target, mounted);
      this.__register(
        id,
        instance,
        pageSizes(id, described.paging, options.paging),
      );
    }
    for (const { id, options: { asks = [] } } of this.__modules.values()) {
      const missing = asks.find((target) => !this.__modules.has(target));
      if (missing !== undefined) {
        throw new HostError(
          `${id} asks ${missing.name}, which is not mounted in this host`,
        );
      }
    }
  }

  /**
   * The mounted instance of `target`, unscoped. Call `.as(caller)` on it to
   * act for someone.
   *
   * @throws {HostError} When `target` is not mounted.
   */
  public get<T extends BaseModule>(target: ModuleClass<T>): T {
    const found = this.__modules.get(target);
    if (found === undefined) {
      throw new HostError(`${target.name} is not mounted in this host`);
    }
    return found.instance as T;
  }

  /**
   * The access point `target` publishes under the method name `method`, or
   * `undefined` when it publishes none: what a transport derives a route from.
   *
   * @throws {HostError} When `target` is not mounted.
   */
  public operation(
    target: ModuleClass,
    method: string,
  ): ModuleOperation | undefined {
    const instance = this.get(target);
    const point = methodsOf(instance).get(method)?.point;
    const module = this.__modules.get(target)!.id;
    if (point === undefined) return undefined;
    const pagingInput = Object.keys(point.input)
      .find((name) => isPaging(point.input[name]!));
    return {
      ...point,
      module,
      ...(pagingInput === undefined ? {} : { pagingInput }),
    };
  }

  /**
   * Call an access point by its command name with a named input object, for
   * deliveries, runners and tests.
   *
   * @throws {ModuleError} NOT_FOUND `COMMAND_UNKNOWN`; INVALID
   *   `INPUT_INVALID` for an input that is no object or has a name the
   *   command does not take; and whatever the access point refuses with.
   */
  public async command(
    name: string,
    input: Readonly<Record<string, unknown>> = {},
    caller?: ModuleCaller,
  ): Promise<unknown> {
    const { instance, invoke } = this.__point(name);
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new ModuleError(
        'INVALID',
        'INPUT_INVALID',
        'The input must be an object',
      );
    }
    return await invoke(
      caller === undefined ? instance : instance.as(caller),
      input,
    );
  }

  /**
   * Whether `caller` may run the command `name`, without running it: what a
   * page needs to leave out a button. It answers for the permission alone;
   * the command can still refuse for its own reasons.
   *
   * @throws {ModuleError} NOT_FOUND `COMMAND_UNKNOWN`.
   */
  public allows(name: string, caller?: ModuleCaller): boolean {
    const { point: { permission } } = this.__point(name);
    return permission === undefined ||
      (caller !== undefined && permits(caller, permission));
  }

  /**
   * Hear every event of every module, for audit, telemetry or live updates.
   * `listener` runs after the `@On` and `@OnKept` methods, and before the emitter's `emit`
   * settles. An event emitted in a unit of work is heard once the unit is
   * kept, and never when it is undone. A listener that throws goes to
   * `onFailure`.
   *
   * @returns A function that stops it.
   */
  public onEvent(
    listener: (event: ModuleEmittedEvent) => unknown,
  ): () => void {
    // Wrapped, so the same function given twice is two listeners.
    const own: Listener = (event) => listener(event);
    this.__everywhere.add(own);
    return () => void this.__everywhere.delete(own);
  }

  /**
   * Every module, access point, event and job, as plain JSON. A schema shows
   * what guardian can express in JSON schema: a `.test()`, a transform and the
   * value of a default are not in it.
   */
  public spec(): ModuleHostSpec {
    return {
      version: 1,
      modules: [...this.__modules.values()].map(({ id, options }) => ({
        module: id,
        description: options.description,
        asks: (options.asks ?? []).map((target) =>
          this.__modules.get(target)!.id
        ),
        points: [...this.__points.values()]
          .filter(({ module }) => module === id).map(pointSpec),
        events: (options.events ?? []).map(({ name, schema }) => ({
          name,
          schema: plainSchema(schema),
        })),
        jobs: this.jobs().filter(({ module }) => module === id),
      })),
    };
  }

  /** Every declared job. */
  public jobs(): ModuleJobSpec[] {
    return [...this.__jobs.values()].map(({ spec }) => ({ ...spec }));
  }

  /**
   * Run a job now, as `SYSTEM` in this host's `app`, and return what it
   * returned.
   *
   * @throws {ModuleError} NOT_FOUND `JOB_UNKNOWN`; and whatever the job
   *   throws.
   */
  public async runJob(name: string): Promise<unknown> {
    const job = this.__jobs.get(name);
    if (job === undefined) {
      throw new ModuleError(
        'NOT_FOUND',
        'JOB_UNKNOWN',
        `There is no job '${name}'`,
      );
    }
    const { app } = this.__options;
    const caller = app === undefined ? SYSTEM : _systemFor({ app });
    const run: ModuleRun = Object.freeze({
      kind: 'job',
      name,
      module: job.module,
      caller,
    });
    const target = _view(job.instance, caller, { trusted: true, run });
    return await this.__track(
      this.__observe(
        run,
        async () => await methodOf(target, job.method).call(target),
      ),
    );
  }

  /**
   * Run every job on its schedule from now until {@link stop}. Each run takes
   * the job's lock first, so among processes that share `options.lock` one
   * runs it and the others skip that time. The lock is renewed while the job
   * runs. Losing it goes to `onFailure` and does not interrupt the job, so
   * another process may then start the same one. A job still running when its
   * next time comes is skipped that time; one that throws goes to
   * `onFailure`. {@link runJob} takes no lock.
   *
   * @throws {UnsupportedRuntimeError} On Cloudflare Workers, where no timer
   *   outlives a request. Call {@link runJob} from a cron trigger there.
   * @throws {HostError} When `leaseMs` is not a positive number.
   */
  public async startJobs(options: ModuleStartJobsOptions = {}): Promise<void> {
    if (this.__cron !== undefined) return;
    if (this.__runtime === 'WORKERS') {
      await refuseRuntime(
        'ModuleHost.startJobs',
        this.__runtime,
        'no timer outlives a request; call runJob() from a cron trigger',
      );
    }
    const { lock = memoryLock(), leaseMs = 60_000 } = options;
    if (!(leaseMs > 0 && leaseMs < Infinity)) {
      throw new HostError(`A lease of ${leaseMs} ms cannot work`);
    }
    const cron = this.__cron = new Cronus();
    for (const [name, { module, spec: { schedule } }] of this.__jobs) {
      const report = (source: 'job' | 'lock') => (error: unknown) =>
        this.__report({ source, name, module, error });
      const work = async () => {
        await this.runJob(name).catch(report('job'));
      };
      const stopped = () => this.__cron !== cron;
      cron.add(name, schedule, () =>
        this.__track(
          underLock(
            { lock, name, leaseMs, report: report('lock'), stopped },
            work,
          ),
        ));
    }
    cron.start();
  }

  /**
   * Run every module's `_start`, in mount order. When one throws, those
   * already started are stopped and the error is rethrown.
   */
  public async start(): Promise<void> {
    if (this.__started.length > 0) return;
    for (const mounted of this.__modules.values()) {
      try {
        this.__started.push(mounted);
        await (mounted.instance as unknown as Hooks)._start?.();
      } catch (error) {
        this.__started.pop();
        await this.stop().catch(() => {});
        throw error;
      }
    }
  }

  /**
   * Stop the schedule, wait for running jobs however long they take, then run
   * `_stop` on every started module in reverse. Every module gets its turn;
   * the first error is rethrown at the end.
   */
  public async stop(): Promise<void> {
    this.__cron?.stop();
    this.__cron = undefined;
    await Promise.allSettled(this.__running);
    const started = this.__started.reverse();
    this.__started = [];
    const errors: unknown[] = [];
    for (const { instance } of started) {
      try {
        await (instance as unknown as Hooks)._stop?.();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw errors[0];
  }

  /** Check and index every decorated method of `instance`. */
  private __register(
    module: string,
    instance: BaseModule,
    sizes: Required<ModulePageSizes>,
  ): void {
    for (
      const [method, { point, job, events, keptEvents }] of methodsOf(instance)
    ) {
      const entry = { instance, module, method };
      if (point !== undefined) {
        claim(this.__points, point.command, 'command');
        this.__checkPermission(point);
        const input = inputOf(point, sizes);
        const invoke = guard(instance, module, method, point, input, {
          observe: (run, work) => this.__observe(run, work),
          inUnit: (frame, work) =>
            inUnit(this.__options.unitOfWork, frame, work),
        });
        this.__points.set(point.command, {
          ...entry,
          point,
          input,
          sizes,
          invoke,
        });
      }
      if (job !== undefined) {
        claim(this.__jobs, job.name, 'job');
        if (!isValidSchedule(job.schedule)) {
          throw new HostError(
            `${job.name}: '${job.schedule}' is not a cron schedule`,
          );
        }
        const { name, schedule } = job;
        this.__jobs.set(name, { ...entry, spec: { name, schedule, module } });
      }
      for (
        const [listeners, heard] of [
          [this.__listeners, events],
          [this.__keptListeners, keptEvents],
        ] as const
      ) {
        for (const { name } of heard ?? []) {
          listeners.set(name, [...listeners.get(name) ?? [], entry]);
        }
      }
    }
  }

  /** @throws {HostError} When neither or both of the two are declared. */
  private __checkPermission(
    { command, permission, open }: ModuleAccessPointOptions,
  ): void {
    if (permission !== undefined && open === true) {
      throw new HostError(`${command} has both a permission and open`);
    }
    if (
      this.__options.requirePermission !== false &&
      permission === undefined && open !== true
    ) {
      throw new HostError(
        `${command} has no permission: declare one, or open: true, or create the host with requirePermission: false`,
      );
    }
  }

  /** @throws {ModuleError} NOT_FOUND `COMMAND_UNKNOWN`. */
  private __point(name: string): Point {
    const point = this.__points.get(name);
    if (point === undefined) {
      throw new ModuleError(
        'NOT_FOUND',
        'COMMAND_UNKNOWN',
        `There is no command '${name}'`,
      );
    }
    return point;
  }

  /** Run `work` with `onRun` told about it. */
  private __observe<T>(run: ModuleRun, work: () => Promise<T>): Promise<T> {
    return observed(this.__options.onRun, this.__report, run, work);
  }

  /** Have {@link stop} wait for `run`. */
  private async __track<T>(run: Promise<T>): Promise<T> {
    this.__running.add(run);
    try {
      return await run;
    } finally {
      this.__running.delete(run);
    }
  }

  /** Run `@On` listeners now; `@OnKept` and the host's own once the unit is kept. */
  private async __emit(
    { id, options: { events = [] } }: Mounted,
    from: BaseModule,
    event: ModuleEvent,
    payload: unknown,
  ): Promise<void> {
    const { name } = event;
    if (!events.includes(event)) {
      throw new HostError(
        `${id} emits '${name}', which its @Module does not list`,
      );
    }
    const { caller, __frame: frame } = _scopeOf(from);
    const { raisedFrom, unit } = frame;
    const info = Object.freeze({
      name,
      caller,
      ...(raisedFrom === undefined ? {} : { raisedFrom }),
    });
    const attempt = async (module: string, call: () => unknown) => {
      try {
        await call();
      } catch (error) {
        this.__report({ source: 'listener', name, module, error });
      }
    };
    const run = async (listeners: readonly Entry[] = [], frame: Frame) => {
      for (const { instance, module, method } of listeners) {
        await attempt(
          module,
          () =>
            methodOf(instance, method).call(
              _view(instance, caller, frame),
              payload,
              info,
            ),
        );
      }
    };
    await run(this.__listeners.get(name), frame);
    const heard = Object.freeze({ ...info, module: id, payload });
    const tell = async () => {
      const { unit: _, ...outside } = frame;
      await run(this.__keptListeners.get(name), outside);
      for (const listener of [...this.__everywhere]) {
        await attempt(id, () => listener(heard));
      }
    };
    if (unit?.after === undefined) await tell();
    else unit.after.push(tell);
  }
}

/** Refuse a name that is already taken, or take it when `taken` is a set. */
function claim(
  taken: Set<string> | ReadonlyMap<string, unknown>,
  name: string,
  what: string,
): void {
  if (taken.has(name)) {
    throw new HostError(`The ${what} '${name}' is declared twice`);
  }
  if (taken instanceof Set) taken.add(name);
}

/**
 * Mount `modules`: construct each through `container`, check what it
 * declares, and put the permission and input checks in front of its access
 * points.
 *
 * @throws {HostError} See {@link ModuleHost}.
 *
 * @example
 * ```ts
 * import { Guardian } from '@tundralibs/guardian';
 *
 * @Module({ namespace: 'demo', name: 'Greeter', description: 'Greets' })
 * class Greeter extends BaseModule {
 *   @AccessPoint({
 *     command: 'demo.greet',
 *     open: true,
 *     effect: 'read',
 *     summary: 'Greet someone',
 *     input: { name: Guardian.string().minLength(1) },
 *     output: one(Guardian.string()),
 *   })
 *   async greet(name: string): Promise<string> {
 *     return await Promise.resolve(`Hello ${name}`);
 *   }
 * }
 *
 * const host = createHost({ modules: [Greeter] });
 * await host.get(Greeter).greet('Ada');
 * await host.command('demo.greet', { name: 'Ada' });
 * ```
 */
export function createHost(options: ModuleHostOptions): ModuleHost {
  return new ModuleHost(options);
}
