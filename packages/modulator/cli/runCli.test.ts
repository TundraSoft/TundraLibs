/**
 * @fileoverview A host's commands from an argument list.
 * @module
 */

import * as asserts from '@std/asserts';
import { UnsupportedRuntimeError } from '@tundralibs/compat';
import {
  makeTempDir,
  pathExists,
  readTextFile,
  remove,
  writeTextFile,
} from '@tundralibs/compat/file';
import { join } from '@tundralibs/compat/path';
import { describe, it } from '@tundralibs/compat/test';
import { Shop, STAFF } from '../fixtures/Shop.ts';
import { createHost, type ModuleCaller } from '../mod.ts';
import { runCli, runOn } from './runCli.ts';

type Answer = boolean | undefined;

const run = async (
  args: string[],
  { caller = STAFF, answer, host = createHost({ modules: [Shop] }) }: {
    caller?: ModuleCaller | null;
    answer?: Answer;
    host?: ReturnType<typeof createHost>;
  } = {},
) => {
  let out = '';
  const err: string[] = [];
  const asked: string[] = [];
  const code = await runCli(host, {
    args,
    caller: caller ?? undefined,
    name: 'shop',
    io: {
      out: (chunk) => {
        out += typeof chunk === 'string'
          ? chunk
          : new TextDecoder().decode(chunk);
      },
      err: (line) => void err.push(line),
      confirm: (question) => {
        asked.push(question);
        return Promise.resolve(answer);
      },
    },
  });
  return { code, out, err, asked, removed: host.get(Shop).removed };
};

const inTemp = async (work: (dir: string) => Promise<void>) => {
  const dir = await makeTempDir({ prefix: 'modulator_' });
  try {
    await work(dir);
  } finally {
    await remove(dir);
  }
};

describe('runCli', () => {
  describe('flags', () => {
    const patched = async (...args: string[]) =>
      JSON.parse((await run(['shop.edit', '--id', '1', ...args])).out).patch;

    it('fill the inputs and the properties of an object, by type', async () => {
      asserts.assertEquals(
        await patched(
          '--name=Mug',
          '--price',
          '-0',
          '--live',
          '--tags',
          'a',
          '--tags=--b',
        ),
        { name: 'Mug', price: 0, live: true, tags: ['a', '--b'] },
      );
    });

    it('tell not sent from empty, null and false', async () => {
      asserts.assertEquals(await patched(), {});
      asserts.assertEquals(await patched('--note='), { note: '' });
      asserts.assertEquals(await patched('--no-note', '--no-live'), {
        note: null,
        live: false,
      });
      asserts.assertEquals(await patched('--live=false'), { live: false });
    });

    it('carry their input in front when two share a name, or this has it', async () => {
      const { out } = await run([
        'shop.create',
        '--sku=A',
        '--product.name=Mug',
        '--name=me',
        '--input.yes',
      ]);
      asserts.assertEquals(JSON.parse(out), {
        product: { sku: 'A', name: 'Mug' },
        name: 'me',
        yes: true,
      });
    });

    it('are refused when misspelt, naming the nearest', async () => {
      const cases: [string[], string][] = [
        [['shop.edit', '--prise', '3'], 'Did you mean --price?'],
        [['shop.edit', '--zzzzzz', '3'], 'There is no flag --zzzzzz'],
        [['shop.edit', '--no-price'], 'There is no flag --no-price'],
        [['shop.list', '--output', 'x'], 'There is no flag --output'],
        [['shop.edit', '--yes'], 'There is no flag --yes'],
        [['shop.edit', '--id'], '--id needs a value'],
        [['shop.edit', '--id', '--name'], '--id needs a value'],
        [['shop.edit', '--id=1', '--id=2'], '--id is given twice'],
        [['shop.edit', '--no-live=1'], '--no-live'],
        [['shop.edit', '--help=1'], '--help takes no value'],
        [['shop.edit', 'extra'], "'extra' belongs to no flag"],
        [['shop.photo.set', '--photo', '/no/such'], "no file '/no/such'"],
      ];
      for (const [args, message] of cases) {
        const { code, err, out } = await run(args);
        asserts.assertEquals([code, out], [2, ''], args.join(' '));
        asserts.assertStringIncludes(err.join(), message);
      }
    });

    it('name the problems the module finds', async () => {
      const missing = await run(['shop.create']);
      asserts.assertEquals(missing.code, 1);
      asserts.assertEquals(
        missing.err.slice(1).map((line) => line.split(':')[0]),
        ['  --sku', '  --product.name'],
      );
      const { err } = await run(['shop.edit', '--id=1', '--price=cheap']);
      asserts.assertStringIncludes(err[1]!, '  --price: ');
    });

    it('send a file from its path', async () => {
      await inTemp(async (dir) => {
        const path = join(dir, 'note.txt');
        await writeTextFile(path, 'hello');
        const { out } = await run(['shop.photo.set', '--photo', path]);
        asserts.assertMatch(out, /^note\.txt text\/plain.* hello\n$/);
        await writeTextFile(path, 'too long');
        const { code, err } = await run(['shop.photo.set', '--photo', path]);
        asserts.assertEquals(code, 1);
        asserts.assertEquals(err[1], '  --photo: Send at most 5 bytes');
      });
    });
  });

  describe('removing', () => {
    it('asks first, and does nothing on no', async () => {
      const no = await run(['shop.remove', '--id=1'], { answer: false });
      asserts.assertEquals([no.code, no.removed], [1, []]);
      asserts.assertEquals(no.asked, [
        'Delete a product (shop.remove). Go on?',
      ]);
      const yes = await run(['shop.remove', '--id=1'], { answer: true });
      asserts.assertEquals([yes.code, yes.removed], [0, ['1']]);
    });

    it('needs --yes where nobody can answer, and then does not ask', async () => {
      const mute = await run(['shop.remove', '--id=1']);
      asserts.assertEquals([mute.code, mute.removed], [2, []]);
      asserts.assertStringIncludes(mute.err[0]!, 'add --yes');
      const told = await run(['shop.remove', '--id=1', '--yes']);
      asserts.assertEquals(
        [told.code, told.removed, told.asked],
        [0, ['1'], []],
      );
    });

    it('refuses who may not without asking', async () => {
      const { code, asked, err } = await run(['shop.remove', '--id=1'], {
        caller: { id: 'bob', permissions: [] },
        answer: true,
      });
      asserts.assertEquals([code, asked], [1, []]);
      asserts.assertStringIncludes(err[0]!, "permission 'shop.remove'");
    });
  });

  describe('results', () => {
    it('print rows one per line, and the page beside them', async () => {
      const { out, err } = await run(['shop.list', '--page=2', '--size=2']);
      asserts.assertEquals(out, '{"sku":"A"}\n{"sku":"B"}\n');
      asserts.assertEquals(err, ['Page 2 of 3, 2 of 5 rows']);
      asserts.assertEquals((await run(['shop.names'])).out, 'Mug\nCup\n');
    });

    it('print a link, a stream and a file', async () => {
      asserts.assertEquals(
        (await run(['shop.photo'])).out,
        'https://files.example/a.png\n',
      );
      asserts.assertEquals(
        (await run(['shop.export'])).out,
        '{"sku":"A"}\n{"sku":"B"}\n',
      );
      asserts.assertEquals(
        (await run(['shop.file', '--type=image/png'])).out,
        'hi',
      );
    });

    it('go to --output, replacing the file', async () => {
      await inTemp(async (dir) => {
        const path = join(dir, 'out.jsonl');
        await writeTextFile(path, 'something much longer than the rows');
        const { code, out } = await run(['shop.export', '--output', path]);
        asserts.assertEquals([code, out], [0, '']);
        asserts.assertEquals(
          await readTextFile(path),
          '{"sku":"A"}\n{"sku":"B"}\n',
        );
      });
    });

    it('leave the file as it was when the stream breaks', async () => {
      await inTemp(async (dir) => {
        const host = createHost({ modules: [Shop] });
        host.get(Shop).faults.add('export');
        const path = join(dir, 'out.jsonl');
        await writeTextFile(path, 'before');
        await asserts.assertRejects(
          () => run(['shop.export', '--output', path], { host }),
          Error,
          'a fault',
        );
        asserts.assertEquals(await readTextFile(path), 'before');
        asserts.assertEquals(await pathExists(`${path}.part`), false);
      });
    });

    it('are 1 when the output cannot be written', async () => {
      const { code, err } = await run([
        'shop.export',
        '--output=/no/such/dir/out',
      ]);
      asserts.assertEquals([code, err.length], [1, 1]);
    });
  });

  it('says when to try again, and lets a fault through', async () => {
    const { code, err } = await run(['shop.edit', '--id=busy']);
    asserts.assertEquals([code, err], [1, [
      'Too many edits',
      '  Try again in 3 seconds',
    ]]);
    await asserts.assertRejects(
      () => run(['shop.edit', '--id=broken']),
      Error,
      'a fault',
    );
  });

  describe('help', () => {
    it('lists what the caller may run', async () => {
      const { code, out } = await run(['--help'], { caller: null });
      asserts.assertEquals(code, 0);
      asserts.assertStringIncludes(out, '  shop.create     Add a product\n');
      asserts.assert(!out.includes('shop.remove'));
      asserts.assertStringIncludes((await run(['help'])).out, 'shop.remove');
      asserts.assertEquals((await run([])).code, 2);
    });

    it('names the nearest command', async () => {
      const { code, err } = await run(['shop.lst']);
      asserts.assertEquals(code, 2);
      asserts.assertEquals(err, [
        "There is no command 'shop.lst'. Did you mean shop.list?",
      ]);
    });

    it('describes each flag from its schema', async () => {
      const lines = async (command: string) =>
        (await run(
          [command, '--id', '1', '--help'].filter((arg, i, all) =>
            command === 'shop.edit' || i === 0 || i === all.length - 1 ||
            arg === '--help'
          ),
        )).out.split('\n').map((line) => line.trim().replace(/ {2,}/, ' | '));
      const edit = await lines('shop.edit');
      for (
        const line of [
          'Change a product',
          'Usage: shop shop.edit [flags]',
          '--id <string> | required',
          '--name <string> | length from 2',
          '--note <string> | --no-note empties it',
          '--price <number> | from 0',
          '--live',
          '--tags <string> | repeatable',
        ]
      ) asserts.assert(edit.includes(line), `${line} in ${edit.join('\n')}`);
      asserts.assert(
        (await lines('shop.photo.set')).includes(
          '--photo <path> | required, text/plain, at most 5 bytes',
        ),
      );
      asserts.assert(
        (await lines('shop.remove')).includes('--yes | do not ask first'),
      );
      asserts.assert(
        (await lines('shop.export')).some((l) => l.startsWith('--output')),
      );
    });
  });

  it('is refused where there is no process', async () => {
    const host = createHost({ modules: [Shop] });
    for (const runtime of ['WORKERS', 'BROWSER', 'UNKNOWN'] as const) {
      const error = await asserts.assertRejects(
        () => runOn(runtime, host, { args: ['shop.names'] }),
        UnsupportedRuntimeError,
      );
      asserts.assertEquals(error.detectedRuntime, runtime);
    }
  });
});
