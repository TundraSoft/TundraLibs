/** The app's manager: every module the barrel exports. */
import { ModuleManager } from '@tundralibs/modulator';
import * as modules from './modules/mod.ts';

// Builds nothing: a module is built on first use.
export const app = ModuleManager.from(modules);
