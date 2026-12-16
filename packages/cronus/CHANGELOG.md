# Changelog

## [1.2.2](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.2.1...cronus-v1.2.2) (2026-12-16)


### Bug Fixes

* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))

## [1.2.1](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.2.0...cronus-v1.2.1) (2026-12-10)


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))

## [1.2.0](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.1.1...cronus-v1.2.0) (2026-11-16)


### Features

* **cronus:** run schedules in a named time zone ([#847](https://github.com/TundraSoft/TundraLibs/issues/847)) ([0fadd45](https://github.com/TundraSoft/TundraLibs/commit/0fadd4511ac74eb6f8a28578b99e8d736ef3f44f))

## [1.1.1](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.1.0...cronus-v1.1.1) (2026-09-22)


### Bug Fixes

* **cronus:** restore the schedule and Cronus subpath exports ([#709](https://github.com/TundraSoft/TundraLibs/issues/709)) ([11016a1](https://github.com/TundraSoft/TundraLibs/commit/11016a115cba0b8c5ae54150d6f70a0fc2e1a6ea))

## [1.1.0](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.6...cronus-v1.1.0) (2026-09-22)


### Features

* **cronus:** export schedule and Cronus as their own subpaths ([#707](https://github.com/TundraSoft/TundraLibs/issues/707)) ([ca6b3c1](https://github.com/TundraSoft/TundraLibs/commit/ca6b3c1c15772fcf99b0ee2bf3aae28893313301))

## [1.0.6](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.5...cronus-v1.0.6) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [1.0.5](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.4...cronus-v1.0.5) (2026-08-25)


### Documentation

* **cronus:** document job & schedule APIs with runnable examples ([#588](https://github.com/TundraSoft/TundraLibs/issues/588)) ([0004ae8](https://github.com/TundraSoft/TundraLibs/commit/0004ae8dfacc51b3d5197fe7f39208110185746f))
* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))

## [1.0.4](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.3...cronus-v1.0.4) (2026-08-21)


### Refactoring

* **cronus:** route timer unref through compat ([#507](https://github.com/TundraSoft/TundraLibs/issues/507)) ([56867c3](https://github.com/TundraSoft/TundraLibs/commit/56867c33b71dcc98d02cc1b6f136b27c21d3f99e))

## [1.0.3](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.2...cronus-v1.0.3) (2026-08-18)


### Documentation

* **cronus:** document why there is no Browser/Workers badge, add a missing package.json license field ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [1.0.2](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.1...cronus-v1.0.2) (2026-08-14)


### Documentation

* **cronus:** verify documentation examples and document the public API ([#238](https://github.com/TundraSoft/TundraLibs/issues/238)) ([20acacc](https://github.com/TundraSoft/TundraLibs/commit/20acacce3a0e2c753906dc27fb0cd298d33f1422))

## [1.0.1](https://github.com/TundraSoft/TundraLibs/compare/cronus-v1.0.0...cronus-v1.0.1) (2026-08-12)


### Bug Fixes

* **utils:** harden Events and Options; adopt across the suite ([b32ffc4](https://github.com/TundraSoft/TundraLibs/commit/b32ffc4e9f9a4971070fd1a928141678d7cd4fce))

## 1.0.0 (2026-08-12)


### Features

* **cronus:** cross-runtime minute-resolution cron scheduler ([d9226c6](https://github.com/TundraSoft/TundraLibs/commit/d9226c65fe1ef91acf09efd862502dd15b21f6c5))


### Bug Fixes

* **cronus:** remove irregular whitespace from schedule JSDoc ([a60cf9d](https://github.com/TundraSoft/TundraLibs/commit/a60cf9d067e26cc4ebe15bf5d75949e3fa467163))
