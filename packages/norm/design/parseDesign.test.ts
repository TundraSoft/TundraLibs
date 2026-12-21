/**
 * @fileoverview Tests for {@link parseDesign}: the structure, the format's
 * own rules, and issue paths built from keys and names.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { parseDesign } from './parseDesign.ts';
import type { DesignIssue } from './types/mod.ts';

type Json = Record<string, unknown>;

/** A valid one-entity design; `edit` changes it before parsing. */
function design(edit: (d: Json & { entities: Json[] }) => void = () => {}) {
  const d = {
    format: 1,
    name: 'App',
    entities: [{
      key: 'Users',
      name: 'users',
      columns: [
        { name: 'id', use: 'integer' },
        { name: 'email', use: 'varchar', length: 255 },
      ],
      pk: ['id'],
    }] as Json[],
  };
  edit(d);
  return parseDesign(d);
}

const users = (d: { entities: Json[] }) => d.entities[0]!;
const column = (d: { entities: Json[] }, i = 1) =>
  (users(d).columns as Json[])[i]!;

/** The messages of the issues at `path`. */
const at = (issues: DesignIssue[], path: string): string[] =>
  issues.filter((i) => i.path === path).map((i) => i.message);

describe('norm.design parseDesign', () => {
  it('returns the design, with no issue, when it is valid', () => {
    const { design: parsed, issues } = design();
    asserts.assertEquals(issues, []);
    asserts.assertEquals(parsed?.entities[0]?.key, 'Users');
  });

  it('refuses input that is not an object, with no design', () => {
    for (const input of [null, [], 'x', 3]) {
      const r = parseDesign(input);
      asserts.assertEquals(r.design, undefined);
      asserts.assert(r.issues.length > 0);
    }
  });

  it('reports unknown keys at every level, by name', () => {
    const { design: parsed, issues } = design((d) => {
      d.extra = 1;
      users(d).colour = 'red';
      column(d).size = 3;
    });
    asserts.assertEquals(parsed, undefined);
    asserts.assertEquals(at(issues, 'extra'), ['is not a known key']);
    asserts.assertEquals(at(issues, 'entities.Users.colour'), [
      'is not a known key',
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.columns.email.size'), [
      'is not a known key',
    ]);
  });

  it("reports a missing factory parameter at the column's path", () => {
    const { issues } = design((d) => delete column(d).length);
    asserts.assertEquals(at(issues, 'entities.Users.columns.email.length'), [
      'is required',
    ]);
  });

  it('reports a missing pk, an empty columns list and a wrong format', () => {
    const { issues } = design((d) => {
      d.format = 2;
      delete users(d).pk;
      users(d).columns = [];
    });
    asserts.assertEquals(at(issues, 'entities.Users.pk'), ['is required']);
    asserts.assertEquals(at(issues, 'entities.Users.columns').length, 1);
    asserts.assertEquals(at(issues, 'format').length, 1);
  });

  it('puts a bad list item in the message, never in the path', () => {
    const { issues } = design((d) => (users(d).pk = ['id', 3]));
    const [message] = at(issues, 'entities.Users.pk');
    asserts.assertMatch(message!, /^item 2: /);
    asserts.assert(issues.every((i) => !/\.\d/.test(i.path)));
  });

  it('names the known factories when use is unknown', () => {
    const { issues } = design((d) => (column(d).use = 'string'));
    const [message] = at(issues, 'entities.Users.columns.email.use');
    asserts.assertMatch(
      message!,
      /'string' is not a Column factory; known: varchar, char/,
    );
  });

  it('refuses hash without encrypt, and the flags the catalogue refuses', () => {
    const { issues } = design((d) => {
      column(d).hash = true;
      (users(d).columns as Json[]).push(
        { name: 'role', use: 'enum', values: ['a'], guard: { code: 'g' } },
        {
          name: 'doc',
          use: 'json',
          schema: { code: 's' },
          guard: { code: 'g' },
        },
        { name: 'both', use: 'json', schema: { code: 's' }, shape: '{}' },
        { name: 'pic', use: 'blob', encrypt: true },
      );
    });
    asserts.assertEquals(at(issues, 'entities.Users.columns.email.hash'), [
      'needs encrypt: true',
    ]);
    asserts.assertEquals(
      at(issues, 'entities.Users.columns.role.guard').length,
      1,
    );
    asserts.assertEquals(
      at(issues, 'entities.Users.columns.doc.guard').length,
      1,
    );
    asserts.assertEquals(at(issues, 'entities.Users.columns.both.shape'), [
      'give schema or shape, not both',
    ]);
    asserts.assertEquals(
      at(issues, 'entities.Users.columns.pic.encrypt').length,
      1,
    );
  });

  it('counts a boolean flag set to false as unset', () => {
    const { issues } = design((d) => (column(d).hash = false));
    asserts.assertEquals(issues, []);
  });

  it('takes exactly one default form, each well formed', () => {
    const bad: [unknown, string, RegExp][] = [
      [{ value: 1, code: 'x' }, 'default', /found value, code/],
      [{}, 'default', /exactly one of/],
      ['x', 'default', /one default form/],
      [{ value: null }, 'default.value', /cannot be null/],
      [{ bigint: '1.5' }, 'default.bigint', /whole number/],
      [{ date: 'soon' }, 'default.date', /ISO-8601/],
      [{ value: 'a', args: [] }, 'default.args', /not a known key/],
      [{ expression: '' }, 'default.expression', /non-empty/],
    ];
    for (const [value, path, message] of bad) {
      const { issues } = design((d) => (column(d).default = value));
      const [found] = at(issues, `entities.Users.columns.email.${path}`);
      asserts.assertMatch(found ?? '(none)', message, JSON.stringify(value));
    }
    const { issues } = design((d) =>
      column(d).default = { expression: 'NOW', args: { unit: 's' } }
    );
    asserts.assertEquals(issues, []);
  });

  it('checks enum values: one kind, or bigint text', () => {
    const cases: [unknown, string][] = [
      [['a', 1], 'entities.Users.columns.role.values'],
      [{ bigint: ['1', 'x'] }, 'entities.Users.columns.role.values.bigint'],
      [{ big: [] }, 'entities.Users.columns.role.values.big'],
    ];
    for (const [values, path] of cases) {
      const { issues } = design((d) =>
        (users(d).columns as Json[]).push({ name: 'role', use: 'enum', values })
      );
      asserts.assertEquals(at(issues, path).length, 1, JSON.stringify(values));
    }
  });

  it('refuses the table-only flags and preset defaults on a VIEW', () => {
    const { issues } = parseDesign({
      format: 1,
      name: 'App',
      entities: [{
        key: 'Recent',
        name: 'recent',
        type: 'VIEW',
        query: { type: 'SELECT', table: 'users' },
        columns: [
          { name: 'id', use: 'ulid' },
          { name: 'n', use: 'integer', default: { value: 1 } },
        ],
        fk: [{
          alias: 'U',
          model: 'Users',
          on: { id: 'id' },
          onDelete: 'CASCADE',
        }],
        hooks: { beforeInsert: { code: 'x' } },
      }],
    });
    asserts.assertEquals(
      at(issues, 'entities.Recent.columns.id.use').length,
      1,
    );
    asserts.assertEquals(at(issues, 'entities.Recent.columns.n.default'), [
      'is refused on a VIEW column',
    ]);
    asserts.assertEquals(at(issues, 'entities.Recent.fk.U.onDelete'), [
      'is not a known key',
    ]);
    asserts.assertEquals(at(issues, 'entities.Recent.hooks.beforeInsert'), [
      'is not a known key',
    ]);
  });

  it('refuses a query that is neither an object nor a snippet', () => {
    const { issues } = parseDesign({
      format: 1,
      name: 'App',
      entities: [
        {
          key: 'A',
          name: 'a',
          type: 'QUERY',
          query: 'SELECT 1',
          columns: [{ name: 'x', use: 'integer' }],
        },
        {
          key: 'B',
          name: 'b',
          type: 'QUERY',
          query: { code: '' },
          columns: [{ name: 'x', use: 'integer' }],
        },
      ],
    });
    asserts.assertEquals(at(issues, 'entities.A.query').length, 1);
    asserts.assertEquals(at(issues, 'entities.B.query.code'), [
      'must not be empty',
    ]);
  });

  it("refuses '__proto__' as a column name, and as an fk alias", () => {
    const input = JSON.parse(`{
      "format": 1, "name": "App",
      "entities": [{
        "key": "Users", "name": "users", "pk": ["id"],
        "columns": [
          { "name": "id", "use": "integer" },
          { "name": "__proto__", "use": "integer" }
        ],
        "fk": [{ "alias": "__proto__", "model": "Users", "on": { "id": "id" } }]
      }]
    }`);
    const { design: parsed, issues } = parseDesign(input);
    asserts.assertEquals(parsed, undefined);
    asserts.assertEquals(at(issues, 'entities.Users.columns.__proto__'), [
      "'__proto__' cannot be a column name",
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.fk.__proto__'), [
      "'__proto__' cannot be a foreign key name",
    ]);
  });

  it('refuses entity keys that repeat ignoring case, or are reserved', () => {
    const entity = (key: string) => ({
      key,
      name: key.toLowerCase(),
      columns: [{ name: 'id', use: 'integer' }],
      pk: ['id'],
    });
    const { issues } = parseDesign({
      format: 1,
      name: 'Billing',
      entities: [
        'Users',
        'USERS',
        'Con',
        'Lpt3',
        'Column',
        'BillingSchema',
        'Mod',
      ]
        .map(entity),
    });
    asserts.assertMatch(at(issues, 'entities.USERS')[0]!, /ignoring case/);
    for (const key of ['Con', 'Lpt3', 'Column', 'BillingSchema', 'Mod']) {
      asserts.assertEquals(at(issues, `entities.${key}.key`), [
        `'${key}' is reserved; choose another key`,
      ]);
    }
    asserts.assertEquals(at(issues, 'entities.Users.key'), []);
  });

  it('holds entity keys and the schema name to the identifier pattern', () => {
    const { issues } = design((d) => {
      d.name = 'app';
      users(d).key = 'users_table';
    });
    asserts.assertEquals(at(issues, 'name').length, 1);
    asserts.assertEquals(at(issues, 'entities.users_table.key').length, 1);
  });

  it('refuses repeated column, fk, index and unique names, and unnamed ones', () => {
    const { issues } = design((d) => {
      (users(d).columns as Json[]).push({ name: 'email', use: 'text' }, {
        use: 'text',
      });
      users(d).index = [
        { name: 'i', columns: ['email'] },
        { name: 'i', columns: ['id'] },
        { columns: ['id'] },
      ];
      users(d).fk = [
        { alias: 'A', model: 'Users', on: { id: 'id' } },
        { alias: 'A', model: 'Users', on: { id: 'id' } },
      ];
    });
    asserts.assertEquals(at(issues, 'entities.Users.columns.email'), [
      "repeats the column name 'email'",
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.columns'), [
      'column 4 has no name',
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.index.i'), [
      "repeats the index name 'i'",
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.index'), [
      'index 3 has no name',
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.fk.A'), [
      "repeats the foreign key name 'A'",
    ]);
  });

  it('reports an entity without a key by its position', () => {
    const { issues } = design((d) => d.entities.push({ name: 'x' }));
    asserts.assertEquals(at(issues, 'entities'), ['entity 2 has no key']);
  });

  it('validates temporal, audit and its AuditPK column, hooks and cache', () => {
    const { issues } = design((d) => {
      users(d).temporal = { key: ['email'], when: 1 };
      users(d).audit = {
        name: 'UserAudit',
        AuditPK: { use: 'bigint', name: 'v' },
      };
      users(d).hooks = { beforeInsert: { code: 'x', extra: 1 } };
      users(d).cache = { minutes: 5, slide: true };
    });
    asserts.assertEquals(at(issues, 'entities.Users.temporal.when'), [
      'is not a known key',
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.audit.AuditPK.name'), [
      'is not a known key',
    ]);
    asserts.assertEquals(
      at(issues, 'entities.Users.hooks.beforeInsert.extra'),
      [
        'is not a known key',
      ],
    );
    asserts.assertEquals(at(issues, 'entities.Users.cache.slide'), [
      'is not a known key',
    ]);
    const more = design((d) => {
      users(d).audit = { name: 'UserAudit', AuditPK: 3 };
      users(d).cache = 'often';
    }).issues;
    asserts.assertEquals(at(more, 'entities.Users.audit.AuditPK'), [
      'must be a column object',
    ]);
    asserts.assertEquals(at(more, 'entities.Users.cache').length, 1);
  });

  it('holds imports to identifiers and at least one binding', () => {
    const { issues } = design((d) =>
      users(d).imports = [
        { from: 'x' },
        { from: 'y', names: ['a'], namespace: 'Y' },
        { from: 'z', default: 'not valid' },
      ]
    );
    asserts.assertEquals(at(issues, 'entities.Users.imports'), [
      'import 1 binds nothing: give names, default or namespace',
      'import 2: namespace cannot be combined with names',
      "import 3: 'not valid' is not an identifier",
    ]);
  });

  it('validates layout, and warns on a key no entity has without failing', () => {
    const bad = design((d) => (d.layout = { Users: { x: 1 } })).issues;
    asserts.assertEquals(at(bad, 'layout.Users.y'), ['is required']);
    const { design: parsed, issues } = design((d) =>
      d.layout = { Users: { x: 1, y: 2 }, Gone: { x: 0, y: 0 } }
    );
    asserts.assertExists(parsed);
    asserts.assertEquals(issues, [{
      path: 'layout.Gone',
      message: 'names no entity of the design',
      severity: 'warning',
    }]);
  });
});
