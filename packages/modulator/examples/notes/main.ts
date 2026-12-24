import { ambient } from '@tundralibs/ambient';
import { Doctor } from '@tundralibs/doctor';
import {
  ModuleError,
  moduleEvents,
  type ModulesOf,
} from '@tundralibs/modulator';
import { app, type modules } from './modules.ts';

const events = moduleEvents<ModulesOf<typeof modules>>();
events.on('demo:Notes:added', (id, text) => console.log('added', id, text));
events.on('demo:Notes:removed', (id) => console.log('removed', id));
events.on('demo:Quota:refused', (count) => console.log('quota full at', count));

/** One request: its own ambient frame, and its own scoped items. */
function request(id: string, work: () => void): void {
  console.log('--', id);
  try {
    ambient.run({ requestId: id }, work);
  } finally {
    Doctor.discharge(id);
  }
}

function attempt(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    if (!(error instanceof ModuleError)) throw error;
    console.log(error.code, error.module, error.message);
  }
}

console.log('ready, no module built yet');
let first: unknown;

request('request-1', () => {
  const notes = app.getModule('demo:Notes'); // built here
  first = notes;
  notes.add('1', 'bread'); // Quota is built here, and asks Notes back
  console.log('read', app.call('demo:Notes', 'read', '1'));
  attempt(() => notes.add('2', 'milk')); // Quota refuses
});

request('request-2', () => {
  const notes = app.getModule('demo:Notes');
  console.log('same module', notes === first);
  notes.remove('1');
  notes.add('2', 'milk'); // the log shows another connection
  notes.remove('2');

  attempt(() => notes.read('1'));
  attempt(() => notes.remove('1'));
  attempt(() => notes.add('3', 'x'.repeat(41)));

  // A name that arrives as data is checked before use.
  const wanted: string = 'demo:Quota';
  if (app.hasModule(wanted)) console.log('has', wanted);
  attempt(() => app.call('demo:Notes', 'toString' as 'count'));
});
