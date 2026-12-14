# Upgrade notes

Changes that alter what an existing guardian returns or throws when it
moves to a newer guardian. A change that only adds an API is not listed;
the changelog has those.

## Table of Contents

- [1.5.0](#150)
  - [A strict object's unknown-key error leaves `context.got` empty](#a-strict-objects-unknown-key-error-leaves-contextgot-empty)

## 1.5.0

### A strict object's unknown-key error leaves `context.got` empty

The error `.strict()` raises for each unknown key held the key in
`context.got`. `toJSON()` redacts a string `got` as a caller's value, so
it also scrubbed that word from the error's serialized message and stack:
a key named `property` serialized as `Unknown [redacted string, length 8]`,
and a key named `at` rewrote every stack frame. `context.got` is now
`undefined` for this error. What this changes for a caller:

- Read the key from `error.path` (its last segment) or from the key of
  the parent's `cause` map, as before. Code that read `context.got` gets
  `undefined`.
- `toJSON()` keeps the message and stack as they are, and its
  `context.got` is `undefined` in place of `[redacted string, length N]`.

---

[← Back to Guardian](../README.md)
