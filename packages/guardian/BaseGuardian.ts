/**
 * @fileoverview `BaseGuardian` — abstract parent of every guardian.
 * Composes a transform chain via `.process(fn)`; offers `parse` /
 * `safeParse` / async siblings; carries metadata used by the
 * documentation emitters (`toOpenAPI` / `toJSONSchema` / `toMarkdown`).
 *
 * @module
 */

import { GuardianError } from './errors/Base.ts';
import {
  equals,
  gateAsyncStepResult,
  hoistLazy,
  isAdoptableThenable,
  isIn,
  isNotIn,
  mapSchemas,
  notEquals,
  refuseTypeMessages,
  test,
  thenableResultError,
} from './helpers/mod.ts';
import type {
  Brand,
  FinishedGuardian,
  GuardianMetaData,
  GuardianSafeParseResult,
  GuardianTransform,
  Refinement,
} from './types/mod.ts';

/**
 * Implementation return type for {@link BaseGuardian.optional}.
 * The two public overloads narrow this down — callers don't see
 * this shape directly. Extracted to silence S4323 (union-as-alias).
 *
 * @internal
 */
type _OptionalImplReturn<T, D> =
  | FinishedGuardian<T | D | undefined>
  | FinishedGuardian<T | D | undefined | null>;

/**
 * Minimal structural shape a guardian must expose to take part in the
 * deferred async probe (see {@link BaseGuardian._asyncProbeChildren}).
 * Structural rather than `BaseGuardian<unknown>` so containers can
 * hand back their children whatever their concrete generic parameter
 * is, without a cast.
 */
export type AsyncProbeTarget = {
  readonly metaData: GuardianMetaData | undefined;
};

/**
 * Metadata keys that should NOT be forwarded to emitted OpenAPI /
 * JSON Schema output. Some are handled explicitly upstream
 * (`title` / `description` / `format` / `examples` / `deprecated`
 * are routed to dedicated schema fields and shouldn't be duplicated
 * in the constraint loop). The rest are Guardian-internal
 * (`isAsync` / `isNullable` / `isOptional` flags, the structured
 * `path` field carried by errors, the `caseInsensitive` marker
 * EnumGuardian uses, the `validatorTypes` book-keeping). Anything
 * NOT in this set is forwarded so subclasses can attach
 * standard constraint keys (`minLength`, `multipleOf`, `pattern`,
 * `uniqueItems`, …) and have them flow through automatically.
 *
 * @internal
 */
const INTERNAL_METADATA_KEYS = new Set([
  // Already routed to dedicated fields by `toOpenAPI`:
  'title',
  'description',
  'examples',
  'deprecated',
  'format',
  // Protected finisher / parse-mode flags:
  'isAsync',
  'isNullable',
  'isOptional',
  // Guardian-internal book-keeping:
  'path',
  'caseInsensitive',
  'validatorTypes',
  'asyncPending',
  // Custom schema-emit override functions (intersection / instanceof /
  // never / preprocess) — consumed by UnknownGuardian's emit methods,
  // never forwarded as a schema constraint.
  'schemaEmit',
  // Runtime-only type-check messages, like every other error message.
  'requiredMessage',
  'typeMessage',
]);

/**
 * Abstract parent of every guardian. Holds the composed transform
 * chain (`_composedTransform`) and the metadata bag (`_metaData`)
 * used by the doc emitters. Subclasses extend it with type-specific
 * validators (e.g. `StringGuardian.minLength`,
 * `NumberGuardian.integer`).
 *
 * **Chain methods are immutable.** Every method that extends the chain
 * (`.process()`, `.test()`, `.equals()`, `.minLength()`, etc.) returns
 * a fresh guardian instance — the receiving instance is never mutated.
 * This matches Zod / Yup / Valibot convention and lets shared base
 * schemas be safely composed: `const NonEmpty = Guardian.string()
 * .minLength(1); const Email = NonEmpty.email();` leaves `NonEmpty`
 * untouched.
 *
 * **Throw contract.** Every chain-extension method (validators,
 * transforms, refinements — anything that ultimately funnels through
 * {@link process} or {@link test}) throws a {@link GuardianError} at
 * construction time if called after a finisher (`.optional()` /
 * `.nullable()`). Subclass validators (e.g. `.email()`,
 * `.minLength(3)`, `.integer()`) inherit this contract uniformly —
 * the per-method JSDoc doesn't repeat it. The complementary throw —
 * validation failure on the parsed input — is documented on
 * {@link parse} and {@link parseAsync}.
 *
 * @template T - The output type returned by `.parse()`. Initial
 *   guardians have `T` set by their constructor; `.process(fn)` can
 *   change it via the second constructor argument.
 *
 * @example
 * ```ts
 * import { Guardian, StringGuardian } from '@tundralibs/guardian';
 *
 * // The constructor argument keeps the result a StringGuardian, so
 * // `.minLength()` is still chainable after the transform.
 * const Trimmed = Guardian.string()
 *   .process((s) => s.trim(), StringGuardian)
 *   .minLength(1);
 *
 * Trimmed.parse('  hi  '); // 'hi'
 * ```
 */
export abstract class BaseGuardian<T> {
  /**
   * The chain as it currently stands — {@link _baseTransform} with
   * every chained step wrapped on top. `parse()` invokes this;
   * composite guardians call a child's copy directly to skip the
   * per-field `parse()` overhead on the hot path.
   */
  protected _composedTransform: GuardianTransform<unknown, T>;
  /**
   * The transform this guardian was CONSTRUCTED with — the bottom of
   * the composed chain. Every chain step (`.refine()` /
   * `.superRefine()` / `.transform()` / `.process()`) wraps a new
   * function on top of it, so `_composedTransform !== _baseTransform`
   * is the tell that a step was chained. Methods that rebuild the
   * guardian from its parts (object mode setters + schema
   * manipulation, tuple `rest()` / `labels()`) cannot carry those
   * steps over and refuse loudly rather than dropping them — see
   * {@link _assertNoChainedSteps}.
   */
  protected _baseTransform: GuardianTransform<unknown, T>;
  /**
   * Backing field for {@link metaData}. Read it directly only where a
   * deferred `lazy()` async probe must NOT be settled (inside the probe
   * itself, or on a construction-time hot path); everything else should
   * go through the getter.
   */
  protected _metaData: GuardianMetaData | undefined = undefined;
  /**
   * Schema type name the doc emitters (`toOpenAPI` / `toJSONSchema` /
   * `toMarkdown`) put on the wire. It is the **emitted** name, not
   * necessarily the runtime `typeof` — `DateGuardian` sets `'string'`
   * because JSON Schema has no date type.
   */
  protected readonly _type: string = 'unknown';
  /**
   * `true` while this guardian's async verdict is **provisional**: a
   * `lazy()` thunk somewhere in its subtree wasn't resolvable when the
   * probe last ran (the forward / mutual / self reference `lazy()`
   * exists for). While set, {@link metaData} re-probes the children
   * instead of trusting the construction-time verdict, so the async
   * flag lands before the first parse. Composite guardians read it to
   * decide whether their parse-time path needs a refresh.
   *
   * @internal
   */
  protected _asyncProbePending: boolean = false;
  /** Re-entrancy guard — a cyclic (recursive) schema probes itself. */
  private __asyncProbing: boolean = false;

  /**
   * Doc + validation metadata bag attached to this guardian.
   *
   * Reading it also settles a **deferred async probe**: when a child
   * `lazy()` thunk couldn't be resolved at construction time, the
   * probe is retried here (and is a single boolean test otherwise).
   * That is what makes `isAsync` correct for forward-referenced and
   * recursive schemas, whose thunk target only exists after the
   * container was built.
   */
  get metaData(): GuardianMetaData | undefined {
    if (this._asyncProbePending) this._refreshAsyncProbe();
    return this._metaData;
  }

  /**
   * Seeds a new chain. Chain methods go through {@link _cloneWith}
   * rather than calling this directly.
   *
   * @param initialTransform - Bottom of the chain: validates raw input
   *   and converts it to `T`. Subclass constructors pass their own type
   *   check (and coercion) here.
   * @param metaData - Copied rather than retained by reference, so each
   *   instance owns its bag and constraint setters can't leak into the
   *   caller's variable.
   */
  constructor(
    initialTransform: GuardianTransform<unknown, T>,
    metaData?: GuardianMetaData,
  ) {
    this._composedTransform = initialTransform;
    this._baseTransform = initialTransform;

    // Spread the caller-supplied bag so each instance owns its own
    // metadata object. Subclass constructors (e.g. DateGuardian
    // defaulting `format: 'date-time'`) — and constraint setters
    // like `result._metaData.format = '...'` — would otherwise
    // mutate a shared reference and leak into the caller's variable.
    if (metaData) {
      this._metaData = { ...metaData };
      // A clone of a guardian whose async verdict was still
      // provisional inherits the marker; re-arm the probe so the
      // copy settles it too instead of trusting a stale `false`.
      if (metaData.asyncPending === true) this._asyncProbePending = true;
    }
  }

  /**
   * Guardians whose async-ness this one inherits — a container's
   * children. Composite guardians (Object / Array / Tuple / Record /
   * Set / Map / DiscriminatedUnion) and {@link LazyGuardian} override
   * it; everything else has no children and the probe is a no-op.
   *
   * May THROW: a `lazy()` override resolves its thunk here, which
   * raises a TDZ `ReferenceError` while the target binding is still
   * unassigned. {@link _refreshAsyncProbe} catches that and keeps the
   * verdict provisional.
   *
   * @internal
   */
  protected _asyncProbeChildren(): ReadonlyArray<
    AsyncProbeTarget | undefined
  > {
    return [];
  }

  /**
   * Record that this guardian carries an async step. Subclasses that
   * also cache the verdict in a private field consulted by their
   * parse-time transform (`__async`) override this and flip it too.
   *
   * @internal
   */
  protected _markAsync(): void {
    this._metaData = { ...(this._metaData ?? {}), isAsync: true };
  }

  /**
   * Construction-time async probe, called by every composite guardian
   * once its children are assigned. Marks the guardian async when a
   * child already reports `isAsync`, and arms the deferred re-probe
   * when a child's verdict isn't available yet.
   *
   * @internal
   */
  protected _initAsyncProbe(): void {
    // An inherited flag (clone / explicit metadata) still has to reach
    // the subclass's parse-time cache.
    if (this._metaData?.isAsync === true) this._markAsync();
    this._asyncProbePending = true;
    this._refreshAsyncProbe();
  }

  /**
   * Re-run the child async probe while the verdict is provisional.
   *
   * Containers used to read `child.metaData?.isAsync` exactly once, at
   * their own construction. That is too early for `lazy()`: a
   * forward-referenced thunk target doesn't exist yet, so the parent
   * latched "sync" forever and a nested async step was silently
   * bypassed (its pending Promise was stored straight into the field
   * slot). Keeping the probe provisional until every `lazy()` in the
   * subtree resolves fixes that without costing anything on ordinary
   * schemas — `_asyncProbePending` is `false` for them from the start.
   *
   * The pending marker is published on `_metaData.asyncPending` so a
   * grandparent inherits it and keeps re-probing too. It is cleared
   * for the duration of the probe so a cyclic schema (which re-enters
   * through its own `lazy()`) doesn't see itself as pending and stay
   * provisional forever.
   *
   * @internal
   */
  protected _refreshAsyncProbe(): void {
    if (!this._asyncProbePending || this.__asyncProbing) return;
    this.__asyncProbing = true;
    this.__setAsyncPending(false);
    let pending = false;
    let hasAsyncChild = false;
    try {
      for (const child of this._asyncProbeChildren()) {
        const md = child?.metaData;
        if (md?.isAsync === true) hasAsyncChild = true;
        else if (md?.asyncPending === true) pending = true;
      }
    } catch {
      // A `lazy()` thunk in the child list isn't resolvable yet
      // (forward / mutual / self reference — the TDZ read throws).
      // Stay provisional; by parse time the binding is assigned.
      pending = true;
    } finally {
      this.__asyncProbing = false;
      // NOT an early return on the first async child: a container can
      // be async AND still hold an unresolved `lazy()` elsewhere in its
      // schema, and its parent needs both facts.
      if (hasAsyncChild) this._markAsync();
      this.__setAsyncPending(pending);
    }
  }

  /** Publish / clear the provisional marker. @internal */
  private __setAsyncPending(pending: boolean): void {
    this._asyncProbePending = pending;
    if (pending) {
      this._metaData = { ...(this._metaData ?? {}), asyncPending: true };
    } else if (this._metaData?.asyncPending !== undefined) {
      const { asyncPending: _dropped, ...rest } = this._metaData;
      // Collapse back to `undefined` when the marker was the only key,
      // so a guardian that never carried metadata keeps reporting
      // `metaData === undefined` once the probe settles.
      this._metaData = Object.keys(rest).length === 0 ? undefined : rest;
    }
  }

  /**
   * Refuse a rebuild-from-parts operation that would silently drop
   * previously chained steps.
   *
   * Object mode setters (`strict` / `strip` / `passthrough` /
   * `catchall`), object schema manipulation (`extend` / `pick` /
   * `omit` / `partial` / `required` / `property` / `merge` /
   * `deepPartial` / `renameField`) and tuple `rest()` / `labels()` all
   * construct a fresh guardian from the schema alone — the new
   * instance's transform closure has to bind to the NEW instance, so
   * the old `_composedTransform` cannot be carried over. Any
   * `.refine()` / `.superRefine()` / `.transform()` / `.process()`
   * step added first would vanish, quietly weakening validation (e.g.
   * `object({...}).refine(passwordsMatch).partial()` would accept data
   * violating the refinement). Throw instead; the idiomatic fix is to
   * derive first and chain afterwards.
   *
   * @param method - Name of the refusing method, for the message.
   * @param rebuiltFrom - What the fresh guardian is rebuilt from.
   * @internal
   */
  protected _assertNoChainedSteps(
    method: string,
    rebuiltFrom: string,
  ): void {
    if (this._composedTransform === this._baseTransform) return;
    throw new GuardianError(
      `Cannot call ${method}() after refinements or transforms have been ` +
        `chained — ${method}() rebuilds the guardian from its ` +
        `${rebuiltFrom} and would silently drop them. Call ${method}() ` +
        `BEFORE adding .refine()/.superRefine()/.transform()/.process() ` +
        `steps.`,
      {
        expected: `${method}() before refinements/transforms`,
        got: `${method}() after chained steps`,
        gotIsLabel: true,
        comparison: 'method_order',
        type: 'validation',
      },
    );
  }

  /**
   * Append a transform step to the chain. The workhorse method —
   * `.test`, `.equals`, `.minLength`, `.refine`, etc. all dispatch
   * through here.
   *
   * If `fn` is an `async function`, the chain flips to async-aware
   * composition; `parseAsync` becomes mandatory afterwards. Sync
   * functions that hand-roll a `Promise` return aren't detected
   * (use an `async` keyword if you need detection).
   *
   * **This overload omits the constructor.** At runtime the new
   * instance is built from `this.constructor`, so the runtime class is
   * preserved; statically the result widens to
   * {@link BaseGuardian}`<U>` and the subclass surface
   * (`.minLength()`, `.integer()`, …) is no longer reachable. To keep
   * chaining subclass validators, pass that subclass as the
   * `constructor` argument — see the second overload.
   *
   * @template U - Output type after this step.
   * @param fn - Receives the current chain output; returns the next.
   * @returns A fresh guardian carrying the extended chain, typed as
   *   {@link BaseGuardian}`<U>`. The receiving instance is never
   *   mutated.
   * @throws {GuardianError} If called after `.optional()` / `.nullable()`.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * // Runtime class stays StringGuardian; static type is
   * // BaseGuardian<string>.
   * Guardian.string().process((s) => s.trim());
   * ```
   */
  process<U>(fn: GuardianTransform<T, U>): BaseGuardian<U>;
  /**
   * Append a transform step and pin the result's guardian class.
   *
   * Passing `constructor` does two things at once: it selects the
   * runtime class the fresh instance is built from, AND it keeps the
   * result statically typed as that class — so subclass validators
   * stay chainable after the transform. Pass a DIFFERENT class to
   * cross types (string → number via `NumberGuardian`), or the SAME
   * class to stay put (`StringGuardian`) and go on calling
   * `.minLength()` / `.pattern()` / … afterwards.
   *
   * @template U - Output type after this step.
   * @template V - Resulting guardian class, inferred from `constructor`.
   * @param fn - Receives the current chain output; returns the next.
   * @param constructor - Guardian class the result is constructed from
   *   and typed as.
   * @returns A fresh `V` carrying the extended chain. The receiving
   *   instance is never mutated.
   * @throws {GuardianError} If called after `.optional()` / `.nullable()`.
   *
   * @example
   * ```ts
   * import {
   *   Guardian,
   *   NumberGuardian,
   *   StringGuardian,
   * } from '@tundralibs/guardian';
   *
   * // Stay in StringGuardian — `.minLength()` is still available.
   * Guardian.string().process((s) => s.trim(), StringGuardian).minLength(1);
   *
   * // Cross into NumberGuardian — `.integer()` is now available.
   * Guardian.string()
   *   .process((s) => parseInt(s, 10), NumberGuardian)
   *   .integer();
   * ```
   */
  process<U, V extends BaseGuardian<U>>(
    fn: GuardianTransform<T, U>,
    constructor: new (
      initialTransform?: GuardianTransform<unknown, U>,
      metaData?: GuardianMetaData,
    ) => V,
  ): V;
  process<U, V extends BaseGuardian<U> = BaseGuardian<U>>(
    fn: GuardianTransform<T, U>,
    constructor?: new (
      initialTransform?: GuardianTransform<unknown, U>,
      metaData?: GuardianMetaData,
    ) => V,
  ): V | BaseGuardian<U> {
    // Prevent further processing after nullable() or optional()
    if (this._metaData?.isNullable) {
      throw new GuardianError(
        'Cannot call process() after nullable(). nullable() is a finisher method.',
        {
          expected: 'process() before nullable()',
          got: 'process() after nullable()',
          gotIsLabel: true,
          comparison: 'method_order',
          type: 'validation',
        },
      );
    }
    if (this._metaData?.isOptional) {
      throw new GuardianError(
        'Cannot call process() after optional(). optional() is a finisher method.',
        {
          expected: 'process() before optional()',
          got: 'process() after optional()',
          gotIsLabel: true,
          comparison: 'method_order',
          type: 'validation',
        },
      );
    }

    const currentTransform = this._composedTransform;

    // Track async-ness at build time. The chain is async if any prior
    // step was async OR if the new `fn` is an async function.
    // `AsyncFunction` is detected by `constructor.name` — reliable for
    // `async function` and `async () => …`. Sync functions that hand-
    // roll a Promise return are not detected; users with that pattern
    // pay the same cost they did before (the `instanceof Promise` guard
    // on the async-aware branch still awaits a genuine leaked Promise).
    // Read through the getter so a deferred `lazy()` probe settles
    // first — otherwise a forward-referenced async child would still
    // read as sync here and compose the non-awaiting branch.
    const wasAsync = this.metaData?.isAsync === true;
    const newFnAsync = (fn as { constructor?: { name?: string } })
      .constructor?.name === 'AsyncFunction';
    const willBeAsync = wasAsync || newFnAsync;
    // Verdict still provisional (an unresolved `lazy()` in the
    // subtree)? Compose the awaiting branch defensively — it is
    // correct for sync values too, just marginally slower.
    const mayBecomeAsync = willBeAsync || this._asyncProbePending;

    // When the chain is purely sync, build a flat composition with no
    // per-call promise/thenable guard. Saves a branch + property read
    // per step per parse. Across a chain of 5-10 validators this is a
    // meaningful win on the hot path.
    const composedTransform: GuardianTransform<unknown, U> = mayBecomeAsync
      ? (input: unknown) => {
        const intermediateResult = currentTransform(input);
        // A genuine leaked async step is a real `Promise` — await it,
        // then apply `fn` to the resolution and gate the step's result
        // so a thenable-shaped VALUE is refused rather than adopted
        // (see `gateAsyncStepResult`). A non-`Promise` thenable HERE is
        // a value handed back by a prior sync step; threading it
        // through `.then` would let promise adoption destroy it, so
        // refuse it up front too. This keeps parseAsync's thenable
        // refusal uniform across every step boundary, not just the top.
        if (intermediateResult instanceof Promise) {
          return intermediateResult.then((resolved) =>
            gateAsyncStepResult(fn(resolved))
          );
        }
        if (isAdoptableThenable(intermediateResult)) {
          throw thenableResultError(intermediateResult);
        }
        return fn(intermediateResult);
      }
      // Sync branch: the chain is purely sync, so `currentTransform`
      // returns `T` not `T | Promise<T>` — cast helps TS narrow it.
      : (input: unknown) => fn(currentTransform(input) as T); //NOSONAR — load-bearing in sync branch

    // Clone the metadata so the caller can attach constraint flags
    // (e.g. minLength) without leaking into the parent.
    const nextMetaData: GuardianMetaData = {
      ...this._metaData,
      ...(willBeAsync ? { isAsync: true } : {}),
    };

    // Caller-supplied constructor (e.g. crossing string → number via
    // `.process(..., NumberGuardian)`) overrides the default
    // subclass-aware seam.
    if (constructor) {
      return new constructor(composedTransform, nextMetaData);
    }
    // Cross-generic cast: `composedTransform` is typed `<U>` but
    // `_cloneWith` parameterises on `<T>`. The cast through `unknown`
    // is required — the parameterisations are unrelated as far as TS
    // is concerned, even though the new instance's output type
    // genuinely IS `U`.
    return this._cloneWith(
      composedTransform as unknown as GuardianTransform<unknown, T>,
      nextMetaData,
    ) as unknown as BaseGuardian<U>;
  }

  /**
   * Hook subclasses override when they carry constructor-determined
   * invariants beyond `(initialTransform, metaData)` — e.g.
   * `ObjectGuardian` needs its `_schema` preserved and its `_mode`
   * carried over to the copy.
   *
   * Called by every immutable chain operation
   * (`process`, `nullable`, `optional`, `describe`). The default
   * implementation constructs a fresh instance via `this.constructor`
   * with **no initial transform** — some subclass constructors
   * (e.g. `StringGuardian`) wrap their `initialTransform` argument
   * with coercion logic, which would double-wrap the already-composed
   * transform passed here. We bypass that by assigning
   * `_composedTransform` directly after construction.
   *
   * @internal
   */
  protected _cloneWith(
    transform: GuardianTransform<unknown, T>,
    metaData: GuardianMetaData | undefined,
  ): this {
    const Ctor = this.constructor as new (
      initialTransform?: GuardianTransform<unknown, T>,
      metaData?: GuardianMetaData,
    ) => this;
    const cloned = new Ctor(undefined, metaData);
    cloned._composedTransform = transform;
    return cloned;
  }

  /**
   * Add a predicate step. Throws `GuardianError(error)` if `fn`
   * returns a falsy value; passes the input through unchanged
   * otherwise. Doesn't reshape data — use {@link process} if you
   * need to transform.
   *
   * @param fn - Predicate; truthy = pass, falsy = fail.
   * @param error - Custom message for the thrown `GuardianError`.
   * @param expected - Tooling hint stored on the error's `context.expected`.
   * @returns The guardian with the test applied.
   * @throws {GuardianError} If called after `.optional()` / `.nullable()`.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().test(
   *   (s) => s.length >= 5,
   *   'must be at least 5 characters',
   * );
   * ```
   */
  test(
    fn: (value: T) => unknown,
    error?: string,
    expected?: unknown,
  ): BaseGuardian<T> {
    // Prevent validation after nullable() or optional()
    if (this._metaData?.isNullable) {
      throw new GuardianError(
        'Cannot call test() after nullable(). nullable() is a finisher method.',
        {
          expected: 'test() before nullable()',
          got: 'test() after nullable()',
          gotIsLabel: true,
          comparison: 'method_order',
          type: 'validation',
        },
      );
    }
    if (this._metaData?.isOptional) {
      throw new GuardianError(
        'Cannot call test() after optional(). optional() is a finisher method.',
        {
          expected: 'test() before optional()',
          got: 'test() after optional()',
          gotIsLabel: true,
          comparison: 'method_order',
          type: 'validation',
        },
      );
    }

    // Detect an async predicate up front. The `test()` helper wraps
    // `fn` in a plain (sync) arrow that merely *returns* a Promise for
    // async predicates, so `process()`'s `AsyncFunction.name` check
    // can't see through the wrapper. Flip the async flag manually,
    // exactly as `refine()` does — otherwise a failing async predicate
    // would silently pass on the sync `parse()` path (which returns the
    // pending Promise, never awaiting the rejection).
    const isAsyncFn =
      (fn as { constructor?: { name?: string } }).constructor?.name ===
        'AsyncFunction';
    const result = this.process(test(fn, error, expected));
    if (isAsyncFn) {
      result._metaData ??= {};
      result._metaData.isAsync = true;
    }
    return result;
  }

  /**
   * Validates that the result equals the expected value.
   * Strict-equality check against `expected`. Throws on inequality.
   *
   * @throws {GuardianError} If called after `.optional()` /
   *   `.nullable()` (propagated from {@link process}).
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().equals('admin', 'Only admin allowed');
   * ```
   */
  equals(expected: T, error?: string): this {
    return this.process(equals(expected, error)) as this;
  }

  /**
   * Strict-inequality check — input must NOT equal `expected`.
   *
   * @throws {GuardianError} If called after `.optional()` /
   *   `.nullable()` (propagated from {@link process}).
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().notEquals('forbidden');
   * ```
   */
  notEquals(expected: T, error?: string): this {
    return this.process(notEquals(expected, error)) as this;
  }

  /**
   * Input must be present in `allowedValues`. Use this for small
   * allow-lists on already-typed values; for typed enums prefer
   * {@link Guardian.enum}.
   *
   * @throws {GuardianError} If called after `.optional()` /
   *   `.nullable()` (propagated from {@link process}).
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().isIn(['draft', 'published', 'archived']);
   * ```
   */
  isIn(allowedValues: T[], error?: string): this {
    return this.process(isIn(allowedValues, error)) as this;
  }

  /**
   * Input must NOT be present in `forbiddenValues`.
   *
   * @throws {GuardianError} If called after `.optional()` /
   *   `.nullable()` (propagated from {@link process}).
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().isNotIn(['admin', 'root', 'system']);
   * ```
   */
  isNotIn(forbiddenValues: T[], error?: string): this {
    return this.process(isNotIn(forbiddenValues, error)) as this;
  }

  /**
   * Add a refinement step — a predicate with a required message and
   * optional structured `path`. Sister method to {@link test} with
   * three differences:
   *
   *  1. The message is mandatory, encouraging human-readable failures.
   *  2. An optional `path` segment lands in `GuardianError.path` so
   *     form / API consumers can locate the failing value
   *     programmatically via {@link GuardianError.leafErrors}.
   *  3. Async validators (declared `async function`) are detected at
   *     build time and the chain flips to async-aware composition;
   *     `parseAsync` becomes mandatory.
   *
   * Errors thrown by the validator itself (rather than returned as
   * `false`) get wrapped with a `Refinement validation failed:` prefix
   * so they're distinguishable from predicate-returned-false failures.
   * Pre-existing `GuardianError`s pass through unchanged.
   *
   * @param validator - Predicate. Truthy result passes; falsy throws.
   * @param message   - Error message used when the predicate fails.
   * @param path      - Optional path segment (string key or number
   *   index) attached to the resulting error.
   *
   * @throws {GuardianError} If called after `.optional()` /
   *   `.nullable()` (propagated from {@link process}).
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * declare function emailExists(email: string): Promise<boolean>;
   *
   * // Cross-DB uniqueness check on a string
   * const UniqueEmail = Guardian.string()
   *   .email()
   *   .refine(
   *     async (v) => !(await emailExists(v)),
   *     'email is already taken',
   *   );
   *
   * // Cross-field invariant on an object (subclass uses this same API)
   * const Register = Guardian.object({
   *   password: Guardian.string().minLength(8),
   *   confirmPassword: Guardian.string(),
   * }).refine(
   *   (d) => d.password === d.confirmPassword,
   *   'passwords must match',
   *   'confirmPassword',
   * );
   * ```
   */
  refine(
    validator: (value: T) => boolean | Promise<boolean>,
    message: string,
    path?: string | number,
  ): this {
    const isAsyncFn =
      (validator as { constructor?: { name?: string } }).constructor?.name ===
        'AsyncFunction';

    const makeRefineError = (value: T): GuardianError =>
      new GuardianError(message, {
        expected: 'refinement validation to pass',
        got: value,
        comparison: 'refinement',
        type: 'refinement_failure',
        ...(path !== undefined ? { path: [path] } : {}),
      });

    const wrapThrow = (err: unknown, value: T): GuardianError => {
      if (err instanceof GuardianError) return err;
      return new GuardianError(
        `Refinement validation failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
        {
          expected: 'refinement validation to complete',
          got: value,
          comparison: 'refinement_validation',
          type: 'refinement_error',
          ...(path !== undefined ? { path: [path] } : {}),
        },
      );
    };

    const wrapped = (value: T): T | Promise<T> => {
      let isValid: boolean | Promise<boolean>;
      try {
        isValid = validator(value);
      } catch (err) {
        throw wrapThrow(err, value);
      }
      if (isValid instanceof Promise) {
        return isValid.then(
          (ok) => {
            if (!ok) throw makeRefineError(value);
            // The async predicate passed, so `value` flows on unchanged.
            // Returning it straight out of this native `.then` would let
            // promise adoption destroy a thenable-shaped `value`; gate it
            // so such a value is refused instead of silently adopted.
            return gateAsyncStepResult(value);
          },
          (err) => {
            throw wrapThrow(err, value);
          },
        );
      }
      if (isValid) return value;
      throw makeRefineError(value);
    };

    const result = this.process(wrapped) as this;
    // `wrapped` is a sync function that may return a Promise (the
    // async validator path) — `process()`'s `AsyncFunction.name`
    // check doesn't catch that, so flip the flag manually.
    if (isAsyncFn) {
      result._metaData ??= {};
      result._metaData.isAsync = true;
    }
    return result;
  }

  /**
   * Batch-refine: add a **single** chain step that runs every check in
   * `refinements` and ACCUMULATES their failures before throwing —
   * unlike a chain of `.refine()` calls, which adds N sequential
   * throw-on-first-failure steps that short-circuit. Reach for it when
   * you want every failing check surfaced in one aggregate error, e.g.
   * a form flow that flags all the bad fields at once.
   *
   * Universal: defined here on {@link BaseGuardian} so **every** guardian
   * inherits the same accumulating implementation — scalar guardians
   * (string / number / …) and composites (object / array / record / …)
   * alike. The machinery is generic in the guardian's output type `T`;
   * each {@link Refinement}'s `path` is optional and the aggregate falls
   * back to `refinement_N` when it's absent, so a refinement over a
   * scalar (which has no field path) still works.
   *
   * Sync and async predicates are both supported: if any validator is an
   * `async function` the whole step flips to async-aware composition and
   * `parseAsync` becomes mandatory (`isAsync` metadata is set so
   * {@link parse} refuses the chain up front).
   *
   * The thrown error follows the same shape `ObjectGuardian` used
   * previously: no failures ⇒ `data` passes through; one failure without
   * a path ⇒ that failure is thrown directly; otherwise an aggregate
   * `GuardianError` whose `.message` joins the per-refinement messages
   * and whose `.context.cause` keys each failure by its declared `path`
   * (or `refinement_N`).
   *
   * @param refinements - The checks to run and accumulate.
   * @returns A fresh guardian carrying the accumulating step. The
   *   receiving instance is never mutated.
   * @throws {GuardianError} If called after `.optional()` /
   *   `.nullable()` (propagated from {@link process}).
   *
   * @example
   * ```ts
   * import { Guardian, GuardianError } from '@tundralibs/guardian';
   *
   * // Scalar: BOTH failing checks surface in one aggregate error.
   * const Password = Guardian.string().superRefine([
   *   { validator: (s) => s.length >= 8, message: 'too short' },
   *   { validator: (s) => /\d/.test(s), message: 'needs a digit' },
   * ]);
   *
   * const [err] = Password.safeParse('abc');
   * if (err instanceof GuardianError) {
   *   err.message; // '2 refinement error(s): too short; needs a digit'
   * }
   * ```
   */
  superRefine(refinements: Array<Refinement<T>>): this {
    // Snapshot the checks so a later mutation of the caller's array
    // can't retroactively change validation.
    const checks = refinements.map((r) => ({ ...r }));
    const hasAsync = checks.some((r) =>
      (r.validator as { constructor?: { name?: string } }).constructor
        ?.name === 'AsyncFunction'
    );

    const accumulator = (data: T): T | Promise<T> => {
      if (!hasAsync) {
        const failures = this.__collectRefinementFailuresSync(checks, data);
        return this.__aggregateRefinementFailures(failures, data);
      }
      return this.__collectRefinementFailuresAsync(checks, data).then((f) =>
        // `__aggregateRefinementFailures` returns `data` unchanged when
        // every async predicate passes. Returning it straight out of this
        // native `.then` would let promise adoption destroy a thenable-
        // shaped value, so gate it at the shared choke point instead.
        gateAsyncStepResult(this.__aggregateRefinementFailures(f, data))
      );
    };

    const result = this.process(accumulator) as this;
    if (hasAsync) {
      // `accumulator` is a sync arrow that merely RETURNS a Promise on the
      // async path — `process()`'s `AsyncFunction.name` check can't see
      // through it, so flip the flag manually (exactly as `refine()` /
      // `test()` do). Without this a failing async refinement would
      // silently pass on the sync `parse()` path.
      result._metaData ??= {};
      result._metaData.isAsync = true;
    }
    return result;
  }

  /**
   * Build a refinement-failure record for a single failed predicate.
   * Kept as a method (not inlined in the accumulators) so the loop's
   * cognitive complexity stays bounded.
   *
   * @internal
   */
  private __makeRefinementFailure(
    refinement: Refinement<T>,
    data: T,
  ): { path: string | undefined; error: GuardianError } {
    return {
      path: refinement.path,
      error: new GuardianError(refinement.message, {
        expected: 'refinement validation to pass',
        got: data,
        comparison: 'refinement_validation',
        type: 'refinement_failure',
        // Carry the declared path on the leaf itself so `leafErrors()`
        // reports the failing field, mirroring `refine()`'s
        // `makeRefineError`. The aggregate keys its cause map by the
        // same path.
        ...(refinement.path !== undefined ? { path: [refinement.path] } : {}),
      }),
    };
  }

  /**
   * Wrap a non-`GuardianError` thrown by a user-supplied validator into
   * one. These are programmer errors (validator threw rather than
   * returned false) and bubble immediately rather than accumulate.
   *
   * @internal
   */
  private __wrapValidatorThrow(err: unknown, data: T): GuardianError {
    if (err instanceof GuardianError) return err;
    return new GuardianError(`Refinement validation failed: ${err}`, {
      expected: 'refinement validation to complete',
      got: data,
      comparison: 'refinement_validation',
      type: 'refinement_error',
    });
  }

  /**
   * Run a list of refinement checks synchronously and collect every
   * predicate that returned `false`. Throws on a programmer error
   * (validator threw, or an async validator slipped into the sync path).
   *
   * @internal
   */
  private __collectRefinementFailuresSync(
    checks: ReadonlyArray<Refinement<T>>,
    data: T,
  ): Array<{ path: string | undefined; error: GuardianError }> {
    const failures: Array<{ path: string | undefined; error: GuardianError }> =
      [];
    for (const r of checks) {
      let isValid: boolean | Promise<boolean>;
      try {
        isValid = r.validator(data);
      } catch (err) {
        throw this.__wrapValidatorThrow(err, data);
      }
      if (isValid instanceof Promise) {
        throw new GuardianError(
          'Cannot use parse() with async refinement. Use parseAsync().',
          {
            expected: 'synchronous validation',
            got: 'async refinement',
            gotIsLabel: true,
            comparison: 'refinement_validation',
            type: 'async_validation',
          },
        );
      }
      if (!isValid) failures.push(this.__makeRefinementFailure(r, data));
    }
    return failures;
  }

  /**
   * Async sibling of {@link __collectRefinementFailuresSync}. Awaits
   * each predicate and otherwise applies the same semantics.
   *
   * @internal
   */
  private async __collectRefinementFailuresAsync(
    checks: ReadonlyArray<Refinement<T>>,
    data: T,
  ): Promise<Array<{ path: string | undefined; error: GuardianError }>> {
    const failures: Array<{ path: string | undefined; error: GuardianError }> =
      [];
    for (const r of checks) {
      try {
        const isValid = await r.validator(data);
        if (!isValid) failures.push(this.__makeRefinementFailure(r, data));
      } catch (err) {
        throw this.__wrapValidatorThrow(err, data);
      }
    }
    return failures;
  }

  /**
   * Shared aggregator used by {@link superRefine}. Given the list of
   * failures collected by the accumulator step, return `data` unchanged
   * when there are none, throw the only error directly when there's one
   * (and it declared no path), or throw an aggregate `GuardianError`
   * carrying each failure as a path-keyed cause otherwise.
   *
   * The aggregate's `.message` joins the per-refinement messages so
   * substring matching keeps working; `.context.cause` holds them keyed
   * by their declared path (or `refinement_N` if no path).
   *
   * @internal
   */
  private __aggregateRefinementFailures(
    failures: Array<{ path: string | undefined; error: GuardianError }>,
    data: T,
  ): T {
    if (failures.length === 0) return data;
    if (failures.length === 1) {
      const only = failures[0]!;
      // No declared path: nothing to key a cause on — throw the failure
      // as-is (its message is the refinement message).
      if (!only.path) throw only.error;
      // Declared path: throw a DISTINCT parent that carries the failure
      // as a child cause keyed by its path. Making the error its own
      // cause would trip `leafErrors()`'s cycle guard and yield nothing.
      const parent = new GuardianError(only.error.message, {
        expected: 'all refinements to pass',
        got: data,
        comparison: 'refinement_validation',
        type: 'refinement_failure',
      });
      parent.addCause(only.path, only.error);
      throw parent;
    }
    const joined = failures.map((f) => f.error.message).join('; ');
    const aggregate = new GuardianError(
      `${failures.length} refinement error(s): ${joined}`,
      {
        expected: 'all refinements to pass',
        got: data,
        comparison: 'refinement_validation',
        type: 'refinement_failure',
      },
    );
    for (let i = 0; i < failures.length; i++) {
      const f = failures[i]!;
      aggregate.addCause(f.path ?? `refinement_${i}`, f.error);
    }
    throw aggregate;
  }

  /**
   * Makes this guardian accept `null` (but **not** `undefined` — call
   * `.optional()` for that, or chain both for `T | null | undefined`).
   *
   * Deliberately does **not** accept a default value: `null` is a
   * caller-chosen value that means "explicitly empty", which is
   * semantically distinct from `undefined` ("absent"). Replacing it
   * with a default would silently lose information that the caller
   * went to the trouble of sending. `.nullable()` is a finisher, so
   * it seals the chain — you cannot `.process()` after it. If you
   * genuinely need to map `null` to a fallback, wrap the schema in
   * `Guardian.preprocess((x) => x ?? fallback, inner)`, which runs the
   * transform *before* the check and makes it explicit at the call site.
   *
   * Idempotent: calling `.nullable()` twice returns the same instance
   * without throwing, matching the semantics most fluent validation
   * libraries (Zod, Yup) follow.
   *
   * @returns This guardian narrowed to {@link FinishedGuardian}.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * const nullableString = Guardian.string().nullable();
   * nullableString.parse('hello'); // 'hello'
   * nullableString.parse(null);    // null
   * nullableString.parse(undefined); // throws — undefined isn't accepted
   *
   * // For both null AND undefined, chain optional() too:
   * Guardian.string().nullable().optional().parse(undefined); // undefined
   * ```
   */
  nullable(): FinishedGuardian<T | null> {
    // Idempotent: already nullable → return this. Repeat-calls are
    // common in generic helpers that don't know the schema's state.
    if (this._metaData?.isNullable) {
      return this;
    }
    // The nullable wrapper short-circuits on `null` and delegates
    // everything else (including `undefined`) to the existing
    // transform — so `undefined` still throws via the inner type
    // validator unless `.optional()` is also chained.
    const currentTransform = this._composedTransform;
    const nullableTransform: GuardianTransform<unknown, T | null> = (
      value: unknown,
    ) => {
      if (value === null) return null;
      // `.optional()` is handled by its own wrapper (which runs
      // earlier or later in the chain depending on call order); the
      // common path here just delegates to the existing transform.
      return currentTransform(value);
    };
    const nextMetaData: GuardianMetaData = {
      ...this._metaData,
      isNullable: true,
    };
    return this._cloneWith(
      nullableTransform as GuardianTransform<unknown, T>,
      nextMetaData,
    );
  }

  /**
   * Makes this guardian accept `undefined` and pass it through
   * unchanged. A finisher: the chain is sealed afterwards, so any
   * further chain-extension method throws.
   *
   * Idempotent — a second `.optional()` returns the same instance, so
   * generic helper code needn't track whether the schema is already
   * optional.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().optional().parse(undefined); // undefined
   * Guardian.string().optional().parse('hi');      // 'hi'
   * ```
   */
  optional(): FinishedGuardian<T | undefined>;
  /**
   * Makes this guardian accept `undefined` and substitute
   * `defaultValue` for it. The substituted value is itself run through
   * this guardian's chain, so an invalid default fails at parse time
   * rather than slipping past validation. Inside an object schema the
   * default also fires for an **absent** key, not just an explicit
   * `undefined`.
   *
   * A guardian that is already optional is returned unchanged and the
   * new default is **ignored** — the schema is sealed on the first
   * `.optional()`.
   *
   * @param defaultValue - A value, or a factory invoked once per parse.
   *   A factory returning a `Promise` cannot be detected at build time,
   *   so the guardian is not flagged async: {@link parse} rejects when
   *   it sees the pending Promise and {@link parseAsync} is required.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().optional('x').parse(undefined);   // 'x'
   * Guardian.number().optional(() => 0).parse(undefined); // 0
   * ```
   */
  optional<D>(defaultValue: D | (() => D)): FinishedGuardian<T | D>;
  optional<D>(
    _defaultValue?: D | (() => D),
  ): _OptionalImplReturn<T, D> {
    // Idempotent: already optional → return this. A second call
    // with a new default is intentionally ignored — the schema
    // shape is already sealed.
    if (this._metaData?.isOptional) {
      return this;
    }
    // Store the current transform before setting finisher flags
    // This allows us to use it in the optionalTransform even after finisher protection is enabled
    const currentTransform = this._composedTransform;

    const optionalTransform: GuardianTransform<
      unknown,
      T | D | undefined | null
    > = (
      value: unknown,
    ) => {
      // Handle undefined by returning default or undefined
      if (value === undefined) {
        if (_defaultValue === undefined) {
          return undefined;
        }

        if (typeof _defaultValue === 'function') {
          const result = (_defaultValue as () => D | Promise<D>)();
          // Route on `instanceof Promise` — a GENUINE async default —
          // not on the mere PRESENCE of a `then` property. A plain value
          // whose `then` is non-callable (e.g. `{ then: 'later' }`) is
          // data, not a promise; threading it through this native `.then`
          // would throw. This is the same callability-based decision
          // every other round-7 async-step boundary makes (a real
          // `Promise` is an async step; any other value — including a
          // non-Promise thenable — is validated as data, exactly like the
          // direct-value default path below; see `gateAsyncStepResult`).
          if (result instanceof Promise) {
            // Gate the validated default: if the transform yields a
            // thenable-shaped VALUE, returning it out of this native
            // `.then` would adopt (destroy) it, so refuse it uniformly
            // with every other async step boundary.
            return result.then((resolvedValue) =>
              gateAsyncStepResult(currentTransform(resolvedValue))
            );
          }
          // If the default is a computed value, validate it through the transform
          return currentTransform(result);
        }

        // If the default is a direct value, validate it through the transform
        return currentTransform(_defaultValue);
      }

      // If this guardian is also nullable, null should remain null
      // Otherwise, apply normal transformation which may reject null
      if (value === null && this._metaData?.isNullable) {
        return null;
      }

      // For all other values, call the current composed transform
      return currentTransform(value);
    };

    const newMetaData: GuardianMetaData = {
      ...this._metaData,
      isOptional: true,
      // Record default presence so container guardians (ObjectGuardian)
      // can route ABSENT keys through the optional handler — without
      // this flag a missing key is dropped and the default never fires.
      ...(_defaultValue !== undefined ? { hasDefault: true } : {}),
    };
    const returnInstance = this._cloneWith(
      optionalTransform as GuardianTransform<unknown, T>,
      newMetaData,
    );

    // The static return type widens via the overload signature — see
    // the two overloads above. At runtime there's only one shape;
    // `.nullable()` is what carries the `| null` widening, not this
    // method.
    return returnInstance;
  }

  /**
   * Validate `input` synchronously. Returns the transformed output;
   * throws `GuardianError` on validation failure.
   *
   * Throws if the chain contains any async step (use {@link parseAsync}
   * instead). The async-ness is tracked at build time — calling
   * `parse()` on an async chain throws before any user code runs.
   *
   * @throws {GuardianError} On validation failure, or when called on
   *   an async chain.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().minLength(3).parse('hello'); // 'hello'
   * ```
   */
  parse(input: unknown): T {
    // Read through the getter, not the field: it settles a deferred
    // `lazy()` probe first, so a forward-referenced / recursive async
    // schema is refused HERE rather than running the transform and
    // abandoning the rejected Promise it produces.
    if (this.metaData?.isAsync) {
      throw new GuardianError(
        'Cannot use parse() with async validation steps. Use parseAsync() instead.',
        {
          expected: 'synchronous guardian',
          got: 'guardian with async steps',
          gotIsLabel: true,
          comparison: 'sync',
          type: 'usage',
        },
      );
    }

    // Optional and nullable logic is now handled in the transform chain

    try {
      const result = this._composedTransform(input);
      // Guard the sync contract. A transform can still hand back a
      // Promise even when `isAsync` wasn't flagged at build time — e.g.
      // a hand-rolled promise-returning `.process()` fn, or an
      // `.optional(() => Promise…)` default whose thenable-ness can't
      // be known until it's actually computed. Returning that pending
      // Promise as if it were `T` silently bypasses validation, so
      // reject the sync call and point the caller at `parseAsync()`.
      //
      // Check for a genuine `Promise` (what an async step leaks), NOT
      // any thenable: a validated VALUE that merely happens to carry a
      // callable `.then` (`Guardian.unknown()` passthrough, a fluent
      // builder, an ORM query object) is legitimate data, not a leaked
      // async step, and must pass through rather than be rejected here.
      if (result instanceof Promise) {
        throw new GuardianError(
          'Cannot use parse() with async validation steps. Use parseAsync() instead.',
          {
            expected: 'synchronous guardian',
            got: 'guardian with async steps',
            gotIsLabel: true,
            comparison: 'sync',
            type: 'usage',
          },
        );
      }
      return result as T;
    } catch (error) {
      if (error instanceof GuardianError) {
        throw error;
      } else {
        throw new GuardianError(
          'Validation failed',
          {
            expected: 'valid value',
            got: input,
            comparison: 'custom',
            type: 'validation',
          },
        );
      }
    }
  }

  /**
   * Validate `input` asynchronously. Works on any chain — sync chains
   * take a fast path that skips the async-function overhead. Required
   * when any step in the chain is async (e.g. a refinement that does
   * a database lookup).
   *
   * **Thenable-shaped values cannot travel through this entry point —
   * on sync AND async chains alike.** Its return type is `Promise<T>`,
   * and the ECMAScript promise resolution procedure ADOPTS any thenable
   * it is handed — a validated value carrying a callable `then` would be
   * replaced by its resolution (and a non-settling thenable would hang
   * the caller forever). Rather than substitute data silently,
   * `parseAsync` refuses such a result and points at {@link parse} /
   * {@link safeParse}, which return it untouched.
   *
   * The sync fast path checks the final result directly. On an async
   * chain the value is destroyed by promise adoption BEFORE the final
   * result is observable, so the refusal is enforced at EVERY
   * value-adoption site instead (via `gateAsyncStepResult`) — not only
   * the top-level result, but each individual point where a validated
   * value is taken out of an async step. Concretely: only a real
   * `Promise` is ever `await`ed as a leaked async step; a non-`Promise`
   * value that merely LOOKS thenable (carries a callable `then`) is
   * refused rather than adopted. This gate runs on the fast path, the
   * slow path, `refine()`/`test()`'s async predicate paths, the
   * `process()` async composition wrapper, `optional()`'s async default,
   * `ObjectGuardian`'s async `superRefine()` accumulator, and — the case
   * that made this recur — every PER-CHILD adoption inside a composite
   * guardian's native-async transform: each object field and catchall
   * property (`ObjectGuardian`), each record key and value
   * (`RecordGuardian`), each array element (`ArrayGuardian`), each tuple
   * position and rest element (`TupleGuardian`), each map key and value
   * (`MapGuardian`), and each set element (`SetGuardian`), as well as
   * each composite's final aggregated result. A sync child whose value
   * is thenable-shaped is therefore refused at the point it would be
   * adopted, never silently replaced by its resolution — closing the
   * passthrough/catchall case where a validated object or record carries
   * a user-supplied `then` key.
   *
   * @throws {GuardianError} On validation failure (rejected Promise),
   *   or when the validated result is a thenable-shaped value (on
   *   either a sync or an async chain).
   *
   * @example
   * ```ts
   * import type { BaseGuardian } from '@tundralibs/guardian';
   *
   * declare const Schema: BaseGuardian<string>;
   * declare const input: unknown;
   *
   * const result = await Schema.parseAsync(input);
   * ```
   */
  parseAsync(input: unknown): Promise<T> {
    // Fast path for schemas with no async steps: avoid wrapping the
    // sync result in the async-function microtask. `async` would
    // force a Promise allocation + scheduling even when the
    // underlying transform is purely synchronous.
    // Read through the getter so a deferred `lazy()` probe settles
    // before the path is chosen.
    if (!this.metaData?.isAsync) {
      try {
        const result = this._composedTransform(input) as T;
        // `result` could still be a genuine Promise if a sync function
        // hand-rolled a Promise return (no AsyncFunction detection
        // catches that) — hand it straight back as the returned
        // promise. Anything else has to survive `Promise.resolve`,
        // which ADOPTS thenables: refuse those instead of silently
        // returning their resolution (see `thenableResultError`).
        if (result instanceof Promise) {
          return result as unknown as Promise<T>;
        }
        if (isAdoptableThenable(result)) {
          return Promise.reject(thenableResultError(result));
        }
        return Promise.resolve(result);
      } catch (error) {
        return Promise.reject(this.__wrapValidationError(error, input));
      }
    }
    // Async path: at least one step in the chain is genuinely async,
    // so the transform may return a Promise — await it.
    return this.__parseAsyncSlow(input);
  }

  /**
   * {@link parseAsync}'s awaiting path, taken only when the chain is
   * flagged async. Split out so the sync fast path avoids the Promise
   * allocation an `async` wrapper would force.
   *
   * @internal
   */
  private async __parseAsyncSlow(input: unknown): Promise<T> {
    try {
      const result = this._composedTransform(input);
      // Only a real `Promise` is a leaked async step worth awaiting. Its
      // resolution can no longer be a thenable-shaped VALUE: every async
      // step boundary in the chain gates its result through
      // `gateAsyncStepResult`, so a thenable is refused BEFORE promise
      // adoption can destroy it (awaiting here is therefore safe). This
      // remaining guard covers the case where an async-flagged chain's
      // transform returns a thenable VALUE synchronously (e.g. a sync
      // step under an unresolved `lazy()` probe) — refuse it loudly.
      if (result instanceof Promise) return await result;
      if (isAdoptableThenable(result)) {
        throw thenableResultError(result);
      }
      return result;
    } catch (error) {
      throw this.__wrapValidationError(error, input);
    }
  }

  /**
   * Normalise anything the chain threw into a {@link GuardianError} —
   * a user `.process()` / `.refine()` callback may throw a plain
   * `Error`, and callers branch on `instanceof GuardianError`. The
   * original is passed through untouched when it already is one.
   *
   * @internal
   */
  private __wrapValidationError(error: unknown, input: unknown): Error {
    if (error instanceof GuardianError) return error;
    return new GuardianError('Validation failed', {
      expected: 'valid value',
      got: input,
      comparison: 'custom',
      type: 'validation',
    });
  }

  /**
   * Non-throwing parse. Returns `[error, data]` — `error` is `null`
   * on success (with `data` typed `T`), or a `GuardianError` on
   * failure (with `data === undefined`).
   *
   * The Go-style tuple makes branching cheap: `if (err) { … } else
   * { … data … }` without destructuring a result object.
   *
   * @example
   * ```ts ignore
   * const [err, user] = User.safeParse(req.body);
   * if (err) return badRequest(err);
   * // `user` is User here
   * ```
   */
  safeParse(input: unknown): GuardianSafeParseResult<T> {
    // Inlines `parse()`'s logic instead of delegating, so failures
    // pass through only ONE catch block, not two. (Earlier reverted
    // because `RecordGuardian` overrode `parse()` to apply
    // refinements post-transform — that override is gone now; the
    // base implementation weaves refinements into `_composedTransform`
    // for every guard, so this is safe again.) Cuts safeParse-on-
    // failure cost by ~30% on the bench.
    // Same getter read as `parse()` — settles a deferred `lazy()`
    // probe before deciding.
    if (this.metaData?.isAsync) {
      return [
        new GuardianError(
          'Cannot use parse() with async validation steps. Use parseAsync() instead.',
          {
            expected: 'synchronous guardian',
            got: 'guardian with async steps',
            gotIsLabel: true,
            comparison: 'sync',
            type: 'usage',
          },
        ),
        undefined,
      ];
    }
    try {
      const result = this._composedTransform(input);
      // Same sync-contract guard as `parse()` — a transform that hands
      // back a genuine Promise (hand-rolled async `.process()` fn, or an
      // async `.optional()` default) would otherwise be reported as a
      // successful `[null, <pending Promise>]`, silently bypassing
      // validation. Surface it as a usage error instead. A thenable-
      // shaped VALUE (callable `.then` on legitimate data) is NOT a
      // leaked async step and passes through — only a real `Promise` is
      // rejected here.
      if (result instanceof Promise) {
        throw new GuardianError(
          'Cannot use parse() with async validation steps. Use parseAsync() instead.',
          {
            expected: 'synchronous guardian',
            got: 'guardian with async steps',
            gotIsLabel: true,
            comparison: 'sync',
            type: 'usage',
          },
        );
      }
      return [null, result as T];
    } catch (error) {
      if (error instanceof GuardianError) return [error, undefined];
      // Mirror `parse()`'s wrapping behaviour for non-GuardianError
      // throws — same message, same context shape — so the contract
      // is identical regardless of which entry point you go through.
      return [
        new GuardianError(
          'Validation failed',
          {
            expected: 'valid value',
            got: input,
            comparison: 'custom',
            type: 'validation',
          },
        ),
        undefined,
      ];
    }
  }

  /**
   * Async sibling of {@link safeParse}. Same `[error, data]` contract;
   * use on chains that contain async steps.
   *
   * Inherits {@link parseAsync}'s thenable restriction — a validated
   * value carrying a callable `then` is reported as an error here
   * rather than silently replaced by its resolution. Use
   * {@link safeParse} for thenable-shaped data.
   */
  async safeParseAsync(
    input: unknown,
  ): Promise<GuardianSafeParseResult<T>> {
    try {
      const data = await this.parseAsync(input);
      return [null, data];
    } catch (error) {
      if (error instanceof GuardianError) {
        return [error, undefined];
      } else {
        return [
          new GuardianError(
            'Unexpected error during validation',
            {
              expected: 'valid input',
              got: input,
              comparison: 'unknown',
              type: 'unexpected',
            },
          ),
          undefined,
        ];
      }
    }
  }

  /**
   * Attaches documentation metadata to a fresh guardian (title,
   * description, examples, deprecated, format, …). Returns a new
   * instance — the original is not mutated, matching every other
   * chain method.
   *
   * Protected flags (`isNullable`, `isOptional`, `isAsync`) cannot be
   * set via this method.
   *
   * @throws {GuardianError} When `metadata` changes `requiredMessage` or
   *   `typeMessage` — the type check was built with the guardian, so
   *   pass them to the factory instead.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * const schema = Guardian.string()
   *   .minLength(3)
   *   .describe({
   *     title: 'Username',
   *     description: 'User account identifier',
   *     examples: ['john_doe', 'alice123'],
   *   });
   * schema.toOpenAPI();
   * // Includes title, description, and examples in OpenAPI schema
   * ```
   */
  describe(
    metadata: Omit<
      GuardianMetaData,
      'isNullable' | 'isOptional' | 'isAsync'
    >,
  ): this {
    refuseTypeMessages(
      metadata,
      this._metaData,
      'cannot be changed by describe(): the type check is built when the ' +
        'guardian is created, so pass it to the factory, e.g. ' +
        'Guardian.string({ requiredMessage, typeMessage })',
    );
    return this._cloneWith(this._composedTransform, {
      ...this._metaData,
      ...metadata,
    });
  }

  /**
   * Explicit copy. Returns a structurally-equivalent fresh guardian.
   * Useful when reading code aloud — `const copy = schema.clone();
   * const variant = copy.something();` — even though every chain
   * method is immutable, so the parent is never at risk of mutation.
   */
  clone(): this {
    return this._cloneWith(
      this._composedTransform,
      this._metaData ? { ...this._metaData } : undefined,
    );
  }

  /**
   * Attach a **nominal brand** to the guardian's output type. Pure
   * compile-time machinery — the runtime value is unchanged, and the
   * validator chain is unmodified. The compiler sees the parsed value
   * as {@link Brand}`<T, B>`, so two structurally-identical brands
   * (`Brand<string, 'UserId'>` vs `Brand<string, 'OrderId'>`) become
   * assignment-incompatible.
   *
   * @template B - The brand tag — usually a string literal naming the
   *   semantic type (`'UserId'`, `'Email'`, `'SerialisedDate'`, etc.).
   * @returns The same guardian, retyped to emit {@link Brand}`<T, B>`.
   *
   * @example
   * ```ts ignore
   * import { Guardian } from '@tundralibs/guardian';
   *
   * const UserId  = Guardian.string().uuid().brand<'UserId'>();
   * const OrderId = Guardian.string().uuid().brand<'OrderId'>();
   *
   * type UserId  = Guardian.infer<typeof UserId>;
   * type OrderId = Guardian.infer<typeof OrderId>;
   *
   * declare function deleteUser(id: UserId): void;
   *
   * deleteUser(UserId.parse('550e8400-e29b-41d4-a716-446655440000')); // OK
   * deleteUser(OrderId.parse('550e8400-e29b-41d4-a716-446655440000')); // ❌ compile error
   * ```
   */
  brand<B extends string | symbol>(): BaseGuardian<Brand<T, B>> {
    // Runtime no-op; brand lives entirely in the type signature. The
    // cast IS load-bearing — we're widening the static return type
    // without changing the value.
    return this as unknown as BaseGuardian<Brand<T, B>>; //NOSONAR
  }

  //#region Documentation Methods

  /**
   * Emit an OpenAPI 3.0 schema fragment. Carries type, constraints,
   * and the doc metadata set via {@link describe}. Use
   * {@link toJSONSchema} for JSON Schema 2020-12 instead — most
   * codegen pipelines (datamodel-codegen, json-schema-to-typescript)
   * speak that dialect.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().minLength(3).toOpenAPI();
   * // { type: 'string', minLength: 3 }
   * ```
   */
  toOpenAPI(): Record<string, unknown> { //NOSONAR
    const schema: Record<string, unknown> = {
      type: this._type,
    };

    // Add metadata if available
    if (this._metaData) {
      if (this._metaData.title) schema.title = this._metaData.title;
      if (this._metaData.description) {
        schema.description = this._metaData.description;
      }
      if (this._metaData.deprecated) {
        schema.deprecated = this._metaData.deprecated;
      }
      if (this._metaData.examples) schema.examples = this._metaData.examples;
      if (this._metaData.format) schema.format = this._metaData.format;

      // Handle nullable
      if (this._metaData.isNullable) {
        schema.nullable = true;
      }

      // Forward any remaining metadata as constraint keys —
      // standard JSON Schema / OpenAPI keywords like `minLength`,
      // `multipleOf`, etc. are routed straight through. Keys that
      // are Guardian-internal (`path`, `caseInsensitive`, the
      // protected finisher flags) are filtered so they don't leak
      // into the emitted schema.
      const internal = INTERNAL_METADATA_KEYS;
      for (const [key, value] of Object.entries(this._metaData)) {
        if (!internal.has(key)) {
          schema[key] = value;
        }
      }
    }

    return schema;
  }

  /**
   * Emit Markdown documentation for this guardian — title (heading),
   * description, type, examples, and a deprecation banner if set.
   * Useful for auto-generated reference docs.
   *
   * @example
   * ```ts
   * import { Guardian } from '@tundralibs/guardian';
   *
   * Guardian.string().describe({ title: 'Username', examples: ['ada'] }).toMarkdown();
   * ```
   */
  toMarkdown(): string {
    let markdown = '';

    // Title
    if (this._metaData?.title) {
      markdown += `### ${this._metaData.title}\n\n`;
    }

    // Description
    if (this._metaData?.description) {
      markdown += `${this._metaData.description}\n\n`;
    }

    // Type and format info
    let typeInfo = `**Type:** ${this._type}`;
    if (this._metaData?.format) {
      typeInfo += ` (${this._metaData.format})`;
    }
    if (this._metaData?.isNullable) typeInfo += ', nullable';
    if (this._metaData?.isOptional) typeInfo += ', optional';
    markdown += `${typeInfo}\n\n`;

    // Examples
    if (this._metaData?.examples && this._metaData.examples.length > 0) {
      markdown += `**Examples:** `;
      markdown += this._metaData.examples.map((ex) =>
        `\`${JSON.stringify(ex)}\``
      ).join(', ');
      markdown += '\n\n';
    }

    // Deprecation warning
    if (this._metaData?.deprecated) {
      markdown += `> ⚠️ **Deprecated**\n\n`;
    }

    return markdown.trim();
  }

  /**
   * Emit a JSON Schema (Draft 2020-12) describing the **output** shape
   * of this guardian. Adapter over {@link toOpenAPI} that converts
   * OpenAPI-isms to JSON Schema vocabulary and adds the `$schema`
   * header.
   *
   * Note on what carries over:
   * - Bounds, sizes and multiples are emitted where a keyword states
   *   them exactly, the tightest one when rules combine. Others, such
   *   as a regex with the `i`, `m`, `s` or `v` flag, are omitted. A
   *   rule chained before a transform is still emitted.
   * - **Procedural validation** (`.refine()`, `.test()`, custom
   *   predicates) is NOT expressible in JSON Schema and is omitted.
   *   The runtime Guardian remains stricter than the emitted schema.
   * - **Transforms** (`.process()`, `.transform()`) describe shape
   *   changes, not validation. We emit the post-transform shape
   *   (the type that `.parse()` returns).
   * - **Coerce-by-default semantics** (e.g. `Guardian.number()`
   *   accepting `'42'`) are NOT expressed — the schema's `type` is
   *   strict, so downstream tools will reject inputs the runtime
   *   would accept. Consumers wanting coerce-friendly schemas
   *   should run their inputs through Guardian first.
   * - **Custom error messages** are runtime-only; JSON Schema has
   *   no standard error-message vocabulary, so messages don't
   *   survive the conversion.
   *
   * @returns A self-contained JSON Schema 2020-12 object.
   *
   * @example
   * ```typescript
   * import { Guardian } from '@tundralibs/guardian';
   *
   * const userSchema = Guardian.object({
   *   id: Guardian.number().integer().positive(),
   *   name: Guardian.string().minLength(1),
   * });
   *
   * userSchema.toJSONSchema();
   * // {
   * //   $schema: 'https://json-schema.org/draft/2020-12/schema',
   * //   type: 'object',
   * //   properties: {
   * //     id:   { type: 'integer', exclusiveMinimum: 0 },
   * //     name: { type: 'string', minLength: 1 },
   * //   },
   * //   required: ['id', 'name'],
   * //   additionalProperties: false,
   * // }
   * ```
   */
  toJSONSchema(): Record<string, unknown> {
    return this._toJSONSchemaDocument(this.toOpenAPI());
  }

  /**
   * Turn a whole OpenAPI fragment into a JSON Schema 2020-12 document.
   *
   * @internal
   */
  protected _toJSONSchemaDocument(
    openapi: Record<string, unknown>,
  ): Record<string, unknown> {
    // `$defs` is adapted apart, so a `null` union at the root cannot take it.
    const { $defs, ...root } = hoistLazy(openapi);
    return {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      ...adaptOpenAPIToJSONSchema2020(root) as Record<string, unknown>,
      ...($defs === undefined
        ? {}
        : adaptOpenAPIToJSONSchema2020({ $defs }) as Record<string, unknown>),
    };
  }

  //#endregion
}

/**
 * Recursively rewrites an OpenAPI 3.0 schema fragment into JSON Schema
 * 2020-12 vocabulary. Visits only the places a schema can be — names and
 * data are copied untouched — fixing up the small set of
 * incompatibilities — see the JSDoc on `toJSONSchema` for the
 * carryover contract.
 *
 * @internal
 */
function adaptOpenAPIToJSONSchema2020(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node;

  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(src)) {
    if (!_jsonSchemaKeepsKey(key, src)) continue;
    if (key === 'example' && src.examples === undefined) {
      out.examples = [value];
    } else {
      out[key] = mapSchemas(key, value, adaptOpenAPIToJSONSchema2020);
    }
  }

  _applyIntegerFix(src, out);
  _applyExclusiveFix(out, 'exclusiveMinimum', 'minimum');
  _applyExclusiveFix(out, 'exclusiveMaximum', 'maximum');
  _applyConstFix(src, out);
  _applyTupleFix(out);

  // Last: it may wrap the finished schema.
  return _applyNullableFix(src, out);
}

/**
 * Promote `enum: [v]` (single allowed value) to `const: v`. This is
 * the idiomatic 2020-12 form for literals and produces nicer codegen
 * (`Literal['x']` in Pydantic, `'x'` literal types in TypeScript)
 * vs a one-member enum. Runs at every depth so nested fields (e.g.
 * the discriminator field of a discriminated-union branch) also get
 * the promotion.
 *
 * @internal
 */
function _applyConstFix(
  src: Record<string, unknown>,
  out: Record<string, unknown>,
): void {
  if (Array.isArray(src.enum) && src.enum.length === 1) {
    out.const = src.enum[0];
    delete out.enum;
  }
}

/**
 * Decide whether an OpenAPI key carries over to the JSON Schema
 * 2020-12 output. `nullable` is handled separately by
 * {@link _applyNullableFix}; `example` is rewritten to `examples`;
 * OpenAPI-only annotation fields (`xml`, `externalDocs`) and the
 * OpenAPI-shape `discriminator` (DiscriminatedUnionGuardian emits
 * its own version) are dropped.
 *
 * @internal
 */
function _jsonSchemaKeepsKey(
  key: string,
  src: Record<string, unknown>,
): boolean {
  if (key === 'nullable') return false;
  if (key === 'example' && src.examples === undefined) return false;
  if (key === 'xml' || key === 'externalDocs') return false;
  if (key === 'discriminator') return false;
  return true;
}

/**
 * JSON Schema convention: integers use `type: 'integer'` rather than
 * `type: 'number'` + `format: 'integer'`. Guardian's `.integer()`
 * validator records it as a format; the rewrite happens here.
 *
 * @internal
 */
function _applyIntegerFix(
  src: Record<string, unknown>,
  out: Record<string, unknown>,
): void {
  const looksLikeInteger = src.format === 'integer' &&
    (src.type === 'number' || src.type === undefined);
  if (!looksLikeInteger) return;
  out.type = 'integer';
  delete out.format;
}

/**
 * OpenAPI 3.0 marks a bound exclusive with a boolean; in 2020-12
 * `exclusiveMinimum` / `exclusiveMaximum` holds the number itself.
 *
 * @internal
 */
function _applyExclusiveFix(
  out: Record<string, unknown>,
  exclusive: 'exclusiveMinimum' | 'exclusiveMaximum',
  inclusive: 'minimum' | 'maximum',
): void {
  const flag = out[exclusive];
  if (typeof flag !== 'boolean') return;
  delete out[exclusive];
  if (flag && typeof out[inclusive] === 'number') {
    out[exclusive] = out[inclusive];
    delete out[inclusive];
  }
}

/**
 * A 3.0 tuple lists its schemas in `items`; 2020-12 lists them in
 * `prefixItems` and keeps `items` for what follows.
 *
 * @internal
 */
function _applyTupleFix(out: Record<string, unknown>): void {
  if (!Array.isArray(out.items)) return;
  // `prefixItems` may not be empty.
  if (out.items.length > 0) out.prefixItems = out.items;
  out.items = out.additionalItems;
  delete out.additionalItems;
}

/** Keywords that can refuse `null` however `type` is widened. */
const NULL_REFUSING_KEYS = ['const', 'allOf', 'anyOf', 'oneOf', 'not', '$ref'];

/**
 * Rewrite OpenAPI 3.0's `nullable: true`: widen `type` to take `'null'`, or
 * where that would not be enough, offer `null` beside the whole schema.
 *
 * @internal
 */
function _applyNullableFix(
  src: Record<string, unknown>,
  out: Record<string, unknown>,
): Record<string, unknown> {
  if (src.nullable !== true) return out;
  const { type } = out;
  // An `enum` needs no check here: a nullable one already lists `null`.
  if (NULL_REFUSING_KEYS.some((key) => key in out)) {
    return { anyOf: [out, { type: 'null' }] };
  }
  if (typeof type === 'string') {
    out.type = [type, 'null'];
  } else if (Array.isArray(type)) {
    out.type = [...type as string[], 'null'];
  }
  return out;
}
