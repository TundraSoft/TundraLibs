import { ModuleError } from '@tundralibs/modulator';
import { app } from './modules.ts';

app.on('demo:Notes:added', (id, text) => console.log('added', id, text));
app.on('demo:Notes:removed', (id) => console.log('removed', id));
app.on('demo:Quota:refused', (count) => console.log('quota full at', count));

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

// A name that arrives as data is checked before use.
const wanted: string = 'demo:Quota';
if (app.hasModule(wanted)) console.log('has', wanted);
attempt(() => app.call('demo:Notes', 'toString' as 'count'));
