/**
 * @fileoverview {@link RapidNotice} — the short confirmation a reply's
 * `notice` key carries to the page.
 *
 * @module
 */

/**
 * A short message for the user about what the request just did
 * ("Saved"). `text` is 1 to 256 characters (`text.length`); `kind`
 * defaults to `'info'`. Anything else is `RAPID_RESPONSE_INVALID` where
 * the notice is delivered.
 *
 * @since 0.19.0
 */
export type RapidNotice = {
  /** The message. Plain text: templates escape it, toasts set it via `textContent`. */
  text: string;
  /** How the app styles it. @default 'info' */
  kind?: 'success' | 'info' | 'warning' | 'error';
};
