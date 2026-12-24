import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { ModuleError } from './ModuleError.ts';
import type { ModuleErrorCodes } from '../types/mod.ts';

const CODES = {
  NOT_FOUND: 'No note ${id} in ${module}',
} as const satisfies ModuleErrorCodes;

const META = { module: 'demo:Notes' };

class ApplicationError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}

class RewordedError extends ModuleError {
  protected static override readonly _codes = {
    UNKNOWN_ERROR: 'Try again later',
  };
}

describe('modulator.ModuleError', () => {
  it('fills a subclass template and keeps the cause', () => {
    const cause = new Error('boom');
    const error = new ApplicationError(
      'NOT_FOUND',
      { ...META, id: '9' },
      cause,
    );
    asserts.assertStrictEquals(error.message, 'No note 9 in demo:Notes');
    asserts.assertStrictEquals(error.code, 'NOT_FOUND');
    asserts.assertStrictEquals(error.cause, cause);
  });

  it('is an instance of the subclass and of ModuleError, under its name', () => {
    const error = new ApplicationError('NOT_FOUND', META);
    asserts.assertInstanceOf(error, ApplicationError);
    asserts.assertInstanceOf(error, ModuleError);
    asserts.assertStrictEquals(error.name, 'ApplicationError');
  });

  it('gives a subclass the package codes', () => {
    asserts.assertStrictEquals(
      new ApplicationError('UNKNOWN_ERROR', META).message,
      'Unknown error',
    );
  });

  it('takes a subclass entry over the package entry of the same code', () => {
    asserts.assertStrictEquals(
      new RewordedError('UNKNOWN_ERROR', META).message,
      'Try again later',
    );
    asserts.assertStrictEquals(
      new ModuleError('UNKNOWN_ERROR', META).message,
      'Unknown error',
    );
  });

  it('turns a code in neither table into UNKNOWN_ERROR', () => {
    const errors = [
      // @ts-expect-error: not a code of ApplicationError
      new ApplicationError('NOT_FOUNT', META),
      // @ts-expect-error: a subclass code on the base class
      new ModuleError('NOT_FOUND', META),
      // On the prototype chain of the table, not in it.
      // @ts-expect-error: not a code
      new ModuleError('toString', META),
    ];
    for (const error of errors) {
      asserts.assertStrictEquals(error.code, 'UNKNOWN_ERROR');
      asserts.assertStrictEquals(error.message, 'Unknown error');
    }
    asserts.assertStrictEquals(errors[0]!.context.originalCode, 'NOT_FOUNT');
  });

  it('takes module from meta, which cannot be left out', () => {
    asserts.assertStrictEquals(
      new ApplicationError('NOT_FOUND', META).module,
      'demo:Notes',
    );
    // @ts-expect-error: meta without module
    new ApplicationError('NOT_FOUND', { id: '9' });
  });

  it('keeps code and module through JSON.stringify', () => {
    const json = JSON.stringify(new ApplicationError('NOT_FOUND', META));
    const { code, module } = JSON.parse(json);
    asserts.assertEquals(
      { code, module },
      { code: 'NOT_FOUND', module: 'demo:Notes' },
    );
  });
});
