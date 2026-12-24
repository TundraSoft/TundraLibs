# Notes — the modulator example

Two modules, the app's base class and the app's error class.

| File                  | Shows                                               |
| --------------------- | --------------------------------------------------- |
| `services.ts`         | the shared items: typed names and registrations     |
| `AppModule.ts`        | the app's base class, taking the items              |
| `ApplicationError.ts` | the code table and `ModuleError` subclass           |
| `Notes.ts`            | a module with typed events that calls `Quota`       |
| `Quota.ts`            | a module another module injects, registering itself |
| `main.ts`             | building modules per scope, subscribing, catching   |

Run it on any runtime:

```bash
deno run packages/modulator/examples/notes/main.ts
bun run packages/modulator/examples/notes/main.ts
node --import tsx packages/modulator/examples/notes/main.ts
```
