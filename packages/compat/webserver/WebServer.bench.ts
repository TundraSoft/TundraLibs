/**
 * @fileoverview Benchmarks for `WebServer` — the runtime's NATIVE HTTP
 * server vs. bare `WebServer`, same hand-routed routes (two GETs and a
 * small POST whose body the handler reads), measured as
 * sequential localhost fetch round trips. Isolates WebServer's own
 * per-request cost (Fetch-API translation on Node, bookkeeping
 * everywhere) from any consumer's.
 *
 * One file, all three lanes: the native side is `Deno.serve`,
 * `Bun.serve`, or `node:http` depending on where the file runs, so the
 * within-lane native-vs-WebServer ratio is the comparable number.
 *
 * TWO views per route: the plain benches are single-connection round
 * trips (per-request latency); the `[throughput]` benches use the
 * harness's `concurrency` mode (50 in flight; 30 on Bun, whose fetch
 * caps self-connections — `WS_BENCH_CONC` overrides) to measure ops/s
 * under load — the metric that actually matters for a server, and where
 * the translation/bookkeeping overhead shows (Node's gap is visibly
 * wider under load than at single-connection latency). Caveat: the
 * harness runs benches sequentially, so native and WebServer throughput
 * are measured back-to-back, not simultaneously — a small cross-bench
 * drift the fully-paired A/B in `bench/OPTIMIZATION-NOTES.md` avoids.
 *
 * @module
 */

import { bench } from '../bench.ts';
import { RUNTIME } from '../runtime.ts';
import { WebServer } from './mod.ts';

const NATIVE_PORT = 4123;
const COMPAT_PORT = 4124;
const JSON_TYPE = 'application/json';
const USERS_RE = /^\/users\/([^/]+)$/;

/** The small POST body every POST bench sends. */
const POST_BODY = JSON.stringify({ name: 'bench', tags: ['a', 'b'], n: 42 });

/** POST /echo reads the whole body, so the body stream is part of the cost. */
const echoHandler = async (request: Request): Promise<Response> => {
  const text = await request.text();
  return new Response(JSON.stringify({ length: text.length }), {
    headers: { 'content-type': JSON_TYPE },
  });
};

/** The shared route logic — Fetch shape, used verbatim on every lane. */
const fetchHandler = (request: Request): Response | Promise<Response> => {
  const url = new URL(request.url);
  if (url.pathname === '/echo') return echoHandler(request);
  if (url.pathname === '/') {
    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': JSON_TYPE },
    });
  }
  const match = url.pathname.match(USERS_RE);
  if (match) {
    return new Response(JSON.stringify({ id: match[1] }), {
      headers: { 'content-type': JSON_TYPE },
    });
  }
  return new Response('Not Found', { status: 404 });
};

/**
 * Servers start ONCE, on the first bench invocation (the harness has
 * no setup hook, and top-level await is barred package-wide). Both are
 * unref'd so the process can exit when the run completes.
 */
let ready: Promise<void> | undefined;

const ensureServers = (): Promise<void> => (ready ??= (async () => {
  const g = globalThis as unknown as {
    Deno?: {
      serve(
        opts: { port: number; hostname: string; onListen: () => void },
        handler: (req: Request) => Response | Promise<Response>,
      ): { unref(): void };
    };
    Bun?: {
      serve(
        opts: {
          port: number;
          hostname: string;
          fetch: (req: Request) => Response | Promise<Response>;
        },
      ): { unref(): void };
    };
  };
  if (RUNTIME === 'DENO' && g.Deno) {
    await new Promise<void>((resolve) => {
      g.Deno!.serve(
        { port: NATIVE_PORT, hostname: 'localhost', onListen: resolve },
        fetchHandler,
      ).unref();
    });
  } else if (RUNTIME === 'BUN' && g.Bun) {
    g.Bun.serve({
      port: NATIVE_PORT,
      hostname: 'localhost',
      fetch: fetchHandler,
    }).unref();
  } else {
    // Node's floor speaks raw req/res — no Fetch objects at all;
    // that difference IS what the Node lane measures.
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      if (req.url === '/echo') {
        let text = '';
        req.setEncoding('utf8');
        req.on('data', (chunk: string) => (text += chunk));
        req.on('end', () => {
          res.writeHead(200, { 'content-type': JSON_TYPE });
          res.end(JSON.stringify({ length: text.length }));
        });
        return;
      }
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': JSON_TYPE });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const match = req.url?.match(USERS_RE);
      if (match) {
        res.writeHead(200, { 'content-type': JSON_TYPE });
        res.end(JSON.stringify({ id: match[1] }));
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });
    await new Promise<void>((resolve) => {
      server.listen(NATIVE_PORT, 'localhost', resolve);
    });
    server.unref();
  }

  const compat = new WebServer('bench', {
    mode: 'TCP',
    port: COMPAT_PORT,
    hostname: 'localhost',
    handler: fetchHandler,
  });
  await compat.start();
  compat.unref();
})());

/** One measured round trip — request out, body fully drained. */
const roundTrip = async (port: number, path: string): Promise<number> => {
  const response = await fetch(`http://localhost:${port}${path}`);
  await response.arrayBuffer();
  return response.status;
};

/** One measured POST round trip — a small JSON body the handler reads. */
const postTrip = async (port: number): Promise<number> => {
  const response = await fetch(`http://localhost:${port}/echo`, {
    method: 'POST',
    headers: { 'content-type': JSON_TYPE },
    body: POST_BODY,
  });
  await response.arrayBuffer();
  return response.status;
};

bench('native GET /', { group: 'GET /', baseline: true }, async (b) => {
  await ensureServers();
  b.start();
  const status = await roundTrip(NATIVE_PORT, '/');
  b.end();
  return status;
});

bench('WebServer GET /', { group: 'GET /' }, async (b) => {
  await ensureServers();
  b.start();
  const status = await roundTrip(COMPAT_PORT, '/');
  b.end();
  return status;
});

bench(
  'native GET /users/:id',
  { group: 'GET /users/:id', baseline: true },
  async (b) => {
    await ensureServers();
    b.start();
    const status = await roundTrip(NATIVE_PORT, '/users/42');
    b.end();
    return status;
  },
);

bench('WebServer GET /users/:id', { group: 'GET /users/:id' }, async (b) => {
  await ensureServers();
  b.start();
  const status = await roundTrip(COMPAT_PORT, '/users/42');
  b.end();
  return status;
});

bench(
  'native POST /echo',
  { group: 'POST /echo', baseline: true },
  async (b) => {
    await ensureServers();
    b.start();
    const status = await postTrip(NATIVE_PORT);
    b.end();
    return status;
  },
);

bench('WebServer POST /echo', { group: 'POST /echo' }, async (b) => {
  await ensureServers();
  b.start();
  const status = await postTrip(COMPAT_PORT);
  b.end();
  return status;
});

// ── throughput (concurrent) — the metric that matters for a server ──
// Client and server share this process, so the ceiling is the runtime's own
// SELF-connection limit, not the server's: Bun's fetch refuses connections
// past ~40 concurrent self-requests, so it defaults lower. The meaningful
// number is the WITHIN-runtime native-vs-WebServer ratio (comparable at any
// fixed concurrency); override with WS_BENCH_CONC to push a lane higher.
const envConc = globalThis as {
  Deno?: { env: { get(k: string): string | undefined } };
  process?: { env: Record<string, string | undefined> };
};
const CONC = Number(
  envConc.Deno?.env.get('WS_BENCH_CONC') ??
    envConc.process?.env?.WS_BENCH_CONC ??
    (RUNTIME === 'BUN' ? '30' : '50'),
) || (RUNTIME === 'BUN' ? 30 : 50);

bench(
  'native GET / [throughput]',
  { group: 'tp GET /', baseline: true, concurrency: CONC },
  async () => {
    await ensureServers();
    return roundTrip(NATIVE_PORT, '/');
  },
);

bench(
  'WebServer GET / [throughput]',
  { group: 'tp GET /', concurrency: CONC },
  async () => {
    await ensureServers();
    return roundTrip(COMPAT_PORT, '/');
  },
);

bench(
  'native GET /users/:id [throughput]',
  { group: 'tp GET /users/:id', baseline: true, concurrency: CONC },
  async () => {
    await ensureServers();
    return roundTrip(NATIVE_PORT, '/users/42');
  },
);

bench(
  'WebServer GET /users/:id [throughput]',
  { group: 'tp GET /users/:id', concurrency: CONC },
  async () => {
    await ensureServers();
    return roundTrip(COMPAT_PORT, '/users/42');
  },
);

bench(
  'native POST /echo [throughput]',
  { group: 'tp POST /echo', baseline: true, concurrency: CONC },
  async () => {
    await ensureServers();
    return postTrip(NATIVE_PORT);
  },
);

bench(
  'WebServer POST /echo [throughput]',
  { group: 'tp POST /echo', concurrency: CONC },
  async () => {
    await ensureServers();
    return postTrip(COMPAT_PORT);
  },
);
