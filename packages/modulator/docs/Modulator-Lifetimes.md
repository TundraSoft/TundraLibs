# Shared items and their lifetimes

What the app's base class gives its modules, using
[Doctor](../../doctor/README.md). A module is built once and lives as long as
the app, so how an item is read depends on how long the item lives.

## Singleton: one for the app

The normal case. Stock a ready value, or build an instance from config, and take
it in a field.

```ts
// Needs a separate install: deno add @tundralibs/doctor @tundralibs/utils
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import { Config } from '@tundralibs/utils';

class Database {
  public constructor(public readonly poolSize: number) {}
}

const config = Config({ db: { poolSize: 5 } });
const Db = label<Database>('Db');
Doctor.stock(Db, new Database(config.get<number>('db.poolSize')));

abstract class AppModule extends BaseModule {
  protected readonly _db = inject(Db);
}
```

## Scoped: one per request or job run

Stock a factory as `SCOPED`, and read it in a getter that passes the current
scope to `inject`. Whoever delivers the call, such as a request handler or a job
runner, opens the frame that carries the scope and discharges it at the end.

```ts
// Needs a separate install: deno add @tundralibs/ambient @tundralibs/doctor
import { ambient } from '@tundralibs/ambient';
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';

const Tx = label<{ id: string }>('Tx');
Doctor.stock(Tx, {
  mode: 'SCOPED',
  factory: () => ({ id: crypto.randomUUID() }),
});

abstract class AppModule extends BaseModule {
  protected get _tx(): { id: string } {
    return inject(Tx, ambient.get()?.requestId as string | undefined);
  }
}

/** Run each request or job through this. */
async function deliver<R>(work: () => R | Promise<R>): Promise<R> {
  const requestId = crypto.randomUUID();
  try {
    return await ambient.run({ requestId }, work);
  } finally {
    Doctor.discharge(requestId);
  }
}
```

Read outside a frame, the getter throws `ScopeRequiredError`, and an `inject`
field of a scoped item throws it when the module is built. Never copy the getter
into a field: a module built during a request would keep that request's item.

## Transient: a new one at each read

Stock a factory as `TRANSIENT` and read it in a getter, not a field. No scope is
needed.

```ts
// Needs a separate install: deno add @tundralibs/doctor
import { Doctor, inject, label } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';

const Draft = label<{ lines: string[] }>('Draft');
Doctor.stock(Draft, { mode: 'TRANSIENT', factory: () => ({ lines: [] }) });

abstract class AppModule extends BaseModule {
  protected get _draft(): { lines: string[] } {
    return inject(Draft);
  }
}
```

Modulator has no container: all of this is Doctor, used by the app's base class.
