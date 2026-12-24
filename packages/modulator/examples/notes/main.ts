import { Doctor } from '@tundralibs/doctor';
import { moduleEvents } from '@tundralibs/modulator';
import { ApplicationError } from './ApplicationError.ts';
import { Notes } from './Notes.ts';
import type { Quota } from './Quota.ts';
import './services.ts';

// Whoever builds a module names the scope: here, one per request.
const notes = Doctor.resolve(Notes, 'request-1');
console.log(notes.name);

const events = moduleEvents<Notes | Quota>();
events.on('demo:Notes:added', (id, text) => console.log('added', id, text));
events.on('demo:Notes:removed', (id) => console.log('removed', id));
events.on('demo:Quota:refused', (count) => console.log('quota full at', count));

function attempt(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    if (!(error instanceof ApplicationError)) throw error;
    console.log(error.code, error.module, error.message);
  }
}

notes.add('1', 'bread');
console.log('read', notes.read('1'));

attempt(() => notes.add('2', 'milk')); // Notes asks Quota, which refuses

const other = Doctor.resolve(Notes, 'request-2');
console.log('other scope reads', other.read('1'));
notes.remove('1');
other.add('2', 'milk'); // the log shows another connection
other.remove('2');

attempt(() => notes.read('1'));
attempt(() => notes.remove('1'));
attempt(() => notes.add('3', 'x'.repeat(41)));

Doctor.discharge('request-1');
Doctor.discharge('request-2');
