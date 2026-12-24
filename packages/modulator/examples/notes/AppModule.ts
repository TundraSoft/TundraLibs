import { inject } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import type { EventCallback } from '@tundralibs/utils';
// A type only, so there is no import cycle at run time.
import type { App } from './modules.ts';
import { AppConfig, Db, Log } from './services.ts';

/** The app's base class: every module extends it. */
export abstract class AppModule<
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> extends BaseModule<E> {
  declare protected readonly _app: App;
  protected readonly _db = inject(Db);
  protected readonly _log = inject(Log);
  protected readonly _config = inject(AppConfig);

  public constructor(...args: ConstructorParameters<typeof BaseModule>) {
    super(...args);
    this._log(`building ${this.constructor.name}`);
  }
}
