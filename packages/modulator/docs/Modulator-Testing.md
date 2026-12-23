# Testing

`@tundralibs/modulator/testing` makes a host for one test. It needs no test
framework.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

```ts
// Needs a separate install: deno add @tundralibs/doctor @tundralibs/guardian
import { inject, label } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  event,
  Module,
  nothing,
} from '@tundralibs/modulator';
import { fakeUnitOfWork, testHost } from '@tundralibs/modulator/testing';

const NOTES = label<Map<string, string>>('NoteStore');
const Added = event('demo.Added', Guardian.string());

@Module({
  namespace: 'demo',
  name: 'Notes',
  description: 'Short notes',
  events: [Added],
})
class Notes extends BaseModule {
  private readonly __notes = inject(NOTES);

  @AccessPoint({
    command: 'demo.notes.add',
    permission: 'notes.add',
    effect: 'change',
    summary: 'Add a note',
    input: { id: Guardian.string(), text: Guardian.string() },
    output: nothing(),
  })
  async add(id: string, text: string): Promise<void> {
    this.__notes.set(id, text);
    await this.emit(Added, id);
  }
}

const notes = new Map<string, string>();
const unitOfWork = fakeUnitOfWork(() => {
  const before = [...notes];
  return () => {
    notes.clear();
    for (const [id, text] of before) notes.set(id, text);
  };
});

const { get, events, failures } = testHost({
  modules: [Notes],
  ports: (container) => container.stock(NOTES, notes),
  caller: { id: 'ada', permissions: ['notes.add'] },
  unitOfWork,
});

await get(Notes).add('1', 'milk');
console.log(events[0]?.payload, failures.length, unitOfWork.log); // 1 0 ['kept']
```

`testHost` gives every host its own container, so tests do not share modules
or ports. `get` and `command` act for `caller`; without one they are unscoped.
`host` is the host itself, for `runJob` or another caller. `events` holds
every event but those undone, and `failures` what went to `onFailure`.

`fakeUnitOfWork(snapshot)` calls `snapshot` when a unit begins and what it
returned when the unit is undone. `log` has `'kept'` or `'undone'` per unit.

For a job, call `host.runJob(name)`: it needs no clock.

---

[← Back to Modulator](../README.md)
