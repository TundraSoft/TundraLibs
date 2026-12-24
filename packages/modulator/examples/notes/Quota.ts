import { Doctor } from '@tundralibs/doctor';
import { AppModule } from './AppModule.ts';

type QuotaEvents = { refused: (count: number) => void };

export class Quota extends AppModule<QuotaEvents> {
  public readonly name = 'demo:Quota';

  /** Whether there is room for one more note. */
  public allows(): boolean {
    const count = this._db.notes.size;
    if (count < this._config.get<number>('notes.maxCount')) return true;
    this._emit('refused', count);
    return false;
  }
}
// A module that other modules inject registers itself with its lifetime.
Doctor.prescribe(Quota, 'SCOPED');
