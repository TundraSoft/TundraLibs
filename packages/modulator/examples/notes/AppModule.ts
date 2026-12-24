import { ambient } from '@tundralibs/ambient';
import { inject } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import type { EventCallback } from '@tundralibs/utils';
// A type only, so there is no import cycle at run time.
import type { App } from './modules.ts';
import { AppConfig, type Connection, Db, Log } from './services.ts';

/** The app's base class: every module extends it. */
export abstract class AppModule<
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> extends BaseModule<E> {
  declare protected readonly _app: App;

  // Singletons, so a field: a module lives as long as the app.
  protected readonly _log = inject(Log);
  protected readonly _config = inject(AppConfig);

  public constructor(...args: ConstructorParameters<typeof BaseModule>) {
    super(...args);
    this._log(`building ${this.constructor.name}`);
  }

  /** SCOPED, so a getter: each use finds the current request's connection. */
  protected get _db(): Connection {
    return inject(Db, ambient.get()?.requestId as string | undefined);
  }
}
