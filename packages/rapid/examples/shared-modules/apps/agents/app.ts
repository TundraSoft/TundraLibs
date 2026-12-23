/**
 * The shop's commands as tools for an AI agent: the two calls of the Model
 * Context Protocol that matter, over one route. Sessions, sign-in by OAuth
 * and the rest of the protocol are left out.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import type { ModuleCaller } from '@tundralibs/modulator';
import { callTool, describeTools } from '@tundralibs/modulator/tools';
import { Application } from '@tundralibs/rapid';
import { modules } from '@tundralibs/rapid/bridge';
import { auth, payload } from '@tundralibs/rapid/binders';
import { type Shop, shopHost } from '../../shared/host.ts';
import { AGENTS } from '../people.ts';

const Id = Guardian.unknown().optional();
const Call = Guardian.object({
  jsonrpc: Guardian.string(),
  id: Id,
  method: Guardian.string(),
  params: Guardian.object({
    name: Guardian.string().optional(),
    arguments: Guardian.record(Guardian.unknown()).optional(),
  }).optional(),
});

export async function buildAgents(
  shop: Shop,
  onClosed: () => void | Promise<void> = () => {},
): Promise<Application> {
  const app = await Application.initialize({
    name: 'agents',
    server: { port: 47534 },
  });
  app.onStop(onClosed);
  app.auth({
    authenticate: (ctx) =>
      ctx.type === 'HTTP'
        ? AGENTS.get(ctx.headers.get('x-agent-key') ?? '')
        : undefined,
    authorize: (ctx) => ctx.auth !== undefined,
  });
  const host = shopHost(shop, { app: 'agents', container: app.container });
  await modules(app, host);

  app.post('/mcp', {
    access: 'agent',
    response: Guardian.object({ jsonrpc: Guardian.string() }).passthrough(),
    bind: [auth(), payload(Call)],
  }, async (identity, { id, method, params = {} }) => {
    const caller = identity as unknown as ModuleCaller;
    const answer = (body: Record<string, unknown>) => ({
      content: { jsonrpc: '2.0', id: id ?? null, ...body },
    });
    if (method === 'tools/list') {
      return answer({ result: { tools: describeTools(host, caller) } });
    }
    if (method === 'tools/call' && params.name !== undefined) {
      const { name, arguments: input = {} } = params;
      return answer({ result: await callTool(host, name, input, caller) });
    }
    return answer({ error: { code: -32601, message: `No method ${method}` } });
  });
  return app;
}
