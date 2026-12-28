/**
 * @fileoverview `@tundralibs/modulator/testing` — {@link harness}, a manager
 * for a test that records its modules' events and can make one emit, and
 * {@link stub}, a stand-in for a module, which its `replace` option puts in the
 * place of the real one.
 *
 * @example
 * ```ts
 * import { BaseModule, type ModuleManager } from '@tundralibs/modulator';
 * import { harness, stub } from '@tundralibs/modulator/testing';
 *
 * class Quota extends BaseModule {
 *   public static readonly module = 'demo:Quota';
 *   public allows(): boolean {
 *     return false;
 *   }
 * }
 * class Notes extends BaseModule<{ added: { id: string } }> {
 *   public static readonly module = 'demo:Notes';
 *   public static readonly events = { added: 'A note was added' };
 *   declare protected readonly _app: ModuleManager<typeof Quota>;
 *   public add(id: string): void {
 *     if (!this._app.getModule('demo:Quota').allows()) return;
 *     this._emit('added', { id });
 *   }
 * }
 *
 * const h = harness([Notes, Quota], {
 *   replace: [stub<typeof Quota>('demo:Quota', { allows: () => true })],
 * });
 * h.app.getModule('demo:Notes').add('1');
 * h.events; // [{ name: 'demo:Notes:added', data: { id: '1' }, timestamp }]
 * await h.emit('demo:Notes:added', { id: '2' }); // as if Notes had emitted it
 * ```
 *
 * @module
 */

export { harness } from './harness.ts';
export { stub } from './stub.ts';
export type {
  Harness,
  HarnessOptions,
  StubClass,
  StubEvent,
  StubMethods,
} from './types/mod.ts';
