import { ApplicationError } from './ApplicationError.ts';
import { AppModule } from './AppModule.ts';

type NotesEvents = {
  added: (id: string, text: string) => void;
  removed: (id: string) => void;
};

export class Notes extends AppModule<NotesEvents> {
  public readonly name = 'demo:Notes';

  public add(id: string, text: string): void {
    const max = this._config.get<number>('notes.maxLength');
    if (text.length > max) {
      throw new ApplicationError('NOTE_TOO_LONG', {
        module: this.name,
        max,
      });
    }
    if (!this._app.getModule('demo:Quota').allows()) {
      throw new ApplicationError('NOTE_LIMIT_REACHED', { module: this.name });
    }
    this._db.notes.set(id, text);
    this._log(`stored note ${id} on connection ${this._db.id}`);
    this._emit('added', id, text);
  }

  public count(): number {
    return this._db.notes.size;
  }

  public read(id: string): string {
    const text = this._db.notes.get(id);
    if (text === undefined) throw this.__notFound(id);
    return text;
  }

  public remove(id: string): void {
    if (!this._db.notes.delete(id)) throw this.__notFound(id);
    this._emit('removed', id);
  }

  private __notFound(id: string): ApplicationError {
    return new ApplicationError('NOTE_NOT_FOUND', { module: this.name, id });
  }
}
