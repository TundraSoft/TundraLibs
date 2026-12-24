import { BaseModule } from '@tundralibs/modulator';
import type { EventCallback } from '@tundralibs/utils';
import { services } from './services.ts';

/** The app's base class: every module extends it. */
export abstract class AppModule<
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> extends BaseModule<E> {
  protected get _store() {
    return services.store;
  }

  protected get _log() {
    return services.log;
  }

  protected get _config() {
    return services.config;
  }
}
