/**
 * @fileoverview An access point refuses every field its input does not
 * declare, at any depth.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  ModuleError,
  type ModuleUpload,
  one,
  upload,
} from './mod.ts';

const text = Guardian.string();
const Line = Guardian.object({ sku: text, count: Guardian.number() });
const Cash = Guardian.object({ by: Guardian.literal('cash'), paid: text });
const Card = Guardian.object({ by: Guardian.literal('card'), token: text });
const Order = Guardian.object({
  lines: Guardian.array(Line).optional(),
  prices: Guardian.record(Guardian.object({ net: text })).optional(),
  pay: Guardian.discriminatedUnion('by', [Cash, Card]).optional(),
  pair: Guardian.tuple([text, Line]).optional(),
  both: Guardian.intersection(
    Guardian.object({ a: text }).passthrough(),
    Guardian.object({ b: text }).passthrough(),
  ).optional(),
  loose: Guardian.object({ a: text }).passthrough().optional(),
  at: Guardian.date().optional(),
  note: text.optional(),
});

@Module({ namespace: 't', name: 'Orders', description: '' })
class Orders extends BaseModule {
  @AccessPoint({
    command: 't.place',
    open: true,
    effect: 'read',
    summary: '',
    input: { id: text, order: Order },
    output: one(Guardian.unknown()),
  })
  async place(_id: string, order: unknown): Promise<unknown> {
    return await Promise.resolve(order);
  }

  @AccessPoint({
    command: 't.lines',
    open: true,
    effect: 'read',
    summary: '',
    input: { lines: Guardian.array(Line) },
    output: one(Guardian.unknown()),
  })
  async lines(lines: unknown[]): Promise<unknown> {
    return await Promise.resolve(lines);
  }

  @AccessPoint({
    command: 't.hook',
    open: true,
    effect: 'read',
    summary: '',
    input: { order: Guardian.object({ note: text }) },
    output: one(Guardian.unknown()),
    extraFields: 'ignore',
  })
  async hook(order: unknown): Promise<unknown> {
    return await Promise.resolve(order);
  }

  @AccessPoint({
    command: 't.secret',
    permission: 'secret',
    effect: 'read',
    summary: '',
    input: { photo: upload({ maxSize: 9, types: ['*/*'] }) },
    output: one(text),
  })
  async secret(photo: ModuleUpload): Promise<string> {
    return await Promise.resolve(photo.name);
  }
}

const host = createHost({ modules: [Orders] });

const refused = async (order: unknown, id = '1') => {
  const { code, fields } = await asserts.assertRejects(
    () => host.command('t.place', { id, order }),
    ModuleError,
  );
  asserts.assertEquals(code, 'INPUT_INVALID');
  return Object.keys(fields!);
};

describe('extra fields', () => {
  it('are refused inside objects, lists, tuples, records and unions', async () => {
    const line = { sku: 'a', count: 1 };
    asserts.assertEquals(await refused({ nota: 'x' }), ['nota']);
    asserts.assertEquals(
      await refused({ lines: [line, { ...line, colour: 'red' }] }),
      ['lines.1.colour'],
    );
    asserts.assertEquals(
      await refused({ pair: ['a', { ...line, x: 1 }] }),
      ['pair.1.x'],
    );
    asserts.assertEquals(
      await refused({ prices: { eur: { net: '1', gross: '2' } } }),
      ['prices.eur.gross'],
    );
    asserts.assertEquals(
      await refused({ pay: { by: 'card', token: 't', cvv: '123' } }),
      ['pay.cvv'],
    );
  });

  it('are refused on a direct call too', async () => {
    const { fields } = await asserts.assertRejects(
      () => host.get(Orders).place('1', { nota: 'x' }),
      ModuleError,
    );
    asserts.assertEquals(fields, { nota: 'Not taken' });
  });

  it('are named by the argument that is a list', async () => {
    const { fields } = await asserts.assertRejects(
      () => host.command('t.lines', { lines: [{ sku: 'a', count: 1, x: 1 }] }),
      ModuleError,
    );
    asserts.assertEquals(fields, { 'lines.0.x': 'Not taken' });
  });

  it('are named with their argument when another one has the name', async () => {
    asserts.assertEquals(await refused({ id: '2' }), ['order.id']);
  });

  it('lets through what is declared, undefined, or declared open', async () => {
    const order = {
      lines: [{ sku: 'a', count: 1 }],
      pay: { by: 'cash', paid: '5' },
      both: { a: '1', b: '2' },
      loose: { a: '1', more: { deep: true } },
      at: new Date(0),
    };
    asserts.assertEquals(
      await host.command('t.place', { id: '1', order }),
      order,
    );
    await host.command('t.place', { id: '1', order: { nota: undefined } });
  });

  it('are dropped where the access point ignores them', async () => {
    asserts.assertEquals(
      await host.command('t.hook', { order: { note: 'a', x: 1 }, y: 2 }),
      { note: 'a' },
    );
  });

  it('are judged after the permission and not inside an upload', async () => {
    const input = { photo: { name: 'a', type: 'a/b', body: '', x: 1 } };
    const denied = await asserts.assertRejects(
      () => host.command('t.secret', { ...input, extra: 1 }),
      ModuleError,
    );
    asserts.assertEquals(denied.code, 'CALLER_REQUIRED');
    const ada = { id: 'ada', permissions: ['secret'] };
    asserts.assertEquals(await host.command('t.secret', input, ada), 'a');
  });
});
