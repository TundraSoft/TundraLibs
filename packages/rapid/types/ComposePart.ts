/**
 * @fileoverview {@link RapidComposePart} — one part of a composed page: the
 * route it is, how the page's path params reach it, and whether it is
 * deferred to the follow-up fetch.
 *
 * @module
 */

/** The long form of a `compose` entry; the short form is the `route` alone. */
export type RapidComposePart = {
  /**
   * The path of the GET route that is the part, as it was registered:
   * `'/orgs/:code:/stats'`. Found when the app boots
   * (`RAPID_COMPOSE_UNKNOWN_ROUTE` otherwise), in the page's own `version`
   * first. A route with another verb is refused — a part is a read.
   */
  route: string;
  /**
   * The part's path param → the page's. Absent, each takes the page's
   * param of the SAME name; one the page cannot supply either way fails
   * the boot.
   */
  params?: Readonly<Record<string, string>>;
  /**
   * Leave this part out of the first paint: the slot renders a
   * placeholder and the client runtime fetches every deferred part in ONE
   * follow-up request (`GET <page>?parts=a,b`). @default false
   */
  defer?: boolean;
};
