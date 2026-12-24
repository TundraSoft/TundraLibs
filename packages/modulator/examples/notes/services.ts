/** Everything the app's modules can inject is registered here. */
import { Doctor } from '@tundralibs/doctor';
import { Config } from '@tundralibs/utils';
import { AppConfig, Db, Log } from './labels.ts';
import { Quota } from './Quota.ts';

const table = new Map<string, string>();
let connections = 0;

// A stocked value is a singleton.
Doctor.stock(AppConfig, Config({ notes: { maxLength: 40, maxCount: 1 } }));
Doctor.stock(Log, (line) => console.log('log:', line));
Doctor.stock(Db, {
  mode: 'SCOPED',
  factory: () => ({ id: ++connections, notes: table }),
});

// A module another module injects. SCOPED: it shares the caller's db.
Doctor.prescribe(Quota, 'SCOPED');
