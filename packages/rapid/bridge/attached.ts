/**
 * @fileoverview What `modules()` leaves in the app's container for `use()`.
 *
 * @module
 */

import { label } from '@tundralibs/doctor';
import type {
  BaseModule,
  ModuleCaller,
  ModuleClass,
  ModuleHost,
} from '@tundralibs/modulator';

/** The host attached to one app. */
export type AttachedHost = {
  host: ModuleHost;
  /** The caller `identity` stands for, `undefined` when there is none. */
  callerOf(identity: unknown): ModuleCaller | undefined;
  /** `target`, acting for the caller `identity` stands for. */
  scope<T extends BaseModule>(target: ModuleClass<T>, identity: unknown): T;
};

/** Holds the app's {@link AttachedHost}. */
export const ATTACHED = label<AttachedHost>('rapid.bridge');
