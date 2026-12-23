# Callers and permissions

`host.get(Notes)` is unscoped. `.as(caller)` returns a view that acts for one
caller: `this.caller` is set in it, and permissions are judged against it.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

## The caller

```ts
import type { ModuleCaller } from '@tundralibs/modulator';

const ada: ModuleCaller = {
  id: 'ada',
  permissions: ['notes.edit'], // matched exactly, no wildcards
  app: 'console',
  tenant: 'acme',
  locale: 'en-GB',
  timeZone: 'Europe/London',
};
```

Only `id` and `permissions` are required, and only `permissions` is judged.
The rest is for the module to read; in particular, nothing filters rows by
`tenant` for you. An app builds the caller from its own sign-in.

An access point with a `permission` refuses an unscoped call (`UNPROVEN`) and
a caller without the permission (`FORBIDDEN`).

`host.allows('demo.notes.edit', ada)` answers whether the permission is held,
without running anything: what a page needs to leave out a button.

## Trust

`this.ask(Other)` returns another mounted module acting for the same caller.
Whether its permissions are judged depends on the operation that asks:

| Called from                                    | Inner permissions |
| ---------------------------------------------- | ----------------- |
| An access point with a `permission`            | Not judged        |
| An `open` access point                         | Judged            |
| A method that is no access point, from outside | Judged            |
| `_start` and `_stop`                           | Judged, unscoped  |
| A job                                          | All held          |
| A listener                                     | As its emitter    |

The same holds for a module calling its own access points. Input is checked
every time.

So a module can offer a narrow operation, with its own permission, on top of a
wider one its callers do not hold. An open operation cannot do that by
accident. When it should, it says so:

```ts
// Needs a separate install: deno add @tundralibs/guardian
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  one,
} from '@tundralibs/modulator';

const Email = Guardian.string().email();

@Module({ namespace: 'demo', name: 'Accounts', description: 'Accounts' })
class Accounts extends BaseModule {
  @AccessPoint({
    command: 'demo.accounts.create',
    permission: 'accounts.create',
    effect: 'change',
    summary: 'Create an account',
    input: { email: Email },
    output: one(Guardian.string()),
  })
  async create(email: string): Promise<string> {
    return await Promise.resolve(`${email} by ${this.caller?.id}`);
  }
}

@Module({
  namespace: 'demo',
  name: 'SignUp',
  description: 'For visitors',
  asks: [Accounts],
})
class SignUp extends BaseModule {
  @AccessPoint({
    command: 'demo.signUp',
    open: true,
    effect: 'change',
    summary: 'Sign up',
    input: { email: Email },
    output: one(Guardian.string()),
  })
  async signUp(email: string): Promise<string> {
    return await this.askAsSystem(Accounts).create(email);
  }
}

const host = createHost({ modules: [Accounts, SignUp] });
await host.command('demo.signUp', { email: 'a@b.co' }); // a@b.co by system
```

`askAsSystem` holds every permission, so check first what the caller may have.
The inner caller has the id `system` and keeps the app, tenant, locale and time
zone. One with no app, a webhook for one, gets the host's `app`. Events and `onRun` name the original caller as `raisedFrom`.

`asks` makes a host without `Accounts` refuse to start. `ask` also reaches a
mounted module that is not listed.

## The system

`SYSTEM` is a caller too, for scripts: `host.get(Accounts).as(SYSTEM)`. Inside
an access point `as(SYSTEM)` throws; use `askAsSystem`.

`systemCaller({ app: 'cli', tenant: 'north' })` is the system in one place:
every permission, for one tenant, named in the audit trail.

A module that works for each tenant in turn, a nightly job for one, says for
which: `this.askAsSystem(Drafts, { tenant }).expire()`. The second argument
replaces the caller's app, tenant, locale or time zone, one by one.

---

[← Back to Modulator](../README.md)
