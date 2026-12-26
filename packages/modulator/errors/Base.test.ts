import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { ModuleError } from './Base.ts';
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

  it('uses a message from meta as written and keeps the code', () => {
    const message = 'No ${module}, ${debug}, ${message} or ${id}';
    const meta = { ...META, message, id: '9', debug: 'secret' };
    const error = new ApplicationError('NOT_FOUND', meta);
    asserts.assertStrictEquals(error.message, message);
    asserts.assertStrictEquals(error.code, 'NOT_FOUND');
    const json = error.toJSON();
    asserts.assertStrictEquals(json.message, message);
    asserts.assertStrictEquals(json.formattedMessage, message);
  });

  it('keeps the message of meta for a code in neither table', () => {
    const error = new ModuleError(
      // @ts-expect-error: not a code
      'NOPE',
      { ...META, message: 'Try later' },
    );
    asserts.assertStrictEquals(error.message, 'Try later');
    asserts.assertStrictEquals(error.code, 'UNKNOWN_ERROR');
  });

  it('uses the text of the code when the message of meta is no string', () => {
    // @ts-expect-error: a message is a string
    const error = new ModuleError('UNKNOWN_ERROR', { ...META, message: 5 });
    asserts.assertStrictEquals(error.message, 'Unknown error');
  });

  it('exposes fields and debug, and filters neither out of JSON', () => {
    const fields = { title: 'Too long' };
    const debug = { query: 'select 1' };
    const error = new ApplicationError('NOT_FOUND', {
      ...META,
      fields,
      debug,
    });
    const problem: string | undefined = error.fields?.title;
    asserts.assertStrictEquals(problem, 'Too long');
    asserts.assertStrictEquals(error.fields, fields);
    asserts.assertStrictEquals(error.debug, debug);
    const json = error.toJSON();
    asserts.assertEquals(json.context, { ...META, fields, debug });
    asserts.assertFalse('fields' in json || 'debug' in json);
    // @ts-expect-error: a problem is a string
    new ModuleError('UNKNOWN_ERROR', { ...META, fields: { title: 5 } });
  });
});
