/**
 * @fileoverview A host's commands as agent tools.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import { Shop, STAFF } from '../fixtures/Shop.ts';
import {
  AccessPoint,
  BaseModule,
  createHost,
  HostError,
  Module,
  nothing,
  one,
} from '../mod.ts';
import { runCli } from '../cli/mod.ts';
import { callTool } from './callTool.ts';
import { describeTools } from './describeTools.ts';

const host = createHost({ modules: [Shop] });

describe('describeTools', () => {
  it('describes a command by its summary, input and effect', () => {
    const tools = describeTools(host, STAFF);
    const named = (name: string) => tools.find((tool) => tool.name === name)!;
    asserts.assertEquals(named('shop_list'), {
      name: 'shop_list',
      description: 'List products',
      inputSchema: {
        type: 'object',
        properties: {
          window: {
            type: 'object',
            properties: {
              page: { type: 'integer', minimum: 1 },
              size: {
                type: 'integer',
                minimum: 1,
                description: 'More than 100 is served as 100',
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    });
    asserts.assertEquals(named('shop_remove').annotations, {
      readOnlyHint: false,
      destructiveHint: true,
    });
    const { photo } = named('shop_photo_set').inputSchema.properties as {
      photo: { required: string[] };
    };
    asserts.assertEquals(photo.required, ['name', 'type', 'data']);
  });

  it('leaves out what the caller may not run', () => {
    const names = (caller?: typeof STAFF) =>
      describeTools(host, caller).map(({ name }) => name);
    asserts.assert(names(STAFF).includes('shop_edit'));
    asserts.assert(!names().includes('shop_edit'));
    asserts.assert(names().includes('shop_list'));
  });

  it('leaves out an unlisted command, which the host still runs', async () => {
    @Module({ namespace: 't', name: 'Hooks', description: '' })
    class Hooks extends BaseModule {
      @AccessPoint({
        command: 't.hook',
        open: true,
        unlisted: true,
        effect: 'change',
        summary: '',
        input: {},
        output: one(Guardian.string()),
      })
      async hook(): Promise<string> {
        return await Promise.resolve('taken');
      }
    }
    const hooks = createHost({ modules: [Hooks] });
    asserts.assertEquals(describeTools(hooks), []);
    asserts.assertEquals((await callTool(hooks, 't_hook')).isError, true);
    const err: string[] = [];
    const io = { err: (line: string) => void err.push(line) };
    asserts.assertEquals(await runCli(hooks, { args: ['t.hook'], io }), 2);
    asserts.assertEquals(err, ["There is no command 't.hook'"]);
    asserts.assertEquals(await hooks.command('t.hook'), 'taken');
    asserts.assertEquals(hooks.spec().modules[0]!.points[0]!.unlisted, true);
  });

  it('refuses commands that make no name, or the same one', () => {
    const attempt = (...commands: [string, string]) => {
      const point = (command: string) =>
        AccessPoint({
          command,
          open: true,
          effect: 'read',
          summary: '',
          input: { a: Guardian.string() },
          output: nothing(),
        });
      @Module({ namespace: 't', name: 'Names', description: '' })
      class Names extends BaseModule {
        @point(commands[0])
        async one(_a: string): Promise<void> {}
        @point(commands[1])
        async two(_a: string): Promise<void> {}
      }
      return () => describeTools(createHost({ modules: [Names] }));
    };
    asserts.assertThrows(
      attempt('a.b_c', 'a_b.c'),
      HostError,
      "a.b_c and a_b.c are both the tool 'a_b_c'",
    );
    asserts.assertThrows(
      attempt('ok', 'a b'),
      HostError,
      'a b is no tool name',
    );
  });
});
