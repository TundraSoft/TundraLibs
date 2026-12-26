/**
 * What `BrokerPubSubAdapter` needs of a broker connection: send a text
 * to a topic, and receive the texts sent to one. Each `subscribe` call returns
 * a handle that ends that subscription only.
 */
export type BrokerClient = {
  publish(topic: string, text: string): Promise<unknown>;
  subscribe(
    topic: string,
    onText: (text: string) => void,
  ): Promise<{ unsubscribe(): unknown }>;
};
