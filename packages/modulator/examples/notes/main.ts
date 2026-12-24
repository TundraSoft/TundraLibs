import { Doctor } from '@tundralibs/doctor';
import { moduleEvents } from '@tundralibs/modulator';
import { ApplicationError } from './ApplicationError.ts';
import { Notes } from './Notes.ts';

// Whoever builds a module names the scope: here, one per request.
const notes = Doctor.resolve(Notes, 'request-1');
console.log(notes.name);

const events = moduleEvents<Notes>();
events.on('demo:Notes:added', (id, text) => console.log('added', id, text));
events.on('demo:Notes:removed', (id) => console.log('removed', id));

notes.add('1', 'bread');
console.log('read', notes.read('1'));

const again = Doctor.resolve(Notes, 'request-1');
const other = Doctor.resolve(Notes, 'request-2');
console.log('same scope, same db:', notes.items.db === again.items.db);
console.log('other scope, same db:', notes.items.db === other.items.db);
console.log('same config:', notes.items.config === other.items.config);
console.log('other scope reads', other.read('1'));
notes.remove('1');

const refused = [
  () => notes.read('1'),
  () => notes.remove('1'),
  () => notes.add('2', 'x'.repeat(41)),
];
for (const attempt of refused) {
  try {
    attempt();
  } catch (error) {
    if (!(error instanceof ApplicationError)) throw error;
    console.log(error.code, error.module, error.message);
  }
}

Doctor.discharge('request-1');
Doctor.discharge('request-2');
