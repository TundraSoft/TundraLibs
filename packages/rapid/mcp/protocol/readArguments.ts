/**
 * @fileoverview {@link readArguments} — a prompt's arguments as its handler
 * gets them.
 *
 * @module
 */
import type { McpPromptArgument } from './types/mod.ts';

/**
 * Check `sent` against the arguments a prompt declares.
 *
 * @returns the arguments on an object without a prototype, so reading one that
 *   was not sent is always `undefined`; or the reason they are refused.
 */
export function readArguments(
  declared: readonly McpPromptArgument[],
  sent: Record<string, unknown>,
): { args: Record<string, string> } | { refused: string } {
  const args: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(sent)) {
    if (!declared.some((argument) => argument.name === name)) {
      return { refused: `Unknown argument: ${name}` };
    }
    if (typeof value !== 'string') {
      return { refused: `Argument must be a string: ${name}` };
    }
    args[name] = value;
  }
  const missing = declared.find((argument) =>
    argument.required === true && args[argument.name] === undefined
  );
  return missing === undefined
    ? { args }
    : { refused: `Missing required argument: ${missing.name}` };
}
