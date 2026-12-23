/**
 * @fileoverview {@link askedPage} — bind the page a request asked for.
 *
 * @module
 */

import type { ModulePaging } from '@tundralibs/modulator';
import type { RapidBinder } from '../types/mod.ts';
import { isDefaultSize } from '../utils/mod.ts';

/**
 * Bind rapid's paging for a module's `paging()` input. Unlike `paging()`, it
 * leaves `size` out when the request names none, so the module's page size
 * applies instead of `server.paging.defaultSize`. Table rows do this on their
 * own; a function-style route binds it by hand.
 */
export const askedPage = (): RapidBinder<ModulePaging> => ({
  source: 'paging',
  // The module fills `size`, so its method does receive a full ModulePaging.
  validate: (value) => {
    const window = value as ModulePaging;
    return isDefaultSize(window)
      ? { page: window.page } as ModulePaging
      : window;
  },
});
