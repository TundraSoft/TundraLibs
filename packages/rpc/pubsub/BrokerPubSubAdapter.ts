/**
 * @fileoverview Pub/sub adapter over any client that can publish and
 * subscribe text.
 *
 * @module
 */

import type { BrokerClient } from '../types/mod.ts';
import {
  type AdapterCapabilities,
  PubSubAdapter,
  type Subscription,
} from './Adapter.ts';

type Topic = {
  handlers: Set<(data: unknown) => void>;
  /** The broker subscription; absent after a failed attempt. */
  link?: Promise<{ unsubscribe(): unknown } | undefined>;
};

/**
 * Turns a {@link BrokerClient} into a {@link PubSubAdapter}. Data crosses the
 * broker as JSON, and each topic holds one broker subscription however many
 * local handlers it has. A published message reaches local handlers only by
 * coming back from the broker.
 *
 * Topics pass through unchanged, and ordering and delivery are whatever the
 * broker gives. The client stays the caller's to close.
 *
 * @example
 * ```ts
 * import { BrokerPubSubAdapter, type BrokerClient, Server } from '@tundralibs/rpc';
 *
 * declare const broker: BrokerClient;
 *
 * const server = new Server({
 *   pubsub: new BrokerPubSubAdapter(broker, {
 *     onError: (error) => console.error(error),
 *   }),
 * });
 * ```
 */
export class BrokerPubSubAdapter extends PubSubAdapter {
  /** Only `crossProcess`: nothing else can be promised for an unknown broker. */
  override readonly capabilities: AdapterCapabilities = {
    patternSubscribe: false,
    presence: false,
    replay: false,
    guaranteedOrder: false,
    guaranteedDelivery: false,
    crossProcess: true,
    backpressureVisibility: false,
  };

  private readonly __client: BrokerClient;
  private readonly __onError?: (error: unknown) => void;
  private readonly __topics: Map<string, Topic> = new Map();
  private readonly __unsubscribing: Set<Promise<unknown>> = new Set();
  private __closed = false;

  /**
   * @param client - The broker connection; never closed by the adapter.
   * @param options - `onError` receives a failed broker subscribe or
   *   unsubscribe, an incoming text that is not JSON, and whatever a handler
   *   throws or rejects with. Without it these are dropped.
   */
  constructor(
    client: BrokerClient,
    options: { onError?: (error: unknown) => void } = {},
  ) {
    super();
    this.__client = client;
    this.__onError = options.onError;
  }

  /**
   * Add `handler` to `topic`, subscribing at the broker if the topic has no
   * live subscription there. Returns before the broker confirms. A failed
   * broker subscribe keeps the handlers, and the next call for that topic
   * tries again. Registering the same function twice is a no-op.
   *
   * @throws {@link Error} When called after {@link close}.
   */
  override subscribe(
    topic: string,
    handler: (data: unknown) => void,
  ): Subscription {
    if (this.__closed) {
      throw new Error('BrokerPubSubAdapter: subscribe after close()');
    }
    let entry = this.__topics.get(topic);
    if (!entry) {
      entry = { handlers: new Set() };
      this.__topics.set(topic, entry);
    }
    entry.handlers.add(handler);
    if (!entry.link) this.__link(topic, entry);

    const joined = entry;
    let active = true;
    return {
      unsubscribe: () => {
        if (!active) return;
        active = false;
        joined.handlers.delete(handler);
        if (joined.handlers.size > 0 || this.__topics.get(topic) !== joined) {
          return;
        }
        this.__topics.delete(topic);
        this.__unlink(joined);
      },
    };
  }

  /**
   * Send `data` as JSON, after this adapter's pending broker subscribe to
   * `topic`, if any, has settled, so a subscribe made just before is in place. Data with no JSON
   * form, such as `undefined`, is sent as `null`. No-ops after {@link close}.
   *
   * Rejects with what `client.publish` rejects with, or with a `TypeError`
   * when `data` cannot be serialized.
   */
  override async publish(topic: string, data: unknown): Promise<void> {
    if (this.__closed) return;
    const text = JSON.stringify(data) ?? 'null';
    await this.__topics.get(topic)?.link;
    await this.__client.publish(topic, text);
  }

  /**
   * Drop every handler and end every broker subscription, waiting for pending
   * ones first. Idempotent and terminal; the client is left open.
   */
  override async close(): Promise<void> {
    this.__closed = true;
    for (const entry of this.__topics.values()) {
      entry.handlers.clear();
      this.__unlink(entry);
    }
    this.__topics.clear();
    await Promise.all(this.__unsubscribing);
  }

  private __link(topic: string, entry: Topic): void {
    const link = new Promise<{ unsubscribe(): unknown }>((resolve) =>
      resolve(
        this.__client.subscribe(
          topic,
          (text) => this.__receive(entry, text),
        ),
      )
    ).catch((error) => {
      entry.link = undefined;
      this.__report(error);
      return undefined;
    });
    entry.link = link;
  }

  private __unlink(entry: Topic): void {
    if (!entry.link) return;
    const done: Promise<unknown> = entry.link
      .then((subscription) => subscription?.unsubscribe())
      .catch((error) => this.__report(error))
      .finally(() => this.__unsubscribing.delete(done));
    this.__unsubscribing.add(done);
  }

  private __receive(entry: Topic, text: string): void {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (error) {
      this.__report(error);
      return;
    }
    for (const handler of entry.handlers) {
      try {
        // An async handler fits the `void` signature, and may reject.
        Promise.resolve(handler(data) as unknown).catch((error) =>
          this.__report(error)
        );
      } catch (error) {
        this.__report(error);
      }
    }
  }

  private __report(error: unknown): void {
    try {
      Promise.resolve(this.__onError?.(error) as unknown).catch(() => {});
    } catch {
      // There is nowhere left to report a failing onError.
    }
  }
}
