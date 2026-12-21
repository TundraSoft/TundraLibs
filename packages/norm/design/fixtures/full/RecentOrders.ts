import { Column, Entity } from '@tundralibs/norm/definition';

export const RecentOrders = Entity('recent_orders', {
  id: Column.varchar(26),
  total: Column.decimal(12, 2),
}, {
  type: 'QUERY',
  comment: 'The fifty latest orders',
  query: {
    type: 'SELECT',
    table: 'orders',
    columns: ['id', 'total'],
    projection: { '@id': true, '@total': true },
    limit: 50,
  },
  hooks: { afterRead: (row) => row },
  defaultPageSize: 50,
});
