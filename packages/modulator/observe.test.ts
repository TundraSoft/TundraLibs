/**
 * @fileoverview What `onRun` is told.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Job,
  Module,
  ModuleError,
  type ModuleFailure,
  type ModuleRun,
  type ModuleRunEnd,
  nothing,
  SYSTEM,
} from './mod.ts';

@Module({ namespace: 't', name: 'Work', description: '' })
class Work extends BaseModule {
  @AccessPoint({
    command: 't.outer',
    open: true,
    effect: 'change',
    summary: '',
    input: {},
    output: nothing(),
  })
  async outer(): Promise<void> {
    await this.askAsSystem(Work).inner('fine');
  }

  @AccessPoint({
    command: 't.inner',
    permission: 'inner',
    effect: 'remove',
    summary: '',
    input: { how: Guardian.string() },
    output: nothing(),
  })
  async inner(how: string): Promise<void> {
    await Promise.resolve();
    if (how === 'refuse') throw new ModuleError('CONFLICT', 'NO', 'No');
    if (how === 'fail') throw new Error('broken');
  }

  @Job({ name: 't.nightly', schedule: '0 0 * * *' })
  async nightly(): Promise<void> {
    await this.inner('fine');
  }
}

const ADA = { id: 'ada', permissions: ['inner'] };

const mount = () => {
  const seen: { run: ModuleRun; end?: ModuleRunEnd }[] = [];
  const host = createHost({
    modules: [Work],
    onRun: (run) => {
      const entry: typeof seen[number] = { run };
      seen.push(entry);
      return (end) => void (entry.end = end);
    },
  });
  return { host, seen };
};

describe('onRun', () => {
  it('gives name, module, effect, caller, outcome and duration', async () => {
    const { host, seen } = mount();
    await host.command('t.inner', { how: 'fine' }, ADA);
    const [{ run, end }] = seen as [typeof seen[0]];
    asserts.assertEquals(
      [run.kind, run.name, run.module, run.effect, run.caller?.id, run.parent],
      ['command', 't.inner', 't.Work', 'remove', 'ada', undefined],
    );
    asserts.assertEquals([end?.outcome, end?.error], ['done', undefined]);
    asserts.assert(end!.durationMs >= 0);
  });

  it('tells a refusal from a failure, and passes both on', async () => {
    const { host, seen } = mount();
    const outcomes = async (how: unknown, caller = ADA) => {
      await asserts.assertRejects(() =>
        host.command('t.inner', { how }, caller)
      );
      return seen.at(-1)!.end!.outcome;
    };
    asserts.assertEquals(await outcomes('refuse'), 'refused');
    asserts.assertEquals(await outcomes('fail'), 'failed');
    asserts.assertEquals(await outcomes({}), 'refused');
    asserts.assertEquals(
      await outcomes('fine', { id: 'bob', permissions: [] }),
      'refused',
    );
    asserts.assertInstanceOf(seen[0]!.end!.error, ModuleError);
  });

  it('links an inner run to the one it is part of, and names who was raised', async () => {
    const { host, seen } = mount();
    await host.command('t.outer', {}, ADA);
    const [outer, inner] = seen as [typeof seen[0], typeof seen[0]];
    asserts.assertStrictEquals(inner.run.parent, outer.run);
    asserts.assertEquals(inner.run.caller?.id, 'system');
    asserts.assertEquals(inner.run.raisedFrom?.id, 'ada');
    asserts.assertEquals(outer.run.raisedFrom, undefined);
  });

  it('covers a job and the commands in it', async () => {
    const { host, seen } = mount();
    await host.runJob('t.nightly');
    asserts.assertEquals(
      seen.map(({ run }) => [run.kind, run.name, run.effect, run.caller]),
      [
        ['job', 't.nightly', undefined, SYSTEM],
        ['command', 't.inner', 'remove', SYSTEM],
      ],
    );
    asserts.assertStrictEquals(seen[1]!.run.parent, seen[0]!.run);
  });

  it('cannot break what it watches', async () => {
    for (
      const onRun of [
        () => {
          throw new Error('at the start');
        },
        () => () => {
          throw new Error('at the end');
        },
      ]
    ) {
      const failures: ModuleFailure[] = [];
      const host = createHost({
        modules: [Work],
        onRun,
        onFailure: (failure) => failures.push(failure),
      });
      await host.command('t.inner', { how: 'fine' }, ADA);
      asserts.assertEquals(
        failures.map(({ source, name, module }) => [source, name, module]),
        [['observer', 't.inner', 't.Work']],
      );
    }
  });
});
