import { inject } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import type { EventCallback } from '@tundralibs/utils';
import { AppConfig, Db, Log } from './services.ts';

/** The app's base class: every module extends it. */
export abstract class AppModule<
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> extends BaseModule<E> {
  // Injected while the module is built, so they take the builder's scope.
  protected readonly _db = inject(Db);
  protected readonly _log = inject(Log);
  protected readonly _config = inject(AppConfig);

  /** Lets the example show which objects a module was given. */
  public get items() {
    return { db: this._db, config: this._config };
  }
}
