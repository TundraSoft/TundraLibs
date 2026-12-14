/**
 * Custom `fetch` transport for an OAuth client (for example an
 * SSRF-hardened `safeFetch` wrapper or an offline test stub). Typed as
 * a plain call signature rather than `typeof globalThis.fetch` so Bun's
 * extra `fetch.preconnect` property is not required.
 */
export type PactOAuthFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;
