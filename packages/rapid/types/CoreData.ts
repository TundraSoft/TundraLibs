/**
 * @fileoverview {@link RapidCoreData} — the data slots of the CORE layout.
 *
 * @module
 */

import type { Html } from '../ui/html.ts';

/**
 * What the core layout receives per page: the (module-layout-wrapped)
 * `body`, and the route's resolved `title`, `meta` record (`description`,
 * `og:*`, `canonical`, …), `head` and `bodyEnd` — the core's only
 * per-page "edits". `htmlDocument` takes every field and renders each in
 * its place.
 *
 * @example
 * ```ts
 * import { html, htmlDocument, type RapidCoreData, template } from '@tundralibs/rapid/ui';
 *
 * const Core = template<RapidCoreData>((d, view) =>
 *   htmlDocument({
 *     ...d,
 *     body: html`${d.body}<script src="${view.runtimePath}"></script>`,
 *   }), 'Core');
 * ```
 */
export type RapidCoreData = {
  body: Html;
  title?: string;
  meta?: Readonly<Record<string, string>>;
  /**
   * The route's `head` option, resolved: extra markup for `<head>`.
   *
   * @since 0.20.0
   */
  head?: Html;
  /**
   * The route's `bodyEnd` option, resolved: markup for just before
   * `</body>`.
   *
   * @since 0.20.0
   */
  bodyEnd?: Html;
};
