/**
 * @fileoverview The help text, written from the spec.
 *
 * @module
 */

import type { ModulePointSpec } from '../types/mod.ts';
import type { Flag, Schema } from './flags.ts';

const table = (rows: readonly (readonly [string, string])[]): string => {
  const width = Math.max(0, ...rows.map(([left]) => left.length));
  return rows.map(([left, right]) =>
    `  ${left.padEnd(width)}  ${right}`.trimEnd()
  ).join('\n');
};

/** Every command in `points`, each with its summary. */
export const helpForAll = (
  program: string,
  points: readonly ModulePointSpec[],
): string =>
  [
    `Usage: ${program} <command> [flags]`,
    `       ${program} <command> --help`,
    '',
    points.length === 0 ? 'There is no command you may run.' : 'Commands:',
    table(points.map(({ command, summary }) => [command, summary])),
  ].join('\n').trimEnd();

/** JSON schema keywords worth a word, and the word. */
const LIMITS: readonly [string, string][] = [
  ['format', ''],
  ['minLength', 'length from '],
  ['maxLength', 'length to '],
  ['minimum', 'from '],
  ['maximum', 'to '],
  ['exclusiveMinimum', 'above '],
  ['exclusiveMaximum', 'below '],
  ['minItems', 'at least '],
  ['maxItems', 'at most '],
  ['multipleOf', 'a multiple of '],
  ['pattern', 'matching '],
  ['description', ''],
];

const kindOf = ({ type, enum: values }: Schema): string => {
  if (values !== undefined) return values.map(String).join('|');
  const named = type === undefined ? [] : [type].flat();
  return named.filter((name) => name !== 'null').join('|') || 'json';
};

/** One command and its flags. */
export function helpFor(
  program: string,
  point: ModulePointSpec,
  flags: readonly Flag[],
): string {
  const rows = flags.map(
    ({ name, path, schema, required, upload }): [string, string] => {
      const types = [schema.type ?? []].flat();
      const list = types.includes('array') && schema.items !== undefined;
      const notes = [
        ...(required ? ['required'] : []),
        ...(list ? ['repeatable'] : []),
        ...(types.includes('null') && !types.includes('boolean')
          ? [`--no-${name} empties it`]
          : []),
        ...(upload
          ? [
            `${point.uploads![path[0]!]!.types.join(', ')}`,
            `at most ${point.uploads![path[0]!]!.maxSize} bytes`,
          ]
          : LIMITS.filter(([key]) => schema[key] !== undefined)
            .map(([key, word]) => `${word}${schema[key]}`)),
      ];
      const value = types.includes('boolean')
        ? ''
        : ` <${upload ? 'path' : kindOf(list ? schema.items! : schema)}>`;
      return [`--${name}${value}`, notes.join(', ')];
    },
  );
  if (['file', 'stream'].includes(point.output.kind)) {
    rows.push([
      '--output <path>',
      'write there instead of standard output, replacing the file',
    ]);
  }
  if (point.effect === 'remove') rows.push(['--yes', 'do not ask first']);
  rows.push(['--help', 'show this']);
  return [
    point.summary,
    '',
    `Usage: ${program} ${point.command} [flags]`,
    '',
    table(rows),
  ].join('\n');
}
