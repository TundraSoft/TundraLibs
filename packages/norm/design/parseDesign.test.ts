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
      [{ date: 'soon' }, 'default.date', /date text/],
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
      "import 3: 'not valid' is not a name an import can bind",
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

  it('takes only canonical integers as bigint text', () => {
    const { issues } = design((d) => {
      (users(d).columns as Json[]).push(
        { name: 'b', use: 'bigint', default: { bigint: '007' } },
        { name: 'z', use: 'bigint', default: { bigint: '-0' } },
        { name: 'e', use: 'enum', values: { bigint: ['01', '2'] } },
      );
      users(d).audit = {
        name: 'UserAudit',
        AuditPK: { use: 'bigint', default: { bigint: '007' } },
      };
    });
    for (
      const path of [
        'entities.Users.columns.b.default.bigint',
        'entities.Users.columns.z.default.bigint',
        'entities.Users.columns.e.values.bigint',
        'entities.Users.audit.AuditPK.default.bigint',
      ]
    ) asserts.assertEquals(at(issues, path).length, 1, path);
    const ok = design((d) =>
      (users(d).columns as Json[]).push(
        { name: 'b', use: 'bigint', default: { bigint: '0' } },
        { name: 'n', use: 'bigint', default: { bigint: '-120' } },
      )
    );
    asserts.assertEquals(ok.issues, []);
  });

  it('reserves Date as an entity key: the generated file writes new Date()', () => {
    const { issues } = design((d) => (users(d).key = 'Date'));
    asserts.assertEquals(at(issues, 'entities.Date.key'), [
      "'Date' is reserved; choose another key",
    ]);
  });

  it('refuses import bindings a module cannot hold or the file already uses', () => {
    const { issues } = design((d) =>
      users(d).imports = [
        { from: 'a', names: ['class', 'await', 'let', 'static', 'yield'] },
        { from: 'b', default: 'default' },
        { from: 'c', names: ['Column', 'Entity', 'Users', 'Date'] },
        { from: 'd', names: ['x'] },
        { from: 'e', names: ['x'] },
        { from: 'f', default: 'D', names: ['y'], typeOnly: true },
        { from: 'g', default: 'G', namespace: 'H', typeOnly: true },
      ]
    );
    const messages = at(issues, 'entities.Users.imports');
    for (
      const word of ['class', 'await', 'let', 'static', 'yield', 'default']
    ) {
      asserts.assert(
        messages.some((m) => m.includes(`'${word}' is not a name`)),
        word,
      );
    }
    for (const name of ['Column', 'Entity', 'Users', 'Date']) {
      asserts.assert(
        messages.includes(
          `import 3: '${name}' is a name the generated file uses`,
        ),
        name,
      );
    }
    asserts.assert(
      messages.includes("import 5: 'x' is already bound by another import"),
    );
    for (const i of [6, 7]) {
      asserts.assert(
        messages.includes(
          `import ${i}: a type-only import binds a default or the rest, not both`,
        ),
        String(i),
      );
    }
    const ok = design((d) =>
      users(d).imports = [
        { from: 'a', default: 'A', names: ['b'] },
        { from: 'c', names: ['T'], typeOnly: true },
      ]
    );
    asserts.assertEquals(ok.issues, []);
  });

  it('refuses a literal default whose form or type the column cannot take', () => {
    const cases: [Json, string][] = [
      [{ use: 'varchar', length: 9, default: { value: 5 } }, 'default.value'],
      [{ use: 'varchar', length: 9, default: { bigint: '5' } }, 'default'],
      [
        {
          use: 'varchar',
          length: 9,
          default: { date: '2024-01-01T00:00:00Z' },
        },
        'default',
      ],
      [{ use: 'time', default: { value: 9 } }, 'default.value'],
      [{ use: 'integer', default: { value: '5' } }, 'default.value'],
      [{ use: 'integer', default: { bigint: '5' } }, 'default'],
      [{ use: 'bit', default: { value: true } }, 'default.value'],
      [{ use: 'bigint', default: { value: 5 } }, 'default'],
      [{ use: 'boolean', default: { value: 1 } }, 'default.value'],
      [
        { use: 'timestamp', default: { value: '2024-01-01T00:00:00Z' } },
        'default',
      ],
      [{ use: 'json', default: { value: [1] } }, 'default.value'],
      [{ use: 'blob', default: { value: 'x' } }, 'default'],
      [
        { use: 'enum', values: ['a', 'b'], default: { value: 'c' } },
        'default.value',
      ],
      [
        { use: 'enum', values: [1, 2], default: { value: '1' } },
        'default.value',
      ],
      [
        { use: 'enum', values: { bigint: ['1'] }, default: { value: 1 } },
        'default',
      ],
      [
        { use: 'enum', values: { bigint: ['1'] }, default: { bigint: '2' } },
        'default.bigint',
      ],
      [
        { use: 'integer', defaultOnUpdate: { value: 'now' } },
        'defaultOnUpdate.value',
      ],
    ];
    for (const [col, path] of cases) {
      const { issues } = design((d) =>
        (users(d).columns as Json[]).push({ name: 'c', ...col })
      );
      asserts.assertEquals(
        at(issues, `entities.Users.columns.c.${path}`).length,
        1,
        JSON.stringify(col),
      );
    }
  });

  it('takes date text only with seconds, a zone, and a day that exists', () => {
    const bad = [
      'x 2024',
      '1',
      '2024-02-30T00:00:00Z',
      '2023-02-29T00:00:00Z',
      '2024-01-01T00:00:00',
      '2024-01-01',
      '2024-01-01T24:00:00Z',
      '2024-01-01T00:00:00+5:30',
    ];
    for (const date of bad) {
      const { issues } = design((d) =>
        (users(d).columns as Json[]).push({
          name: 'd',
          use: 'date',
          default: { date },
        })
      );
      asserts.assertEquals(
        at(issues, 'entities.Users.columns.d.default.date').length,
        1,
        date,
      );
    }
    for (
      const date of ['2024-02-29T00:00:00Z', '2024-01-01T09:30:00.123+05:30']
    ) {
      const { issues } = design((d) =>
        (users(d).columns as Json[]).push({
          name: 'd',
          use: 'date',
          default: { date },
        })
      );
      asserts.assertEquals(issues, [], date);
    }
    const sentinels = design((d) => {
      users(d).temporal = { key: ['email'], sentinel: '9999-12-31' };
      users(d).audit = { name: 'UserAudit', sentinel: 'never' };
    }).issues;
    asserts.assertEquals(
      at(sentinels, 'entities.Users.temporal.sentinel').length,
      1,
    );
    asserts.assertEquals(
      at(sentinels, 'entities.Users.audit.sentinel').length,
      1,
    );
  });

  it('returns an issue, and never throws, for a value that cannot become text', () => {
    const odd = { toString: 1 };
    const edits: ((d: Json & { entities: Json[] }) => void)[] = [
      (d) => (d.name = odd),
      (d) => (d.format = odd),
      (d) => (users(d).key = odd),
      (d) => (users(d).type = odd),
      (d) => (users(d).name = odd),
      (d) => (column(d).name = odd),
      (d) => (column(d).use = odd),
      (d) => (column(d).length = odd),
      (d) => (column(d).default = { value: odd }),
      (d) => (users(d).pk = [odd]),
      (d) => (users(d).fk = [{ alias: odd }]),
      (d) => (users(d).index = [{ name: 'i', columns: [odd] }]),
      (d) => (users(d).imports = [{ from: odd, names: ['a'] }]),
      (d) => (d.layout = { [String('Users')]: odd }),
    ];
    for (const edit of edits) {
      const r = design(edit);
      asserts.assert(r.issues.length > 0, edit.toString());
    }
  });

  it('refuses a JSON value nested deeper than 64 levels, without overflowing', () => {
    const nest = (depth: number): unknown => {
      let v: unknown = 1;
      for (let i = 0; i < depth; i++) v = { a: v };
      return v;
    };
    const deep = nest(10_000);
    const { design: parsed, issues } = design((d) => {
      (users(d).columns as Json[]).push(
        { name: 'j', use: 'json', default: { value: deep } },
        {
          name: 't',
          use: 'timestamp',
          default: { expression: 'NOW', args: deep },
        },
      );
    });
    asserts.assertEquals(parsed, undefined);
    asserts.assertEquals(at(issues, 'entities.Users.columns.j.default.value'), [
      'nests deeper than 64 levels',
    ]);
    asserts.assertEquals(at(issues, 'entities.Users.columns.t.default.args'), [
      'nests deeper than 64 levels',
    ]);
    const query = parseDesign({
      format: 1,
      name: 'App',
      entities: [{
        key: 'Q',
        name: 'q',
        type: 'QUERY',
        query: { type: 'SELECT', table: 'x', filters: deep },
        columns: [{ name: 'x', use: 'integer' }],
      }],
    });
    asserts.assertEquals(at(query.issues, 'entities.Q.query'), [
      'nests deeper than 64 levels',
    ]);
    const edge = (depth: number) =>
      design((d) =>
        (users(d).columns as Json[]).push({
          name: 'j',
          use: 'json',
          default: { value: nest(depth) },
        })
      ).issues;
    asserts.assertEquals(edge(64), []);
    asserts.assertEquals(edge(65).length, 1);
  });

  it("refuses '__proto__' wherever a column is named", () => {
    const { issues } = design((d) => {
      users(d).pk = ['id', '__proto__'];
      users(d).insert = ['__proto__'];
      users(d).update = ['__proto__'];
      users(d).index = [{ name: 'i', columns: ['__proto__'] }];
      users(d).unique = [{ name: 'u', columns: ['__proto__'] }];
      users(d).temporal = {
        key: ['__proto__'],
        EffectiveFromColumn: '__proto__',
      };
      users(d).audit = { name: 'UserAudit', asOfColumn: '__proto__' };
      users(d).fk = [{ alias: 'Me', model: 'Users', on: { id: '__proto__' } }];
      column(d).renamedFrom = '__proto__';
      (users(d).columns as Json[]).push({
        name: 'm',
        use: 'mask',
        source: '__proto__',
        fn: { code: 'f' },
      });
    });
    for (
      const path of [
        'pk',
        'insert',
        'update',
        'index.i.columns',
        'unique.u.columns',
        'temporal.key',
        'temporal.EffectiveFromColumn',
        'audit.asOfColumn',
        'fk.Me.on',
        'columns.email.renamedFrom',
        'columns.m.source',
      ]
    ) {
      asserts.assertEquals(at(issues, `entities.Users.${path}`), [
        "'__proto__' cannot name a column",
      ], path);
    }
  });

  it('caps an entity key at 64 characters', () => {
    const key = (n: number) => `K${'a'.repeat(n - 1)}`;
    asserts.assertEquals(
      at(
        design((d) => (users(d).key = key(65))).issues,
        `entities.${key(65)}.key`,
      ),
      ['must be at most 64 characters'],
    );
    asserts.assertEquals(design((d) => (users(d).key = key(64))).issues, []);
  });
});
