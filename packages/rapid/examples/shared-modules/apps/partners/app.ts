/**
 * The partner API: JSON only, by key.
 *
 * @module
 */

import { Application, memoryStore } from '@tundralibs/rapid';
import { routes } from '@tundralibs/rapid/bridge';
import { type Shop, shopHost } from '../../shared/host.ts';
import { PARTNERS } from '../people.ts';
import { PartnerCatalog } from './PartnerCatalog.ts';
import { routesOf } from './routes.ts';

export async function buildPartners(
  shop: Shop,
  onClosed: () => void | Promise<void> = () => {},
): Promise<Application> {
  const app = await Application.initialize({
    name: 'partners',
    server: { port: 47531 },
  });
  app.onStop(onClosed);
  app.cache(memoryStore());
  app.auth({
    authenticate: (ctx) =>
      ctx.type === 'HTTP'
        ? PARTNERS.get(ctx.headers.get('x-partner-key') ?? '')
        : undefined,
    authorize: () => true,
  });
  const host = shopHost(shop, {
    app: 'partners',
    container: app.container,
    modules: [PartnerCatalog],
  });
  await routes(app, host, {}, routesOf());
  return app;
}
