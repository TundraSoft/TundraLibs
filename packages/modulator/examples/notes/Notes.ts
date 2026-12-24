import { BaseModule } from '@tundralibs/modulator';
import { ApplicationError } from './ApplicationError.ts';

const MAX_LENGTH = 40;

type NotesEvents = {
  added: (id: string, text: string) => void;
  removed: (id: string) => void;
};

export class Notes extends BaseModule<NotesEvents> {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';
  private readonly __notes = new Map<string, string>();

  public add(id: string, text: string): void {
    if (text.length > MAX_LENGTH) {
      throw new ApplicationError('NOTE_TOO_LONG', {
        module: this.id,
        max: MAX_LENGTH,
      });
    }
    this.__notes.set(id, text);
    this._emit('added', id, text);
  }

  public read(id: string): string {
    const text = this.__notes.get(id);
    if (text === undefined) throw this.__notFound(id);
    return text;
  }

  public remove(id: string): void {
    if (!this.__notes.delete(id)) throw this.__notFound(id);
    this._emit('removed', id);
  }

  private __notFound(id: string): ApplicationError {
    return new ApplicationError('NOTE_NOT_FOUND', { module: this.id, id });
  }
}
