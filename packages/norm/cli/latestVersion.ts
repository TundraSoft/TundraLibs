/**
 * @fileoverview Resolve the latest published version of a JSR package —
 * used by `init` to pin the scaffolded project's dependencies.
 * @module
 */
import { isDeno } from '@tundralibs/compat/runtime';

/** What the CLI reads of a package's metadata on JSR. */
type Meta = {
  latest?: string;
  versions?: Record<string, { createdAt?: string; yanked?: boolean }>;
};

/**
 * The newest release that is a day old, or the latest one if none is: Deno
 * by default installs no version published in the last 24 hours.
 */
export function installableVersion(
  { latest, versions = {} }: Meta,
): string | null {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  return Object.entries(versions)
    .filter(([version, { createdAt = '', yanked }]) =>
      /^\d+\.\d+\.\d+$/.test(version) && !yanked &&
      Date.parse(createdAt) <= dayAgo
    )
    .map(([version]) => version)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .at(-1) ?? latest ?? null;
}

/**
 * Latest version of `@tundralibs/<pkg>` from JSR that this runtime installs,
 * or `null` on failure.
 */
export async function latestVersion(pkg: string): Promise<string | null> {
  try {
    const res = await fetch(`https://jsr.io/@tundralibs/${pkg}/meta.json`);
    if (!res.ok) return null;
    const meta = await res.json() as Meta;
    return isDeno ? installableVersion(meta) : meta.latest ?? null;
  } catch {
    return null;
  }
}
