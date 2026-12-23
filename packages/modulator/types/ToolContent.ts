/**
 * @fileoverview {@link ModuleToolContent} — one part of a tool result.
 *
 * @module
 */

/** Text, a link, or a binary file as base64, as the Model Context Protocol has them. */
export type ModuleToolContent =
  | { type: 'text'; text: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType?: string }
  | {
    type: 'resource';
    resource: { uri: string; mimeType: string; blob: string };
  };
