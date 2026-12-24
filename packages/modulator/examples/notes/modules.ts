/** The app's modules, listed once. */
import { ModuleManager } from '@tundralibs/modulator';
import { Notes } from './Notes.ts';
import { Quota } from './Quota.ts';

export const modules = { 'demo:Notes': Notes, 'demo:Quota': Quota };

export type App = ModuleManager<typeof modules>;

// Builds nothing: a module is built on first use.
export const app: App = new ModuleManager(modules);
