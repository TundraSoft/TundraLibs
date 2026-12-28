/** An HTTP reply, ready to send: `new Response(reply.body, reply)`. */
export type PactOAuthServerReply = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** JSON text, or empty. */
  readonly body: string;
};
