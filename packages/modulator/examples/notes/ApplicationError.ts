import { ModuleError } from '@tundralibs/modulator';

const CODES = {
  NOTE_NOT_FOUND: 'No note with id ${id}',
  NOTE_TOO_LONG: 'A note holds at most ${max} characters',
  NOTE_LIMIT_REACHED: 'No room for another note',
};

/** The app's one error class: every module throws it. */
export class ApplicationError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}
