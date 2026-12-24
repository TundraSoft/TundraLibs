# Notes — the modulator example

Two modules that call each other, the barrel that registers them, the app's base
class and error class.

| File                  | Shows                                                |
| --------------------- | ---------------------------------------------------- |
| `modules/mod.ts`      | the barrel: what it exports is registered            |
| `modules/Notes.ts`    | a module with typed events that calls `Quota`        |
| `modules/Quota.ts`    | a module that lists and calls `Notes` back           |
| `app.ts`              | the manager, from the barrel                         |
| `services.ts`         | the shared items: typed names and registrations      |
| `AppModule.ts`        | the base class: the shared items                     |
| `ApplicationError.ts` | the code table and `ModuleError` subclass            |
| `main.ts`             | subscribing, calling by name, catching               |

Run it on any runtime:

```bash
deno run packages/modulator/examples/notes/main.ts
bun run packages/modulator/examples/notes/main.ts
node --import tsx packages/modulator/examples/notes/main.ts
```
