import { Schema } from '@tundralibs/norm/definition';
import { Accounts } from './Accounts.ts';
import { Orders } from './Orders.ts';
import { Prices } from './Prices.ts';
import { AccountSummary } from './AccountSummary.ts';
import { RecentOrders } from './RecentOrders.ts';

export const BillingSchema = Schema('Billing', {
  Accounts,
  Orders,
  Prices,
  AccountSummary,
  RecentOrders,
});
