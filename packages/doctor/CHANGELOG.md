# Changelog

## [1.5.5](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.5.4...doctor-v1.5.5) (2026-12-16)


### Bug Fixes

* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))

## [1.5.4](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.5.3...doctor-v1.5.4) (2026-12-10)


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))

## [1.5.3](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.5.2...doctor-v1.5.3) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [1.5.2](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.5.1...doctor-v1.5.2) (2026-09-06)


### Documentation

* **doctor:** tell the reader to install ambient for the provider recipe ([#628](https://github.com/TundraSoft/TundraLibs/issues/628)) ([5674971](https://github.com/TundraSoft/TundraLibs/commit/5674971d2912421d954e3a42b858ce8c13bd204c))

## [1.5.1](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.5.0...doctor-v1.5.1) (2026-08-25)


### Bug Fixes

* **doctor:** resolve() reads a factory through to the parent container ([#577](https://github.com/TundraSoft/TundraLibs/issues/577)) ([f9e2e6f](https://github.com/TundraSoft/TundraLibs/commit/f9e2e6f9603db2e9c176e7f5948018aa2ff310a4))


### Documentation

* **doctor:** document containers, fix a wrong bundling claim, de-risk the example ([#569](https://github.com/TundraSoft/TundraLibs/issues/569)) ([6408b2f](https://github.com/TundraSoft/TundraLibs/commit/6408b2f20ff49dd4a534cd47da6329c5af20c980))
* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))

## [1.5.0](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.4.0...doctor-v1.5.0) (2026-08-22)


### Features

* **doctor:** async-context container provider seam (setContainerProvider) ([#525](https://github.com/TundraSoft/TundraLibs/issues/525)) ([054dd6d](https://github.com/TundraSoft/TundraLibs/commit/054dd6d6bc02f969435d5ac110138640ff23b5dd))

## [1.4.0](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.3.0...doctor-v1.4.0) (2026-08-22)


### Features

* **doctor:** per-instance containers (createContainer) with global read-through ([#523](https://github.com/TundraSoft/TundraLibs/issues/523)) ([98e3227](https://github.com/TundraSoft/TundraLibs/commit/98e322741e375d50a8cbf5c456bc8fb9f127c772))

## [1.3.0](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.2.0...doctor-v1.3.0) (2026-08-21)


### Features

* **doctor:** retire VialRegistry and the build codegen — labels supersede them ([#488](https://github.com/TundraSoft/TundraLibs/issues/488)) ([d564b57](https://github.com/TundraSoft/TundraLibs/commit/d564b575d203eecf0677816b274c90062862bd3d))

## [1.2.0](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.1.1...doctor-v1.2.0) (2026-08-21)


### Features

* **doctor:** add label() + stock() for ready-made values and labelled factories ([f0a58fe](https://github.com/TundraSoft/TundraLibs/commit/f0a58fe7a1d1aaada9463f545cf7c90d458faed7))

## [1.1.1](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.1.0...doctor-v1.1.1) (2026-08-19)


### Bug Fixes

* **doctor:** re-export Vial/VialModes/VialOptions types from the decorators subpath ([#443](https://github.com/TundraSoft/TundraLibs/issues/443)) ([35cb0aa](https://github.com/TundraSoft/TundraLibs/commit/35cb0aadac4c7bb6f870545b77a4c7547c7b2cea))
* **doctor:** revert the accidental 1.1.1 bump, staying at 1.1.0 ([9ff7e80](https://github.com/TundraSoft/TundraLibs/commit/9ff7e804cdfe507966ce7d7e4071d9bee744cefa))


### Documentation

* **doctor:** trim the redundant second sentence from the description ([652ce82](https://github.com/TundraSoft/TundraLibs/commit/652ce821c62a26d087c52a2f1fc332938783885a))

## [1.1.0](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.0.2...doctor-v1.1.0) (2026-08-19)


### Features

* **doctor:** rebuild injection on TC39 decorators and inject initializers ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))


### Bug Fixes

* **doctor:** resolve utils via narrow subpaths and document bundler targets ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))


### Documentation

* **doctor:** trim the redundant second sentence from the description ([652ce821](https://github.com/TundraSoft/TundraLibs/commit/652ce821c62a26d087c52a2f1fc332938783885a))


### Documentation

* **doctor:** add Browser and Cloudflare Workers badges, add a missing package.json license field ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [1.0.2](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.0.1...doctor-v1.0.2) (2026-08-17)


### Documentation

* **doctor:** add module docs and symbol JSDoc to entrypoints ([#317](https://github.com/TundraSoft/TundraLibs/issues/317)) ([cd672f2](https://github.com/TundraSoft/TundraLibs/commit/cd672f296572dcd3def25199b8e54e60afa83126))

## [1.0.1](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.0.0...doctor-v1.0.1) (2026-08-12)


### Bug Fixes

* **utils:** harden Events and Options; adopt across the suite ([b32ffc4](https://github.com/TundraSoft/TundraLibs/commit/b32ffc4e9f9a4971070fd1a928141678d7cd4fce))

## [1.0.0](https://github.com/TundraSoft/TundraLibs/compare/doctor-v1.0.0-dev6...doctor-v1.0.0) (2026-08-01)


### Features

* TundraLibs 1.0.0 monorepo baseline (supersedes 0.8.x flat libraries) ([3512d64](https://github.com/TundraSoft/TundraLibs/commit/3512d646020b62dbae5442c921bfb086161d0402))

## [1.0.0-dev6](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/doctor-v1.0.0-dev5...doctor-v1.0.0-dev6) (2026-07-28)


### Documentation

* **doctor:** document CircularDependencyError in the errors reference ([d3538d1](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d3538d175602d81cb748648121887d7eaa13aca5))

## [1.0.0-dev5](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/doctor-v1.0.0-dev4...doctor-v1.0.0-dev5) (2026-07-25)


### Bug Fixes

* **doctor:** narrow factory scope-fallback to the returned instance ([74910d6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/74910d61fd7f04e830c91b3afa9de0fd3a243cda))
* **doctor:** resolve round-3 review findings ([b1c31f6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b1c31f62944b162c014d1c033ec49c991acf6d7b))
* **doctor:** resolve round-4 review findings ([b07d1cc](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b07d1cc903ab1be139fa572a154dd9e42ef927aa))
* **doctor:** resolve round-5 review findings ([fcb4cd3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/fcb4cd3bca1fc502b037daaba236273fd773eb12))
* **doctor:** resolve round-6 review findings ([5991450](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5991450d963033370f391d9a0d158eec4990a0d0))
* **doctor:** treat a factory-returned @Inoculate'd instance exactly once ([252ee25](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/252ee250eaf50c5b660314c75e90f28fb1d7b902))


### Documentation

* **doctor:** document @Inoculate subclass/treat-timing changes ([538757c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/538757c043f620efe999c9c3190fc07ae9d872f2))

## [1.0.0-dev4](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/doctor-v1.0.0-dev3...doctor-v1.0.0-dev4) (2026-07-23)


### Bug Fixes

* **doctor:** close re-review findings — unwrap @Inoculate in dispense/knows ([2236c7b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2236c7b003ac131211c5b6b8d6fbda3f98a76e14))
* **doctor:** close review findings — treat-failure eviction, wrapper parity, scanner hardening ([c09d95b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c09d95ba8dbd09a82995a2f971d07e7e13b64bc3))

## [1.0.0-dev3](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/doctor-v1.0.0-dev2...doctor-v1.0.0-dev3) (2026-07-14)


### Features

* **doctor:** new package — decorator-driven DI (rebuilt from vaccine) ([5a79b5b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5a79b5b5a5ba757bde8bdf1c77683dea132ac10f))
* **doctor:** token-based inject + build() registry codegen ([8f598fc](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8f598fce5457d58846d19529dbf37c92d2b3a473))
* NORM rewrite, drivers overhaul, and independent CI/release pipeline ([f8a0271](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f8a0271f5d023517af6b64873db6bec38b8dd466))


### Bug Fixes

* **doctor:** detect circular dependencies instead of overflowing the stack ([d22fcaf](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d22fcaf2ad143e25b0931a62a66dfddf2803f466))
* **doctor:** gate remaining decorator-metadata tests on node ([f0c1b1b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f0c1b1b28eac5bac02e45d61c3bbe71b1bc69d74))
* **doctor:** import reflect-metadata by package name for bun/node ([c8377a3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c8377a3f19e67b549029d445206b9e8618f39cb4))
* node test-suite compatibility (restler deps, doctor gates, crypt invariant) ([9b433e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9b433e461bcff072c99addd5d35fcf4008eaa9ec))


### Documentation

* **doctor:** add cli-tool example, link from docs ([9c43fe0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9c43fe07455b19b6c02072f91bf14bdd4b4f35ad))
* **doctor:** document inject + build token workflow ([a41915d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/a41915ddaf982337b930303d26aa06fe92687a1c))
* **global:** drop version numbers from runtime badges in package docs ([29401e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/29401e59d2786b16ee1ee84e734b42c27d301835))
* **global:** rename package main docs to README.md, rebuild wiki sync ([34d0316](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/34d0316e8ccd6f9a370b1889d14be3fce35ba7b2))

## [1.0.0-dev3](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/doctor-v1.0.0-dev2...doctor-v1.0.0-dev3) (2026-07-14)


### Features

* **doctor:** new package — decorator-driven DI (rebuilt from vaccine) ([5a79b5b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5a79b5b5a5ba757bde8bdf1c77683dea132ac10f))
* **doctor:** token-based inject + build() registry codegen ([8f598fc](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8f598fce5457d58846d19529dbf37c92d2b3a473))
* NORM rewrite, drivers overhaul, and independent CI/release pipeline ([f8a0271](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f8a0271f5d023517af6b64873db6bec38b8dd466))


### Bug Fixes

* **doctor:** detect circular dependencies instead of overflowing the stack ([d22fcaf](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d22fcaf2ad143e25b0931a62a66dfddf2803f466))
* **doctor:** gate remaining decorator-metadata tests on node ([f0c1b1b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f0c1b1b28eac5bac02e45d61c3bbe71b1bc69d74))
* **doctor:** import reflect-metadata by package name for bun/node ([c8377a3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c8377a3f19e67b549029d445206b9e8618f39cb4))
* node test-suite compatibility (restler deps, doctor gates, crypt invariant) ([9b433e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9b433e461bcff072c99addd5d35fcf4008eaa9ec))


### Documentation

* **doctor:** add cli-tool example, link from docs ([9c43fe0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9c43fe07455b19b6c02072f91bf14bdd4b4f35ad))
* **doctor:** document inject + build token workflow ([a41915d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/a41915ddaf982337b930303d26aa06fe92687a1c))
* **global:** drop version numbers from runtime badges in package docs ([29401e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/29401e59d2786b16ee1ee84e734b42c27d301835))
* **global:** rename package main docs to README.md, rebuild wiki sync ([34d0316](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/34d0316e8ccd6f9a370b1889d14be3fce35ba7b2))
