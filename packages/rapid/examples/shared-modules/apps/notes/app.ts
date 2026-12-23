/** Notes as a module, a route table and the app. Run: `deno run -A <this file>`. */

import { inject, label } from '@tundralibs/doctor';
import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  Module,
  ModuleError,
  type ModulePage,
  type ModulePaging,
  nothing,
  one,
  page,
  paging,
} from '@tundralibs/modulator';
import { Application } from '@tundralibs/rapid';
import { DELETE, GET, PAGE, POST, PUT, routes } from '@tundralibs/rapid/bridge';
import { serve } from '../serve.ts';
import { DATA_DIR, type NotesTable, openNotes } from './db.ts';
import { type Note, NoteForm, NoteList, Shell } from './views.ts';

const Id = Guardian.string().uuid();
const Text = Guardian.string().trim().minLength(1, 'Required');
const NoteInput = Guardian.object({ title: Text, body: Text });
type NoteInput = GuardianInfer<typeof NoteInput>;
const NoteRow = Guardian.object({ id: Id, title: Text, body: Text });
const TABLE = label<NotesTable>('NotesTable');

@Module({ namespace: 'app', name: 'Notes', description: 'Short notes' })
export class Notes extends BaseModule {
  private readonly __table = inject(TABLE);

  @AccessPoint({
    command: 'notes.list',
    effect: 'read',
    summary: 'Notes by title',
    input: { window: paging() },
    output: page(NoteRow),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<Note>> {
    const { data: rows, total } = await this.__table.find({}, {
      orderBy: { '@title': 'ASC' },
      limit: size,
      offset: (page - 1) * size,
      total: true,
    });
    return { kind: 'page', rows, page, size, total };
  }

  @AccessPoint({
    command: 'notes.view',
    effect: 'read',
    summary: 'One note',
    input: { id: Id },
    output: one(NoteRow),
  })
  async view(id: string): Promise<Note> {
    const { data } = await this.__table.findOne({ '@id': id });
    if (data) return data;
    throw new ModuleError('NOT_FOUND', 'NOTE_NOT_FOUND', `No note '${id}'`);
  }

  @AccessPoint({
    command: 'notes.create',
    effect: 'change',
    summary: 'Write a note',
    input: { note: NoteInput },
    output: one(NoteRow),
  })
  async create(note: NoteInput): Promise<Note> {
    return (await this.__table.insert(note)).data[0]!;
  }

  @AccessPoint({
    command: 'notes.edit',
    effect: 'change',
    summary: 'Rewrite a note',
    input: { id: Id, note: NoteInput },
    output: one(NoteRow),
  })
  async edit(id: string, note: NoteInput): Promise<Note> {
    await this.__table.update(note, { '@id': id });
    return await this.view(id);
  }

  @AccessPoint({
    command: 'notes.remove',
    effect: 'remove',
    summary: 'Delete a note',
    input: { id: Id },
    output: nothing(),
  })
  async remove(id: string): Promise<void> {
    await this.view(id);
    await this.__table.delete({ '@id': id });
  }
}

const ROUTES = [
  GET('/notes', Notes, 'list', {
    template: { render: NoteList, prefer: 'html' },
  }),
  PAGE('/notes/new', { template: NoteForm }),
  GET('/notes/:id:', Notes, 'view'),
  POST('/notes', Notes, 'create', {
    status: 201,
    template: { render: NoteForm, prefer: 'html' },
    redirect: '/notes',
  }),
  PUT('/notes/:id:', Notes, 'edit'),
  DELETE('/notes/:id:', Notes, 'remove'),
];

export async function build(table: NotesTable): Promise<Application> {
  const app = await Application.initialize({
    name: 'notes',
    server: { port: 47532, api: { prefix: '/api' } },
    ui: { core: Shell },
  });
  app.container.stock(TABLE, table);
  const host = createHost({
    modules: [Notes],
    container: app.container,
    requirePermission: false,
  });
  await routes(app, host, {}, ROUTES);
  return app;
}

export default async () => {
  const { table, close } = await openNotes(`${DATA_DIR}notes`);
  const app = await build(table);
  app.onStop(close);
  return app;
};

if (import.meta.main) void serve(import.meta.url);
