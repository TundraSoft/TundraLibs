# Changelog

## [0.6.6](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.6.5...tracer-v0.6.6) (2026-12-16)


### Bug Fixes

* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))

## [0.6.5](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.6.4...tracer-v0.6.5) (2026-12-10)


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))

## [0.6.4](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.6.3...tracer-v0.6.4) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [0.6.3](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.6.2...tracer-v0.6.3) (2026-09-06)


### Documentation

* **tracer:** track norm's NormConfig — the engine key became database ([#630](https://github.com/TundraSoft/TundraLibs/issues/630)) ([05f8890](https://github.com/TundraSoft/TundraLibs/commit/05f88906ddecd5b805dae5e7ef5c027213852216))

## [0.6.2](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.6.1...tracer-v0.6.2) (2026-08-25)


### Documentation

* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))
* **tracer:** add a runnable span-nesting + isolation example ([#561](https://github.com/TundraSoft/TundraLibs/issues/561)) ([22b4c2f](https://github.com/TundraSoft/TundraLibs/commit/22b4c2f0236d941038ea8452b72242bf64c74f96))

## [0.6.1](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.6.0...tracer-v0.6.1) (2026-08-21)


### Documentation

* **tracer:** document Workers support and neutralize Deno-only examples ([#504](https://github.com/TundraSoft/TundraLibs/issues/504)) ([4db3876](https://github.com/TundraSoft/TundraLibs/commit/4db3876e79f6fc7fb0156e1b0f54a8eb0062319a))

## [0.6.0](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.6...tracer-v0.6.0) (2026-08-20)


### Features

* **compat:** cross-runtime bench harness and WebServer performance pass ([22b5000](https://github.com/TundraSoft/TundraLibs/commit/22b500054e77359902577e03b7830f2b100d47b6))

## [0.5.6](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.5...tracer-v0.5.6) (2026-08-18)


### Documentation

* **tracer:** add Browser and Cloudflare Workers badges with a startActiveSpan caveat ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [0.5.5](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.4...tracer-v0.5.5) (2026-08-17)


### Documentation

* **tracer:** describe OTLPExporter constructor ([#316](https://github.com/TundraSoft/TundraLibs/issues/316)) ([65089fc](https://github.com/TundraSoft/TundraLibs/commit/65089fcaaee73858836caf4136ba114001b6dec8))

## [0.5.4](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.3...tracer-v0.5.4) (2026-08-15)


### Documentation

* note the extra install on cross-package examples ([#298](https://github.com/TundraSoft/TundraLibs/issues/298)) ([44e1eff](https://github.com/TundraSoft/TundraLibs/commit/44e1effee2ae174946e2cdb0356fbc12d8c9ed4a))

## [0.5.3](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.2...tracer-v0.5.3) (2026-08-14)


### Documentation

* **tracer:** verify documentation examples and document the public API ([#243](https://github.com/TundraSoft/TundraLibs/issues/243)) ([ea14ac9](https://github.com/TundraSoft/TundraLibs/commit/ea14ac9da6974dbf236587dcc381f0dc21e2137f))

## [0.5.2](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.1...tracer-v0.5.2) (2026-08-13)


### Bug Fixes

* **tracer:** build the active-span context on first use, not at import ([#225](https://github.com/TundraSoft/TundraLibs/issues/225)) ([02b756c](https://github.com/TundraSoft/TundraLibs/commit/02b756c38af79a15eeec124dd007ce99b44b8efa))

## [0.5.1](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.5.0...tracer-v0.5.1) (2026-08-12)


### Bug Fixes

* **utils:** harden Events and Options; adopt across the suite ([b32ffc4](https://github.com/TundraSoft/TundraLibs/commit/b32ffc4e9f9a4971070fd1a928141678d7cd4fce))

## [0.5.0](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.4.1...tracer-v0.5.0) (2026-08-09)


### Features

* **tracer:** wrapClient + propagation — the outbound adapters ([2797c16](https://github.com/TundraSoft/TundraLibs/commit/2797c16b97bdca8ca4dc6d93f42e5a1490b41a71))
* **tracer:** wrapClient + propagation outbound adapters ([0ff696c](https://github.com/TundraSoft/TundraLibs/commit/0ff696c11ce4ec7e87f9e47d048fd7835ace8904))


### Documentation

* **tracer:** revise the outbound-tracing decision record ([fc1049e](https://github.com/TundraSoft/TundraLibs/commit/fc1049e394c2aeff9af46a17e33e824ed80f44de))

## [0.4.1](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.4.0...tracer-v0.4.1) (2026-08-09)


### Documentation

* **tracer:** fix trace_id key name in sampling guide ([1b94144](https://github.com/TundraSoft/TundraLibs/commit/1b9414418659e707701d4613bceeb8277057a4b7))

## [0.4.0](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.3.1...tracer-v0.4.0) (2026-08-09)


### Features

* **tracer:** ship the composition-root adapters — wrap and logContext ([35214b9](https://github.com/TundraSoft/TundraLibs/commit/35214b91cc1f30a56813ce7b2c4701ed39a48147))

## [0.3.1](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.3.0...tracer-v0.3.1) (2026-08-09)


### Documentation

* **tracer:** norm recipes — event spans (Layer 1) and witness nesting (Layer 2) ([a1686d6](https://github.com/TundraSoft/TundraLibs/commit/a1686d64896579b4c6b0ba7734197795edf8cab0))
* **tracer:** norm recipes — event spans and witness nesting ([24165dc](https://github.com/TundraSoft/TundraLibs/commit/24165dca3112c1b4b9d8c2d06e027537998ee3f2))

## [0.3.0](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.2.0...tracer-v0.3.0) (2026-08-09)


### ⚠ BREAKING CHANGES

* **tracer:** move the OTLP exporter under exporters/

### Features

* **tracer:** add OTLP exporter, batch processor and semantic conventions ([8b5c0da](https://github.com/TundraSoft/TundraLibs/commit/8b5c0da08b956fe354fa2db975ddfbd4e5164e8f))


### Refactoring

* **tracer:** move the OTLP exporter under exporters/ ([bf71253](https://github.com/TundraSoft/TundraLibs/commit/bf712533219e78fadc7bfefff3f3c30025c400d1))


### Documentation

* **tracer:** add the event-based drivers recipe ([d911245](https://github.com/TundraSoft/TundraLibs/commit/d9112454b65765362c46980dd185c02719c48a0c))
* **tracer:** add the how-it-works guides, and a real-collector conformance test ([8b14e60](https://github.com/TundraSoft/TundraLibs/commit/8b14e609a4abf5a931a97cddc1b41e08351412b6))
* **tracer:** align the log-correlation example keys with otelLogFormatter ([564077d](https://github.com/TundraSoft/TundraLibs/commit/564077dd237fb444f28edc7e58be32d14104d9fc))
* **tracer:** make the recipes wiki-visible ([941195f](https://github.com/TundraSoft/TundraLibs/commit/941195ffb47d56a7c392b957cc1f825c039873a1))

## [0.2.0](https://github.com/TundraSoft/TundraLibs/compare/tracer-v0.1.0...tracer-v0.2.0) (2026-08-09)


### Features

* add @tundralibs/tracer — distributed tracing kernel ([561ee8b](https://github.com/TundraSoft/TundraLibs/commit/561ee8b8c2f99cafd2a71b673153103b3cad020f))
* add @tundralibs/tracer distributed tracing kernel ([7b0125f](https://github.com/TundraSoft/TundraLibs/commit/7b0125f0d467c62b46c7da57a03267dbf806af0b))
