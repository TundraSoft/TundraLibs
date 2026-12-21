import { Column, Entity } from '@tundralibs/norm/definition';

export const Prices = Entity('prices', {
  id: Column.cuid2(),
  sku: Column.varchar(32),
  amount: Column.numeric(10, 2),
}, {
  pk: ['id'],
  index: { prices_sku_from: ['sku', 'ValidFrom'] },
  temporal: {
    key: ['sku'],
    EffectiveFromColumn: 'ValidFrom',
    EffectiveToColumn: 'ValidTo',
    asOfColumn: 'At',
    sentinel: '9999-12-31T23:59:59.999Z',
    replaceScheduled: true,
  },
  cache: 15,
});
