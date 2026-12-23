/** Notes with function-style routes and nothing else. Run: `deno run -A <this file>`. */

import { Guardian } from '@tundralibs/guardian';
import { Application } from '@tundralibs/rapid';
import { paging, param, payload } from '@tundralibs/rapid/binders';
import { RapidError } from '@tundralibs/rapid/errors';
import { formState } from '@tundralibs/rapid/ui';
import { serve } from '../serve.ts';
import { DATA_DIR, type NotesTable, openNotes } from '../notes/db.ts';
import { type Note, NoteForm, NoteList, Shell } from '../notes/views.ts';

const Id = Guardian.string().uuid();
const Text = Guardian.string().trim().minLength(1, 'Required');
const NoteInput = Guardian.object({ title: Text, body: Text });

export async function build(table: NotesTable): Promise<Application> {
  const app = await Application.initialize({
    name: 'notes',
    server: {
      port: 47533,
      requireResponse: false,
      api: { prefix: '/api' },
      paging: { defaultSize: 20, maxSize: 100 },
    },
    ui: { core: Shell },
  });

  const find = async (id: string): Promise<Note> => {
    const { data } = await table.findOne({ '@id': id });
    if (data) return data;
    throw new RapidError('RAPID_NOT_FOUND', { message: `No note '${id}'` });
  };

  app.get('/notes', {
    template: { render: NoteList, prefer: 'html' },
    bind: [paging()],
  }, async ({ page, size }) => {
    const { data, total } = await table.find({}, {
      orderBy: { '@title': 'ASC' },
      limit: size,
      offset: (page - 1) * size,
      total: true,
    });
    return { content: data, paging: { page, size, total } };
  });

  app.get('/notes/new', {
    uiOnly: true,
    template: { render: NoteForm, prefer: 'html' },
  }, () => ({ content: {} }));

  app.get(
    '/notes/:id:',
    { bind: [param('id', Id)] },
    async (id) => ({ content: await find(id) }),
  );

  app.post('/notes', {
    template: { render: NoteForm, prefer: 'html' },
    bind: [payload(NoteInput, { parse: { api: true, ui: false } })],
  }, async ({ body }) => {
    const form = await formState(NoteInput, body);
    if (!form.ok) return { content: form.error };
    const content = (await table.insert(form.data)).data[0]!;
    return { status: 201, content, redirect: '/notes' };
  });

  app.put(
    '/notes/:id:',
    { bind: [param('id', Id), payload(NoteInput)] },
    async (id, note) => {
      await table.update(note, { '@id': id });
      return { content: await find(id) };
    },
  );

  app.delete('/notes/:id:', { bind: [param('id', Id)] }, async (id) => {
    await find(id);
    await table.delete({ '@id': id });
    return { status: 204, content: '' };
  });

  return app;
}

export default async () => {
  const { table, close } = await openNotes(`${DATA_DIR}notes-fn`);
  const app = await build(table);
  app.onStop(close);
  return app;
};

if (import.meta.main) void serve(import.meta.url);
