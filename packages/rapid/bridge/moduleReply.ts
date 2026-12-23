/**
 * @fileoverview {@link moduleReply} — a module's page, file, link or stream
 * as a reply.
 *
 * @module
 */

import type {
  ModuleFile,
  ModuleLink,
  ModulePage,
  ModuleStream,
} from '@tundralibs/modulator';
import type { RapidContextResponse, RapidReplyAdapter } from '../types/mod.ts';
import { attachment } from '../utils/mod.ts';

/** One JSON value a line. */
export const STREAM_TYPE = 'application/x-ndjson';

/** HTML, SVG and every other XML can run a script in the app's own origin. */
const SCRIPTED = /html|xml/i;

/** A file to save or, where it is safe, to show. */
export const fileReply = (
  { name, type, body }: ModuleFile,
  show: 'inline' | 'download' = 'download',
): RapidContextResponse => {
  const save = attachment(name);
  return {
    content: body,
    headers: {
      'content-type': type,
      'content-disposition': show === 'inline' && !SCRIPTED.test(type)
        ? save.replace('attachment', 'inline')
        : save,
      // Without it a browser may decide the type is another one.
      'x-content-type-options': 'nosniff',
    },
  };
};

/** Asks for the next row only when the client has taken the last one. */
async function* linesOf(rows: AsyncIterable<unknown>): AsyncGenerator<string> {
  for await (const row of rows) yield `${JSON.stringify(row)}\n`;
}

/**
 * For `app.adaptReply`: a `ModulePage` becomes its rows with rapid's
 * `paging`, reporting the page and size the module served; a `ModuleFile`
 * a download; a `ModuleLink` a redirect to its `url`; a `ModuleStream` one
 * JSON value a line, sent as the rows are read.
 */
export const moduleReply: RapidReplyAdapter = (reply) => {
  switch (reply.kind) {
    case 'page': {
      const { rows, page, size, total } = reply as unknown as ModulePage<
        unknown
      >;
      return { content: rows, paging: { page, size, total } };
    }
    case 'file':
      return fileReply(reply as unknown as ModuleFile);
    case 'link':
      return { content: '', redirect: (reply as unknown as ModuleLink).url };
    case 'stream':
      return {
        content: linesOf((reply as unknown as ModuleStream<unknown>).rows),
        headers: { 'content-type': STREAM_TYPE },
      };
  }
};
