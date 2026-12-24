import { ApplicationError } from './ApplicationError.ts';
import { Notes } from './Notes.ts';

const notes = new Notes();
console.log(notes.id);

notes.on('added', (id, text) => console.log('added', id, text));
notes.on('removed', (id) => console.log('removed', id));

notes.add('1', 'bread');
console.log('read', notes.read('1'));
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
