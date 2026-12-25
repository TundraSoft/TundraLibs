/**
 * @fileoverview {@link RapidSocketOptions} — the optional options object of
 * `app.socket()`.
 *
 * @module
 */

/** Options accepted ahead of the chain by `socket()`. */
export type RapidSocketOptions = {
  /** Who may send this command, in the auth binding's grammar. Absent: anyone. */
  access?: string;
};
