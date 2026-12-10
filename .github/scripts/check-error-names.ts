#!/usr/bin/env -S deno run --allow-read
/**
 * @fileoverview Every error class names itself with a string literal.
 *
 * `BaseError` (utils) and compat's `CompatError` / `CompatTypeError` fall
 * back to `this.constructor.name`. A bundler that renames classes breaks
 * that: esbuild emits `var GuardianError = class _GuardianError`, so
 * `err.name` comes out as `_GuardianError`. A string literal survives
 * bundling. This walks every package's source and fails for any class in
 * those families that does not give its own instances its class name as a
 * literal: `if (new.target === X) this.name = 'X';` after `super(…)`, or an
 * `override name` field testing `this.constructor === X` when the class has
 * no constructor. Only the class's own instances: a subclass, an app's own
 * included, keeps the name it would otherwise get.
 *
 * Run via `deno task check:error-names`.
 *
 * @module
 */

/** Classes whose `name` falls back to the constructor's runtime name. */
const ROOTS = ['BaseError', 'CompatError', 'CompatTypeError'];

/** Source that never ships: tests, examples, benches, fixtures. */
const SKIP = /(\.test\.ts$|\/examples\/|\/bench|fixtures|node_modules)/;

type Found = { name: string; parent: string; path: string; body: string };

/** Index just past the `close` that balances the `open` at `i`. */
function balanced(text: string, i: number, open: string, close: string) {
  let depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && text[i - 1] !== '=' && --depth === 0) {
      return i + 1;
    }
  }
  return text.length;
}

/** Every `class X extends Y { … }` in a file, comments removed first. */
function classesIn(path: string, source: string): Found[] {
  const text = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const found: Found[] = [];
  for (const m of text.matchAll(/\bclass (\w+)\s*/g)) {
    let i = m.index + m[0].length;
    if (text[i] === '<') i = balanced(text, i, '<', '>');
    const ext = /^\s*extends\s+(\w+)\s*/.exec(text.slice(i));
    if (ext === null) continue;
    let j = i + ext[0].length;
    if (text[j] === '<') j = balanced(text, j, '<', '>');
    const start = text.indexOf('{', j);
    const body = text.slice(start, balanced(text, start, '{', '}'));
    found.push({ name: m[1], parent: ext[1], path, body });
  }
  return found;
}

async function* sources(dir: string): AsyncGenerator<string> {
  for await (const entry of Deno.readDir(dir)) {
    const path = `${dir}/${entry.name}`;
    if (SKIP.test(path)) continue;
    if (entry.isDirectory) yield* sources(path);
    else if (path.endsWith('.ts')) yield path;
  }
}

const all: Found[] = [];
for await (const path of sources('packages')) {
  all.push(...classesIn(path, await Deno.readTextFile(path)));
}

const family = new Set(ROOTS);
for (let grew = true; grew;) {
  grew = false;
  for (const c of all) {
    if (family.has(c.parent) && !family.has(c.name)) {
      family.add(c.name);
      grew = true;
    }
  }
}

// Only for the class itself: a subclass, an app's own included, keeps
// the name it would otherwise get.
// A later `this.name = this.constructor.name` would undo the literal.
const unnamed = all.filter((c) =>
  family.has(c.name) &&
  (!new RegExp(
    `(new\\.target|this\\.constructor) === ${c.name}\\b[^;]*'${c.name}'`,
  ).test(c.body) ||
    /this\.name\s*=\s*this\.constructor\.name/.test(c.body))
);
if (unnamed.length > 0) {
  console.error(
    `${unnamed.length} error classes take their name from the class, ` +
      `which a bundler may rename. Set it as a literal:`,
  );
  for (const c of unnamed) console.error(`  ${c.path}: ${c.name}`);
  Deno.exit(1);
}
console.log(
  `Error names OK: ${[...family].length} classes name themselves.`,
);
