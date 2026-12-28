import type { ModuleManager } from '@tundralibs/modulator';
import { AppModule } from '../AppModule.ts';
import type { Notes } from './Notes.ts';

type QuotaEvents = { refused: { count: number } };

export class Quota extends AppModule<QuotaEvents> {
  public static readonly module = 'demo:Quota';
  public static readonly events: Record<keyof QuotaEvents, string> = {
    refused: 'There was no room for another note',
  };
  declare protected readonly _app: ModuleManager<typeof Notes>;

  /** Whether there is room for one more note. */
  public allows(): boolean {
    const count: number = this._app.getModule('demo:Notes').count();
    if (count < this._config.get<number>('notes.maxCount')) return true;
    this._emit('refused', { count });
    return false;
  }
}
