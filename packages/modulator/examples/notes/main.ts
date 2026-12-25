import { ModuleError } from '@tundralibs/modulator';
import { app } from './app.ts';

app.on('demo:Notes:added', ({ data }) => console.log('added', data.id, data.text));
app.on('demo:Notes:removed', ({ data }) => console.log('removed', data.id));
app.on('demo:Quota:refused', ({ data }) => console.log('quota full at', data.count));

function attempt(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    if (!(error instanceof ModuleError)) throw error;
    console.log(error.code, error.module, error.message);
  }
}

console.log('ready, no module built yet');
const notes = app.getModule('demo:Notes'); // built here
notes.add('1', 'bread'); // Quota is built here, and asks Notes back
console.log('read', app.call('demo:Notes', 'read', '1'));
attempt(() => notes.add('2', 'milk')); // Quota refuses
notes.remove('1');
attempt(() => notes.read('1'));
attempt(() => notes.add('3', 'x'.repeat(41)));

// A name that arrives as data can be checked.
const wanted: string = 'demo:Quota';
if (app.hasModule(wanted)) console.log('has', wanted);
attempt(() => app.call('demo:Notes', 'toString' as 'count'));
