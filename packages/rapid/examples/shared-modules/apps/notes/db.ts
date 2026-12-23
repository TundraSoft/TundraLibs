/** The notes table. Both notes apps use this file as it is. */

import { ensureDir } from '@tundralibs/compat/file';
import { Column, Entity, Norm, Schema } from '@tundralibs/norm';
import '@tundralibs/norm/engines/sqlite';
import { Migrator } from '@tundralibs/norm/migrations';

const NotesSchema = Schema('NotesApp', {
  Notes: Entity('notes', {
    id: Column.uuid().default(() => crypto.randomUUID()),
    title: Column.varchar(120),
    body: Column.text(),
  }, { pk: ['id'] }),
});

export const DATA_DIR = new URL('../../.data/', import.meta.url).pathname;

export async function openNotes(dir: string) {
  await ensureDir(`${dir}/migrations`);
  const norm = new Norm({
    name: 'notes',
    database: { dialect: 'sqlite', path: dir },
  });
  await norm.connect();
  const db = norm.use(NotesSchema);
  const migrator = new Migrator(db, { dir: `${dir}/migrations` });
  await migrator.snapshot();
  await migrator.apply();
  return { table: db.repo('Notes'), close: () => norm.disconnect() };
}
export type NotesTable = Awaited<ReturnType<typeof openNotes>>['table'];
