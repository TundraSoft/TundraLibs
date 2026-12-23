/**
 * The staff console: pages, and the same operations as JSON under `/api`.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import type { ModuleCaller } from '@tundralibs/modulator';
import { Application } from '@tundralibs/rapid';
import { forwardEvents, routes } from '@tundralibs/rapid/bridge';
import { docs, openapi } from '@tundralibs/rapid/endpoints';
import { csrf, onlyUi } from '@tundralibs/rapid/middlewares';
import { StockMoved } from '../../shared/catalog/mod.ts';
import { type Shop, shopHost, SHOPS } from '../../shared/host.ts';
import { STAFF } from '../people.ts';
import { ROUTES } from './routes.ts';
import { type Seen, Shell } from './views.ts';

const SignInForm = Guardian.object({
  user: Guardian.string().pattern(/^\w+$/),
});

/** A script sends a header; a browser has the cookie of `/sign-in`. */
const userOf = (headers: Headers): ModuleCaller | undefined => {
  const cookie = /(?:^|; )user=(\w+)/.exec(headers.get('cookie') ?? '')?.[1];
  return STAFF.get(headers.get('x-user') ?? cookie ?? '');
};

/** `onClosed` runs once nothing uses the shop any more. */
export async function buildConsole(
  shop: Shop,
  onClosed: () => void | Promise<void> = () => {},
): Promise<Application> {
  const app = await Application.initialize({
    name: 'console',
    // Signs the notice that survives a redirect, and the form tokens.
    secret: 'demo-only-secret-of-at-least-32-characters',
    server: { port: 47530, api: { prefix: '/api' } },
    uploads: { allowedExtensions: ['.png', '.jpg'], maxSize: 2_000_000 },
    ui: {
      core: Shell,
      live: true,
      view: (ctx): Seen => {
        const user = ctx.auth as ModuleCaller | undefined;
        const may = (command: string) => host.allows(command, user);
        return {
          ...(user === undefined
            ? {}
            : { user: { id: user.id, tenant: user.tenant! } }),
          may: {
            create: may('catalog.products.create'),
            remove: may('catalog.products.remove'),
            receive: may('catalog.stock.receive'),
            audit: may('platform.audit.list'),
          },
        };
      },
    },
  });
  app.onStop(onClosed);
  app.auth({
    authenticate: (ctx) =>
      ctx.type === 'HTTP' ? userOf(ctx.headers) : undefined,
    authorize: () => true,
  });
  const host = shopHost(shop, {
    app: 'console',
    container: app.container,
    paging: { size: 5 },
  });
  await routes(app, host, {}, ROUTES);
  app.use(onlyUi(csrf({ session: 'user', secure: false })));

  // Sets a cookie, which no operation can: a function-style route.
  app.post('/sign-in', { uiOnly: true }, async (ctx) => {
    const { user } = SignInForm.parse(await ctx.payload);
    ctx.setCookie('user', user, { httpOnly: true, secure: false });
    return { content: '', redirect: '/products' };
  });

  for (const tenant of SHOPS) {
    app.channel(`stock:${tenant}`, {
      authorize: ({ headers }) => userOf(headers)?.tenant === tenant,
    });
  }
  forwardEvents(app, {
    events: [StockMoved],
    channel: ({ caller }) => `stock:${caller!.tenant}`,
  });

  app.get('/openapi.json', openapi({ expose: 'ALL' }));
  docs(app, { expose: 'ALL' });
  return app;
}
