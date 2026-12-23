/**
 * The console's pages.
 *
 * @module
 */

import type {
  RapidComposeSlot,
  RapidCoreData,
  RapidFormError,
} from '@tundralibs/rapid/types';
import {
  each,
  type Html,
  html,
  htmlDocument,
  template,
  when,
} from '@tundralibs/rapid/ui';
import type { Product, StockLevel } from '../../shared/catalog/mod.ts';
import type { Order } from '../../shared/sales/mod.ts';

/** What `ui.view` in `app.ts` adds: who is here and what they may do. */
export type Seen = {
  user?: { id: string; tenant: string };
  may: { create: boolean; remove: boolean; receive: boolean; audit: boolean };
};

export const Shell = template<RapidCoreData, Seen>((page, view) => {
  const { user } = view;
  return htmlDocument({
    ...page,
    title: page.title ?? 'Shop',
    body:
      html`<nav><a href="/">Today</a> <a href="/products">Products</a> <a href="/stock">Stock</a>
${user === undefined ? '' : html`<b>${user.id}, ${user.tenant}</b>`}</nav>
${when(view.notice, ({ text }) => html`<p role="status">${text}</p>`)}
${page.body}<script src="${view.runtimePath}"></script>
<script src="/__rapid/live.js"></script>`,
    bodyEnd: page.bodyEnd,
  });
}, 'Shell');

const token = (value = ''): Html =>
  html`<input type="hidden" name="_csrf" value="${value}">`;

export const SignIn = template((_, { csrfToken }) =>
  html`<h1>Sign in</h1>
<form method="post" action="/sign-in">${token(csrfToken)}
<label>Name <input name="user" value="ada"></label> <button>Sign in</button>
</form>`, 'SignIn');

export const ProductList = template<Product[], Seen>((products, view) => {
  const { may, paging, query, csrfToken } = view;
  return html`<h1>Products</h1>
<form><input name="search" value="${query['search'] ?? ''}" aria-label="Search">
<button>Search</button></form>
<ul>${
    each(products, (p) =>
      html`<li>${p.sku} ${p.name}, ${p.price}, ${p.status}${
        may.remove
          ? html`
            <form method="post"
              action="/products/${p.id}/remove">${token(
                csrfToken,
              )}<button>Remove</button></form>
          `
          : ''
      }</li>`)
  }</ul>
<p>Page ${paging?.page}, ${paging?.total} products</p>
${may.create ? html`<a href="/products/new">New product</a>` : ''}`;
}, 'ProductList');

const FIELDS = { sku: 'SKU', name: 'Name', price: 'Price' };

export const ProductForm = template<Partial<RapidFormError>>(
  ({ message, fields = {}, values = {} }, { csrfToken }) =>
    html`<h1>New product</h1>
<form method="post" action="/products">${token(csrfToken)}
${when(message, (text) => html`<p role="alert">${text}</p>`)}
${
      each(Object.entries(FIELDS), ([name, label]) =>
        html`
          <label>${label} <input name="${name}" value="${values[name] ??
            ''}"></label> ${when(
              fields[name],
              (text) => html`<em>${text}</em>`,
            )}
        `)
    }<button>Create</button>
</form>`,
  'ProductForm',
);

/** The part a live update replaces. */
export const StockList = template<StockLevel[]>(
  (levels) =>
    html`<ul>${
      each(levels, ({ sku, onHand }) => html`<li>${sku}: ${onHand}</li>`)
    }</ul>`,
  'StockList',
);

export const StockPage = template<{ body: Html }, Seen>(
  ({ body }, { user, may, csrfToken }) =>
    html`<h1>Stock</h1><div id="stock">${body}</div>
${
      may.receive
        ? html`<form method="post" action="/stock">${token(csrfToken)}
<input name="sku" value="CHAIR-01" aria-label="SKU">
<input name="quantity" value="1" aria-label="Quantity">
<button>Receive</button></form>`
        : ''
    }<script type="module">
rapid.live.connect('stock:${user?.tenant}');
document.addEventListener('rapid:push', () => rapid.swap('/stock', '#stock'));
</script>`,
  'StockPage',
);

export const OrderList = template<Order[]>(
  (orders) =>
    html`<ul>${
      each(orders, ({ customer, total, status }) =>
        html`<li>${customer}: ${total}, ${status}</li>`)
    }</ul>`,
  'OrderList',
);

export const ChangeList = template<
  { event: string; subject: string; actor: string }[]
>(
  (changes) =>
    html`<ul>${
      each(changes, ({ event, subject, actor }) =>
        html`<li>${event} ${subject}, by ${actor}</li>`)
    }</ul>`,
  'ChangeList',
);

/** Each part is drawn by its own template; this only places them. */
export const Dashboard = template<
  { parts: Record<string, RapidComposeSlot> },
  Seen
>(
  ({ parts }, { may }) =>
    html`<h1>Today</h1>
<h2>Orders</h2>${parts['orders']?.html}
<h2>Stock</h2>${parts['stock']?.html}
${may.audit ? html`<h2>Changes</h2>${parts['changes']?.html}` : ''}`,
  'Dashboard',
);
