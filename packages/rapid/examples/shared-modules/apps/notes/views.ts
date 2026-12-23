/** The two pages. Both notes apps use this file as it is. */

import type { RapidFormError } from '@tundralibs/rapid/types';
import { type Html, html, htmlDocument, template } from '@tundralibs/rapid/ui';

export type Note = { id: string; title: string; body: string };

export const Shell = template<{ body: Html }>(
  ({ body }) => htmlDocument({ title: 'Notes', body }),
  'Shell',
);

export const NoteList = template<Note[]>(
  (notes) =>
    html`<h1>Notes</h1>
<ul>${notes.map(({ title }) => html`<li>${title}</li>`)}</ul>
<a href="/notes/new">New note</a>`,
  'NoteList',
);

export const NoteForm = template<Partial<RapidFormError>>(
  ({ fields = {}, values = {} }) =>
    html`<h1>New note</h1>
<form method="post" action="/notes">
${
      ['title', 'body'].map((name) =>
        html`
          <label>${name} <input name="${name}" value="${values[name] ??
            ''}"></label> <em>${fields[name] ?? ''}</em>
        `
      )
    }<button>Save</button>
</form>`,
  'NoteForm',
);
