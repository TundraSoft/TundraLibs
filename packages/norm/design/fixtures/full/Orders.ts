import { Column, Entity } from '@tundralibs/norm/definition';

export const Orders = Entity('orders', {
  id: Column.ulid(),
  accountId: Column.varchar(26).nullable(),
  total: Column.decimal(12, 2).default(0),
  placedAt: Column.timestamptz().default({ $$_expression: 'NOW' }),
}, {
  pk: ['id'],
  fk: {
    Account: {
      model: 'Accounts',
      on: { accountId: 'id' },
      onDelete: 'SET_NULL',
      onUpdate: 'CASCADE',
      reverseAs: 'Orders',
      reverseCardinality: 'hasMany',
      project: true,
      reverseProject: false,
      nullSafe: true,
    },
  },
});
