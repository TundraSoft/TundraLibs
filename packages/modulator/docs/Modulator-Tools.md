# Agent tools

`@tundralibs/modulator/tools` offers a host's commands to an AI agent, in the
shapes the Model Context Protocol uses for `tools/list` and `tools/call`. It
is the content only: the protocol's transport and sign-in are the app's.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

```ts
import { createHost } from '@tundralibs/modulator';
import { callTool, describeTools } from '@tundralibs/modulator/tools';

const host = createHost({ modules: [] });
const agent = { id: 'agent', permissions: ['notes.read'] };

const tools = describeTools(host, agent); // what this caller may run
const result = await callTool(host, 'demo_notes_list', {}, agent);
if (result.isError) console.log(result.content);
```

## Describing

A tool's name is the command with dots as `_`, since model providers accept no
dots. Two commands that make the same name, or one that makes none, throw a
`HostError`. The description is the access point's `summary`, so write it for
a reader who sees nothing else. `annotations` has `readOnlyHint` for a `read`
and `destructiveHint` for a `remove`.

An access point with `unlisted: true` is no tool.

An upload is an object `{ name, type, data }` with `data` in base64.

## Calling

| Output                | Content                                                      |
| --------------------- | ------------------------------------------------------------ |
| `one`, `many`, `page` | Text; JSON unless it is a string                             |
| `stream`              | Text, one JSON value per line                                |
| `file`                | Text for a text type, else a `resource` with a base64 `blob` |
| `link`                | A `resource_link`                                            |
| `nothing`             | The text `Done`                                              |

`maxBytes`, 100 000 unless set, limits a file and a stream. A longer file is
refused as `RESULT_TOO_LARGE`; a longer stream is cut after a whole row, and a
second text says so. It does not limit the other kinds.

A refusal is an answer with `isError`, naming the code, each field and when to
retry. Any other error is thrown, so no internals reach the agent.

`callTool` does not ask before a `remove`. Whoever shows the tools decides
that.

---

[← Back to Modulator](../README.md)
