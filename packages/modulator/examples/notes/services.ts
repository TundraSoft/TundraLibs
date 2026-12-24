import { Config, type ConfigType } from '@tundralibs/utils';

/** What every module of the app may use. A test replaces a property. */
export const services: {
  store: Map<string, string>; // stands in for a database
  log: (line: string) => void; // stands in for a logger
  config: ConfigType;
} = {
  store: new Map(),
  log: (line) => console.log('log:', line),
  config: Config({ notes: { maxLength: 40 } }),
};
