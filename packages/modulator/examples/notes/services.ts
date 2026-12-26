/** The shared items the app's modules use. */
import { Doctor, label } from '@tundralibs/doctor';
import { Config, type ConfigType } from '@tundralibs/utils';

// A stocked value is a singleton: one object for the life of the app.
export const AppConfig = label<ConfigType>('notes.Config');
Doctor.stock(AppConfig, Config({ notes: { maxLength: 40, maxCount: 1 } }));

export const Log = label<(line: string) => void>('notes.Log');
Doctor.stock(Log, (line) => console.log('log:', line));

/** Stands in for a database object, which owns its own connection pool. */
export type Database = { readonly notes: Map<string, string> };

export const Db = label<Database>('notes.Db');
Doctor.stock(Db, { notes: new Map() });
