import { label } from '@tundralibs/doctor';
import type { ConfigType } from '@tundralibs/utils';

/** Stands in for a database connection; every connection sees one table. */
export type Connection = {
  readonly id: number;
  readonly notes: Map<string, string>;
};

// Apart from `services.ts`, which imports modules that need these names.
export const AppConfig = label<ConfigType>('notes.Config');
export const Log = label<(line: string) => void>('notes.Log');
export const Db = label<Connection>('notes.Db');
