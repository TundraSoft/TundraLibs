/**
 * @fileoverview Tests for the page's pure design logic (client/model.js):
 * entity and column add, remove, reorder, the rename and delete
 * consistency rules, flag states, layout, and an edit session the real
 * `parseDesign` and `checkDesign` accept.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { checkDesign, parseDesign } from '../../design/mod.ts';
import { designerCatalogue } from './catalogue.ts';
import * as m from './client/model.js';

/** The catalogue as the page receives it: through JSON. */
const CATALOGUE = JSON.parse(JSON.stringify(designerCatalogue()));

// deno-lint-ignore no-explicit-any
type Any = any;

const SHOP: Any = {
  format: 1,
  name: 'Shop',
  entities: [
    {
      key: 'Users',
      name: 'users',
      columns: [
        { name: 'id', use: 'integer' },
        {
          name: 'email',
          use: 'varchar',
          length: 120,
          encrypt: true,
          hash: true,
        },
        {
          name: 'last4',
          use: 'mask',
          source: 'email',
          fn: { code: '(v: string) => v.slice(-4)' },
        },
      ],
      pk: ['id'],
      unique: [{ name: 'users_email_uq', columns: ['email_hash'] }],
      index: [{ name: 'users_idx', columns: ['email', 'id'] }],
      insert: ['email'],
      update: ['email'],
    },
    {
      key: 'Orders',
      name: 'orders',
      columns: [
        { name: 'id', use: 'integer' },
        { name: 'userId', use: 'integer' },
        { name: 'note', use: 'text', nullable: true },
      ],
      pk: ['id'],
      fk: [{
        alias: 'user',
        model: 'Users',
        on: { userId: 'id' },
        onDelete: 'CASCADE',
      }],
      temporal: { key: ['id', 'userId'] },
    },
  ],
  layout: { Users: { x: 10, y: 20 }, Orders: { x: 400, y: 20 } },
};

const entity = (d: Any, key: string): Any => m.findEntity(d, key);

describe('model: entities', () => {
  it('adds a TABLE, VIEW and QUERY with fresh keys that parseDesign accepts', () => {
    let d: Any = m.emptyDesign();
    for (const type of ['TABLE', 'TABLE', 'VIEW', 'QUERY']) {
      d = m.addEntity(d, type, CATALOGUE).design;
    }
    asserts.assertEquals(d.entities.map((e: Any) => e.key), [
      'Table1',
      'Table2',
      'View1',
      'Query1',
    ]);
    asserts.assertEquals(entity(d, 'Table1').pk, ['id']);
    asserts.assertEquals(entity(d, 'View1').type, 'VIEW');
    asserts.assertEquals(entity(d, 'Query1').query.type, 'SELECT');
    asserts.assertEquals(parseDesign(d).design !== undefined, true);
  });

  it('removing an entity drops the foreign keys that target it and its layout', () => {
    const d = m.removeEntity(SHOP, 'Users');
    asserts.assertEquals(d.entities.map((e: Any) => e.key), ['Orders']);
    asserts.assertEquals(entity(d, 'Orders').fk, undefined);
    asserts.assertEquals(d.layout, { Orders: { x: 400, y: 20 } });
    asserts.assertEquals(SHOP.entities.length, 2, 'the input is left alone');
    const last = m.removeEntity(m.removeEntity(SHOP, 'Users'), 'Orders');
    asserts.assertEquals(last.layout, undefined);
  });

  it('renaming an entity renames the foreign keys that target it and its layout', () => {
    const d = m.renameEntity(SHOP, 'Users', 'Members');
    asserts.assertEquals(entity(d, 'Members').name, 'users');
    asserts.assertEquals(entity(d, 'Orders').fk[0].model, 'Members');
    asserts.assertEquals(d.layout.Members, { x: 10, y: 20 });
    asserts.assertEquals(d.layout.Users, undefined);
    asserts.assertStrictEquals(m.renameEntity(SHOP, 'Users', 'Users'), SHOP);
  });

  it('moves an entity in the list, and ignores a move past either end', () => {
    asserts.assertEquals(
      m.moveEntity(SHOP, 'Orders', -1).entities.map((e: Any) => e.key),
      ['Orders', 'Users'],
    );
    asserts.assertEquals(
      m.moveEntity(SHOP, 'Orders', 1).entities.map((e: Any) => e.key),
      ['Users', 'Orders'],
    );
  });

  it('changing the kind drops what the new kind cannot hold', () => {
    const view = entity(
      m.setEntityType(
        m.editEntity(SHOP, 'Orders', (e: Any) => {
          e.hooks = {
            afterRead: { code: 'r => r' },
            beforeInsert: { code: 'r => r' },
          };
        }),
        'Orders',
        'VIEW',
      ),
      'Orders',
    );
    asserts.assertEquals(view.type, 'VIEW');
    for (const k of ['pk', 'temporal']) {
      asserts.assertEquals(view[k], undefined, k);
    }
    asserts.assertEquals(view.fk[0].onDelete, undefined);
    asserts.assertEquals(view.hooks, { afterRead: { code: 'r => r' } });
    asserts.assertEquals(view.query, {
      type: 'SELECT',
      table: '',
      projection: {},
    });

    asserts.assertEquals(
      m.droppedKeys(
        entity(SHOP, 'Orders'),
        entity(m.setEntityType(SHOP, 'Orders', 'VIEW'), 'Orders'),
      ),
      ['pk', 'temporal', 'foreign-key actions'],
    );
    const asView = m.setEntityType(SHOP, 'Orders', 'VIEW');
    asserts.assertEquals(
      m.droppedKeys(
        entity(asView, 'Orders'),
        entity(m.setEntityType(asView, 'Orders', 'TABLE'), 'Orders'),
      ),
      ['query'],
    );
    const query = entity(m.setEntityType(SHOP, 'Orders', 'QUERY'), 'Orders');
    asserts.assertEquals(query.fk, undefined);
    const table = entity(
      m.setEntityType(
        m.setEntityType(SHOP, 'Orders', 'QUERY'),
        'Orders',
        'TABLE',
      ),
      'Orders',
    );
    asserts.assertEquals(table.type, undefined);
    asserts.assertEquals(table.pk, ['id']);
    asserts.assertEquals(table.query, undefined);
  });
});

describe('model: columns', () => {
  it('adds, moves and keeps names unique', () => {
    let d = m.addColumn(SHOP, 'Orders', CATALOGUE).design;
    const added = m.addColumn(d, 'Orders', CATALOGUE);
    d = added.design;
    asserts.assertEquals(added.name, 'column2');
    asserts.assertEquals(entity(d, 'Orders').columns.at(-1).use, 'varchar');
    d = m.moveColumn(d, 'Orders', 'column2', -3);
    asserts.assertStrictEquals(
      m.moveColumn(d, 'Orders', 'id', -1).entities[1].columns[0].name,
      'id',
      'a move past the start does nothing',
    );
    asserts.assertEquals(
      entity(d, 'Orders').columns.map((c: Any) => c.name),
      ['id', 'column2', 'userId', 'note', 'column1'],
    );
  });

  it('renaming a column renames every reference to it', () => {
    let d = m.renameColumn(SHOP, 'Users', 'email', 'mail');
    const users = entity(d, 'Users');
    asserts.assertEquals(users.columns[1].name, 'mail');
    asserts.assertEquals(users.columns[2].source, 'mail');
    asserts.assertEquals(users.unique[0].columns, ['mail_hash']);
    asserts.assertEquals(users.index[0].columns, ['mail', 'id']);
    asserts.assertEquals([users.insert, users.update], [['mail'], ['mail']]);

    d = m.renameColumn(SHOP, 'Users', 'id', 'uid');
    asserts.assertEquals(entity(d, 'Users').pk, ['uid']);
    asserts.assertEquals(entity(d, 'Orders').fk[0].on, { userId: 'uid' });

    d = m.renameColumn(SHOP, 'Orders', 'userId', 'owner');
    asserts.assertEquals(entity(d, 'Orders').fk[0].on, { owner: 'id' });
    asserts.assertEquals(entity(d, 'Orders').temporal.key, ['id', 'owner']);
    asserts.assertStrictEquals(m.renameColumn(SHOP, 'Users', 'id', 'id'), SHOP);
    asserts.assertStrictEquals(m.renameColumn(SHOP, 'Nope', 'id', 'x'), SHOP);
  });

  it('removing a column drops its key, index and foreign-key entries', () => {
    let d = m.removeColumn(SHOP, 'Users', 'email');
    const users = entity(d, 'Users');
    asserts.assertEquals(users.unique, undefined, 'the index left empty goes');
    asserts.assertEquals(users.index[0].columns, ['id']);
    asserts.assertEquals([users.insert, users.update], [[], []]);
    asserts.assertEquals(
      users.columns[1].source,
      'email',
      'left for the check',
    );

    d = m.removeColumn(SHOP, 'Users', 'id');
    asserts.assertEquals(entity(d, 'Users').pk, []);
    asserts.assertEquals(
      entity(d, 'Orders').fk,
      undefined,
      'pairs on the target side',
    );

    d = m.removeColumn(SHOP, 'Orders', 'userId');
    asserts.assertEquals(
      entity(d, 'Orders').fk,
      undefined,
      'pairs on the local side',
    );
    asserts.assertEquals(entity(d, 'Orders').temporal.key, ['id']);
  });

  it('lists <col>_hash as a key column only for an encrypted, hashed column', () => {
    asserts.assertEquals(m.keyColumnChoices(entity(SHOP, 'Users')), [
      'id',
      'email',
      'email_hash',
      'last4',
    ]);
  });

  it('leaves a real column named <col>_hash alone on rename and remove', () => {
    const plain = {
      format: 1,
      name: 'App',
      entities: [{
        key: 'T',
        name: 't',
        columns: [
          { name: 'x', use: 'varchar', length: 9 },
          { name: 'x_hash', use: 'varchar', length: 9 },
        ],
        pk: ['x_hash'],
        unique: [{ name: 't_x', columns: ['x_hash'] }],
      }],
    };
    asserts.assertEquals(m.keyColumnChoices(plain.entities[0]), [
      'x',
      'x_hash',
    ]);
    const renamed = entity(m.renameColumn(plain, 'T', 'x', 'y'), 'T');
    asserts.assertEquals(renamed.unique[0].columns, ['x_hash']);
    const removed = entity(m.removeColumn(plain, 'T', 'x'), 'T');
    asserts.assertEquals(removed.pk, ['x_hash']);
    asserts.assertEquals(removed.unique, [{
      name: 't_x',
      columns: ['x_hash'],
    }]);
    // An encrypted, hashed `x` still has no sibling while `x_hash` is real.
    const hashed = m.editColumn(
      plain,
      'T',
      'x',
      (c: Any) => Object.assign(c, { encrypt: true, hash: true }),
    );
    asserts.assertEquals(m.hashSiblingOf(entity(hashed, 'T'), 'x'), undefined);
  });

  it('says which flags a column may set, and why not', () => {
    const states = (col: Any, kind = 'TABLE') =>
      Object.fromEntries(
        m.flagStates(CATALOGUE, col, kind).map((f: Any) => [f.name, f]),
      );
    const mask = states({
      name: 'x',
      use: 'mask',
      source: 'a',
      fn: { code: 'f' },
    });
    asserts.assertEquals(mask.encrypt.allowed, false);
    asserts.assertEquals(
      mask.encrypt.reason,
      'a mask is computed and never stored',
    );
    const plain = states({ name: 'x', use: 'varchar' });
    asserts.assertEquals(plain.hash.allowed, false);
    asserts.assertEquals(plain.hash.reason, 'needs encrypt');
    asserts.assertEquals(
      states({ name: 'x', use: 'varchar', encrypt: true }).hash.allowed,
      true,
    );
    asserts.assertEquals(plain.default.allowed, true);
    asserts.assertEquals(
      states({ name: 'x', use: 'varchar' }, 'VIEW').default.reason,
      'not on a VIEW column',
    );
    const json = states({ name: 'x', use: 'json', schema: { code: 'S' } });
    asserts.assertEquals(json.guard.allowed, false, 'a form adds refusals');
  });

  it('changing the type keeps shared params, prefills required ones and drops refused flags', () => {
    let d = m.setColumnType(SHOP, 'Users', 'email', 'char', CATALOGUE);
    asserts.assertEquals(entity(d, 'Users').columns[1], {
      name: 'email',
      use: 'char',
      length: 120,
      encrypt: true,
      hash: true,
    });
    d = m.setColumnType(SHOP, 'Users', 'email', 'mask', CATALOGUE);
    const mask = entity(d, 'Users').columns[1];
    asserts.assertEquals(mask.encrypt, undefined);
    asserts.assertEquals(mask.hash, undefined);
    asserts.assertEquals(
      typeof mask.fn.code,
      'string',
      'code params hold { code }',
    );
    asserts.assertEquals(typeof mask.source, 'string');
    asserts.assertStrictEquals(
      m.setColumnType(SHOP, 'Users', 'email', 'nope', CATALOGUE),
      SHOP,
    );
  });
});

describe('model: defaults', () => {
  const columns: Any[] = [
    { name: 'a', use: 'varchar', length: 10 },
    { name: 'b', use: 'integer' },
    { name: 'c', use: 'bigint' },
    { name: 'd', use: 'timestamp' },
    { name: 'e', use: 'boolean' },
    { name: 'f', use: 'json' },
    { name: 'g', use: 'enum', values: ['on', 'off'] },
    { name: 'h', use: 'enum', values: { bigint: ['1', '2'] } },
    { name: 'i', use: 'time' },
  ];

  it('offers each column the literal form its value kind takes, then expression and code', () => {
    const forms = (col: Any) => m.defaultFormsFor(CATALOGUE, col);
    asserts.assertEquals(forms(columns[0]), ['value', 'expression', 'code']);
    asserts.assertEquals(forms(columns[2]), ['bigint', 'expression', 'code']);
    asserts.assertEquals(forms(columns[3]), ['date', 'expression', 'code']);
    asserts.assertEquals(forms(columns[7]), ['bigint', 'expression', 'code']);
    asserts.assertEquals(forms({ name: 'x', use: 'blob' }), [
      'expression',
      'code',
    ]);
  });

  it('starts every offered form with a default parseDesign accepts', () => {
    for (const col of columns) {
      for (const form of m.defaultFormsFor(CATALOGUE, col)) {
        const design = {
          format: 1,
          name: 'Shop',
          entities: [{
            key: 'Items',
            name: 'items',
            columns: [
              { name: 'id', use: 'integer' },
              { ...col, default: m.blankDefault(CATALOGUE, col, form) },
            ],
            pk: ['id'],
          }],
        };
        asserts.assertEquals(
          [col.use, form, parseDesign(design).issues],
          [col.use, form, []],
        );
      }
    }
  });

  it('reads typed text as the value the column takes, keeping text that does not convert', () => {
    const read = (col: Any, text: string) =>
      m.literalFromText(CATALOGUE, col, text);
    asserts.assertStrictEquals(read(columns[1], '42'), 42);
    asserts.assertStrictEquals(read(columns[1], 'x'), 'x');
    asserts.assertStrictEquals(read(columns[0], '42'), '42');
    asserts.assertStrictEquals(read(columns[4], 'true'), true);
    asserts.assertEquals(read(columns[5], '{"a":1}'), { a: 1 });
    asserts.assertStrictEquals(read(columns[5], '{'), '{');
    asserts.assertStrictEquals(
      read({ name: 'x', use: 'enum', values: [1, 2] }, '2'),
      2,
    );
  });
});

describe('model: pick to add', () => {
  it('appends a picked name once, and ignores the empty placeholder value', () => {
    asserts.assertEquals(m.appendName(['id'], 'email'), ['id', 'email']);
    const list = ['id'];
    asserts.assertStrictEquals(m.appendName(list, 'id'), list);
    asserts.assertStrictEquals(m.appendName(list, ''), list);
  });

  it('offers only the names not listed yet, and moves a listed one', () => {
    asserts.assertEquals(
      m.remainingChoices(['id', 'email', 'email_hash'], ['email']),
      ['id', 'email_hash'],
    );
    asserts.assertEquals(m.moveName(['a', 'b', 'c'], 2, -1), ['a', 'c', 'b']);
    asserts.assertEquals(m.moveName(['a', 'b'], 0, -1), ['a', 'b']);
  });
});

describe('model: keys, groups, layout, paths', () => {
  it('adds a foreign key on the target primary key, with a fresh alias', () => {
    let d = m.addForeignKey(SHOP, 'Orders', 'Users');
    asserts.assertEquals(entity(d, 'Orders').fk[1], {
      alias: 'Users',
      model: 'Users',
      on: { id: 'id' },
    });
    d = m.addForeignKey(d, 'Orders', 'Users');
    asserts.assertEquals(entity(d, 'Orders').fk[2].alias, 'Users1');
  });

  it('names a new index or unique constraint after the table', () => {
    let d = m.addIndex(SHOP, 'Orders', 'index');
    d = m.addIndex(d, 'Orders', 'unique');
    asserts.assertEquals(entity(d, 'Orders').index, [{
      name: 'orders_idx1',
      columns: ['id'],
    }]);
    asserts.assertEquals(entity(d, 'Orders').unique, [{
      name: 'orders_uq1',
      columns: ['id'],
    }]);
  });

  it('groups entities by database schema, named schemas first', () => {
    const d = m.editEntity(
      m.editEntity(SHOP, 'Orders', (e: Any) => (e.dbSchema = 'sales')),
      'Users',
      (e: Any) => (e.dbSchema = 'auth'),
    );
    const three = m.addEntity(d, 'TABLE', CATALOGUE).design;
    asserts.assertEquals(m.schemasOf(three), ['auth', 'sales']);
    asserts.assertEquals(
      m.groupBySchema(three).map((
        g: Any,
      ) => [g.schema, g.entities.map((e: Any) => e.key)]),
      [['auth', ['Users']], ['sales', ['Orders']], [m.DEFAULT_GROUP, [
        'Table1',
      ]]],
    );
  });

  it('arranges only unplaced cards, or all with reset, and rounds stored positions', () => {
    const added = m.addEntity(SHOP, 'TABLE', CATALOGUE).design;
    const placed = m.autoArrange(added);
    asserts.assertEquals(placed.layout.Users, { x: 10, y: 20 });
    asserts.assert(placed.layout.Table1 !== undefined);
    const reset = m.autoArrange(added, { reset: true });
    asserts.assertEquals(reset.layout.Users, {
      x: m.CARD.gapX,
      y: m.CARD.gapY,
    });
    asserts.assertEquals(m.setLayout(SHOP, 'Users', 1.6, 2.4).layout.Users, {
      x: 2,
      y: 2,
    });
  });

  it('splits an issue path into its entity and the rest', () => {
    asserts.assertEquals(
      m.parseIssuePath('entities.Users.columns.email.length'),
      {
        entity: 'Users',
        rest: ['columns', 'email', 'length'],
      },
    );
    asserts.assertEquals(m.parseIssuePath('name'), {
      entity: undefined,
      rest: ['name'],
    });
    asserts.assertEquals(m.parseIssuePath(''), { entity: undefined, rest: [] });
  });

  it('tells a design the page can draw from one it cannot', () => {
    asserts.assert(m.isRenderable(SHOP));
    asserts.assertEquals(
      m.isRenderable({ name: 'x', entities: [{ key: 'A' }] }),
      false,
    );
    asserts.assertEquals(m.isRenderable([]), false);
    asserts.assertEquals(m.freshName('Table', ['table1', 'TABLE2']), 'Table3');
  });
});

describe('model: an edit session', () => {
  it('builds a design that parseDesign and checkDesign accept', () => {
    let d: Any = m.emptyDesign();
    let r = m.addEntity(d, 'TABLE', CATALOGUE);
    d = m.renameEntity(r.design, r.key, 'Users');
    d = m.editEntity(d, 'Users', (e: Any) => (e.name = 'users'));
    const col = m.addColumn(d, 'Users', CATALOGUE);
    d = m.renameColumn(col.design, 'Users', col.name, 'email');
    d = m.editColumn(d, 'Users', 'email', (c: Any) => {
      c.length = 120;
      c.encrypt = true;
      c.hash = true;
    });
    d = m.addIndex(d, 'Users', 'unique');
    d = m.editEntity(
      d,
      'Users',
      (e: Any) => (e.unique[0].columns = ['email_hash']),
    );

    r = m.addEntity(d, 'TABLE', CATALOGUE);
    d = m.renameEntity(r.design, r.key, 'Posts');
    d = m.editEntity(d, 'Posts', (e: Any) => (e.name = 'posts'));
    const owner = m.addColumn(d, 'Posts', CATALOGUE);
    d = m.renameColumn(owner.design, 'Posts', owner.name, 'userId');
    d = m.setColumnType(d, 'Posts', 'userId', 'integer', CATALOGUE);
    d = m.addForeignKey(d, 'Posts', 'Users');
    d = m.editEntity(d, 'Posts', (e: Any) => {
      e.fk[0].on = { userId: 'id' };
      e.fk[0].onDelete = 'CASCADE';
    });
    d = m.setLayout(m.autoArrange(d), 'Posts', 300, 40);

    const parsed = parseDesign(JSON.parse(JSON.stringify(d)));
    asserts.assertEquals(parsed.issues, []);
    asserts.assertEquals(checkDesign(parsed.design!), []);
  });
});

describe('model: oneAtATime', () => {
  it('never overlaps runs, passes the previous result, and joins waiters', async () => {
    const started: unknown[] = [];
    const finish: ((v: unknown) => void)[] = [];
    let active = 0;
    let most = 0;
    const run = m.oneAtATime((previous: unknown) => {
      started.push(previous);
      active++;
      most = Math.max(most, active);
      return new Promise((resolve) =>
        finish.push((v) => {
          active--;
          resolve(v);
        })
      );
    });
    const first = run();
    const second = run();
    const third = run();
    asserts.assertStrictEquals(
      second,
      third,
      'a second waiter joins the first',
    );
    await Promise.resolve();
    asserts.assertEquals(started, [undefined]);
    finish[0]('etag-1');
    asserts.assertEquals(await first, 'etag-1');
    await new Promise((r) => setTimeout(r, 0));
    asserts.assertEquals(started, [undefined, 'etag-1']);
    finish[1](false);
    asserts.assertEquals(await second, false);
    asserts.assertEquals(most, 1);
    // Nothing running: the next call is not a waiter.
    const later = run();
    await Promise.resolve();
    asserts.assertEquals(started.at(-1), undefined);
    finish[2](true);
    await later;
  });

  it('passes false to a waiter when the run before it threw', async () => {
    const seen: unknown[] = [];
    let fail = true;
    const run = m.oneAtATime((previous: unknown) => {
      seen.push(previous);
      if (fail) {
        fail = false;
        return Promise.reject(new Error('boom'));
      }
      return Promise.resolve('ok');
    });
    const a = run();
    const b = run();
    await asserts.assertRejects(() => a);
    asserts.assertEquals(await b, 'ok');
    asserts.assertEquals(seen, [undefined, false]);
  });
});

describe('model: enum values text', () => {
  it('reads strings, numbers and bigints, and shows them back', () => {
    asserts.assertEquals(m.parseValues(' admin, member ,'), [
      'admin',
      'member',
    ]);
    asserts.assertEquals(m.parseValues('1, 2.5, -3'), [1, 2.5, -3]);
    asserts.assertEquals(m.parseValues('1n, -2n'), { bigint: ['1', '-2'] });
    asserts.assertEquals(m.parseValues('1n, 2'), ['1n', '2']);
    asserts.assertEquals(m.valuesText({ bigint: ['1', '2'] }), '1n, 2n');
    asserts.assertEquals(m.valuesText([1, 2]), '1, 2');
    asserts.assertEquals(m.valuesText(undefined), '');
  });
});

describe('model: regions a change touches', () => {
  it('a change of value never rebuilds the section it was made in', () => {
    const home: Record<string, string> = {
      'entity-key': 'general',
      'entity-name': 'general',
      'entity-schema': 'general',
      'entity-field': 'general',
      'column-name': 'columns',
      'column-value': 'columns',
      'key-name': 'keys',
      'key-value': 'keys',
    };
    for (const [what, section] of Object.entries(home)) {
      const r = m.regionsFor({ what, i: 0 });
      asserts.assertEquals(r.structural, false, what);
      asserts.assert(!r.sections.includes(section), what);
      asserts.assertEquals(r.row, undefined, what);
    }
    // Options and details hold only fields whose changes show nowhere else.
    asserts.assertEquals(m.regionsFor({ what: 'entity-field' }).sections, []);
    asserts.assertEquals(m.regionsFor({ what: 'column-detail' }).sections, []);
  });

  it('a rename reaches the regions that show the name', () => {
    const key = m.regionsFor({ what: 'entity-key' });
    asserts.assertEquals([key.sidebar, key.diagram], [true, true]);
    asserts.assertEquals(key.sections, ['head', 'keys']);
    const col = m.regionsFor({ what: 'column-name', i: 2 });
    asserts.assertEquals(col.sections, ['keys', 'options']);
    asserts.assertEquals([col.sidebar, col.diagram], [false, true]);
  });

  it('a structural change rebuilds what it reshaped, at once', () => {
    const type = m.regionsFor({ what: 'column-type', i: 3 });
    asserts.assertEquals([type.structural, type.row], [true, 3]);
    asserts.assertEquals(m.regionsFor({ what: 'columns' }).sections, [
      'columns',
      'keys',
      'options',
    ]);
    asserts.assertEquals(m.regionsFor({ what: 'entity' }).sections, m.SECTIONS);
    asserts.assertEquals(
      m.regionsFor({ what: 'column-detail-form' }).sheet,
      true,
    );
    asserts.assertThrows(() => m.regionsFor({ what: 'nope' }));
  });

  it('merges what waits with a new change, in page order', () => {
    let r: Any = m.noRegions();
    r = m.mergeRegions(r, m.regionsFor({ what: 'column-type', i: 1 }));
    r = m.mergeRegions(r, m.regionsFor({ what: 'entity-key' }));
    r = m.mergeRegions(r, m.regionsFor({ what: 'column-type', i: 1 }));
    asserts.assertEquals(r.sections, ['head', 'keys', 'options']);
    asserts.assertEquals(r.rows, [1]);
    asserts.assertEquals([r.sidebar, r.diagram, r.structural], [
      true,
      true,
      true,
    ]);
  });

  it('moves an issue path with a rename of a whole step', () => {
    const from = 'entities.Users.columns.email';
    const to = 'entities.Users.columns.mail';
    asserts.assertEquals(m.renamePath(from, from, to), to);
    asserts.assertEquals(
      m.renamePath(`${from}.length`, from, to),
      `${to}.length`,
    );
    asserts.assertEquals(
      m.renamePath(`${from}2.length`, from, to),
      `${from}2.length`,
    );
    asserts.assertEquals(
      m.renamePath('entities.UsersAudit', 'entities.Users', 'entities.People'),
      'entities.UsersAudit',
    );
  });
});
