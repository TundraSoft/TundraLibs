import { assertEquals } from '@std/assert';
import { checkErrorNames } from './check-error-names.ts';

const BASE_ERROR = new URL(
  '../../packages/utils/BaseError.ts',
  import.meta.url,
);

Deno.test('check-error-names reports each class that loses its name', async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(
      `${dir}/errors.ts`,
      `import { BaseError } from '${BASE_ERROR}';

export class NamedError extends BaseError {
  static override readonly errorName: string = 'NamedError';
}

export class UnnamedError extends BaseError {}

export class WrongNameError extends BaseError {
  static override readonly errorName: string = 'Wrong';
}

export class FixedNameError extends BaseError {
  static override readonly errorName: string = 'FixedNameError';
  constructor(message: string) {
    super(message);
    this.name = 'FixedNameError';
  }
}

export class SelfReferenceError extends BaseError {
  static override readonly errorName: string = 'SelfReferenceError';
  same(e: unknown): boolean {
    return e instanceof SelfReferenceError;
  }
}
`,
    );
    const { checked, problems } = await checkErrorNames([`${dir}/errors.ts`]);
    assertEquals(checked, 5);
    assertEquals(problems.sort(), [
      'FixedNameError: a subclass is named FixedNameError',
      'SelfReferenceError: the bundle renames the class to _SelfReferenceError',
      'UnnamedError: declares no errorName of its own',
      'WrongNameError: an instance is named Wrong',
      "WrongNameError: declares errorName 'Wrong'",
    ]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
