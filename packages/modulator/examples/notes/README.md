# Notes — the modulator example

Two modules that call each other, the app's module map, base class and error
class.

| File                  | Shows                                                |
| --------------------- | ---------------------------------------------------- |
| `modules.ts`          | the map, the `App` type and the manager              |
| `services.ts`         | the shared items: typed names and registrations      |
| `AppModule.ts`        | the base class: `_app` and the shared items          |
| `ApplicationError.ts` | the code table and `ModuleError` subclass            |
| `Notes.ts`            | a module with typed events that calls `Quota`        |
| `Quota.ts`            | a module that calls `Notes` back                     |
| `main.ts`             | subscribing, calling by name, catching               |

Run it on any runtime:

```bash
deno run packages/modulator/examples/notes/main.ts
bun run packages/modulator/examples/notes/main.ts
node --import tsx packages/modulator/examples/notes/main.ts
```
