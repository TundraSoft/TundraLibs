# Notes — the modulator example

One module, the app's base class and the app's error class.

| File                  | Shows                                                   |
| --------------------- | ------------------------------------------------------- |
| `services.ts`         | labels and registrations: singletons and a SCOPED db    |
| `AppModule.ts`        | the app's base class, taking them with `inject`         |
| `ApplicationError.ts` | the code table and `ModuleError` subclass               |
| `Notes.ts`            | an `AppModule` with typed events that uses all three    |
| `main.ts`             | building modules per scope, subscribing, catching error |

Run it on any runtime:

```bash
deno run packages/modulator/examples/notes/main.ts
bun run packages/modulator/examples/notes/main.ts
node --import tsx packages/modulator/examples/notes/main.ts
```
