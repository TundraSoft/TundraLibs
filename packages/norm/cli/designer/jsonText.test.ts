/**
 * @fileoverview Tests for finding an issue in the text of a design file
 * (client/jsonText.js), also when that text is no valid JSON.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { locate } from './client/jsonText.js';

const TEXT = JSON.stringify(
  {
    format: 1,
    name: 'T "quoted" { [',
    entities: [
      { key: 'A', name: 'a', columns: [{ name: 'id', use: 'ulid' }] },
      {
        key: 'B',
        name: 'b',
        columns: [{ name: 'id', use: 'money' }, { name: 'x', use: 'text' }],
        fk: [{ alias: 'toA', model: 'Gone', on: { x: 'id' } }],
        pk: ['id'],
      },
    ],
  },
  null,
  2,
);

const found = (path: string, text = TEXT) => {
  const range = locate(text, path);
  return range === undefined ? undefined : text.slice(range[0], range[1]);
};

describe('jsonText: locate', () => {
  it('selects the value an issue path names, in the right entity', () => {
    const cases: [string, string][] = [
      ['entities.B.columns.id.use', '"use": "money"'],
      ['entities.B.fk.toA.model', '"model": "Gone"'],
      ['entities.B.columns.x', '"name": "x"'],
      ['entities.A', '"key": "A"'],
      ['entities.B.pk', '"pk"'],
      ['name', '"name": "T \\"quoted\\" { ["'],
    ];
    for (const [path, text] of cases) {
      asserts.assertEquals(found(path), text, path);
    }
    asserts.assert(
      locate(TEXT, 'entities.B.columns.id.use')![0] >
        TEXT.indexOf('"key": "B"'),
    );
  });

  it('selects the nearest thing there when the named one is missing', () => {
    asserts.assertEquals(found('entities.A.columns.id.length'), '"name": "id"');
    asserts.assertEquals(found('entities.1.pk'), '"pk"', 'by position');
    asserts.assertEquals(found('entities.Nope.columns'), '"entities"');
    asserts.assertEquals(found('nope'), undefined);
  });

  it('points at the first syntax error, and still finds what precedes it', () => {
    const at = TEXT.indexOf('"alias"');
    const broken = `${TEXT.slice(0, at)}!${TEXT.slice(at)}`;
    asserts.assertEquals(locate(broken, ''), [at, at + 1]);
    asserts.assertEquals(
      found('entities.B.columns.id.use', broken),
      '"use": "money"',
    );
    asserts.assertEquals(locate(TEXT, ''), undefined, 'no syntax error');
    const cut = TEXT.slice(0, 40);
    const [start, end] = locate(cut, '')!;
    asserts.assert(start < cut.length && start < end, 'an unfinished text');
  });
});
