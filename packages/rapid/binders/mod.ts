/**
 * @fileoverview The binders: where each argument of a handler comes from.
 * `app.get('/users/:id:', { bind: [param('id')] }, (id) => …)` calls the
 * handler with the values, read and validated, instead of the context.
 *
 * @module
 */

export {
  auth,
  clientAddress,
  config,
  connection,
  cookie,
  flatQuery,
  header,
  paging,
  param,
  payload,
  query,
  session,
  state,
  surface,
} from './binders.ts';
