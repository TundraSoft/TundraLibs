/**
 * @fileoverview Tests for {@link checkDesign}: norm's own errors, raised
 * by the real builders, `Entity()`, `Schema()` and `use()`, each placed at
 * the design path that caused it.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { readTextFile } from '@tundralibs/compat/file';
import { checkDesign } from './checkDesign.ts';
import { parseDesign } from './parseDesign.ts';
import type { Design, DesignIssue } from './types/mod.ts';

type Json = Record<string, unknown>;

const users = (extra: Json = {}, columns: Json[] = []): Json => ({
  key: 'Users',
  name: 'users',
  columns: [
    { name: 'id', use: 'integer' },
    { name: 'email', use: 'varchar', length: 64 },
    ...columns,
  ],
  pk: ['id'],
  ...extra,
});

const orders = (fk: Json): Json => ({
  key: 'Orders',
  name: 'orders',
  columns: [
    { name: 'id', use: 'integer' },
    { name: 'userId', use: 'integer' },
  ],
  pk: ['id'],
  fk: [{ alias: 'User', model: 'Users', on: { userId: 'id' }, ...fk }],
});

/** `checkDesign` over `entities`, unparsed: some cases are ones
 * `parseDesign` would stop first. */
const check = (...entities: Json[]): DesignIssue[] =>
  checkDesign({ format: 1, name: 'App', entities } as unknown as Design);

const paths = (issues: DesignIssue[]) => issues.map((i) => i.path);

describe('norm.design checkDesign', () => {
  it('finds nothing wrong with the full fixture', async () => {
    const input = JSON.parse(
      await readTextFile(
        new URL('./fixtures/full.json', import.meta.url).pathname,
      ),
    );
    const { design } = parseDesign(input);
    asserts.assertEquals(checkDesign(design!), []);
  });

  it('refuses a default expression oql does not know', () => {
    const at = (given: Json) =>
      check(users({}, [{ name: 'at', use: 'timestamp', default: given }]));
    asserts.assertEquals(at({ expression: 'NOW' }), []);
    const [issue, ...more] = at({ expression: 'now()' });
    asserts.assertEquals(more, []);
    asserts.assertEquals(
      issue!.path,
      'entities.Users.columns.at.default.expression',
    );
    asserts.assertMatch(issue!.message, /now\(\)/);
  });

  it('finds nothing wrong with the example in NORM-Design.md', async () => {
    const doc = await readTextFile(
      new URL('../docs/NORM-Design.md', import.meta.url).pathname,
    );
    const example = /```json\n([\s\S]*?)\n```/.exec(doc)![1]!;
    const { design, issues } = parseDesign(JSON.parse(example));
    asserts.assertEquals(issues, []);
    asserts.assertEquals(checkDesign(design!), []);
  });

  it('places SET_NULL on a NOT NULL column at the foreign key', () => {
    const [issue, ...rest] = check(users(), orders({ onDelete: 'SET_NULL' }));
    asserts.assertEquals(rest, []);
    asserts.assertEquals(issue?.path, 'entities.Orders.fk.User.onDelete');
    asserts.assertEquals(issue?.code, 'INVALID_FK');
    asserts.assertEquals(issue?.severity, 'error');
  });

  it('places a pk naming a missing column at pk on an audited entity, and nowhere the design never wrote', () => {
    const issues = check(users({ pk: ['nope'], audit: { name: 'UserAudit' } }));
    asserts.assertEquals(paths(issues), ['entities.Users.pk']);
    asserts.assertMatch(issues[0]!.message, /'nope' does not exist/);
  });

  it('places temporal together with audit at temporal', () => {
    const issues = check(
      users({ temporal: { key: ['email'] }, audit: { name: 'UserAudit' } }),
    );
    asserts.assertEquals(paths(issues), ['entities.Users.temporal']);
  });

  it('reports no unresolved foreign key to an entity that failed to build', () => {
    const issues = check(users({ pk: ['nope'] }), orders({}));
    asserts.assertEquals(paths(issues), ['entities.Users.pk']);
  });

  it('reports a foreign key to an entity the design lacks once all built', () => {
    const issues = check(orders({ model: 'Nobody' }));
    asserts.assertEquals(paths(issues), ['entities.Orders.fk.User']);
    asserts.assertEquals(issues[0]!.code, 'UNRESOLVED_FK');
  });

  it('reports hash on a column that is not encrypted as a missing method', () => {
    const issues = check(
      users({}, [{ name: 'h', use: 'varchar', length: 3, hash: true }]),
    );
    asserts.assertEquals(issues, [{
      path: 'entities.Users.columns.h.hash',
      message:
        '.hash() does not exist on this column at this point of the chain',
      severity: 'error',
    }]);
  });

  it('places a builder refusal at its flag', () => {
    const issues = check(
      users({}, [{ name: 'p', use: 'password', encrypt: true }]),
    );
    asserts.assertEquals(paths(issues), ['entities.Users.columns.p.encrypt']);
  });

  it('checks literal defaults with the column guardian, and not a default code changes', () => {
    const issues = check(users({}, [
      { name: 'n', use: 'integer', default: { value: 'abc' } },
      { name: 'b', use: 'bigint', default: { value: 'x' } },
      {
        name: 's',
        use: 'varchar',
        length: 2,
        defaultOnUpdate: { value: 'long' },
      },
      {
        name: 'ok',
        use: 'varchar',
        length: 2,
        guard: { code: 'g' },
        default: { value: 'long' },
      },
    ]));
    asserts.assertEquals(paths(issues), [
      'entities.Users.columns.n.default',
      'entities.Users.columns.b.default',
      'entities.Users.columns.s.defaultOnUpdate',
    ]);
    asserts.assert(
      issues.every((i) => i.message.startsWith('the default does not fit')),
    );
  });

  it("refuses a non-SELECT query with norm's own rule, and a broken SELECT with oql's", () => {
    const query = (q: Json): Json => ({
      key: 'Q',
      name: 'q',
      type: 'QUERY',
      query: q,
      columns: [{ name: 'id', use: 'integer' }],
    });
    const del = check(users(), query({ type: 'DELETE', table: 'users' }));
    asserts.assertEquals(paths(del), ['entities.Q.query']);
    asserts.assertMatch(del[0]!.message, /must be a SELECT/);
    const broken = check(users(), query({ type: 'SELECT' }));
    asserts.assertEquals(paths(broken), ['entities.Q.query']);
    asserts.assertMatch(broken[0]!.message, /'table' is required/);
  });

  it("places a size problem at the factory's own parameter, or at the column when norm does not say which", () => {
    const issues = check(users({}, [
      { name: 'n', use: 'nanoId', size: 0 },
      { name: 's', use: 'decimal', precision: 5, scale: 9 },
      { name: 'p', use: 'numeric', precision: 0, scale: 0 },
      { name: 'v', use: 'varchar', length: 0 },
    ]));
    asserts.assertEquals(paths(issues), [
      'entities.Users.columns.n.size',
      'entities.Users.columns.s.scale',
      'entities.Users.columns.p.precision',
      'entities.Users.columns.v.length',
    ]);
    const thrown = check(
      users({}, [{ name: 'e', use: 'enum', values: ['a', 1] }]),
    );
    asserts.assertEquals(paths(thrown), ['entities.Users.columns.e']);
  });

  it('places a generated default that cannot work at the factory parameter', () => {
    const issues = check(users({}, [{ name: 'c', use: 'cuid2', length: 99 }]));
    asserts.assertEquals(paths(issues), ['entities.Users.columns.c.length']);
  });

  it("places the audit replica's own problems under audit", () => {
    const at = (audit: Json) => paths(check(users({ audit })));
    asserts.assertEquals(
      at({
        name: 'UserAudit',
        AuditPK: { use: 'integer', nullable: true, default: { code: 'x' } },
      }),
      ['entities.Users.audit.AuditPK'],
    );
    asserts.assertEquals(
      at({ name: 'UserAudit', AuditPK: { use: 'cuid2', length: 99 } }),
      ['entities.Users.audit.AuditPK.length'],
    );
    asserts.assertEquals(
      at({
        name: 'UserAudit',
        AuditPK: { use: 'bigint', default: { value: 'x' } },
      }),
      ['entities.Users.audit.AuditPK.default'],
    );
    asserts.assertEquals(
      at({ name: 'UserAudit', EffectiveFromColumn: 'email' }),
      ['entities.Users.audit'],
    );
  });

  it("places Schema() problems with an audit replica at the source's audit", () => {
    asserts.assertEquals(paths(check(users({ audit: { name: 'Users' } }))), [
      'entities.Users.audit.name',
    ]);
  });

  it('warns, without an error, when insertOnly drops an update default', () => {
    const issues = check(users({}, [{
      name: 't',
      use: 'timestamp',
      insertOnly: true,
      defaultOnUpdate: { expression: 'NOW' },
    }]));
    asserts.assertEquals(issues, [{
      path: 'entities.Users.columns.t.defaultOnUpdate',
      message: 'insertOnly wins: norm drops this update default',
      severity: 'warning',
    }]);
  });
});
