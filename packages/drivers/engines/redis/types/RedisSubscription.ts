/**
 * One handler's subscription to a channel, as {@link RedisEngine.subscribe}
 * returns it.
 */
export type RedisSubscription = {
  /**
   * End this subscription. The handler is not called again, from the moment
   * of the call. Calling it twice, or after the engine disconnected, does
   * nothing.
   */
  unsubscribe(): Promise<void>;
};
