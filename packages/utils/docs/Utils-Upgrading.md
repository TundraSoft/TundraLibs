# Upgrade notes

Changes that alter what an existing app gets as a result or an error when
it moves to a newer utils. A change that only adds an API is not listed;
the changelog has those.

[← Back to Utils](../README.md)

## Table of Contents

- [1.8.3](#183)
  - [A `PortError` subclass is named after itself](#a-porterror-subclass-is-named-after-itself)

## 1.8.3

### A `PortError` subclass is named after itself

`PortError` set `name` to `'PortError'` on every instance, so an instance of
a subclass such as `class NoPortError extends PortError {}` was named
`'PortError'` too. A subclass now gets its own class name, as a subclass of
`BaseError` does. `PortError` itself is still named `'PortError'`.
