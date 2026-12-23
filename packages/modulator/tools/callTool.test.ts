/**
 * @fileoverview Running a command as an agent tool.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Shop, STAFF } from '../fixtures/Shop.ts';
import { createHost } from '../mod.ts';
import { callTool } from './callTool.ts';
import { encode } from './base64.ts';

const host = createHost({ modules: [Shop] });
const call = (
  name: string,
  input?: Record<string, unknown>,
  maxBytes?: number,
) => callTool(host, name, input, STAFF, { maxBytes });
const text = (text: string) => ({ type: 'text' as const, text });

describe('callTool', () => {
  it('answers each kind of result in the shape of a tools/call', async () => {
    const cases: [string, Record<string, unknown>, unknown][] = [
      ['shop_edit', { id: '1', patch: {} }, text('{"id":"1","patch":{}}')],
      ['shop_names', {}, text('["Mug","Cup"]')],
      [
        'shop_list',
        { window: { size: 1 } },
        text('{"rows":[{"sku":"A"}],"page":1,"size":1,"total":5}'),
      ],
      ['shop_export', {}, text('{"sku":"A"}\n{"sku":"B"}')],
      ['shop_remove', { id: '1' }, text('Done')],
      ['shop_photo', {}, {
        type: 'resource_link',
        uri: 'https://files.example/a.png',
        name: 'https://files.example/a.png',
        mimeType: 'image/png',
      }],
      ['shop_file', { type: 'application/json; charset=utf-8' }, text('hi')],
      ['shop_file', { type: 'image/png' }, {
        type: 'resource',
        resource: {
          uri: 'file:///a%20b.bin',
          mimeType: 'image/png',
          blob: 'aGk=',
        },
      }],
    ];
    for (const [name, input, expected] of cases) {
      asserts.assertEquals(await call(name, input), {
        content: [expected as ReturnType<typeof text>],
      });
    }
  });

  it('takes an upload as base64', async () => {
    const send = (data: string) =>
      call('shop_photo_set', {
        photo: { name: 'a.txt', type: 'text/plain', data },
      });
    asserts.assertEquals(await send(encode(new Uint8Array([104, 105]))), {
      content: [text('a.txt text/plain hi')],
    });
    const { isError, content } = await send('%%%');
    asserts.assertEquals([isError, content[0]], [
      true,
      text(
        'INPUT_INVALID: Some input is not valid\nphoto: Send the content as base64',
      ),
    ]);
  });

  it('cuts a stream after a whole row, and refuses a longer file', async () => {
    asserts.assertEquals(await call('shop_export', {}, 15), {
      content: [
        text('{"sku":"A"}'),
        text('Cut after 1 rows; there are more.'),
      ],
    });
    const { isError, content } = await call(
      'shop_file',
      { type: 'text/plain' },
      1,
    );
    asserts.assert(isError);
    asserts.assertStringIncludes(
      (content[0] as { text: string }).text,
      'RESULT_TOO_LARGE',
    );
  });

  it('answers a refusal with its fields, and lets a fault through', async () => {
    const first = async (name: string, input = {}, caller = STAFF) => {
      const { isError, content } = await callTool(host, name, input, caller);
      asserts.assert(isError);
      return (content[0] as { text: string }).text;
    };
    asserts.assertEquals(
      await first('nope'),
      "TOOL_UNKNOWN: There is no tool 'nope'",
    );
    asserts.assertStringIncludes(
      await first('shop_edit', { id: '1', patch: { name: 'x' } }),
      '\nname: ',
    );
    asserts.assertEquals(
      await first('shop_edit', { id: 'busy', patch: {} }),
      'BUSY: Too many edits\nTry again in 3 seconds',
    );
    asserts.assertStringIncludes(
      await first('shop_remove', { id: '1' }, { id: 'bob', permissions: [] }),
      'PERMISSION_DENIED',
    );
    await asserts.assertRejects(
      () => call('shop_edit', { id: 'broken', patch: {} }),
      Error,
      'a fault',
    );
  });
});

describe('base64', () => {
  it('encodes more bytes than one call takes arguments', () => {
    const bytes = new Uint8Array(300_000).fill(65);
    asserts.assertEquals(atob(encode(bytes)), 'A'.repeat(300_000));
  });
});
