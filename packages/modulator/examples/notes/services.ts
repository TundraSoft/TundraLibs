import { Doctor, label } from '@tundralibs/doctor';
import { Config, type ConfigType } from '@tundralibs/utils';

/** Stands in for a database connection; every connection sees one table. */
export type Connection = {
  readonly id: number;
  readonly notes: Map<string, string>;
};

const table = new Map<string, string>();
let connections = 0;

export const AppConfig = label<ConfigType>('notes.Config');
export const Log = label<(line: string) => void>('notes.Log');
export const Db = label<Connection>('notes.Db');

// A stocked value is a singleton.
Doctor.stock(AppConfig, Config({ notes: { maxLength: 40 } }));
Doctor.stock(Log, (line) => console.log('log:', line));
Doctor.stock(Db, {
  mode: 'SCOPED',
  factory: () => ({ id: ++connections, notes: table }),
});
