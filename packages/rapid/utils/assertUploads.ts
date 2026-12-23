/**
 * @fileoverview {@link assertUploads} — the limits of an `uploads` group,
 * the app's or one route's, checked before anything is served.
 *
 * @module
 */
import { RapidError } from '../errors/mod.ts';
import type { RapidApplicationUploadOptions } from '../types/mod.ts';

/** @throws {RapidError} RAPID_CONFIG naming the limit that cannot work; `where` starts the message. */
export function assertUploads(
  uploads: Omit<RapidApplicationUploadOptions, 'path'>,
  where = '',
): void {
  if (
    uploads.maxSize !== undefined &&
    (!Number.isInteger(uploads.maxSize) || uploads.maxSize < 1)
  ) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${where}uploads.maxSize must be a positive integer number of bytes`,
      details: { key: 'uploads.maxSize', value: uploads.maxSize },
    });
  }
  // `null` is YAML's `allowedExtensions:` with no value — the empty list
  // (the parser treats nullish as deny); anything else non-array is a typo.
  if (
    uploads.allowedExtensions !== undefined &&
    uploads.allowedExtensions !== null &&
    !Array.isArray(uploads.allowedExtensions)
  ) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${where}uploads.allowedExtensions must be an array of dot-prefixed extensions (omit it, or [], to refuse every upload)`,
      details: {
        key: 'uploads.allowedExtensions',
        value: uploads.allowedExtensions,
      },
    });
  }
  for (const ext of uploads.allowedExtensions ?? []) {
    // The parser compares `extname(name).toLowerCase()` — `png` or
    // `.PNG` could never match, so every upload would 415 with no hint.
    if (!/^\.[a-z0-9]+$/.test(ext)) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `${where}uploads.allowedExtensions entry '${ext}' must be lowercase and dot-prefixed (e.g. '.png')`,
        details: { key: 'uploads.allowedExtensions', value: ext },
      });
    }
  }
  if (
    uploads.maxFiles !== undefined &&
    (!Number.isInteger(uploads.maxFiles) || uploads.maxFiles < 1)
  ) {
    throw new RapidError('RAPID_CONFIG', {
      message: `${where}uploads.maxFiles must be a positive integer`,
      details: { key: 'uploads.maxFiles', value: uploads.maxFiles },
    });
  }
}
