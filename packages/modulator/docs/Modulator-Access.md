# Handling access

Modulator has no access system, by design: it never knows who is calling. The
application owns that, on its own base class.

## Check in the method

The app writes `currentCaller()`, a `_require` on its base class and a code on
its error class. A method that needs a permission starts with the check.

```ts
// Needs a separate install: deno add @tundralibs/ambient
import { ambient } from '@tundralibs/ambient';
import { BaseModule, ModuleError } from '@tundralibs/modulator';

type Caller = { id: string; permissions: string[] };

function currentCaller(): Caller | undefined {
  return ambient.get()?.caller as Caller | undefined;
}

const CODES = {
  FORBIDDEN: 'Needs ${need}',
};
class ApplicationError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}

abstract class AppModule extends BaseModule {
  protected get _caller(): Caller | undefined {
    return currentCaller();
  }

  protected _require(need: string): void {
    if (!this._caller?.permissions.includes(need)) {
      throw new ApplicationError('FORBIDDEN', { module: this.name, need });
    }
  }
}

class Notes extends AppModule {
  public static readonly module = 'demo:Notes';
  private readonly __authors: string[] = [];

  public add(): void {
    this._require('notes:write');
    this.__authors.push(this._caller!.id); // the check passed, so it is set
  }
}
```

## Where the caller comes from

Only `currentCaller()` knows, so each kind of app writes its own.

| Application            | Source of the caller                  |
| ---------------------- | ------------------------------------- |
| Serves requests        | The request's `ambient` frame         |
| Command-line tool, job | A variable or a fixed system identity |
| Browser tab, one user  | A variable set at sign-in             |
| Test                   | `ambient.run` around the call         |

A server seeds the frame with `ambient.run({ caller }, work)`. When it
authenticates inside a frame that already exists, it calls
`ambient.set('caller', caller)` instead, which does nothing outside a frame.

`ambient` needs `AsyncLocalStorage`: Deno, Bun, Node.js, and Cloudflare Workers
with `nodejs_compat`. A browser has none, so `ambient.run` throws a `TypeError`
there. Where there is no frame, `currentCaller()` returns the variable instead.

## Things to know

- A check inside a method also fires when another module calls it. Keep checks
  off methods that other modules use, or check before calling the manager.
- A method in a `static hears` runs in the frame of whatever caused the event,
  so its check sees that caller. To run them all as a system user of the
  application, set
  `app.wrapHearers((run) => ambient.run({ caller: SYSTEM }, run))`.
- A forgotten check fails open: the method runs for anyone.
- A timer or promise created inside a frame keeps that frame. Work put on a
  queue and run by a loop started elsewhere does not: it sees the loop's caller,
  usually none. Put the caller in the queued item.
- Read the caller at call time and never store it in a module field. The module
  outlives the request.
