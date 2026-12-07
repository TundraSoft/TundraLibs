import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import type { ColumnSpec } from './Column.ts';
import type { FilterOf } from './filter.ts';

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
});
