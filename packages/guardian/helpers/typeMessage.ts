import { GuardianError } from '../errors/Base.ts';
import type { GuardianMetaData } from '../types/mod.ts';

/** The metadata keys a guardian's type check reads its message from. */
const TYPE_MESSAGE_KEYS = ['requiredMessage', 'typeMessage'] as const;

/**
 * The message a type check throws in place of its default:
 * `requiredMessage` when the value is `undefined`, else `message` (one
 * passed straight to the method, e.g. `strict(msg)`), else
 * `typeMessage`. `undefined` keeps the default.
 *
 * @internal
 */
export function typeMessage(
  input: unknown,
  metaData: GuardianMetaData | undefined,
  message?: string,
): string | undefined {
  return (input === undefined && metaData?.requiredMessage) || message ||
    metaData?.typeMessage || undefined;
}

/**
 * Wrap a type check that cannot see the metadata (the coercion
 * helpers) so its failure carries {@link typeMessage}. The context is
 * kept as thrown. Returns `check` itself when no message is set, so
 * the default path costs nothing.
 *
 * @internal
 */
export function withTypeMessage<T>(
  check: (input: unknown) => T,
  metaData: GuardianMetaData | undefined,
): (input: unknown) => T {
  if (!metaData?.requiredMessage && !metaData?.typeMessage) return check;
  return (input: unknown) => {
    try {
      return check(input);
    } catch (error) {
      const message = typeMessage(input, metaData);
      if (!(error instanceof GuardianError) || !message) throw error;
      throw new GuardianError(message, error.context);
    }
  };
}

/**
 * Throw when `metaData` sets a type message that `current` does not
 * already carry. Used where a message would otherwise be silently
 * ignored: `describe()` (the type check was built at creation) and the
 * factories that have no type check of their own.
 *
 * @param reason - Completes "`<key>` …" in the thrown message.
 * @throws {GuardianError} When such a message is set.
 * @internal
 */
export function refuseTypeMessages(
  metaData: GuardianMetaData | undefined,
  current: GuardianMetaData | undefined,
  reason: string,
): void {
  for (const key of TYPE_MESSAGE_KEYS) {
    const value = metaData?.[key];
    if (value !== undefined && value !== current?.[key]) {
      throw new GuardianError(`${key} ${reason}`, {
        expected: `${key} set where the type is checked`,
        got: value,
        comparison: key,
        type: 'usage',
      });
    }
  }
}
