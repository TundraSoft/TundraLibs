import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { Guardian } from '@tundralibs/guardian';
import { Column, type ColumnSpec } from './Column.ts';
import { Entity } from './entity.ts';
import type { FilterOf } from './filter.ts';
import { Schema, use } from './schema.ts';

describe('norm.definition FilterOf', () => {
  it('type-checks a filter over 3,000 joined columns', () => {
    // Needs oql 1.6.4: before it, about 1,600 flattened columns hit the
    // instantiation limit (TS2589) inside oql's filter type.
    type D = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
    type Target = `R${'0' | '1'}${D}${D}`;
    type Joined = {
      readonly columns: {
        [C in `c${D}` | `d${'0' | '1' | '2' | '3' | '4'}`]: ColumnSpec<string>;
      };
    };
    type R =
      & {
        Hub: {
          readonly columns: { id: ColumnSpec<number> };
          readonly foreignKeys: { [A in Target]: { readonly model: A } };
        };
      }
      & { [A in Target]: Joined };
    const where = {
      '@id': 1,
      '@R199.@d4': { $like: 'b%' },
    } satisfies FilterOf<R, 'Hub'>;
    // @ts-expect-error a column no joined table has is still refused
    const unknownColumn = { '@R199.@d5': 'a' } satisfies FilterOf<R, 'Hub'>;
    asserts.assert(where && unknownColumn);
  });

  it('gives a JSON column declared with a shape a whole-value key', () => {
    type Plan = { plan: string; seats?: number };
    const Accounts = Entity('accounts', {
      id: Column.integer(),
      settings: Column.json<Plan>().nullable(),
      audit: Column.json(Guardian.object({ by: Guardian.string() })),
    }, { pk: ['id'] });
    const Users = Entity('users', {
      id: Column.integer(),
      accountId: Column.integer(),
      prefs: Column.json<{ theme: string }>(),
    }, {
      pk: ['id'],
      fk: { Account: { model: 'Accounts', on: { accountId: 'id' } } },
    });
    const registry = use(Schema('App', { Accounts, Users }));
    type A = FilterOf<typeof registry, 'Accounts'>;
    type U = FilterOf<typeof registry, 'Users'>;

    const accepted = [
      { '@settings': { plan: 'pro', seats: 3 } },
      { '@settings': { $eq: { plan: 'pro' } } },
      { '@settings': { $ne: { plan: 'pro' } } },
      { '@settings': { $in: [{ plan: 'pro' }, { plan: 'free', seats: 1 }] } },
      { '@settings': { $nin: [{ plan: 'pro' }] } },
      { '@settings': [{ plan: 'pro' }] },
      { '@settings': { $null: true } },
      { '@audit': { by: 'ada' } },
      { $or: [{ '@audit': { $null: false } }, { '@id': 1 }] },
      // The relation on the other side, a to-many here.
      { '@Users.@prefs': { $in: [{ theme: 'dark' }] } },
    ] satisfies A[];
    const joined = [
      { '@Account.@settings': { plan: 'pro' } },
      { '@Account.@audit': { $null: true } },
      { '@prefs': { theme: 'dark' } },
    ] satisfies U[];

    // @ts-expect-error a value of another shape is refused
    const wrongType = { '@settings': { plan: 1 } } satisfies A;
    // @ts-expect-error so is a value missing a required key
    const missingKey = { '@settings': { seats: 3 } } satisfies A;
    // @ts-expect-error and one inside a list
    const inList = { '@settings': { $in: [{ plan: 1 }] } } satisfies A;
    // @ts-expect-error a JSON column has no ordering operators
    const ordered = { '@settings': { $gt: { plan: 'pro' } } } satisfies A;
    // @ts-expect-error a relation is not a column
    const relation = { '@Account': { id: 1 } } satisfies U;
    asserts.assert(
      accepted && joined && wrongType && missingKey && inList && ordered &&
        relation,
    );
  });
});
