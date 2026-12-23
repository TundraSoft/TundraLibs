/**
 * The console's routes. Each row answers JSON under `/api`; one with a
 * template is a page without it.
 *
 * @module
 */

import { DELETE, GET, PAGE, PATCH, POST } from '@tundralibs/rapid/bridge';
import { Products, Stock } from '../../shared/catalog/mod.ts';
import { Audit, Reports } from '../../shared/platform/mod.ts';
import { Orders } from '../../shared/sales/mod.ts';
import {
  ChangeList,
  Dashboard,
  OrderList,
  ProductForm,
  ProductList,
  SignIn,
  StockList,
  StockPage,
} from './views.ts';

export const ROUTES = [
  PAGE('/sign-in', { template: SignIn }),
  // Three operations of three modules, each judged for whoever looks.
  PAGE('/', {
    template: Dashboard,
    permission: 'products.view',
    compose: {
      stock: '/stock',
      orders: '/dashboard/orders',
      changes: { route: '/audit', defer: true },
    },
  }),
  // Only a part of the dashboard: it has no address of its own.
  GET('/dashboard/orders', Orders, 'list', {
    partOnly: true,
    template: OrderList,
  }),

  GET('/products', Products, 'list', {
    template: { render: ProductList, prefer: 'html' },
  }),
  PAGE('/products/new', {
    template: ProductForm,
    permission: 'products.create',
  }),
  POST('/products', Products, 'create', {
    status: 201,
    headers: ({ id }) => ({ location: `/api/products/${id}` }),
    template: { render: ProductForm, prefer: 'html' },
    redirect: '/products',
    notice: ({ sku }) => ({ text: `${sku} created`, kind: 'success' }),
  }),
  POST('/products/import', Products, 'import'),
  GET('/products.csv', Products, 'csv'),
  GET('/products.ndjson', Products, 'everything'),
  GET('/products/:id:', Products, 'view', {
    // From the result: a client keeps it and sends it back with an edit.
    headers: ({ version }) => ({ 'x-product-version': String(version) }),
  }),
  PATCH('/products/:id:', Products, 'edit'),
  DELETE('/products/:id:', Products, 'remove'),
  // A browser form can only post.
  POST('/products/:id:/remove', Products, 'remove', {
    uiOnly: true,
    redirect: '/products',
    notice: { text: 'Removed' },
  }),
  POST('/products/:id:/photo', Products, 'setPhoto'),
  GET('/products/:id:/photo', Products, 'photo', {
    show: 'inline',
    headers: { 'cache-control': 'private, max-age=60' },
  }),
  GET('/products/:id:/photo/download', Products, 'photo'),
  GET('/products/:id:/photo/link', Products, 'photoLink'),

  GET('/stock', Stock, 'list', {
    template: { render: StockList, layout: StockPage, prefer: 'html' },
  }),
  POST('/stock', Stock, 'receive', {
    redirect: '/stock',
    notice: ({ sku, onHand }) => ({ text: `${onHand} of ${sku} now` }),
  }),

  POST('/orders', Orders, 'place', { status: 201 }),
  GET('/orders', Orders, 'list'),
  GET('/orders/:id:/receipt', Orders, 'receipt'),

  POST('/reports', Reports, 'request', {
    status: 202,
    headers: ({ ticket }) => ({ location: `/api/reports/${ticket}` }),
  }),
  GET('/reports/:ticket:', Reports, 'status'),
  GET('/reports/:ticket:/file', Reports, 'download'),

  GET('/audit', Audit, 'list', { template: ChangeList }),
];
