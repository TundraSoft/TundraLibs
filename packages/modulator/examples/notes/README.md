# Notes — the modulator example

One module, the app's base class and the app's error class.

| File                  | Shows                                                |
| --------------------- | ---------------------------------------------------- |
| `services.ts`         | the store, logger and config every module may use    |
| `AppModule.ts`        | the app's base class, reading them through getters   |
| `ApplicationError.ts` | the code table and `ModuleError` subclass            |
| `Notes.ts`            | an `AppModule` with typed events that uses all three |
| `main.ts`             | subscribing, calling, and reading a caught error     |

Run it on any runtime:

```bash
deno run packages/modulator/examples/notes/main.ts
bun run packages/modulator/examples/notes/main.ts
node --import tsx packages/modulator/examples/notes/main.ts
```
