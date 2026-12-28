import type { PactOAuthFetch } from './PactOAuthFetch.ts';

/** What `clientDocuments` is configured with. */
export type PactOAuthClientDocumentsOptions = {
  /**
   * Every address a host name resolves to. With it, a name that leads into
   * a private network is refused. Without it the name is fetched as it is.
   */
  readonly lookup?: (host: string) => Promise<readonly string[]>;
  /** Your own rule, asked every time. Only `true` lets the client in. */
  readonly allow?: (url: URL) => boolean | Promise<boolean>;
  /** Seconds for one document, from the lookup to its last byte. @default 5 */
  readonly timeout?: number;
  /** Custom transport. It must not follow redirects on its own. */
  readonly fetch?: PactOAuthFetch;
};
