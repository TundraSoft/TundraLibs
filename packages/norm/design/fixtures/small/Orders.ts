import { Column, Entity } from '@tundralibs/norm/definition';

export const Orders = Entity('orders', {
  id: Column.ulid(),
  customerId: Column.varchar(26),
  total: Column.decimal(12, 2).default(0),
  status: Column.enum(['open', 'paid']).default('open'),
}, {
  pk: ['id'],
  fk: {
    Customer: {
      model: 'Customers',
      on: { customerId: 'id' },
      onDelete: 'CASCADE',
    },
  },
});
