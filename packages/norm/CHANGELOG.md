# Changelog

## [1.15.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.15.0...norm-v1.15.1) (2026-12-07)


### Bug Fixes

* **norm:** require oql 1.6.4 so large-schema filters type-check on an existing lock ([#1070](https://github.com/TundraSoft/TundraLibs/issues/1070)) ([c944fd2](https://github.com/TundraSoft/TundraLibs/commit/c944fd271f536f3d5789af2569492191093b7049))

## [1.15.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.14.0...norm-v1.15.0) (2026-12-06)


### Features

* **norm:** find and findOne accept a projection built at run time ([#1060](https://github.com/TundraSoft/TundraLibs/issues/1060)) ([7dbe7f4](https://github.com/TundraSoft/TundraLibs/commit/7dbe7f48ffc2c438a7fcff647e6f092ad0529979)), closes [#1056](https://github.com/TundraSoft/TundraLibs/issues/1056)
* **norm:** update and upsert payloads accept expression values ([#1059](https://github.com/TundraSoft/TundraLibs/issues/1059)) ([c70f7a1](https://github.com/TundraSoft/TundraLibs/commit/c70f7a140268a6d80b258f61a61304341bf0aec8)), closes [#1055](https://github.com/TundraSoft/TundraLibs/issues/1055)


### Bug Fixes

* **norm:** a reverseAs typed string no longer erases the target entity's typed filter keys ([#1061](https://github.com/TundraSoft/TundraLibs/issues/1061)) ([76d5575](https://github.com/TundraSoft/TundraLibs/commit/76d5575d4e8d97070e3e04e18ffcb992d664781e)), closes [#1057](https://github.com/TundraSoft/TundraLibs/issues/1057)

## [1.14.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.13.0...norm-v1.14.0) (2026-12-02)


### Features

* **norm:** connect with a name, a URL and options ([#1046](https://github.com/TundraSoft/TundraLibs/issues/1046)) ([88bbcf6](https://github.com/TundraSoft/TundraLibs/commit/88bbcf69cdd815ceaf5c5b6b9b83fad766374ff3)), closes [#998](https://github.com/TundraSoft/TundraLibs/issues/998)
* **norm:** norm init scaffolds the name, URL and options form ([#1047](https://github.com/TundraSoft/TundraLibs/issues/1047)) ([1f9d3c8](https://github.com/TundraSoft/TundraLibs/commit/1f9d3c8603f9844270496d2f0d869172bd7dbe7d))


### Performance

* **norm:** renew a cached read's TTL in the read itself on Redis and Memcached ([#1040](https://github.com/TundraSoft/TundraLibs/issues/1040)) ([9ba0f07](https://github.com/TundraSoft/TundraLibs/commit/9ba0f070305e23c23fb4a05df2b317e66d481881)), closes [#1026](https://github.com/TundraSoft/TundraLibs/issues/1026)

## [1.13.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.12.1...norm-v1.13.0) (2026-11-16)


### Features

* **crypt:** bind the mode, key length and PBKDF2 settings into the CBC/CTR MAC ([#846](https://github.com/TundraSoft/TundraLibs/issues/846)) ([f6fc84b](https://github.com/TundraSoft/TundraLibs/commit/f6fc84bbd30b2ee941391afa5ba19f5eb08ddcc1))
* **norm:** convert date and time filter values by column type ([#897](https://github.com/TundraSoft/TundraLibs/issues/897)) ([22c074b](https://github.com/TundraSoft/TundraLibs/commit/22c074b1a4ea0a66cd7cb61c53ae3718964c07e9))
* **norm:** export date and time helpers, with named time zone variants ([#898](https://github.com/TundraSoft/TundraLibs/issues/898)) ([1ff3ea0](https://github.com/TundraSoft/TundraLibs/commit/1ff3ea0d710d34181c8326af1666ba7f9a355d01))
* **norm:** NULL-safe relation keys via nullSafe ([#860](https://github.com/TundraSoft/TundraLibs/issues/860)) ([ad1a33d](https://github.com/TundraSoft/TundraLibs/commit/ad1a33d14432b97f9b15f54f08f36737046a2a01))


### Bug Fixes

* **drivers,norm:** read and write MariaDB dates in UTC ([#844](https://github.com/TundraSoft/TundraLibs/issues/844)) ([70a9ea4](https://github.com/TundraSoft/TundraLibs/commit/70a9ea4282bb42de1438681d71e4f6c527070081))
* **drivers:** connect to a Postgres or Neon database whatever its time zone ([3a5c4f9](https://github.com/TundraSoft/TundraLibs/commit/3a5c4f9411992b88620a186420590e73e3ff7897))
* **drivers:** give a refused MariaDB or Postgres login its own error code ([3a5c4f9](https://github.com/TundraSoft/TundraLibs/commit/3a5c4f9411992b88620a186420590e73e3ff7897))
* **norm:** a MongoDB filter through a relation is met by one related row ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** a MongoDB row carries only the keys the read asks for ([2eb3093](https://github.com/TundraSoft/TundraLibs/commit/2eb30931dbd2dc3333eff746aea354bc60a27ff9))
* **norm:** a to-one relation that can match several rows returns each row once ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** create views after the views they read ([#850](https://github.com/TundraSoft/TundraLibs/issues/850)) ([1abf036](https://github.com/TundraSoft/TundraLibs/commit/1abf0364ae5611b9ea3759ac76f408ff7e51bf84))
* **norm:** date defaults and date filter text mean the same on every host and engine ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** fill nulls and compute a DATE_ADD day on a MongoDB insert ([#935](https://github.com/TundraSoft/TundraLibs/issues/935)) ([83bcb35](https://github.com/TundraSoft/TundraLibs/commit/83bcb356a66de24351629346de1415ca2e9e3ae7))
* **norm:** give a Date filter its own read-cache key ([#888](https://github.com/TundraSoft/TundraLibs/issues/888)) ([f70b56f](https://github.com/TundraSoft/TundraLibs/commit/f70b56fca1574db8cf08d9dd767525c7d080ab3a))
* **norm:** leave a left-out MongoDB field unwritten, and a view's to-one row to the engine ([2eb3093](https://github.com/TundraSoft/TundraLibs/commit/2eb30931dbd2dc3333eff746aea354bc60a27ff9))
* **norm:** read a date-time string with no offset as UTC ([#874](https://github.com/TundraSoft/TundraLibs/issues/874)) ([ecb84f3](https://github.com/TundraSoft/TundraLibs/commit/ecb84f3641f3206b51a64229ee08bc7983d21d01))
* **norm:** read a field a MongoDB document lacks as null ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** refuse a date no calendar has, and read an offset with no colon ([#928](https://github.com/TundraSoft/TundraLibs/issues/928)) ([a6cd889](https://github.com/TundraSoft/TundraLibs/commit/a6cd8891132914638347d513d175b75b5bd4ee01))
* **norm:** refuse an updateOnConflict column the upsert rows do not pass ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** refuse bad defaults at definition and uncopyable upsert columns ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** refuse date text that is not ISO 8601 on a write ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** refuse fan-out filter values, pick to-one rows by key, leave $exists as written ([#933](https://github.com/TundraSoft/TundraLibs/issues/933)) ([9cece9e](https://github.com/TundraSoft/TundraLibs/commit/9cece9e7767ea4dd7a68f87083f6e45cdbb06b56))
* **norm:** report a rejected date string as the caller sent it ([#905](https://github.com/TundraSoft/TundraLibs/issues/905)) ([0211a40](https://github.com/TundraSoft/TundraLibs/commit/0211a40cdcc79d39b133ba6081ff480b29a480af))
* **norm:** return a row once through a nullSafe relation ([#889](https://github.com/TundraSoft/TundraLibs/issues/889)) ([e027eea](https://github.com/TundraSoft/TundraLibs/commit/e027eeaf46a8b0e9b8f6a4e0ebe4733210fb8417))
* **norm:** return each row once for a to-one filter value and keep all-NULL relation matches ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))
* **norm:** store date() as its UTC day and read time() as a string ([#843](https://github.com/TundraSoft/TundraLibs/issues/843)) ([cbe2ba2](https://github.com/TundraSoft/TundraLibs/commit/cbe2ba266ef61b153ca7e69520f934a9ecde1ad3))
* **norm:** store the UTC day for a date() column defaulted from an expression ([#887](https://github.com/TundraSoft/TundraLibs/issues/887)) ([4c07cef](https://github.com/TundraSoft/TundraLibs/commit/4c07cef0d0ce56273005cd62017a5a9e595805d9))
* **norm:** TableLock no longer stalls a SQLite rebuild ([#851](https://github.com/TundraSoft/TundraLibs/issues/851)) ([f8c665c](https://github.com/TundraSoft/TundraLibs/commit/f8c665c4da862567f09384dab92b05d1539cef67))
* **oql:** a $exists inside a CASE condition correlates to the query's table on SQL ([1a127e6](https://github.com/TundraSoft/TundraLibs/commit/1a127e6a0f28cd3efc601c6feadaa8f9625b2cb7))
* **oql:** a MongoDB LIKE pattern matches across a newline, and not before one ([1a127e6](https://github.com/TundraSoft/TundraLibs/commit/1a127e6a0f28cd3efc601c6feadaa8f9625b2cb7))
* **oql:** return each engine's own result again where unreleased code forced them to agree ([1a127e6](https://github.com/TundraSoft/TundraLibs/commit/1a127e6a0f28cd3efc601c6feadaa8f9625b2cb7))


### Documentation

* **norm:** add a dates and time zones page and correct the timestamp notes ([#904](https://github.com/TundraSoft/TundraLibs/issues/904)) ([b4aac10](https://github.com/TundraSoft/TundraLibs/commit/b4aac102fba23bbb340dfcaecacfa9fce0582892))
* **norm:** add upgrade notes for the date, time and NULL changes ([#917](https://github.com/TundraSoft/TundraLibs/issues/917)) ([3351358](https://github.com/TundraSoft/TundraLibs/commit/33513585edf3f76f9b7aded3b936d91b725ee422))
* **norm:** correct the query error code count and the MariaDB TIMESTAMP range ([#936](https://github.com/TundraSoft/TundraLibs/issues/936)) ([3aed317](https://github.com/TundraSoft/TundraLibs/commit/3aed3177e717cc52d67902744252c5b4b69be7a0))
* **norm:** put filter value conversion on the roadmap ([#872](https://github.com/TundraSoft/TundraLibs/issues/872)) ([69a27e8](https://github.com/TundraSoft/TundraLibs/commit/69a27e8c8593ac56bb3e9273cb7c6932e0428f92))
* **norm:** say what a composite-key count through a fanning relation costs ([2eb3093](https://github.com/TundraSoft/TundraLibs/commit/2eb30931dbd2dc3333eff746aea354bc60a27ff9))
* **norm:** the Postgres driver asks for a UTC session, and the upgrade note says what that changes ([82f58ed](https://github.com/TundraSoft/TundraLibs/commit/82f58edab4ede2bda257b8a16d365ddd713b1244))

## [1.12.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.12.0...norm-v1.12.1) (2026-10-20)


### Bug Fixes

* **norm:** do not add unprojected BIGINT/BOOLEAN keys on read ([#813](https://github.com/TundraSoft/TundraLibs/issues/813)) ([636f756](https://github.com/TundraSoft/TundraLibs/commit/636f756029e25b74b8b1cd0b71b052f4c096299c))

## [1.12.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.11.1...norm-v1.12.0) (2026-10-19)


### Features

* **norm:** pluggable migration sources and a database lock ([#804](https://github.com/TundraSoft/TundraLibs/issues/804)) ([a8c2d12](https://github.com/TundraSoft/TundraLibs/commit/a8c2d126814050a3f33682a0e44593349e439c7f))


### Bug Fixes

* **norm:** decode bigint, dates and JSON inside relation values ([#802](https://github.com/TundraSoft/TundraLibs/issues/802)) ([c2d30bb](https://github.com/TundraSoft/TundraLibs/commit/c2d30bb907f7434658767d48e0f24c554d9aab52))
* **norm:** read BIGINT columns back as bigint on every dialect ([#796](https://github.com/TundraSoft/TundraLibs/issues/796)) ([ecceaf6](https://github.com/TundraSoft/TundraLibs/commit/ecceaf60541d4a94d9d0c1756a7e24afe0d11b52))
* **norm:** read BOOLEAN columns back as boolean on every dialect ([#809](https://github.com/TundraSoft/TundraLibs/issues/809)) ([f8f3613](https://github.com/TundraSoft/TundraLibs/commit/f8f3613ffc6bd762c8e4bcaee49ab3bb729333c8))


### Documentation

* **norm:** load the agent guide and cover what agents re-implement ([#808](https://github.com/TundraSoft/TundraLibs/issues/808)) ([be898f1](https://github.com/TundraSoft/TundraLibs/commit/be898f16d9b765951747e240a571b30bd1fe4641))

## [1.11.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.11.0...norm-v1.11.1) (2026-10-07)


### Performance

* **norm:** share compiled entities across Norm instances ([#793](https://github.com/TundraSoft/TundraLibs/issues/793)) ([1d233cd](https://github.com/TundraSoft/TundraLibs/commit/1d233cd081c3f22910aa2fc3e369f38481797893))


### Documentation

* **norm:** park the per-request pinned connection on the roadmap ([#792](https://github.com/TundraSoft/TundraLibs/issues/792)) ([01ce534](https://github.com/TundraSoft/TundraLibs/commit/01ce534d5afd286427bd66e1fb0cb4e904d12988))

## [1.11.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.10.0...norm-v1.11.0) (2026-10-05)


### Features

* **norm:** HKDF cell keys for Workers, and peppered searchable digests ([#767](https://github.com/TundraSoft/TundraLibs/issues/767)) ([47179ef](https://github.com/TundraSoft/TundraLibs/commit/47179efe4fd796edc2075dafc2ba4af3e661bd20))


### Bug Fixes

* **norm:** parse JSON columns SQLite returns as their stored TEXT ([#766](https://github.com/TundraSoft/TundraLibs/issues/766)) ([49c29d8](https://github.com/TundraSoft/TundraLibs/commit/49c29d890fce8b993c9d4378ae0344e3f9e41a0d))
* **norm:** skip the cache prune when an update or delete matched no rows ([#760](https://github.com/TundraSoft/TundraLibs/issues/760)) ([380eaea](https://github.com/TundraSoft/TundraLibs/commit/380eaea2f8cbb49bb3a5de4174d6f3c490c95cd5))

## [1.10.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.6...norm-v1.10.0) (2026-09-27)


### Features

* **norm:** safe upsert conflicts, update payloads and insert-only columns ([#735](https://github.com/TundraSoft/TundraLibs/issues/735)) ([ddab1e3](https://github.com/TundraSoft/TundraLibs/commit/ddab1e34150d98e99e3ec00213a89d58ec96e16b))


### Documentation

* **norm:** cover upsert conflicts and Mongo expression defaults everywhere ([#740](https://github.com/TundraSoft/TundraLibs/issues/740)) ([4be05c5](https://github.com/TundraSoft/TundraLibs/commit/4be05c5bc1e83d8ddf0f70ac035f32a52bb7fe07))
* **norm:** drop the MongoDB upsert caveat now that oql matches SQL ([#739](https://github.com/TundraSoft/TundraLibs/issues/739)) ([75baf00](https://github.com/TundraSoft/TundraLibs/commit/75baf000828b5d4b9cf9962cdc323793915ce99a))

## [1.9.6](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.5...norm-v1.9.6) (2026-09-27)


### Bug Fixes

* **norm:** read legacy zone-less SQLite timestamps as UTC ([#731](https://github.com/TundraSoft/TundraLibs/issues/731)) ([6b08b9e](https://github.com/TundraSoft/TundraLibs/commit/6b08b9e5ac16825caf5a78fe374dc25a2d8512a2))

## [1.9.5](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.4...norm-v1.9.5) (2026-09-26)


### Bug Fixes

* **norm:** cache on Workers KV with a fixed TTL ([#721](https://github.com/TundraSoft/TundraLibs/issues/721)) ([cd5c816](https://github.com/TundraSoft/TundraLibs/commit/cd5c8165cdb9eb7dac944a32a932c243f4d9804e))

## [1.9.4](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.3...norm-v1.9.4) (2026-09-19)


### Bug Fixes

* **norm:** silence the upgrade command in tests, removing a Node 22 test-runner trigger ([#694](https://github.com/TundraSoft/TundraLibs/issues/694)) ([185723c](https://github.com/TundraSoft/TundraLibs/commit/185723c24cb887d24dff2253b06d3559a7b7e507))

## [1.9.3](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.2...norm-v1.9.3) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [1.9.2](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.1...norm-v1.9.2) (2026-09-17)


### Documentation

* **norm,rapid:** fix weekly-health consumer-install doc-check failures ([#679](https://github.com/TundraSoft/TundraLibs/issues/679)) ([d3562ae](https://github.com/TundraSoft/TundraLibs/commit/d3562ae467bd5b93b81e7414d9193bcb9cf015a2))

## [1.9.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.9.0...norm-v1.9.1) (2026-09-13)


### Bug Fixes

* **oql,drivers,norm:** SQLite dbSchema is a physical name prefix, not ATTACH ([#675](https://github.com/TundraSoft/TundraLibs/issues/675)) ([45438af](https://github.com/TundraSoft/TundraLibs/commit/45438afb1aefced3a21c7425296027f9797d54dd))

## [1.9.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.8.0...norm-v1.9.0) (2026-09-13)


### Features

* **norm:** .guardian() — reach Guardian's built-in validators/transforms ([#664](https://github.com/TundraSoft/TundraLibs/issues/664)) ([e21504f](https://github.com/TundraSoft/TundraLibs/commit/e21504f2644a090b57d3c8a0ab21d98f4b98c1fd))
* **norm:** Column.json(Guardian.object({...})) — real per-key JSON validation ([#667](https://github.com/TundraSoft/TundraLibs/issues/667)) ([4d62ffe](https://github.com/TundraSoft/TundraLibs/commit/4d62ffe842588075005987f208cad4674aef38cc))
* **norm:** expose db.repo(key).guardians; three new real-world examples ([#673](https://github.com/TundraSoft/TundraLibs/issues/673)) ([99ae494](https://github.com/TundraSoft/TundraLibs/commit/99ae494b4a14163ae188eef4e325ad3a8e7234d6))
* **norm:** guard() replaces the native validators — one Guardian, caller-ordered ([#668](https://github.com/TundraSoft/TundraLibs/issues/668)) ([9bf7c9d](https://github.com/TundraSoft/TundraLibs/commit/9bf7c9dedd4b4ac55e6bf2d2b68821303aa70ea2))
* **norm:** norm.agent.md, kept fresh by upgrade ([#669](https://github.com/TundraSoft/TundraLibs/issues/669)) ([16c720f](https://github.com/TundraSoft/TundraLibs/commit/16c720f8e17f234ed1bf69d39b3fe0bea120af32))


### Bug Fixes

* **norm:** degrade FK physical constraints gracefully on SQLite/Mongo ([#666](https://github.com/TundraSoft/TundraLibs/issues/666)) ([f750e97](https://github.com/TundraSoft/TundraLibs/commit/f750e97044b6c7aa254a1ef2c33966a26da9654b))
* **norm:** remove live network deps from cli tests, split cli.test.ts ([#672](https://github.com/TundraSoft/TundraLibs/issues/672)) ([674c86f](https://github.com/TundraSoft/TundraLibs/commit/674c86fa4b225f401d6bf357c8d1148361eea3ea))


### Documentation

* **norm:** fix stale per-method validator prose left by [#668](https://github.com/TundraSoft/TundraLibs/issues/668) ([#671](https://github.com/TundraSoft/TundraLibs/issues/671)) ([f1ae1dc](https://github.com/TundraSoft/TundraLibs/commit/f1ae1dc129f67841e2de08b52197a80bca0893c0))

## [1.8.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.7.1...norm-v1.8.0) (2026-09-11)


### Features

* **norm:** id-generator sugar, boolean fk project flags, custom validate() ([#662](https://github.com/TundraSoft/TundraLibs/issues/662)) ([0bfa875](https://github.com/TundraSoft/TundraLibs/commit/0bfa875d50a5837c63d312a329d075a51f771f98))

## [1.7.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.7.0...norm-v1.7.1) (2026-09-09)


### Bug Fixes

* **norm:** use relative imports in cli/ping.ts, prioritize CLI in README ([#659](https://github.com/TundraSoft/TundraLibs/issues/659)) ([907c920](https://github.com/TundraSoft/TundraLibs/commit/907c920d46a63001ea4d33ea4f39c05936edec72))

## [1.7.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.6.0...norm-v1.7.0) (2026-09-09)


### Features

* **norm:** add a CLI (init, upgrade, ping) ([#655](https://github.com/TundraSoft/TundraLibs/issues/655)) ([8daddae](https://github.com/TundraSoft/TundraLibs/commit/8daddaeb392f18aa32864d1c537fe0ebbd1f46e5))


### Documentation

* **norm,rapid:** document the CLI in both READMEs; fix release-PR guard ([#658](https://github.com/TundraSoft/TundraLibs/issues/658)) ([5421ddd](https://github.com/TundraSoft/TundraLibs/commit/5421ddda1e44967041114719703482eac756dc2b))

## [1.6.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.5.0...norm-v1.6.0) (2026-09-06)


### Features

* **norm:** name the instance for cache namespacing and error tracing ([#633](https://github.com/TundraSoft/TundraLibs/issues/633)) ([4c3d341](https://github.com/TundraSoft/TundraLibs/commit/4c3d341c7642a8c32d9aba871cb992c29349479c))

## [1.5.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.4.0...norm-v1.5.0) (2026-08-28)


### Features

* **crypt:** reorganize KDF exports, add Ed25519, key-based AES, otpauth parser ([#621](https://github.com/TundraSoft/TundraLibs/issues/621)) ([a5ea357](https://github.com/TundraSoft/TundraLibs/commit/a5ea357579abbb4fe48bc268738a7360dab64bd8))
* **norm:** derive the cell-encryption key once per process ([#625](https://github.com/TundraSoft/TundraLibs/issues/625)) ([e8e7b79](https://github.com/TundraSoft/TundraLibs/commit/e8e7b790a12c6b1c6624436a3c7971a32ce45527))

## [1.4.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.3.2...norm-v1.4.0) (2026-08-25)


### Features

* **norm:** add opt-in read-query caching layer ([#554](https://github.com/TundraSoft/TundraLibs/issues/554)) ([c92b3b0](https://github.com/TundraSoft/TundraLibs/commit/c92b3b0fe3d8fb8c5cfbc6ef06f6b6e11d0dd8ec))
* **norm:** construct from a database config only; remove the engine option ([#599](https://github.com/TundraSoft/TundraLibs/issues/599)) ([3da2ff6](https://github.com/TundraSoft/TundraLibs/commit/3da2ff684962e4938d761fee03cd8b8599f1785f))
* **norm:** temporal tables and audit (versioned-replica) tables ([#556](https://github.com/TundraSoft/TundraLibs/issues/556)) ([b611c8f](https://github.com/TundraSoft/TundraLibs/commit/b611c8fe3ef63b7cebede16ff807673f7e64a932))


### Bug Fixes

* **norm:** decode SQLite date-typed columns back to Date on read ([#559](https://github.com/TundraSoft/TundraLibs/issues/559)) ([6363805](https://github.com/TundraSoft/TundraLibs/commit/6363805fcd7bbf392af30774f069dd79b3c7f465))


### Documentation

* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))
* **norm:** deepen every option's docs, add a runnable example, fix stale claims ([#557](https://github.com/TundraSoft/TundraLibs/issues/557)) ([7fd4499](https://github.com/TundraSoft/TundraLibs/commit/7fd44996cf4df6a2b3f6dbc1aaef57e0b0167d1a))
* **norm:** use the database config for init everywhere, not a driver instance ([#573](https://github.com/TundraSoft/TundraLibs/issues/573)) ([db52c66](https://github.com/TundraSoft/TundraLibs/commit/db52c663409d0680fc40329b3874c693410fb885))

## [1.3.2](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.3.1...norm-v1.3.2) (2026-08-23)


### Bug Fixes

* **norm:** drop sqlite from the root barrel's eager engine imports ([#538](https://github.com/TundraSoft/TundraLibs/issues/538)) ([e327fe7](https://github.com/TundraSoft/TundraLibs/commit/e327fe74cfeec27a350ee35cc8659fd3518ec089))

## [1.3.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.3.0...norm-v1.3.1) (2026-08-21)


### Refactoring

* **norm:** align with repo conventions ([bede370](https://github.com/TundraSoft/TundraLibs/commit/bede370324a850661e9c58d50dfb7d7d1904ec4b))

## [1.3.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.2.4...norm-v1.3.0) (2026-08-20)


### Features

* **compat:** cross-runtime bench harness and WebServer performance pass ([22b5000](https://github.com/TundraSoft/TundraLibs/commit/22b500054e77359902577e03b7830f2b100d47b6))

## [1.2.4](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.2.3...norm-v1.2.4) (2026-08-18)


### Documentation

* **norm:** correct the Browser/Worker compatibility section, fix a stale unpublished package.json description ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [1.2.3](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.2.2...norm-v1.2.3) (2026-08-17)


### Bug Fixes

* **norm:** harden doc-emitter escaping and use crypto RNG for lock token ([#320](https://github.com/TundraSoft/TundraLibs/issues/320)) ([fd3c51c](https://github.com/TundraSoft/TundraLibs/commit/fd3c51cd1bb526d0aa0469302b226f1479701d44))


### Documentation

* **norm:** document worker compatibility and module entry ([#307](https://github.com/TundraSoft/TundraLibs/issues/307)) ([f55b412](https://github.com/TundraSoft/TundraLibs/commit/f55b4129d2068986dc23c0b0164e6ddda528d82e))

## [1.2.2](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.2.1...norm-v1.2.2) (2026-08-15)


### Bug Fixes

* **drivers:** move engines off the root barrel onto their subpaths ([#286](https://github.com/TundraSoft/TundraLibs/issues/286)) ([02d9d34](https://github.com/TundraSoft/TundraLibs/commit/02d9d343c51ddcf567394698531a3c72e15b28f5))


### Documentation

* **norm:** document the server-only barrel and the edge-safe core entry point ([#285](https://github.com/TundraSoft/TundraLibs/issues/285)) ([f7ad334](https://github.com/TundraSoft/TundraLibs/commit/f7ad334717210a9d940603a7305400f0ff7c0d5a))
* note the extra install on cross-package examples ([#298](https://github.com/TundraSoft/TundraLibs/issues/298)) ([44e1eff](https://github.com/TundraSoft/TundraLibs/commit/44e1effee2ae174946e2cdb0356fbc12d8c9ed4a))

## [1.2.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.2.0...norm-v1.2.1) (2026-08-14)


### Documentation

* **norm:** verify documentation examples and document the public API ([#252](https://github.com/TundraSoft/TundraLibs/issues/252)) ([5537dc5](https://github.com/TundraSoft/TundraLibs/commit/5537dc54fa5dc22823b85a8a4f7c06c5dad78f87))

## [1.2.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.1.2...norm-v1.2.0) (2026-08-13)


### Features

* **norm:** register engines lazily so Norm works on edge runtimes ([#230](https://github.com/TundraSoft/TundraLibs/issues/230)) ([e04fa74](https://github.com/TundraSoft/TundraLibs/commit/e04fa74ef2a4abefbcc58fa1df08075b80d9093a))

## [1.1.2](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.1.1...norm-v1.1.2) (2026-08-12)


### Bug Fixes

* **utils:** harden Events and Options; adopt across the suite ([b32ffc4](https://github.com/TundraSoft/TundraLibs/commit/b32ffc4e9f9a4971070fd1a928141678d7cd4fce))

## [1.1.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.1.0...norm-v1.1.1) (2026-08-09)


### Documentation

* **norm:** adopt tracer.wrap in the witness example ([6cc6ced](https://github.com/TundraSoft/TundraLibs/commit/6cc6ced985bdacb6046dae6ea5144bff307b25cb))

## [1.1.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.0.1...norm-v1.1.0) (2026-08-09)


### Features

* **norm:** add the witness observability hook ([30643d0](https://github.com/TundraSoft/TundraLibs/commit/30643d07e0d9cbb71bb68cf6d9ed08c88ca0bd62))

## [1.0.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.0.0...norm-v1.0.1) (2026-08-09)


### Bug Fixes

* **norm:** remove polynomial-ReDoS backtracking from Migrator dir trim ([262c987](https://github.com/TundraSoft/TundraLibs/commit/262c9875e1ba84a7b05e879b9af03ca9ed93dc80))

## [1.0.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.0.0-dev0.7...norm-v1.0.0) (2026-08-01)


### Features

* TundraLibs 1.0.0 monorepo baseline (supersedes 0.8.x flat libraries) ([3512d64](https://github.com/TundraSoft/TundraLibs/commit/3512d646020b62dbae5442c921bfb086161d0402))

## [1.0.0-dev0.7](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.6...norm-v1.0.0-dev0.7) (2026-07-28)


### Documentation

* **norm:** list decryptError in the README event surface ([d973025](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d97302582a7f60f58bc121e8769f5449e23377e6))

## [1.0.0-dev0.6](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.5...norm-v1.0.0-dev0.6) (2026-07-27)


### Documentation

* **norm:** correct rebuildChunkSize JSDoc non-finite note ([e3fcbdb](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/e3fcbdbf213e5c85677cdd53d8d002353087bb17))
* **norm:** correct rebuildChunkSize JSDoc non-finite note (sibling of [#190](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/190)) ([15081bb](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/15081bb089c30f6c1a2b1b505bc0af56ab899bac))

## [1.0.0-dev0.5](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.4...norm-v1.0.0-dev0.5) (2026-07-27)


### Documentation

* **norm:** correct rebuildChunkSize non-finite behaviour in Migrations doc ([a1eb19b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/a1eb19be27fd9e6af662646868ec33b383055e0e))
* **norm:** correct rebuildChunkSize non-finite note ([07ce821](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/07ce821c71451cd5921b03297b8dde830dca7407))

## [1.0.0-dev0.4](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.3...norm-v1.0.0-dev0.4) (2026-07-25)


### Bug Fixes

* **norm:** resolve round-3 review findings ([efb814d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/efb814d5f65cf46e0cc21cf374f12941d510317f))
* **norm:** resolve round-4 review findings ([7921e96](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/7921e9659d46eada63fcbf18daf44a1a9fc960c4))
* **norm:** resolve round-5 review findings ([4ae1940](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4ae1940915d8507a35f3068b90727027cb7adcd8))


### Documentation

* **norm:** document scope enforcement on upsert/truncate + migrator transaction timeout ([fbf99ea](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/fbf99ea5237f32302dd292ce3f43cc662a1f5019))
* **norm:** document scoped-upsert pre-flight SELECT cost and residual race ([b85df65](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b85df65b70f697b0fa3ba0b5caa31c915dd24160))

## [1.0.0-dev0.3](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.2...norm-v1.0.0-dev0.3) (2026-07-23)


### Bug Fixes

* **norm:** close re-review findings — advisory-lock affinity, scoped hashed filters, chunkSize guard ([b437248](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b437248c75dc4678031ee54712e2f91cfe555f09))
* **norm:** close review findings — migration lock leak, atomic apply, grouped-read warning ([b6f005d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b6f005d9799b2858abad4860490b4b3a0ebb8058))


### Documentation

* refine package descriptions (deno.json summaries) ([#55](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/55)) ([8325f27](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8325f2750e4591bd07ed4c0550f20f859e011a67))

## [1.0.0-dev0.2](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.1...norm-v1.0.0-dev0.2) (2026-07-14)


### Features

* **norm:** opt-in SQL migrations + PlantUML schema export ([#46](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/46)) ([5af0744](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5af0744a9488087976e9c6e8b5c851ee940dddef))


### Bug Fixes

* **norm:** DDL emission ordering — namespaces, FK cycle-break, non-PK-unique defer ([836340e](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/836340e8b60d701d77a4b01990c9f3f9d82b288f))
* **norm:** DDL emission ordering + oql BaseError conformance (MarketMaker report) ([d299f53](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d299f53d28307a09f0f7297256547ed888507f27))
* **norm:** SQLite dbSchema regression + use() reverse-name validation (MarketMaker report) ([e41ff95](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/e41ff951c65ec61d56ceb7b43781653c3978a56a))
* **norm:** standalone use() validates reverse-relation names (field report F6) ([43e3675](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/43e36758a7804eb73a1e92ce00900ef58bcc56f1))


### Documentation

* **norm:** document use() reverse-name validation + SQLite dbSchema provisioning ([04e0767](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/04e07678de9589237c232dac1b7419f159607419))
* **norm:** SQL plan artifacts are opt-in, not written by every snapshot() ([ca9202d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ca9202d318922119aeee909341c94ea5cd3deadb))

## [1.0.0-dev0.1](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/norm-v1.0.0-dev0.0...norm-v1.0.0-dev0.1) (2026-07-14)


### ⚠ BREAKING CHANGES

* **norm:** json emits JSONB; drop Column.jsonb(); add Column.timestamptz()

### Features

* NORM rewrite, drivers overhaul, and independent CI/release pipeline ([f8a0271](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f8a0271f5d023517af6b64873db6bec38b8dd466))
* **norm,oql:** filter auto-join, project option, defaults-fire-on-null, upsert disableUpdate strip ([2f84291](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2f84291978fb7f7bcd6b2dfae64acf9940fb7733))
* **norm:** add column types — tinyint/smallint/int/numeric/clob/binary/varbinary/bit/xml + password ([df45215](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/df45215568559be3ca767dd7b29ab6ad4b6a956e))
* **norm:** at-rest key rotation + read-path decrypt-failure policy ([6cec394](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6cec39442afe78de608f41076df23dce50999847))
* **norm:** column-derived runtime validation via Guardian ([b936e3c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b936e3c6c0a7b713aac107718492fc57b8bf8dec))
* **norm:** Column.password('PBKDF2') — salted, verify-based password storage ([bceb7f6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/bceb7f68ccecc5c59f2ec2d09c446ab03302fb1e))
* **norm:** findWithRelation — eager-load belongsTo / hasOne / hasMany ([ee9b7d1](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ee9b7d1e9dff4134f7ea1936e578c911d0cb620c))
* **norm:** json emits JSONB; drop Column.jsonb(); add Column.timestamptz() ([a5114d6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/a5114d6ee0f655aab8f7a5b6df3d2b080fec15cb))
* **norm:** land the NORM ORM (norm2 rebuild) with driver-delegated transactions ([5b75b2c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5b75b2c9ce137550c3df89cace12fa8f534f9766))
* **norm:** migration system — Migrator, file-based lock, history table, blog integration test ([d8ccd74](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d8ccd7424074e661a683478a7d2e17054e079635))
* **norm:** per-column transforms (beforeWrite/afterRead) + drop postSelect ([d36f178](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d36f178eab5a3635a2ed53f27e6d8ba3613ab130))
* **norm:** port upsert, truncate, findByUnique from norm/norm2 ([9ca3d70](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9ca3d70acc053dfe8013a0e8ffed2ce4bf22ff7b))
* **norm:** PrimaryKeyOf, UniqueKeyOf, ColumnNamesOf + relationship cardinality types ([05da1e8](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/05da1e8bf84837fc911aacf75fd874346442fadf))
* **norm:** read engine-declared capabilities instead of the dialect string ([939b797](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/939b79752c50fdc93935238fddd19e5575525b79))
* **norm:** runtime — Database registry + ModelAccessor with typed CRUD ([d918487](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d91848735136de6e52a7c1f24a2006d4e7a485ae))
* **norm:** scaffold type system — NormColumn, NormTable, derivations ([1d207b4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1d207b4281e2b5633b1987d600a61f1a06d649a2))
* **norm:** schema snapshot + diff (migration v1, no apply yet) ([4d3e104](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4d3e104e12d35a874c2edd3eb23fdd512bf7fcd7))
* **norm:** syncSchemas codegen — scan models dir, emit typed factory mod.ts ([6c7672b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6c7672b80d9d42da92bea7c6609117806c7439ab))
* **norm:** Table.upsert + Table.insertMany ([8c6d0e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8c6d0e58e6dede835fc503fd37b2ab8623a57972))
* **norm:** table/view lifecycle hooks (preInsert, preUpdate, preDelete, postSelect) ([6723d05](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6723d05ec3c5bfd541596d352abd27cf255462eb))
* **norm:** type-check @Rel.[@col](https://github.com/col) in find filters + orderBy ([f402757](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f4027578e412a875e16ce04a6a9371897743d3d0))
* **norm:** v3 phase 5 — the declarative surface executes ([93aa865](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/93aa865d869eb53d787be7eb9609fb9d4b9367f6))
* **norm:** validation pipeline — Guardian fold-in for column.domain + column.validator ([3dfb696](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3dfb696849a290a246a3f26d6a302942668cd67a))
* **oql,norm:** RETURNING projection on INSERT/UPSERT — narrow what comes back ([6af1e4c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6af1e4cee58951fbcf4d4683ce72560c9ab143e1))


### Bug Fixes

* **global:** CI step-0 — hermetic fetch tests, JSR publish-clean workspace ([0f00e5d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0f00e5df1b2e0068fdfc8592e6aed7b4ac36b93b))
* **global:** Formatting ([beb76e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/beb76e427ab0fa202f963705d58e329553aed456))
* node test-suite compatibility (restler deps, doctor gates, crypt invariant) ([9b433e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9b433e461bcff072c99addd5d35fcf4008eaa9ec))
* **norm:** re-export Database + Snapshot types from types/mod.ts ([afc843e](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/afc843eb9ec3bb7daa5880937dcef7078dba40a2))
* **norm:** recurse $and/$or/$not in assertFilterable to close filter bypass ([2ab8506](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2ab8506241223164603025540b6482897b26b6e4))
* **norm:** reference migration modules by their PascalCase filenames ([8d6cb1c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8d6cb1c66be82efe160a8b51d92ae513eef12753))
* **norm:** resolve lint findings (unused import, stale ignores, redundant async, any) ([6349c38](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6349c38f2f16540b06b16bcaa19186abeaa03732))


### Refactoring

* drop legacy norm + norm2, rename norm-final → norm ([d2b9a97](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d2b9a97fc57691ec466910eb692537e0922f816b))
* **norm,norm2:** adopt compat/runtime PID + getEnv ([1be01f8](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1be01f882803e70b393377188d5da2afbd40abb8))
* **norm:** collapse Table+View into single Model&lt;T&gt;; views support relationships ([6d0b195](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6d0b195be6da83fe8904d0ccb22e6ba894d60736))
* **norm:** CONVENTIONS.md sweep — scratch files, privacy, naming, [@throws](https://github.com/throws) ([03cd45d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/03cd45dec3d9820906f705cd0608dd525ac94d7a))
* **norm:** convert Lock.ts to private __field convention ([c1256d0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c1256d07be592836fc1879d355b44e015a2d0277))
* **norm:** drop EncryptionAdapter + flatten accessor hierarchy ([4d112b5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4d112b5d943591fff87ac93a7e404843c4848bf9))
* **norm:** drop findWithRelation + manual eager-load; let OQL handle JOINs natively ([c0aa8e7](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c0aa8e781927a81640bd049568112c7946625259))
* **norm:** drop modelName, rename kind→type, type-aware column variants ([dfbacc4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/dfbacc45290207ea4f672a224bb280620995289b))
* **norm:** flatten domain.{lov,min,max,pattern} to NormColumn root ([14cf122](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/14cf1226b6077fd7d99f6916bdcedc1642ab4d21))
* **norm:** migration file names follow helper/class convention ([3dd5828](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3dd5828a62b9c2bedbd331dcd40c14fc81752ee0))
* **norm:** per-type files + convention sweep across types/asserts/errors ([51398ce](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/51398ce8059e7866e6c6adde987af7a6ad67a4d6))
* **norm:** rename BaseAccessor→Model, Model→Table ([f57120f](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f57120fd9e5f94020145118908eac7741eaaa796))
* **norm:** rename Database→Norm, ModelAccessor→Model; add View support; align with codebase style ([91aeafe](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/91aeafe85cd54b794e0c1afd10b9fedfd80c39ee))
* **norm:** rename ErrorCodes.ts to NormErrorCodes.ts ([6c40560](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6c40560bb44084d9641ec06dc637d26e3c416f20))
* **norm:** replace Query&lt;any&gt; + EngineFacade with typed MigrationAction ([ad06501](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ad065012799f47508bd19211382f2529f5d6c741))
* **norm:** review fixes — stable error codes, perf, dedup, doc/test gaps ([352b51a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/352b51ab5a1b2121a163d9e574015e4a5c40a872))
* **norm:** unify FK+relationships, defineModel helper, single-shot Norm constructor ([1af2e02](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1af2e0288ee8e512d785677fb5fff73ab32647fe))
* **norm:** v3 phase 3b — transplant accessors onto the stage chains ([3ae512e](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3ae512e05374d3784fa3eda84a993e9a8e4da290))
* **norm:** v3 phase 4 — collapse onto Runtime + executor seam ([68e8fe0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/68e8fe0c74411c8888ba3317b36777ce6121285f))
* **norm:** v3 phases 0-3a — executor seam, compiled runtime, pipeline foundations ([47b3a1a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/47b3a1a14202dfc9e141fa83fad71af5bd3decca))
* **oql:** rename INSERT_QUERY to INSERT_FROM_QUERY, export validators, cleanup ([f2a29fd](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f2a29fdaa24de0c9325713738f1949b1cb2876be))
* **rpc:** protocol helpers camelCase, adapter matches its class ([1b70bda](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1b70bda4de5ae0e6629c81f9e5095cba4a4a09f0))


### Documentation

* **global:** drop version numbers from runtime badges in package docs ([29401e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/29401e59d2786b16ee1ee84e734b42c27d301835))
* **global:** LICENSE, community files, generated package index ([ff0293c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ff0293c89c72139b0941cb738b451e4ca9f9ec57))
* **norm:** capture column-transforms / postSelect design decision in TODO ([fd6a826](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/fd6a8267ab8ee37bd37dd4873bded187679e36b9))
* **norm:** DB-compat, benchmark plan, and competitive-comparison backlog ([7baf80c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/7baf80c51247a5e638834fa8eed82fa333c9f06a))
* **norm:** refresh TODO.md to reflect what landed ([50fcffe](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/50fcffe6d9bbc540cea26c0e33d98b5a1061a941))
