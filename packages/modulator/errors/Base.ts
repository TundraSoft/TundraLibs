/**
 * @fileoverview {@link ModuleError}, an error whose class holds its code table.
 *
 * @module
 */

import { BaseError, type BaseErrorJson } from '@tundralibs/utils/BaseError';
import type { ModuleErrorCodes, ModuleErrorMeta } from '../types/mod.ts';
import { ModulatorErrorCodes } from './ModulatorErrorCodes.ts';

/**
 * An error built from a code. Extend it: keep your codes in a plain variable,
 * pass `keyof typeof` that variable as the type argument, and set `_codes` to
 * it. {@link ModulatorErrorCodes} are always
 * included, and an entry of the same name in `_codes` replaces one. A subclass
 * of your subclass that sets `_codes` replaces that table, so spread the
 * parent's into it.
 *
 * An app has one such subclass for all its modules; `meta.module` says which
 * module raised the error. Branch on `code`, not on the message. A placeholder
 * with no value in `meta` stays in the message as written.
 *
 * `meta.message` replaces the code's text for one error and is used as written.
 * Nothing is left out of an error: `fields` and `debug` are in `context` and so
 * in `toJSON`, and whatever sends an error to a caller decides what it shows.
 *
 * @typeParam C - The codes of the subclass's table.
 *
 * @example
 * ```ts
 * const CODES = {
 *   NOTE_NOT_FOUND: 'No note with id ${id}',
 * };
 * class ApplicationError extends ModuleError<keyof typeof CODES> {
 *   protected static override readonly _codes = CODES;
 * }
 * const error = new ApplicationError('NOTE_NOT_FOUND', {
 *   module: 'demo:Notes',
 *   id: '9',
 * });
 * error.message; // 'No note with id 9'
 * ```
 */
export class ModuleError<C extends string = never>
  extends BaseError<ModuleErrorMeta> {
  /** @ignore */
  static override readonly errorName: string = 'ModuleError';

  /** The subclass's table: code to message template. */
  protected static readonly _codes: ModuleErrorCodes = {};

  /** A code of the class's table or of {@link ModulatorErrorCodes}. */
  public readonly code: C | keyof typeof ModulatorErrorCodes;
  /** The module it is about, usually the one that raised it: `meta.module`. */
  public readonly module: string;
  /** Field name to what is wrong with it: `meta.fields`. */
  public readonly fields?: Readonly<Record<string, string>>;
  /** Details for whoever fixes it: `meta.debug`. */
  public readonly debug?: unknown;

  /**
   * Looks `code` up in the table of the class being constructed, then in
   * {@link ModulatorErrorCodes}, and fills the template from `meta`.
   * A string `meta.message` is used in place of the template.
   *
   * @param code - A code of either table. Any other string becomes
   *   `UNKNOWN_ERROR`, with the string kept in `context.originalCode`.
   * @param meta - Template values; `module` is the name of the raising module.
   * @param cause - Underlying error to chain.
   */
  constructor(
    code: NoInfer<C> | keyof typeof ModulatorErrorCodes,
    meta: ModuleErrorMeta,
    cause?: Error,
  ) {
    const table: ModuleErrorCodes = {
      ...ModulatorErrorCodes,
      ...(new.target as typeof ModuleError)._codes,
    };
    const known = Object.hasOwn(table, code);
    super(
      // The override is a value of this template, so nothing in it is filled in.
      typeof meta.message === 'string'
        ? '${message}'
        : table[known ? code : 'UNKNOWN_ERROR']!,
      known ? meta : { ...meta, originalCode: code },
      cause,
    );
    this.code = known ? code : 'UNKNOWN_ERROR';
    this.module = meta.module;
    this.fields = meta.fields;
    this.debug = meta.debug;
  }

  /** Adds `code` and `module` to {@link BaseError.toJSON}. */
  public override toJSON<T extends BaseErrorJson = BaseErrorJson>(): T {
    const { code, module } = this;
    return { ...super.toJSON<T>(), code, module };
  }
}
