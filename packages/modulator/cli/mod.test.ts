import * as asserts from '@std/asserts';
import {
  makeTempDir,
  pathExists,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { describe, it } from '@tundralibs/compat/test';
import { addCommand } from './commands/add.ts';
import { initCommand } from './commands/init.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import { run } from './mod.ts';

const stubVersion = (pkg: string): Promise<string | null> =>
  Promise.resolve(pkg === 'modulator' ? '0.1.0' : '1.0.0');

async function withTempDir(
  work: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await makeTempDir({ prefix: 'modulator-cli-' });
  try {
    await work(dir);
  } finally {
    await removeDir(dir, { recursive: true });
  }
}

describe('modulator CLI', () => {
  it('prints help and rejects unknown commands', async () => {
    asserts.assertEquals(await run({ _: [], help: true }), 0);
    asserts.assertEquals(await run({ _: ['init'], help: true }), 0);
    asserts.assertEquals(await run({ _: ['nope'] }), 1);
  });

  it('init --yes scaffolds core + api workspace with agent guides', async () => {
    await withTempDir(async (dir) => {
      const logs: string[] = [];
      const code = await initCommand(
        { _: ['acme'], yes: true },
        dir,
        stubVersion,
        (line) => logs.push(line),
      );
      asserts.assertEquals(code, 0);

      const root = `${dir}/acme`;
      asserts.assert(await pathExists(`${root}/deno.json`));
      asserts.assert(await pathExists(`${root}/package.json`));
      asserts.assert(await pathExists(`${root}/core/services/boot.ts`));
      asserts.assert(await pathExists(`${root}/core/modules/Items.ts`));
      asserts.assert(await pathExists(`${root}/core/modules/Items.test.ts`));
      asserts.assert(await pathExists(`${root}/core/cli/seed.ts`));
      asserts.assert(await pathExists(`${root}/apps/_shared/createApp.ts`));
      asserts.assert(await pathExists(`${root}/apps/api/main.ts`));
      asserts.assert(await pathExists(`${root}/modulator.agent.md`));
      asserts.assert(await pathExists(`${root}/AGENTS.md`));
      asserts.assert(await pathExists(`${root}/CLAUDE.md`));
      asserts.assert(
        await pathExists(`${root}/.github/copilot-instructions.md`),
      );
      asserts.assertFalse(await pathExists(`${root}/Dockerfile`));
      asserts.assertFalse(await pathExists(`${root}/core/norm.design.json`));

      // core/ must never import @tundralibs/rapid.
      const boot = await readTextFile(`${root}/core/services/boot.ts`);
      asserts.assertFalse(boot.includes('@tundralibs/rapid'));
    });
  });

  it('init with --norm --rapid --ui --worker --docker writes full workspace', async () => {
    await withTempDir(async (dir) => {
      const code = await initCommand(
        {
          _: ['full-app'],
          yes: true,
          norm: true,
          rapid: true,
          ui: true,
          worker: true,
          docker: true,
          runtime: 'bun',
        },
        dir,
        stubVersion,
        () => {},
      );
      asserts.assertEquals(code, 0);

      const root = `${dir}/full-app`;
      asserts.assert(await pathExists(`${root}/configs/Norm.yaml`));
      asserts.assert(await pathExists(`${root}/core/norm.design.json`));
      asserts.assert(await pathExists(`${root}/core/models/Items.ts`));
      asserts.assert(await pathExists(`${root}/norm.agent.md`));
      asserts.assert(await pathExists(`${root}/rapid.agent.md`));
      const claude = await readTextFile(`${root}/CLAUDE.md`);
      asserts.assertStringIncludes(claude, '@AGENTS.md');
      asserts.assertStringIncludes(claude, '@modulator.agent.md');
      asserts.assertStringIncludes(claude, '@norm.agent.md');
      asserts.assertStringIncludes(claude, '@rapid.agent.md');
      asserts.assert(await pathExists(`${root}/apps/api/main.ts`));
      asserts.assert(await pathExists(`${root}/apps/web/main.ts`));
      asserts.assert(await pathExists(`${root}/apps/worker/main.ts`));
      asserts.assert(await pathExists(`${root}/Dockerfile`));
      asserts.assert(await pathExists(`${root}/docker-compose.yml`));

      const design = JSON.parse(
        await readTextFile(`${root}/core/norm.design.json`),
      ) as { format: number; name: string; entities: unknown[] };
      asserts.assertEquals(design.format, 1);
      asserts.assertEquals(design.name, 'FullApp');
      asserts.assertEquals(design.entities.length, 1);

      const denoJson = JSON.parse(
        await readTextFile(`${root}/deno.json`),
      ) as { tasks: Record<string, string> };
      asserts.assertStringIncludes(
        denoJson.tasks['db:design']!,
        'norm/cli design',
      );
      asserts.assertStringIncludes(
        denoJson.tasks['db:generate']!,
        'norm/cli generate',
      );

      const dockerfile = await readTextFile(`${root}/Dockerfile`);
      asserts.assertStringIncludes(dockerfile, 'oven/bun');

      const compose = await readTextFile(`${root}/docker-compose.yml`);
      asserts.assertStringIncludes(compose, 'APP: api');
      asserts.assertStringIncludes(compose, 'APP: web');
      asserts.assertStringIncludes(compose, 'APP: worker');
    });
  });

  it('init refuses invalid names, existing directories, and bad runtimes', async () => {
    await withTempDir(async (dir) => {
      asserts.assertEquals(
        await initCommand(
          { _: ['../bad'], yes: true },
          dir,
          stubVersion,
          () => {},
        ),
        1,
      );
      asserts.assertEquals(
        await initCommand(
          { _: ['app'], yes: true, docker: true, runtime: 'ruby' },
          dir,
          stubVersion,
          () => {},
        ),
        1,
      );
      asserts.assertEquals(
        await initCommand(
          { _: ['dup'], yes: true },
          dir,
          stubVersion,
          () => {},
        ),
        0,
      );
      asserts.assertEquals(
        await initCommand(
          { _: ['dup'], yes: true },
          dir,
          stubVersion,
          () => {},
        ),
        1,
      );
    });
  });

  it('add scaffolds extra apps and registers dev tasks', async () => {
    await withTempDir(async (dir) => {
      asserts.assertEquals(
        await initCommand(
          { _: ['shop'], yes: true, rapid: false },
          dir,
          stubVersion,
          () => {},
        ),
        0,
      );
      const root = `${dir}/shop`;
      asserts.assertFalse(
        await pathExists(`${root}/apps/_shared/createApp.ts`),
      );

      asserts.assertEquals(
        await addCommand({ _: ['admin'], type: 'api', dir: root }, () => {}),
        0,
      );
      asserts.assert(await pathExists(`${root}/apps/_shared/createApp.ts`));
      asserts.assert(await pathExists(`${root}/apps/admin/main.ts`));

      asserts.assertEquals(
        await addCommand({ _: ['jobs'], type: 'worker', dir: root }, () => {}),
        0,
      );
      asserts.assert(await pathExists(`${root}/apps/jobs/main.ts`));

      const denoJson = JSON.parse(
        await readTextFile(`${root}/deno.json`),
      ) as { tasks: Record<string, string> };
      asserts.assertEquals(
        denoJson.tasks['dev:admin'],
        'deno run -A apps/admin/main.ts',
      );
      asserts.assertEquals(
        denoJson.tasks['dev:jobs'],
        'deno run -A apps/jobs/main.ts',
      );

      // Duplicate app name is refused.
      asserts.assertEquals(
        await addCommand({ _: ['admin'], type: 'api', dir: root }, () => {}),
        1,
      );
    });
  });

  it('upgrade bumps deps and refreshes guides without clobbering user notes', async () => {
    await withTempDir(async (dir) => {
      asserts.assertEquals(await upgradeCommand(dir, stubVersion, () => {}), 1);

      asserts.assertEquals(
        await initCommand({ _: ['up'], yes: true }, dir, stubVersion, () => {}),
        0,
      );
      const root = `${dir}/up`;
      const agentsPath = `${root}/AGENTS.md`;
      const before = await readTextFile(agentsPath);
      await writeTextFile(agentsPath, `# Custom Team Notes\n\n${before}`);

      const bumped: string[] = [];
      const code = await upgradeCommand(
        root,
        (pkg) => Promise.resolve(pkg === 'modulator' ? '0.2.0' : '1.0.0'),
        (line) => bumped.push(line),
      );
      asserts.assertEquals(code, 0);
      asserts.assert(
        bumped.some((line) => line.includes('modulator 0.1.0 → 0.2.0')),
      );

      const deno = await readTextFile(`${root}/deno.json`);
      asserts.assertStringIncludes(deno, '@tundralibs/modulator@^0.2.0');
      const pkg = await readTextFile(`${root}/package.json`);
      asserts.assertStringIncludes(pkg, '@jsr/tundralibs__modulator@^0.2.0');

      const afterAgents = await readTextFile(agentsPath);
      asserts.assertStringIncludes(afterAgents, '# Custom Team Notes');
      const guide = await readTextFile(`${root}/modulator.agent.md`);
      asserts.assertStringIncludes(guide, 'v0.2.0');
    });
  });

  it({
    name:
      'scaffolded full workspace passes deno check against workspace packages',
    bun: false,
    node: false,
    fn: async () => {
      const repoRoot = new URL('../../../', import.meta.url).pathname;
      const dir = await makeTempDir({
        dir: repoRoot,
        prefix: '.modulator-scaffold-check-',
      });
      try {
        const code = await initCommand(
          {
            _: ['checked'],
            yes: true,
            norm: true,
            rapid: true,
            ui: true,
            worker: true,
          },
          dir,
          stubVersion,
          () => {},
        );
        asserts.assertEquals(code, 0);
        const root = `${dir}/checked`;
        const out = await new Deno.Command(Deno.execPath(), {
          args: [
            'check',
            '--config',
            `${repoRoot}deno.json`,
            `${root}/core/services/boot.ts`,
            `${root}/core/modules/mod.ts`,
            `${root}/core/cli/seed.ts`,
            `${root}/core/models/mod.ts`,
            `${root}/apps/_shared/createApp.ts`,
            `${root}/apps/api/main.ts`,
            `${root}/apps/web/main.ts`,
            `${root}/apps/worker/main.ts`,
          ],
          stdout: 'piped',
          stderr: 'piped',
        }).output();
        asserts.assertEquals(
          out.code,
          0,
          new TextDecoder().decode(out.stderr),
        );
      } finally {
        await removeDir(dir, { recursive: true });
      }
    },
  });
});
