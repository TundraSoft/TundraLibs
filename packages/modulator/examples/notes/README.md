# Notes — the modulator example

One module and the app's error class.

| File                  | Shows                                             |
| --------------------- | ------------------------------------------------- |
| `ApplicationError.ts` | the code table and `ModuleError` subclass         |
| `Notes.ts`            | a `BaseModule` with typed events that throws them |
| `main.ts`             | subscribing, calling, and reading a caught error  |

Run it on any runtime:

```bash
deno run packages/modulator/examples/notes/main.ts
bun run packages/modulator/examples/notes/main.ts
node --import tsx packages/modulator/examples/notes/main.ts
```
