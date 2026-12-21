import { Column, Entity } from '@tundralibs/norm/definition';

export const AccountSummary = Entity('account_summary', {
  accountId: Column.varchar(26),
  lastOrderAt: Column.timestamptz().nullable(),
}, {
  type: 'VIEW',
  dbSchema: 'app',
  comment: 'One row per account',
  query: {
    type: 'SELECT',
    table: 'orders',
    columns: ['accountId', 'placedAt'],
    projection: { '@accountId': true, '@placedAt': 'lastOrderAt' },
  },
  materialized: true,
  fk: {
    Account: {
      model: 'Accounts',
      on: { accountId: 'id' },
      reverseAs: 'Summary',
      reverseCardinality: 'hasOne',
      project: true,
      reverseProject: true,
    },
  },
  hooks: { afterRead: (row) => row },
  defaultPageSize: 50,
  cache: 10,
});
