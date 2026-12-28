# Changelog

## [1.4.0](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.3.2...rpc-v1.4.0) (2026-12-28)


### Features

* **rpc:** a pub/sub adapter over any broker client ([#1316](https://github.com/TundraSoft/TundraLibs/issues/1316)) ([97435c5](https://github.com/TundraSoft/TundraLibs/commit/97435c5f2d1c81f202587180fc0915a0c2dca51a))

## [1.3.2](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.3.1...rpc-v1.3.2) (2026-12-16)


### Bug Fixes

* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))

## [1.3.1](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.3.0...rpc-v1.3.1) (2026-12-10)


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))

## [1.3.0](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.2.2...rpc-v1.3.0) (2026-09-19)


### Features

* **rpc:** optional meta on the result frame, for data that belongs beside the return value ([#688](https://github.com/TundraSoft/TundraLibs/issues/688)) ([bfea983](https://github.com/TundraSoft/TundraLibs/commit/bfea983e06b3ef79a2e586476cc87861191ee9f2))

## [1.2.2](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.2.1...rpc-v1.2.2) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [1.2.1](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.2.0...rpc-v1.2.1) (2026-08-25)


### Documentation

* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))
* **rpc:** document local error classes, fix a real Node crash, add a request/response example ([#563](https://github.com/TundraSoft/TundraLibs/issues/563)) ([2a31abc](https://github.com/TundraSoft/TundraLibs/commit/2a31abc85ed72f6032b91ba5bd2b0cfd7084a4a9))

## [1.2.0](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.1.5...rpc-v1.2.0) (2026-08-23)


### Features

* **rpc:** support Cloudflare Workers via WebSocketServer.handleUpgrade ([#539](https://github.com/TundraSoft/TundraLibs/issues/539)) ([a894a58](https://github.com/TundraSoft/TundraLibs/commit/a894a58ce0b058739c0a5e02a8b04f154cab5624))

## [1.1.5](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.1.4...rpc-v1.1.5) (2026-08-21)


### Refactoring

* **rpc:** document Server throws and route pubsub through its barrel ([#497](https://github.com/TundraSoft/TundraLibs/issues/497)) ([bef215c](https://github.com/TundraSoft/TundraLibs/commit/bef215c82efeb8397775b494edfa7387491c25a0))

## [1.1.4](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.1.3...rpc-v1.1.4) (2026-08-18)


### Documentation

* **rpc:** document why there is no Browser/Workers badge, add a missing package.json license field ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [1.1.3](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.1.2...rpc-v1.1.3) (2026-08-17)


### Documentation

* **rpc:** document worker compatibility ([#309](https://github.com/TundraSoft/TundraLibs/issues/309)) ([5bace94](https://github.com/TundraSoft/TundraLibs/commit/5bace943a5c69a5d6554a658efe98148c85490e7))

## [1.1.2](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.1.1...rpc-v1.1.2) (2026-08-15)


### Documentation

* note the extra install on cross-package examples ([#298](https://github.com/TundraSoft/TundraLibs/issues/298)) ([44e1eff](https://github.com/TundraSoft/TundraLibs/commit/44e1effee2ae174946e2cdb0356fbc12d8c9ed4a))

## [1.1.1](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.1.0...rpc-v1.1.1) (2026-08-14)


### Bug Fixes

* **rpc:** attach the error code when rejecting on an out-of-band error frame ([#242](https://github.com/TundraSoft/TundraLibs/issues/242)) ([1ab3fbf](https://github.com/TundraSoft/TundraLibs/commit/1ab3fbfbc324262ac01534cf08f4ca90633b6376))

## [1.1.0](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.0.2...rpc-v1.1.0) (2026-08-13)


### Features

* **rpc:** carry structured data on error result frames ([#231](https://github.com/TundraSoft/TundraLibs/issues/231)) ([64ab901](https://github.com/TundraSoft/TundraLibs/commit/64ab9014f9d08b00355aec3b6e4bf6cfaa06ef97))

## [1.0.2](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.0.1...rpc-v1.0.2) (2026-08-13)


### Refactoring

* **rpc:** move the pub/sub conformance harness off the public barrels ([#224](https://github.com/TundraSoft/TundraLibs/issues/224)) ([b696546](https://github.com/TundraSoft/TundraLibs/commit/b6965461ca06b369379d6ac042f22e21e2fe108d))

## [1.0.1](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.0.0...rpc-v1.0.1) (2026-08-09)


### Documentation

* **rpc:** link the tracer middleware recipe ([1e4db7c](https://github.com/TundraSoft/TundraLibs/commit/1e4db7c88e0a26ad9b2196315bd8505019102ca0))

## [1.0.0](https://github.com/TundraSoft/TundraLibs/compare/rpc-v1.0.0-dev6...rpc-v1.0.0) (2026-08-01)


### Features

* TundraLibs 1.0.0 monorepo baseline (supersedes 0.8.x flat libraries) ([3512d64](https://github.com/TundraSoft/TundraLibs/commit/3512d646020b62dbae5442c921bfb086161d0402))

## [1.0.0-dev6](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/rpc-v1.0.0-dev5...rpc-v1.0.0-dev6) (2026-07-28)


### Bug Fixes

* **rpc:** correlate BAD_FORMAT error frames to the offending request id ([26439af](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/26439af1bd2fdc712a245efa4b7d08b9c01036e1))

## [1.0.0-dev5](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/rpc-v1.0.0-dev4...rpc-v1.0.0-dev5) (2026-07-27)


### Bug Fixes

* **rpc:** publish() normalizes undefined payload to null so the frame isn't rejected ([1dbae36](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1dbae36648d2b6b719bbf4fc905a7608144098df))

## [1.0.0-dev4](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/rpc-v1.0.0-dev3...rpc-v1.0.0-dev4) (2026-07-25)


### Bug Fixes

* **rpc:** resolve round-3 review findings ([09740f0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/09740f01985ee0886d6a731f75e21a1f1190ef8a))
* **rpc:** resolve round-4 review findings ([44ee873](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/44ee8736c073339d1dc8853f4bf13a94d90a7bb3))
* **rpc:** resolve round-5 review findings ([b2b41a9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b2b41a90155d0a67f5c521455f3efe5b303da9d4))


### Documentation

* README reconnect note + connect()/close() JSDoc. ([2ca62e9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2ca62e920db49b1b5ccb4bb9c94dd99846c0d53b))

## [1.0.0-dev3](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/rpc-v1.0.0-dev2...rpc-v1.0.0-dev3) (2026-07-23)


### Bug Fixes

* **rpc:** close re-review findings — re-check connection after authorize await ([f673ac3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f673ac3a6cbb3c5198cab0bebba12f93c1fc987e))
* **rpc:** close review findings — extension seams, error-path bugs, BaseError ([fcf6012](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/fcf601249b6b43e026e8cd854f0f5875f207623e))
* **rpc:** re-check connection after authorize await + close re-review doc/convention findings ([70c1cbe](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/70c1cbef2eca2fcb5af55b05a099e15261e7ca64))
* **rpc:** satisfy JSR slow-types after seam promotion ([9444354](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9444354e9d4d7fafc9fbf4221305a76006186273))


### Documentation

* refine package descriptions (deno.json summaries) ([#55](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/55)) ([8325f27](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8325f2750e4591bd07ed4c0550f20f859e011a67))

## [1.0.0-dev2](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/rpc-v1.0.0-dev1...rpc-v1.0.0-dev2) (2026-07-14)


### ⚠ BREAKING CHANGES

* **rpc:** rename @tundralibs/hub → @tundralibs/rpc + HubServer → Server

### Features

* NORM rewrite, drivers overhaul, and independent CI/release pipeline ([f8a0271](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f8a0271f5d023517af6b64873db6bec38b8dd466))
* **rpc:** add Client with mirror-shape middleware ([1a5f74c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1a5f74c95825dcef3af429ef83067b1a6d2764b0))


### Bug Fixes

* **global:** CI step-0 — hermetic fetch tests, JSR publish-clean workspace ([0f00e5d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0f00e5df1b2e0068fdfc8592e6aed7b4ac36b93b))
* **global:** Formatting ([beb76e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/beb76e427ab0fa202f963705d58e329553aed456))
* **rpc:** resolve high/medium review findings ([eba2848](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/eba28480a79202bfbc86c0a84eaf3cf6ee2129cf))


### Refactoring

* **rpc:** __-prefix private field in example ([462b6f6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/462b6f6ddff5600574cfbf824874f0400387c3af))
* **rpc:** protocol helpers camelCase, adapter matches its class ([1b70bda](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1b70bda4de5ae0e6629c81f9e5095cba4a4a09f0))
* **rpc:** split Types.ts + add errors + privacy prefix sweep ([9abc310](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9abc31047f37555984315ce0a8148c63abaa4f7a))


### Documentation

* **global:** drop version numbers from runtime badges in package docs ([29401e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/29401e59d2786b16ee1ee84e734b42c27d301835))
* **global:** rename package main docs to README.md, rebuild wiki sync ([34d0316](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/34d0316e8ccd6f9a370b1889d14be3fce35ba7b2))


### Miscellaneous

* **rpc:** rename @tundralibs/hub → @tundralibs/rpc + HubServer → Server ([210bc59](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/210bc59a0e9bbf008fbdd3d09f99af39f35b0d05))
