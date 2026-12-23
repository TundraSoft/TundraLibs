/**
 * The two notes apps answer the same requests the same way.
 * @module
 */

import * as asserts from '@std/asserts';
import { makeTempDir, remove } from '@tundralibs/compat/file';
import { describe, it } from '@tundralibs/compat/test';
import type { Application } from '@tundralibs/rapid';
import { build } from '../apps/notes/app.ts';
import { type NotesTable, openNotes } from '../apps/notes/db.ts';
import { build as buildFn } from '../apps/notes-fn/app.ts';

/** Every request a client makes, as `status location body`. */
async function drive(
  build: (table: NotesTable) => Promise<Application>,
): Promise<string[]> {
  const dir = await makeTempDir({ prefix: 'notes-' });
  const { table, close } = await openNotes(dir);
  try {
    const app = await build(table);
    let id = '';
    const answers: string[] = [];
    const send = async (method: string, path: string, body?: string) => {
      const form = body !== undefined && !body.startsWith('{');
      const response = await app.fetch(
        new Request(`http://rapid.test${path}`, {
          method,
          ...(body === undefined ? {} : {
            body,
            headers: {
              'content-type': form
                ? 'application/x-www-form-urlencoded'
                : 'application/json',
            },
          }),
        }),
      );
      const text = await response.text();
      id ||= /"id":"([^"]+)"/.exec(text)?.[1] ?? '';
      answers.push(
        `${response.status} ${response.headers.get('location')} ${text}`
          .replace(/[\da-f]{8}-[\da-f-]{27}/g, 'ID')
          .replace(
            /,?"(requestId|details)":("[^"]*"|\{.*?\}(?=,"req|\}$))/g,
            '',
          ),
      );
    };
    await send('POST', '/api/notes', '{"title":" Milk ","body":"Two pints"}');
    await send('GET', '/api/notes');
    await send('GET', `/api/notes/${id}`);
    await send('PUT', `/api/notes/${id}`, '{"title":"Bread","body":"Rye"}');
    await send('POST', '/notes', 'title=Eggs&body=Six');
    await send('GET', '/notes');
    await send('GET', '/notes/new');
    await send('POST', '/notes', 'title=Tea&body=+');
    await send('DELETE', `/api/notes/${id}`);
    await send('GET', '/api/notes/00000000-0000-4000-8000-000000000000');
    return answers;
  } finally {
    await close();
    await remove(dir);
  }
}

describe('notes', () => {
  it('creates, lists, edits, removes and redraws a refused form', async () => {
    const answers = await drive(build);
    asserts.assertEquals(answers.slice(0, 5), [
      '201 null {"id":"ID","title":"Milk","body":"Two pints"}',
      '200 null [{"id":"ID","title":"Milk","body":"Two pints"}]',
      '200 null {"id":"ID","title":"Milk","body":"Two pints"}',
      '200 null {"id":"ID","title":"Bread","body":"Rye"}',
      '302 /notes {"id":"ID","title":"Eggs","body":"Six"}',
    ]);
    asserts.assertStringIncludes(
      answers[5]!,
      '<ul><li>Bread</li><li>Eggs</li></ul>',
    );
    asserts.assertStringIncludes(answers[7]!, '200 null');
    asserts.assertStringIncludes(answers[7]!, 'value="Tea"');
    asserts.assertStringIncludes(answers[7]!, '<em>Required</em>');
    asserts.assertEquals(answers[8], '204 null ');
    asserts.assertMatch(answers[9]!, /^404 .*No note/);
  });

  it('answers exactly as the same app in function-style routes', async () => {
    asserts.assertEquals(await drive(build), await drive(buildFn));
  });
});
