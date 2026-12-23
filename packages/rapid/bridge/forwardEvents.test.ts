/**
 * @fileoverview Module events on rapid's live channels, over a real socket.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  event,
  Module,
  nothing,
} from '@tundralibs/modulator';
import { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import { forwardEvents, modules } from './mod.ts';

const text = Guardian.string();
const Moved = event('live.Moved', Guardian.object({ to: text }));
const Hidden = event('live.Hidden', Guardian.object({ to: text }));

@Module({
  namespace: 'live',
  name: 'Belt',
  description: 'Under test',
  events: [Moved, Hidden],
})
class Belt extends BaseModule {
  @AccessPoint({
    command: 'live.move',
    open: true,
    effect: 'change',
    summary: '',
    input: { to: text },
    output: nothing(),
  })
  async move(to: string): Promise<void> {
    await this.emit(Hidden, { to });
    await this.emit(Moved, { to });
  }
}

const boot = async () => {
  const app = await Application.initialize({
    name: 'live',
    logger: { handlers: [] },
    server: { port: 0, hostname: '127.0.0.1' },
  });
  const host = createHost({ modules: [Belt] });
  await modules(app, host);
  app.channel('belt:acme').channel('belt:globex');
  return { app, host };
};
const by = (tenant: string) => ({ id: 'ann', permissions: [], tenant });

/** A client subscribed to `channel`, and what it was sent. */
const listen = async (app: Application, channel: string) => {
  const socket = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
  const got: unknown[] = [];
  const subscribed = new Promise<void>((resolve) => {
    socket.onmessage = ({ data }) => {
      const frame = JSON.parse(data);
      if (frame.type === 'msg') got.push(frame.data);
      else resolve();
    };
  });
  await new Promise((resolve) => socket.onopen = resolve);
  socket.send(JSON.stringify({ id: '1', type: 'sub', channel }));
  await subscribed;
  return { got, socket };
};

describe('forwardEvents', () => {
  it('sends the chosen events, each to the channel picked for it', async () => {
    const { app, host } = await boot();
    const stop = forwardEvents(app, {
      events: [Moved],
      channel: ({ caller }) => caller?.tenant && `belt:${caller.tenant}`,
    });
    await app.start();
    const acme = await listen(app, 'belt:acme');
    const globex = await listen(app, 'belt:globex');
    await host.command('live.move', { to: 'a' }, by('acme'));
    await host.command('live.move', { to: 'nobody' });
    await host.command('live.move', { to: 'g' }, by('globex'));
    stop();
    await host.command('live.move', { to: 'late' }, by('acme'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    acme.socket.close();
    globex.socket.close();
    await app.stop();
    asserts.assertEquals(acme.got, [
      { event: 'live.Moved', payload: { to: 'a' } },
    ]);
    asserts.assertEquals(globex.got, [
      { event: 'live.Moved', payload: { to: 'g' } },
    ]);
  });

  it('refuses a channel nobody could be on, and an app with no host', async () => {
    const { app } = await boot();
    asserts.assertThrows(
      () => forwardEvents(app, { events: [Moved], channel: 'blet' }),
      RapidError,
      "the app has no channel 'blet'. Declare it first: app.channel('blet')",
    );
    const bare = await Application.initialize({
      name: 'bare',
      logger: { handlers: [] },
    });
    asserts.assertThrows(
      () => forwardEvents(bare, { events: [Moved], channel: 'x' }),
      RapidError,
      'Call it after modules() or routes()',
    );
  });
});
