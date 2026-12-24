import { ModuleError, type ModuleErrorCodes } from '@tundralibs/modulator';

const ApplicationErrorCodes = {
  NOTE_NOT_FOUND: 'No note with id ${id}',
  NOTE_TOO_LONG: 'A note holds at most ${max} characters',
  NOTE_LIMIT_REACHED: 'No room for another note',
} as const satisfies ModuleErrorCodes;

/** The app's one error class: every module throws it. */
export class ApplicationError
  extends ModuleError<keyof typeof ApplicationErrorCodes> {
  protected static override readonly _codes = ApplicationErrorCodes;
}
