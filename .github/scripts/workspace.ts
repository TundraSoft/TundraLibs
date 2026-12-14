#!/usr/bin/env -S deno run --allow-read --allow-write

/**
 * @fileoverview Workspace manager for the TundraLibs monorepo.
 *
 * Single owner of the package lifecycle and of every generated file
 * that enumerates packages:
 *
 * - `.github/workspace-meta.json`        display/wiki name per package
 * - `.release-please-manifest.json`      current version per package
 * - `release-please-config.json`         release policy per package
 * - `.github/labeler.yml`                `pkg:` PR labels
 * - `.github/codecov.yml`                one Codecov component per package
 * - `.github/ISSUE_TEMPLATE/*.yml`       issue forms (package dropdowns)
 * - `.github/ISSUE_TEMPLATE/ci_health.md` weekly-health failure template
 * - `packages/<dir>/package.json`        the range of each dependency that
 *                                        `deno.json` also imports
 *
 * Root `deno.json` / `package.json` are NEVER touched — their workspace
 * globs pick up new packages automatically.
 *
 * Commands:
 *   deno task workspace:add <Name>       scaffold a package + sync
 *   deno task workspace:remove <name>    delete a package + sync (--force to skip prompt)
 *   deno task workspace:sync             regenerate all generated files
 *   deno task workspace:sync:check       fail if any generated file drifted (CI)
 *
 * Naming rule: the `<Name>` argument as typed becomes the display/wiki
 * name (e.g. `RESTler`, `MetroMan`); its lowercase form is the package
 * dir and the `@tundralibs/<name>` package name.
 *
 * @module
 */

const SCOPE = '@tundralibs';
const PACKAGES_DIR = 'packages';
const META_PATH = '.github/workspace-meta.json';
/**
 * Version a freshly scaffolded package carries until its first release.
 *
 * `0.0.0`, NOT `0.1.0`: this value flows into the package manifests and from
 * there into `.release-please-manifest.json`, which release-please reads as
 * "already released". Seeding `0.1.0` made it treat that version as shipped,
 * so a new package's first `feat:` bumped the minor and its FIRST published
 * release was `0.2.0` — `0.1.0` never existed on JSR (this is exactly what
 * happened to ambient and tracer).
 *
 * `0.0.0` is NOT enough on its own, though: release-please treats it as "no
 * release yet" and proposes `1.0.0` for the first `feat:` (mail, #836). The
 * squash commit that lands the package must carry a `Release-As: 0.1.0`
 * footer — `addPackage` says so in its follow-ups — and the next release
 * then starts the package at `0.1.0`. Once that release exists the footer
 * is never needed again: `bump-minor-pre-major` keeps it pre-1.0.
 */
const NEW_PACKAGE_VERSION = '0.0.0';

// ---------------------------------------------------------------------
// Workspace state
// ---------------------------------------------------------------------

type Meta = { _comment: string; packages: Record<string, string> };
type Pkg = {
  dir: string;
  version: string;
  displayName: string;
  description: string;
};

const readJson = <T>(path: string): T =>
  JSON.parse(Deno.readTextFileSync(path)) as T;

const readMeta = (): Meta => readJson<Meta>(META_PATH);

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** All packages: every packages/<dir> with a deno.json (name+version). */
const collectPackages = (meta: Meta): Pkg[] => {
  const pkgs: Pkg[] = [];
  for (const entry of [...Deno.readDirSync(PACKAGES_DIR)].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory) continue;
    try {
      const d = readJson<
        { name?: string; version?: string; description?: string }
      >(
        `${PACKAGES_DIR}/${entry.name}/deno.json`,
      );
      if (typeof d.name === 'string' && typeof d.version === 'string') {
        pkgs.push({
          dir: entry.name,
          version: d.version,
          displayName: meta.packages[entry.name] ?? capitalize(entry.name),
          description: d.description ?? '',
        });
      }
    } catch {
      // no deno.json — not a package
    }
  }
  if (pkgs.length === 0) {
    console.error('No packages found under packages/ — refusing to generate.');
    Deno.exit(1);
  }
  return pkgs;
};

// ---------------------------------------------------------------------
// Generated-file renderers (edit policy here, then `workspace:sync`)
// ---------------------------------------------------------------------

const renderMeta = (meta: Meta, pkgs: Pkg[]): string => {
  // Prune deleted packages, add missing ones (default capitalized).
  const packages = Object.fromEntries(
    pkgs.map((p) => [p.dir, meta.packages[p.dir] ?? capitalize(p.dir)]),
  );
  return JSON.stringify({ _comment: meta._comment, packages }, null, 2) + '\n';
};

const renderManifest = (pkgs: Pkg[]): string =>
  JSON.stringify(
    Object.fromEntries(pkgs.map((p) => [`${PACKAGES_DIR}/${p.dir}`, p.version])),
    null,
    2,
  ) + '\n';

const renderReleasePleaseConfig = (pkgs: Pkg[]): string =>
  JSON.stringify(
    {
      '$schema': 'https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json',
      // false (the release-please default): one aggregated release PR.
      // Separate per-package PRs each bump adjacent lines in the shared
      // manifest, so merging one conflicts every other open release PR.
      // Per-package version independence is unaffected — this only changes
      // PR count, not version computation.
      'separate-pull-requests': false,
      'include-component-in-tag': true,
      'changelog-sections': [
        { type: 'feat', section: 'Features' },
        { type: 'fix', section: 'Bug Fixes' },
        { type: 'perf', section: 'Performance' },
        { type: 'refactor', section: 'Refactoring' },
        { type: 'docs', section: 'Documentation' },
        { type: 'chore', section: 'Miscellaneous', hidden: true },
        { type: 'test', section: 'Tests', hidden: true },
        { type: 'ci', section: 'CI', hidden: true },
      ],
      packages: Object.fromEntries(pkgs.map((p) => [`${PACKAGES_DIR}/${p.dir}`, {
        'release-type': 'node',
        'component': p.dir,
        // A breaking (`!`) commit on a 0.x package bumps MINOR, not major —
        // without this, release-please graduates a pre-1.0 package to 1.0.0
        // off any breaking commit. tracer nearly shipped as an accidental
        // 1.0.0 exactly this way (the otlp subpath rename), and pact is
        // deliberately held pre-1.0. Inert once a package reaches 1.0.0.
        'bump-minor-pre-major': true,
        // Prerelease bump strategy only while the package version carries
        // a prerelease suffix (1.0.0-devN -> devN+1). Stable versions use
        // normal semver bumps — self-adapts on graduation to 1.0.0.
        ...(p.version.includes('-') ? { versioning: 'prerelease', prerelease: true } : {}),
        'extra-files': [{ type: 'json', path: 'deno.json', jsonpath: '$.version' }],
      }])),
    },
    null,
    2,
  ) + '\n';

const renderLabeler = (pkgs: Pkg[]): string => {
  const lines = [
    '# GENERATED by .github/scripts/workspace.ts — do not edit.',
    '# Path-based PR labels applied by actions/labeler (pr-labeler.yml).',
    '',
  ];
  for (const p of pkgs) {
    lines.push(
      `'pkg: ${p.dir}':`,
      '  - changed-files:',
      `      - any-glob-to-any-file: ${PACKAGES_DIR}/${p.dir}/**`,
    );
  }
  lines.push(
    `'infra':`,
    '  - changed-files:',
    '      - any-glob-to-any-file:',
    '          - .github/**',
    '          - deno.json',
    '          - package.json',
    '          - release-please-config.json',
    '          - .release-please-manifest.json',
    '',
  );
  return lines.join('\n');
};

/**
 * Codecov config. One `component` per package splits the coverage by path;
 * one `flag` per runtime (deno/bun/node) splits it by source, and the two
 * compose — components report the union across runtimes. Project and patch
 * both target 85% (per-package component statuses stay `auto`, i.e. must not
 * regress, since a package's honest post-merge number may sit under 85%).
 */
const renderCodecov = (pkgs: Pkg[]): string => {
  const lines = [
    '# GENERATED by .github/scripts/workspace.ts — do not edit.',
    '# Components split coverage by package; per-runtime flags split it by',
    '# source (deno/bun/node) and are unioned. Project/patch target 85%.',
    'ignore:',
    "  - '**/*.test.ts'",
    "  - '**/*.bench.ts'",
    // Driver soak/stress harnesses: dev-only, publish- and Sonar-excluded,
    // never executed by the test suite (so never in the LCOV) — ignored for
    // parity with benches/examples.
    "  - '**/soak.ts'",
    "  - '**/tests/**'",
    "  - '**/fixtures/**'",
    // Example Projects (docs convention): standalone runnable apps verified
    // by being RUN, not covered by tests — never count toward coverage.
    "  - '**/examples/**'",
    "  - '.github/**'",
    'coverage:',
    '  precision: 2',
    '  round: down',
    "  range: '85...95'",
    '  status:',
    '    project:',
    '      default:',
    '        target: 85%',
    '        threshold: 1%',
    '    patch:',
    '      default:',
    '        target: 85%',
    '        threshold: 5%',
    // Per-runtime coverage is uploaded under one flag each (deno/bun/node) and
    // unioned. carryforward keeps a leg's last-known coverage when its upload
    // is absent from a run, so a flaky or skipped leg never drops the union.
    'flag_management:',
    '  default_rules:',
    '    carryforward: true',
    'comment:',
    "  layout: 'reach, diff, components, files, footer'",
    '  behavior: default',
    '  require_changes: false',
    'component_management:',
    '  default_rules:',
    '    statuses:',
    '      - type: project',
    '        target: auto',
    // Same tolerance as the project-level status. Without it a component
    // fails on ANY dip — including refactors that delete covered branches in
    // packages the PR never touched.
    '        threshold: 1%',
    '        branches:',
    "          - '!main'",
    '  individual_components:',
  ];
  for (const p of pkgs) {
    lines.push(
      `    - component_id: ${p.dir}`,
      `      name: ${p.dir}`,
      '      paths:',
      `        - packages/${p.dir}/**`,
      '      statuses:',
      '        - type: project',
      '          target: auto',
      '          threshold: 1%',
    );
  }
  return lines.join('\n') + '\n';
};

const dropdownOptions = (pkgs: Pkg[]): string =>
  pkgs.map((p) => `        - ${p.dir}`).join('\n');

const renderBugReport = (pkgs: Pkg[]): string => `# GENERATED by .github/scripts/workspace.ts — do not edit.
name: Bug Report
description: Something is broken in a TundraLibs package
labels: ['bug']
body:
  - type: dropdown
    id: package
    attributes:
      label: Package
      description: Which package is affected?
      options:
${dropdownOptions(pkgs)}
    validations:
      required: true
  - type: dropdown
    id: runtime
    attributes:
      label: Runtime
      options:
        - Deno
        - Bun
        - Node.js
        - Cloudflare Workers
        - Browser
        - Multiple / all
    validations:
      required: true
  - type: input
    id: runtime-version
    attributes:
      label: Runtime version
      description: >-
        For Cloudflare Workers, include the wrangler/workerd version and your
        compatibility_date. For a browser, include the browser and the bundler.
      placeholder: e.g. deno 2.9.0 / wrangler 4.123.0 + compat date 2026-08-04 / Chrome 141 + Vite 8
    validations:
      required: true
  - type: textarea
    id: repro
    attributes:
      label: Steps to reproduce
      description: Minimal code + commands to trigger the bug.
      render: typescript
    validations:
      required: true
  - type: textarea
    id: expected
    attributes:
      label: Expected behaviour
    validations:
      required: true
  - type: textarea
    id: actual
    attributes:
      label: Actual behaviour (include errors/output)
    validations:
      required: true
`;

const renderFeatureRequest = (pkgs: Pkg[]): string => `# GENERATED by .github/scripts/workspace.ts — do not edit.
name: Feature Request
description: Propose an enhancement to a TundraLibs package
labels: ['enhancement']
body:
  - type: dropdown
    id: package
    attributes:
      label: Package
      description: Which package should this land in? (pick the closest)
      options:
${dropdownOptions(pkgs)}
        - new package
    validations:
      required: true
  - type: textarea
    id: description
    attributes:
      label: What should it do?
    validations:
      required: true
  - type: textarea
    id: motivation
    attributes:
      label: Why is it needed? (use case)
    validations:
      required: true
`;

const renderIssueConfig = (): string => `# GENERATED by .github/scripts/workspace.ts — do not edit.
blank_issues_enabled: false
`;

/**
 * Classic Markdown template for the weekly-health failure issue. Unlike the
 * bug/feature forms, this one is filed by automation (`.github/workflows/
 * health.yml`) rather than a human — that job reads this file's body verbatim,
 * so it is the single source of truth for the issue's shape. The frontmatter
 * \`title\` must match the title the workflow searches/creates by.
 */
const renderCiHealth = (): string =>
  `<!-- GENERATED by .github/scripts/workspace.ts — do not edit. -->
---
name: CI Health Failure
about: >-
  Auto-filed when the weekly health workflow fails. Not for manual bug
  reports — use "Bug Report" for a broken package.
title: Weekly health check failed
labels: ci-health
---

The scheduled **weekly health** run failed. This is drift detection: nothing
in the repo changed, but the world did — a new runtime release or a newly
published advisory.

One or more of these jobs did not pass; the run linked below names which:

- **Runtime drift** — a new Deno / Bun / Node release, or a live-DB service,
  broke compatibility.
- **Dependency audit** — a new advisory was published for a dependency.
- **Consumer docs** — a published package's shipped doc examples stopped
  compiling from a clean, single-package install.
`;

const README_START = '<!-- workspace:packages:start -->';
const README_END = '<!-- workspace:packages:end -->';

/**
 * Splices the generated package list into README.md between the marker
 * comments (a bulleted list, not a table — `deno fmt` re-pads tables,
 * which would fight the drift check).
 */
const renderReadme = (pkgs: Pkg[]): string => {
  const current = Deno.readTextFileSync('README.md');
  const start = current.indexOf(README_START);
  const end = current.indexOf(README_END);
  if (start < 0 || end < 0 || end < start) {
    console.error(
      `README.md is missing the ${README_START} / ${README_END} markers.`,
    );
    Deno.exit(1);
  }
  const list = pkgs.map((p) =>
    `- **[${p.displayName}](${PACKAGES_DIR}/${p.dir}/README.md)** ` +
    `[![JSR](https://jsr.io/badges/${SCOPE}/${p.dir})](https://jsr.io/${SCOPE}/${p.dir}) — ${p.description}`
  ).join('\n');
  return current.slice(0, start + README_START.length) +
    '\n\n' + list + '\n\n' +
    current.slice(end);
};

/** package.json fields that hold install specifiers. */
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const;

/**
 * The package.json twin of a deno.json import specifier, as CONVENTIONS.md
 * "One version, declared twice" spells it: `jsr:@scope/name@range` becomes
 * `npm:@jsr/scope__name@range`, and `npm:name@range` stays as it is.
 * `undefined` for any other form, such as a subpath.
 */
const npmSpecifier = (spec: string): string | undefined => {
  const jsr = /^jsr:@([^/@]+)\/([^/@]+)@([^/]+)$/.exec(spec);
  if (jsr) return `npm:@jsr/${jsr[1]}__${jsr[2]}@${jsr[3]}`;
  return /^npm:(?:@[^/@]+\/)?[^/@]+@[^/]+$/.test(spec) ? spec : undefined;
};

/**
 * A package's package.json with every dependency that its deno.json also
 * imports set to the deno.json range, so Bun and Node resolve the version
 * Deno does. Dependabot bumps deno.json only; this carries a bump across.
 */
const renderPackageJson = (dir: string): string => {
  const base = `${PACKAGES_DIR}/${dir}`;
  const pkg = readJson<Record<string, unknown>>(`${base}/package.json`);
  const imports =
    readJson<{ imports?: Record<string, string> }>(`${base}/deno.json`)
      .imports ?? {};
  for (const field of DEPENDENCY_FIELDS) {
    const deps = pkg[field] as Record<string, string> | undefined;
    for (const name of Object.keys(deps ?? {})) {
      const spec = imports[name];
      if (spec === undefined) continue;
      const twin = npmSpecifier(spec);
      if (twin === undefined) {
        console.error(
          `${base}: deno.json imports '${name}' as '${spec}', which has no package.json form to write into ${field}.`,
        );
        Deno.exit(1);
      }
      deps![name] = twin;
    }
  }
  return JSON.stringify(pkg, null, 2) + '\n';
};

// ---------------------------------------------------------------------
// sync — write or check every generated file
// ---------------------------------------------------------------------

const sync = (check: boolean): void => {
  const meta = readMeta();
  const pkgs = collectPackages(meta);

  const outputs: Record<string, string> = {
    [META_PATH]: renderMeta(meta, pkgs),
    '.release-please-manifest.json': renderManifest(pkgs),
    'release-please-config.json': renderReleasePleaseConfig(pkgs),
    '.github/labeler.yml': renderLabeler(pkgs),
    '.github/codecov.yml': renderCodecov(pkgs),
    '.github/ISSUE_TEMPLATE/bug_report.yml': renderBugReport(pkgs),
    '.github/ISSUE_TEMPLATE/feature_request.yml': renderFeatureRequest(pkgs),
    '.github/ISSUE_TEMPLATE/ci_health.md': renderCiHealth(),
    '.github/ISSUE_TEMPLATE/config.yml': renderIssueConfig(),
    'README.md': renderReadme(pkgs),
  };
  for (const p of pkgs) {
    outputs[`${PACKAGES_DIR}/${p.dir}/package.json`] = renderPackageJson(p.dir);
  }

  let drift = false;
  if (!check) Deno.mkdirSync('.github/ISSUE_TEMPLATE', { recursive: true });
  for (const [path, content] of Object.entries(outputs)) {
    let current = '';
    try {
      current = Deno.readTextFileSync(path);
    } catch {
      // missing counts as drift
    }
    if (current === content) {
      console.log(`  up-to-date  ${path}`);
    } else if (check) {
      drift = true;
      console.error(`  DRIFT       ${path}`);
    } else {
      Deno.writeTextFileSync(path, content);
      console.log(`  wrote       ${path}`);
    }
  }

  if (check && drift) {
    console.error(
      '\nGenerated files are out of date with the packages/ directory.\n' +
        'Run: deno task workspace:sync  (then commit the result)',
    );
    Deno.exit(1);
  }
  console.log(`\n${pkgs.length} packages in sync.`);
};

// ---------------------------------------------------------------------
// add — scaffold a package
// ---------------------------------------------------------------------

const scaffoldDenoJson = (name: string): string =>
  JSON.stringify(
    {
      name: `${SCOPE}/${name}`,
      version: NEW_PACKAGE_VERSION,
      description: `TODO: describe ${SCOPE}/${name}`,
      license: 'MIT',
      exports: { '.': './mod.ts' },
      imports: {},
    },
    null,
    2,
  ) + '\n';

const scaffoldPackageJson = (name: string): string =>
  JSON.stringify(
    {
      name: `${SCOPE}/${name}`,
      version: NEW_PACKAGE_VERSION,
      description: `TODO: describe ${SCOPE}/${name}`,
      // Discoverability: extend with domain terms someone would search for.
      keywords: ['typescript', 'deno', 'bun', 'nodejs', 'cross-runtime'],
      license: 'MIT',
      type: 'module',
      main: 'mod.ts',
      exports: { '.': './mod.ts' },
      engines: { node: '>=22' },
      scripts: { test: 'bun test' },
      dependencies: {},
    },
    null,
    2,
  ) + '\n';

const scaffoldModTs = (name: string): string => `/**
 * @fileoverview \`${SCOPE}/${name}\` — TODO: one-line description.
 *
 * @module
 */

export {};
`;

const scaffoldReadme = (name: string, displayName: string): string => `# ${displayName}

TODO: brief description of what this package does and why it exists.

[![JSR](https://jsr.io/badges/${SCOPE}/${name})](https://jsr.io/${SCOPE}/${name})
[![JSR Score](https://jsr.io/badges/${SCOPE}/${name}/score)](https://jsr.io/${SCOPE}/${name})
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
<!-- Uncomment the environments this package actually supports, after verifying:
     Workers  -- wrangler deploy --dry-run, on a consumer importing this package
     Browsers -- deno bundle --platform=browser -o /dev/null <pkg>/mod.ts
     A package that needs sockets, the filesystem, or a native binding supports neither.
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browsers](https://img.shields.io/badge/Browsers-4285F4?logo=googlechrome&logoColor=white)
-->

## Installation

**Deno:**

\`\`\`bash
deno add ${SCOPE}/${name}
\`\`\`

**Bun:**

\`\`\`bash
bunx jsr add ${SCOPE}/${name}
\`\`\`

**Node.js:**

\`\`\`bash
npx jsr add ${SCOPE}/${name}
\`\`\`

## Quick Start

\`\`\`typescript
import {} from '${SCOPE}/${name}';

// TODO: usage example
\`\`\`

## License

MIT
`;

const addPackage = (rawName: string): void => {
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(rawName)) {
    console.error(
      `Invalid package name '${rawName}' — letters, digits and hyphens only, starting with a letter.`,
    );
    Deno.exit(1);
  }
  const displayName = rawName;
  const dir = rawName.toLowerCase();
  const path = `${PACKAGES_DIR}/${dir}`;

  try {
    Deno.statSync(path);
    console.error(`Package already exists: ${path}`);
    Deno.exit(1);
  } catch {
    // good — does not exist
  }

  console.log(`Creating ${SCOPE}/${dir} (display name: ${displayName})`);
  Deno.mkdirSync(path, { recursive: true });
  Deno.writeTextFileSync(`${path}/deno.json`, scaffoldDenoJson(dir));
  Deno.writeTextFileSync(`${path}/package.json`, scaffoldPackageJson(dir));
  Deno.writeTextFileSync(`${path}/mod.ts`, scaffoldModTs(dir));
  Deno.writeTextFileSync(`${path}/README.md`, scaffoldReadme(dir, displayName));

  // Record the display name, then regenerate everything.
  const meta = readMeta();
  meta.packages[dir] = displayName;
  Deno.writeTextFileSync(META_PATH, renderMeta(meta, collectPackages(meta)));
  sync(false);

  console.log(`
Done. Follow-ups:
  1. Fill in the description in ${path}/deno.json and ${path}/package.json.
  2. Create the PR label on GitHub:  gh label create 'pkg: ${dir}' -c '#1d76db' -d 'Package: ${dir}'
  3. Commit (the generated config changes are included).
  4. Put "Release-As: 0.1.0" in the body of the squash commit that lands the
     package (the PR's merge message), or release-please will propose 1.0.0.`);
};

// ---------------------------------------------------------------------
// remove — delete a package
// ---------------------------------------------------------------------

const removePackage = (rawName: string, force: boolean): void => {
  const dir = rawName.toLowerCase();
  const path = `${PACKAGES_DIR}/${dir}`;
  try {
    Deno.statSync(path);
  } catch {
    console.error(`Package does not exist: ${path}`);
    Deno.exit(1);
  }

  if (!force && !confirm(`Delete ${path} and all its contents?`)) {
    console.log('Aborted.');
    Deno.exit(0);
  }

  Deno.removeSync(path, { recursive: true });
  console.log(`Removed ${path}`);

  const meta = readMeta();
  delete meta.packages[dir];
  Deno.writeTextFileSync(META_PATH, JSON.stringify(meta, null, 2) + '\n');
  sync(false);

  console.log(`
Done. Follow-ups:
  1. Delete the PR label on GitHub:  gh label delete 'pkg: ${dir}'
  2. Commit (the generated config changes are included).`);
};

// ---------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------

const [command, name] = Deno.args.filter((a) => !a.startsWith('--'));
const force = Deno.args.includes('--force');
const check = Deno.args.includes('--check');

switch (command) {
  case 'add':
    if (!name) {
      console.error('Usage: workspace.ts add <Name>');
      Deno.exit(1);
    }
    addPackage(name);
    break;
  case 'remove':
    if (!name) {
      console.error('Usage: workspace.ts remove <name> [--force]');
      Deno.exit(1);
    }
    removePackage(name, force);
    break;
  case 'sync':
    sync(check);
    break;
  default:
    console.error(`Usage:
  workspace.ts add <Name>        Scaffold a package (Name's casing = display/wiki name)
  workspace.ts remove <name>     Delete a package (--force skips the prompt)
  workspace.ts sync [--check]    Regenerate (or verify) all generated config files`);
    Deno.exit(command ? 1 : 0);
}
