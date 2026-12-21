import { Schema } from '@tundralibs/norm/definition';
import { Customers } from './Customers.ts';
import { Orders } from './Orders.ts';

export const ShopSchema = Schema('Shop', { Customers, Orders });
