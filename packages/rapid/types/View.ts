/**
 * @fileoverview {@link RapidView} — the read-only per-request bag the UI
 * representer hands every template and layout.
 *
 * @module
 */

import type { RapidNotice } from './Notice.ts';

/**
 * The per-request view bag — frozen, read-only, built by the representer
 * so a layout can render a nav without any template touching `ctx`. By
 * default it carries NOTHING from the auth bag; identity reaches
 * templates only through the explicit `ui.view` projection configured
 * at `Application.initialize`, whose returned fields merge over these
 * defaults (typed via `Extra`).
 *
 * @typeParam Extra - the app projection's added fields.
 */
export type RapidView<
  // The default must be the EMPTY shape (Record<never, never>), not
  // Record<string, never> — the latter intersects every named property
  // with `never` and makes the whole bag unconstructible.
  Extra extends Record<string, unknown> = Record<never, never>,
> = Readonly<
  {
    /** Correlation id of the request being rendered. */
    requestId: string;
    /** Where the swap runtime is served — for the layout's script tag. */
    runtimePath: string;
    /** URL pathname of the request. */
    path: string;
    /**
     * Version a static asset URL: `'/style.css'` →
     * `'/style.css?v=<hash>'` when the path is in the `ui.assets`
     * manifest (see `fingerprintAssets`) or under a fingerprint-enabled
     * `server.static` mount (lazily content-hashed), the path unchanged
     * otherwise — safe to use unconditionally.
     */
    asset(path: string): string;
    /** Raw query params, decoded; the LAST value wins for a repeated key. */
    query: Readonly<Record<string, string>>;
    /** The `csrf()` cookie's token, when present on the request. */
    csrfToken?: string;
    /**
     * The reply's result-set window, when the handler set `paging` —
     * like a reply `notice`, it comes from the RESPONSE rather than the
     * request. A template renders its pager from this, which is why the
     * metadata cannot live only in HTTP headers: a template can read
     * neither headers nor `ctx`.
     *
     * `page` and `size` are the effective values; `total` is present
     * only when the handler counted, so a pager must treat its absence
     * as "unknown length" rather than zero.
     */
    paging?: Readonly<{ page: number; size: number; total?: number }>;
    /**
     * The reply's `notice`, `kind` defaulted, else the one a redirect
     * left in the `ui.noticeCookie` flash — on a PAGE only. A swapped
     * fragment never gets it: the notice header carries it there, so a
     * toast cannot show twice. `html` escapes the text; an app's toast
     * script must set it via `textContent`, never `innerHTML`. A page
     * carrying one is sent `Vary: Cookie` and, unless the handler set
     * its own, `Cache-Control: private`.
     *
     * @since 0.19.0
     */
    notice?: Readonly<Required<RapidNotice>>;
  } & Extra
>;
