import { inject } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import { AppConfig, Db, Log } from './services.ts';

/** The app's base class: every module extends it. */
export abstract class AppModule<E extends object = Record<never, never>>
  extends BaseModule<E> {
  protected readonly _db = inject(Db);
  protected readonly _log = inject(Log);
  protected readonly _config = inject(AppConfig);

  public constructor(...args: ConstructorParameters<typeof BaseModule>) {
    super(...args);
    this._log(`building ${this.constructor.name}`);
  }
}
