/**
 * @fileoverview The page's DOM modules load on every runtime: importing
 * them parses them and touches no DOM (app.js starts only where a
 * `document` exists).
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';

describe('client modules', () => {
  it('parse and import without a DOM', async () => {
    const app = await import('./client/app.js');
    const kit = await import('./client/kit.js');
    const editor = await import('./client/editor.js');
    const diagram = await import('./client/diagram.js');
    asserts.assertEquals(typeof app.start, 'function');
    asserts.assertEquals(typeof kit.select, 'function');
    asserts.assertEquals(typeof editor.renderInspector, 'function');
    asserts.assertEquals(typeof diagram.createDiagram, 'function');
  });
});

/** A text field as commitOnLeave uses it: value, attributes, focus. */
function fakeField(value: string) {
  const attrs = new Set<string>();
  const listeners: Record<string, () => void> = {};
  return {
    value,
    id: '',
    listeners,
    closest: (_selector: string): unknown => null,
    matches: () => true,
    isConnected: true,
    tagName: 'INPUT',
    focused: 0,
    addEventListener: (type: string, fn: () => void) => {
      listeners[type] = fn;
    },
    toggleAttribute: (a: string, on: boolean) =>
      on ? attrs.add(a) : attrs.delete(a),
    setAttribute: (a: string) => attrs.add(a),
    removeAttribute: (a: string) => attrs.delete(a),
    hasAttribute: (a: string) => attrs.has(a),
    focus() {
      this.focused++;
    },
  };
}

/** Run `fn` with `fake` as the page's `document`. */
function withDocument(fake: unknown, fn: () => void) {
  const scope = globalThis as { document?: unknown };
  const had = scope.document;
  scope.document = fake;
  try {
    fn();
  } finally {
    scope.document = had;
  }
}

describe('client: settleFields before an action', () => {
  it('commits the focused field, and stops while its text is refused', async () => {
    const kit = await import('./client/kit.js');
    const model = { key: 'Accounts' };
    const field = fakeField('account');
    const seen: string[] = [];
    kit.commitOnLeave(field, () => model.key, (v: string) => {
      seen.push(v);
      if (v === 'Orders') return false;
      model.key = v;
    });
    // Typing that never left the field is in the design afterwards.
    asserts.assertEquals(kit.settleFields(field), true);
    asserts.assertEquals([model.key, seen], ['account', ['account']]);
    // Nothing pending: nothing reported.
    asserts.assertEquals(kit.settleFields(field), true);
    asserts.assertEquals(seen.length, 1);
    // Refused text stays, marked, and stops the action even with focus
    // elsewhere, handing focus back to the field.
    field.value = 'Orders';
    asserts.assertEquals(kit.settleFields(field), false);
    asserts.assertEquals(field.value, 'Orders');
    asserts.assert(field.hasAttribute('aria-invalid'));
    seen.length = 0;
    asserts.assertEquals(kit.settleFields(undefined), false);
    asserts.assertEquals(field.focused, 1);
    asserts.assertEquals(seen, ['Orders'], 'the reason is given again');
    asserts.assertEquals(model.key, 'account');
    // Fixed: the next action runs.
    field.value = 'Invoices';
    asserts.assertEquals(kit.settleFields(field), true);
    asserts.assertEquals(model.key, 'Invoices');
    asserts.assert(!field.hasAttribute('aria-invalid'));
  });

  it('opens the tab of a refused field that is out of sight', async () => {
    const kit = await import('./client/kit.js');
    const field = fakeField('Orders');
    const did: string[] = [];
    field.closest = () => ({ getAttribute: () => 'tab-settings' });
    field.focus = () => did.push('focus');
    kit.commitOnLeave(field, () => 'Accounts', () => false);
    asserts.assertEquals(kit.settleFields(field), false);
    withDocument({
      getElementById: (id: string) => ({ click: () => did.push(id) }),
    }, () => asserts.assertEquals(kit.settleFields(undefined), false));
    asserts.assertEquals(did, ['tab-settings', 'focus']);
    field.isConnected = false;
  });
});

describe('client: keepFocus', () => {
  it('commits nothing from the field a rebuild takes away', async () => {
    const kit = await import('./client/kit.js');
    const model = { name: 'fullName' };
    const field = fakeField('fullName');
    kit.commitOnLeave(field, () => model.name, (v: string) => {
      model.name = v;
    });
    const undo = () => {
      model.name = 'name';
      // Browsers fire blur for a removed field while it is in the page.
      kit.keepFocus({ contains: () => true }, () => field.listeners.blur!());
    };
    withDocument({ activeElement: field, body: {} }, undo);
    asserts.assertEquals(model.name, 'name');
    // The person leaving the field still commits.
    field.listeners.blur!();
    asserts.assertEquals(model.name, 'fullName');
  });
});
