/**
 * @fileoverview Tests for BrokerPubSubAdapter, over an in-memory broker that
 * confirms subscribes and delivers messages asynchronously.
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';

import { BrokerPubSubAdapter } from './BrokerPubSubAdapter.ts';
import { runAdapterConformance } from './conformance.ts';

type Listeners = Map<string, Set<(text: string) => void>>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const settle = () => sleep(20);

const fakeBroker = (listeners: Listeners = new Map()) => {
  const broker = {
    listeners,
    subscribes: [] as string[],
    unsubscribes: [] as string[],
    closes: 0,
    subscribeError: undefined as Error | undefined,
    publishError: undefined as Error | undefined,
    unsubscribeError: undefined as Error | undefined,
    async publish(topic: string, text: string): Promise<void> {
      if (broker.publishError) throw broker.publishError;
      const targets = [...listeners.get(topic) ?? []];
      if (targets.length > 0) {
        setTimeout(() => targets.forEach((onText) => onText(text)), 0);
      }
    },
    async subscribe(topic: string, onText: (text: string) => void) {
      broker.subscribes.push(topic);
      const error = broker.subscribeError;
      await sleep(5);
      if (error) throw error;
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set.add(onText));
      return {
        async unsubscribe(): Promise<void> {
          broker.unsubscribes.push(topic);
          set.delete(onText);
          if (broker.unsubscribeError) throw broker.unsubscribeError;
        },
      };
    },
    close(): void {
      broker.closes++;
    },
    quit(): void {
      broker.closes++;
    },
  };
  return broker;
};

/** An adapter whose `onError` calls are collected. */
const observed = (broker = fakeBroker()) => {
  const errors: unknown[] = [];
  const adapter = new BrokerPubSubAdapter(broker, {
    onError: (error) => errors.push(error),
  });
  return { adapter, broker, errors };
};

describe({
  name: 'rpc.pubsub.BrokerAdapter',
  fn: () => {
    runAdapterConformance(() => new BrokerPubSubAdapter(fakeBroker()));

    describe('broker-specific', () => {
      it('declares cross-process broadcast and no other capability', () => {
        asserts.assertEquals(observed().adapter.capabilities, {
          patternSubscribe: false,
          presence: false,
          replay: false,
          guaranteedOrder: false,
          guaranteedDelivery: false,
          crossProcess: true,
          backpressureVisibility: false,
        });
      });

      it('holds one broker subscription per topic until the last handler leaves', async () => {
        const { adapter, broker } = observed();
        const subs = [1, 2, 3].map(() => adapter.subscribe('t', () => {}));
        asserts.assertEquals(broker.subscribes, ['t']);
        subs[0]!.unsubscribe();
        subs[0]!.unsubscribe();
        subs[1]!.unsubscribe();
        await settle();
        asserts.assertEquals(broker.unsubscribes, []);
        subs[2]!.unsubscribe();
        await settle();
        asserts.assertEquals(broker.unsubscribes, ['t']);
        await adapter.close();
      });

      it('unsubscribes at the broker after a still pending subscribe settles', async () => {
        const { adapter, broker } = observed();
        adapter.subscribe('t', () => {}).unsubscribe();
        asserts.assertEquals(broker.unsubscribes, []);
        await settle();
        asserts.assertEquals(broker.unsubscribes, ['t']);
        asserts.assertEquals(broker.listeners.get('t')?.size, 0);
        await adapter.close();
      });

      it('delivers once to a handler that rejoins while the old subscription is pending', async () => {
        const { adapter, broker } = observed();
        const received: unknown[] = [];
        adapter.subscribe('t', () => {}).unsubscribe();
        adapter.subscribe('t', (d) => received.push(d));
        await adapter.publish('t', 'x');
        await settle();
        asserts.assertEquals(received, ['x']);
        asserts.assertEquals(broker.listeners.get('t')?.size, 1);
        await adapter.close();
      });

      it('calls no handler once closed, even while the broker still delivers', async () => {
        let deliver: (text: string) => void = () => {};
        const adapter = new BrokerPubSubAdapter({
          publish: () => Promise.resolve(),
          subscribe: (_topic, onText) => {
            deliver = onText;
            return Promise.resolve({ unsubscribe: () => {} });
          },
        });
        const received: unknown[] = [];
        adapter.subscribe('t', (d) => received.push(d));
        const closing = adapter.close();
        deliver('1');
        await closing;
        asserts.assertEquals(received, []);
      });

      it('delivers a publish made right after a subscribe, as parsed JSON', async () => {
        const { adapter } = observed();
        const received: unknown[] = [];
        adapter.subscribe('t', (d) => received.push(d));
        const data = { n: 1, at: new Date(0) };
        await adapter.publish('t', data);
        await settle();
        asserts.assertEquals(received, [
          { n: 1, at: '1970-01-01T00:00:00.000Z' },
        ]);
        await adapter.close();
      });

      it('does not hold a publish for a pending subscribe to another topic', async () => {
        let confirm = () => {};
        const broker = fakeBroker();
        const adapter = new BrokerPubSubAdapter({
          publish: broker.publish,
          subscribe: async (topic, onText) => {
            if (topic === 'slow') {
              await new Promise<void>((resolve) => confirm = resolve);
            }
            return broker.subscribe(topic, onText);
          },
        });
        const received: unknown[] = [];
        adapter.subscribe('slow', () => {});
        adapter.subscribe('t', (d) => received.push(d));
        const sent = adapter.publish('t', 'x');
        await settle();
        asserts.assertEquals(received, ['x']);
        confirm();
        await sent;
        await adapter.close();
      });

      it('sends data with no JSON form as null', async () => {
        const { adapter, errors } = observed();
        const received: unknown[] = [];
        adapter.subscribe('t', (d) => received.push(d));
        await adapter.publish('t', undefined);
        await settle();
        asserts.assertEquals(received, [null]);
        asserts.assertEquals(errors, []);
        await adapter.close();
      });

      it('reaches the handlers of another adapter on the same broker', async () => {
        const listeners: Listeners = new Map();
        const here = observed(fakeBroker(listeners)).adapter;
        const there = observed(fakeBroker(listeners)).adapter;
        const received: unknown[] = [];
        there.subscribe('room:1', (d) => received.push(d));
        await settle();
        await here.publish('room:1', 'hi');
        await settle();
        asserts.assertEquals(received, ['hi']);
        await here.close();
        await there.close();
      });

      it('hands a non-JSON text to onError and to no handler', async () => {
        const { adapter, broker, errors } = observed();
        const received: unknown[] = [];
        adapter.subscribe('t', (d) => received.push(d));
        await broker.publish('other', 'unused');
        await settle();
        await broker.publish('t', '{nope');
        await settle();
        asserts.assertEquals(received, []);
        asserts.assertEquals(errors.length, 1);
        asserts.assertInstanceOf(errors[0], SyntaxError);
        await adapter.close();
      });

      it('hands a throwing or rejecting handler to onError and runs the rest', async () => {
        const { adapter, errors } = observed();
        const thrown = new Error('thrown');
        const rejected = new Error('rejected');
        const received: unknown[] = [];
        adapter.subscribe('t', () => {
          throw thrown;
        });
        adapter.subscribe('t', () => Promise.reject(rejected));
        adapter.subscribe('t', (d) => received.push(d));
        await adapter.publish('t', 1);
        await settle();
        asserts.assertEquals(received, [1]);
        asserts.assertEquals(errors, [thrown, rejected]);
        await adapter.close();
      });

      it('drops failures when there is no onError, or when onError fails', async () => {
        for (
          const onError of [
            undefined,
            () => {
              throw new Error('onError threw');
            },
            () => Promise.reject(new Error('onError rejected')),
          ]
        ) {
          const broker = fakeBroker();
          const adapter = new BrokerPubSubAdapter(broker, { onError });
          const received: unknown[] = [];
          adapter.subscribe('t', () => {
            throw new Error('handler');
          });
          adapter.subscribe('t', (d) => received.push(d));
          await adapter.publish('t', 1);
          await settle();
          await broker.publish('t', '{nope');
          await settle();
          asserts.assertEquals(received, [1]);
          await adapter.close();
        }
      });

      it('retries a failed broker subscribe on the next subscribe, keeping earlier handlers', async () => {
        const { adapter, broker, errors } = observed();
        const failure = new Error('no broker');
        broker.subscribeError = failure;
        const first: unknown[] = [];
        const second: unknown[] = [];
        adapter.subscribe('t', (d) => first.push(d));
        await adapter.publish('t', 'lost');
        await settle();
        asserts.assertEquals(errors, [failure]);

        broker.subscribeError = undefined;
        adapter.subscribe('t', (d) => second.push(d));
        await adapter.publish('t', 'found');
        await settle();
        asserts.assertEquals(broker.subscribes, ['t', 't']);
        asserts.assertEquals(first, ['found']);
        asserts.assertEquals(second, ['found']);
        await adapter.close();
      });

      it('reports a client.subscribe that throws instead of rejecting', async () => {
        const errors: unknown[] = [];
        const failure = new Error('sync');
        const adapter = new BrokerPubSubAdapter({
          publish: () => Promise.resolve(),
          subscribe: () => {
            throw failure;
          },
        }, { onError: (error) => errors.push(error) });
        adapter.subscribe('t', () => {});
        await settle();
        asserts.assertEquals(errors, [failure]);
        await adapter.close();
      });

      it('rejects publish when the client rejects it', async () => {
        const { adapter, broker } = observed();
        const failure = new Error('send failed');
        broker.publishError = failure;
        const error = await asserts.assertRejects(() =>
          adapter.publish('t', 1)
        );
        asserts.assertStrictEquals(error, failure);
        await adapter.close();
      });

      it('ends every broker subscription on close and leaves the client open', async () => {
        const { adapter, broker } = observed();
        adapter.subscribe('a', () => {});
        await settle();
        adapter.subscribe('b', () => {});
        adapter.subscribe('c', () => {}).unsubscribe();
        await adapter.close();
        asserts.assertEquals(broker.unsubscribes.toSorted(), ['a', 'b', 'c']);
        await adapter.close();
        asserts.assertEquals(broker.unsubscribes.length, 3);
        asserts.assertEquals(broker.closes, 0);
      });

      it('hands a failing broker unsubscribe to onError and still closes', async () => {
        const { adapter, broker, errors } = observed();
        const failure = new Error('unsubscribe failed');
        broker.unsubscribeError = failure;
        adapter.subscribe('t', () => {});
        await adapter.close();
        asserts.assertEquals(errors, [failure]);
      });

      it('throws on subscribe and sends nothing on publish after close', async () => {
        const { adapter, broker } = observed();
        broker.publishError = new Error('must not be called');
        await adapter.close();
        asserts.assertThrows(
          () => adapter.subscribe('t', () => {}),
          Error,
          'subscribe after close',
        );
        await adapter.publish('t', 1);
      });
    });
  },
});
