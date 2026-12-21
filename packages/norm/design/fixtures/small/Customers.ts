import { Column, Entity } from '@tundralibs/norm/definition';

export const Customers = Entity('customers', {
  id: Column.ulid(),
  email: Column.varchar(255).encrypt().hash(),
  name: Column.varchar(120).comment('Display name'),
  createdAt: Column.timestamp().default({ $$_expression: 'NOW' }).insertOnly(),
}, { pk: ['id'], unique: { customers_email: ['email_hash'] } });
