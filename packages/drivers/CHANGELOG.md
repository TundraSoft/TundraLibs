# Changelog

## [1.14.1](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.14.0...drivers-v1.14.1) (2026-12-30)


### Bug Fixes

* **drivers:** a connection the server closed while idle is replaced before the next command ([#1361](https://github.com/TundraSoft/TundraLibs/issues/1361)) ([bd5af3a](https://github.com/TundraSoft/TundraLibs/commit/bd5af3a180832bdf3c0133eb1b0ac7ca79b066ac)), refs [#1358](https://github.com/TundraSoft/TundraLibs/issues/1358)

## [1.14.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.13.0...drivers-v1.14.0) (2026-12-29)


### Features

* **drivers:** use version 8 of the MongoDB driver ([#1332](https://github.com/TundraSoft/TundraLibs/issues/1332)) ([60401f9](https://github.com/TundraSoft/TundraLibs/commit/60401f99a7732c4f50a49921847c79d2d2fdcea2))

## [1.13.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.12.0...drivers-v1.13.0) (2026-12-28)


### Features

* **drivers:** the Redis engine subscribes to channels ([#1317](https://github.com/TundraSoft/TundraLibs/issues/1317)) ([37b254d](https://github.com/TundraSoft/TundraLibs/commit/37b254dc5d2f4f75e46a25c998d7829f04019e22))


### Bug Fixes

* **drivers:** a Redis or Postgres connection found dead closes its socket ([#1318](https://github.com/TundraSoft/TundraLibs/issues/1318)) ([bb7dfb9](https://github.com/TundraSoft/TundraLibs/commit/bb7dfb95df6a88e8e369a0edcdf95207a556c712))
* **drivers:** a SQLite connection that met a lock works again ([#1327](https://github.com/TundraSoft/TundraLibs/issues/1327)) ([a852e5e](https://github.com/TundraSoft/TundraLibs/commit/a852e5eb946a1283018abdc57c6d24540a6f5bb1))

## [1.12.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.11.0...drivers-v1.12.0) (2026-12-16)


### Features

* **drivers:** D1Engine runs through a Workers binding inside a Worker ([#1271](https://github.com/TundraSoft/TundraLibs/issues/1271)) ([e48f023](https://github.com/TundraSoft/TundraLibs/commit/e48f0236173f97c25e973d058b72e9bb3c53206b))
* **drivers:** MongoDB fails a TLS mismatch at once and accepts pool.min above 10 ([#1236](https://github.com/TundraSoft/TundraLibs/issues/1236)) ([2814ce3](https://github.com/TundraSoft/TundraLibs/commit/2814ce3204b7a6abdd63871fec559b160ddb2ede))
* **drivers:** the maria engine runs its OQL methods on MySQL ([#1257](https://github.com/TundraSoft/TundraLibs/issues/1257)) ([9d8f027](https://github.com/TundraSoft/TundraLibs/commit/9d8f0277866eba825c6728362743e7101c5dd849))


### Bug Fixes

* **drivers:** an undecodable MariaDB value names its column on mariadb 3.5.6 ([#1277](https://github.com/TundraSoft/TundraLibs/issues/1277)) ([74a996c](https://github.com/TundraSoft/TundraLibs/commit/74a996ccde16dd38ec0122fd33f6ea72278d5e24))
* **drivers:** SELECT … INTO counts as a write ([#1252](https://github.com/TundraSoft/TundraLibs/issues/1252)) ([4777987](https://github.com/TundraSoft/TundraLibs/commit/4777987893b20aafd28125c2416fabc94ab262a3))
* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))


### Documentation

* **drivers:** complete the 1.11.0 upgrade notes and fix the MariaDB repair query ([#1238](https://github.com/TundraSoft/TundraLibs/issues/1238)) ([b130207](https://github.com/TundraSoft/TundraLibs/commit/b1302079d42318cf349a5e1323885fe9d92b3eea))

## [1.11.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.10.0...drivers-v1.11.0) (2026-12-10)


### Features

* **drivers:** engines report their pool ceiling as poolMax ([#1123](https://github.com/TundraSoft/TundraLibs/issues/1123)) ([307807b](https://github.com/TundraSoft/TundraLibs/commit/307807be58aeac57548ee1d35d1cd3a7a4a1cb95))


### Bug Fixes

* **drivers:** a MariaDB connection that died reports CONNECTION_LOST ([#1184](https://github.com/TundraSoft/TundraLibs/issues/1184)) ([7019825](https://github.com/TundraSoft/TundraLibs/commit/70198259d1b4d30c653a860b8df46ab78af59fbf))
* **drivers:** a MariaDB transaction whose timeout fires under a running statement now rejects instead of hanging ([#1148](https://github.com/TundraSoft/TundraLibs/issues/1148)) ([dee13ea](https://github.com/TundraSoft/TundraLibs/commit/dee13ead59b3afb7cf922140fdb69aba1526b3fa))
* **drivers:** a MariaDB value that cannot be decoded fails its query, not the process ([#1200](https://github.com/TundraSoft/TundraLibs/issues/1200)) ([1a21248](https://github.com/TundraSoft/TundraLibs/commit/1a212487f4241ae7767d6ffc66c5a7cbb3446837))
* **drivers:** a nested transaction that swallows a statement failure no longer loses earlier writes silently ([#1086](https://github.com/TundraSoft/TundraLibs/issues/1086)) ([aac1a15](https://github.com/TundraSoft/TundraLibs/commit/aac1a15ce27e6fe1f47ab121aa4013b4ea0ba42c))
* **drivers:** a pooled MariaDB connection the server closes no longer crashes the process ([#1145](https://github.com/TundraSoft/TundraLibs/issues/1145)) ([877389e](https://github.com/TundraSoft/TundraLibs/commit/877389ef754e24b24e7d2acde5c4cc96476f3998))
* **drivers:** a Postgres connection that died reports CONNECTION_LOST on Bun and Node ([#1183](https://github.com/TundraSoft/TundraLibs/issues/1183)) ([af8d90c](https://github.com/TundraSoft/TundraLibs/commit/af8d90c3720cfb8e98cf8123bdbedbe70cc25b3d))
* **drivers:** a Postgres session ended by an idle timeout reports CONNECTION_LOST ([#1179](https://github.com/TundraSoft/TundraLibs/issues/1179)) ([92292e1](https://github.com/TundraSoft/TundraLibs/commit/92292e1c135cee53fffec3642e2cbbcb59da9ecf))
* **drivers:** a Redis or Memcached connection that died reports CONNECTION_LOST ([#1185](https://github.com/TundraSoft/TundraLibs/issues/1185)) ([7a322a2](https://github.com/TundraSoft/TundraLibs/commit/7a322a2603fabf19f26ea46d7995e8713aaac049))
* **drivers:** MariaDB writes a Uint8Array as its bytes ([#1195](https://github.com/TundraSoft/TundraLibs/issues/1195)) ([0d1b464](https://github.com/TundraSoft/TundraLibs/commit/0d1b464cea3b5d8f5abb22865271191e761a77a5))
* **drivers:** move to mongodb 7.8 for the critical SRV advisory CVE-2026-126837 ([#1170](https://github.com/TundraSoft/TundraLibs/issues/1170)) ([e0be807](https://github.com/TundraSoft/TundraLibs/commit/e0be807562ee34a9eecb049822759afc486e1f5a))
* **drivers:** on Deno a whole number beyond the int64 range stores as that REAL ([#1205](https://github.com/TundraSoft/TundraLibs/issues/1205)) ([eb80918](https://github.com/TundraSoft/TundraLibs/commit/eb809181775317fc56aa62d2f773e5af40b01316))
* **drivers:** Postgres keeps every digit of a long fraction in a numeric column ([#1202](https://github.com/TundraSoft/TundraLibs/issues/1202)) ([cde851a](https://github.com/TundraSoft/TundraLibs/commit/cde851aa716bf462845b0b9122c913c288a15131))
* **drivers:** the MongoDB engine honours the ssl and pool options ([#1085](https://github.com/TundraSoft/TundraLibs/issues/1085)) ([0835f08](https://github.com/TundraSoft/TundraLibs/commit/0835f08c72eb8d7f0ea30ba018ec5ac3d0ddce1f))
* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))
* **oql:** CREATE_SCHEMA and DROP_SCHEMA do nothing on MongoDB and SQLite instead of throwing ([#1152](https://github.com/TundraSoft/TundraLibs/issues/1152)) ([f07926d](https://github.com/TundraSoft/TundraLibs/commit/f07926dec49e3e9f4acc465ba4ae314940ccfdd4))


### Documentation

* **drivers:** comments say where a CONNECTION_LOST statement may have run ([#1186](https://github.com/TundraSoft/TundraLibs/issues/1186)) ([560330d](https://github.com/TundraSoft/TundraLibs/commit/560330d336f424838d08c269e126b68b0479a2be))
* **drivers:** createSchema and dropSchema are documented as doing nothing on MongoDB and SQLite ([#1154](https://github.com/TundraSoft/TundraLibs/issues/1154)) ([74d2b0c](https://github.com/TundraSoft/TundraLibs/commit/74d2b0c9dccde3958318d493127cf8ce11168ef9))
* **drivers:** MongoEngine.alterTable says a column rename moves the field in every document ([#1175](https://github.com/TundraSoft/TundraLibs/issues/1175)) ([126bd9f](https://github.com/TundraSoft/TundraLibs/commit/126bd9f7b605cd067c1d3eeddb2d4bef31ff4f45))
* **drivers:** MongoEngine.createSchema is documented as always throwing ([#1131](https://github.com/TundraSoft/TundraLibs/issues/1131)) ([83ea1e1](https://github.com/TundraSoft/TundraLibs/commit/83ea1e13beedcc9cb6781f9702cdae30a4ed77d9))
* **drivers:** what each engine does when the server closes an idle pooled connection ([#1151](https://github.com/TundraSoft/TundraLibs/issues/1151)) ([6819b32](https://github.com/TundraSoft/TundraLibs/commit/6819b3200b2d31bb496a29e6fadb65521840f23f))

## [1.10.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.9.0...drivers-v1.10.0) (2026-12-02)


### Features

* **drivers:** connect timeout for TCP engines and a command deadline for Redis and Memcached ([#1031](https://github.com/TundraSoft/TundraLibs/issues/1031)) ([c0314af](https://github.com/TundraSoft/TundraLibs/commit/c0314aff38b59e440c242bceb7293294b2a2680a))
* **drivers:** Redis eval, getex and unlink; Memcached compare-and-delete and gat ([#1033](https://github.com/TundraSoft/TundraLibs/issues/1033)) ([1ab9338](https://github.com/TundraSoft/TundraLibs/commit/1ab9338ca91b93cdf1dc6ba52556dfb8cb8da395))

## [1.9.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.8.0...drivers-v1.9.0) (2026-11-16)


### Features

* **drivers:** ask Postgres for a UTC session at startup ([#931](https://github.com/TundraSoft/TundraLibs/issues/931)) ([dab99e7](https://github.com/TundraSoft/TundraLibs/commit/dab99e7c3d8c7e6ecead150846e1affa6acc9809))
* **drivers:** refuse a Neon session that is not in UTC ([#870](https://github.com/TundraSoft/TundraLibs/issues/870)) ([46e3779](https://github.com/TundraSoft/TundraLibs/commit/46e377982ed3e4e11aa6ce05f1a3a12b3e47e69f))
* **drivers:** refuse a Postgres session that is not in UTC ([#845](https://github.com/TundraSoft/TundraLibs/issues/845)) ([d292323](https://github.com/TundraSoft/TundraLibs/commit/d292323aebf301d66734b72943bcc5cf2f5e3bbc))


### Bug Fixes

* **drivers,norm:** read and write MariaDB dates in UTC ([#844](https://github.com/TundraSoft/TundraLibs/issues/844)) ([70a9ea4](https://github.com/TundraSoft/TundraLibs/commit/70a9ea4282bb42de1438681d71e4f6c527070081))
* **drivers:** a placeholder scanner Safari can load, with nested Postgres comments ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** accept every zero-offset spelling of UTC in the Postgres time zone check ([#892](https://github.com/TundraSoft/TundraLibs/issues/892)) ([fc13ca4](https://github.com/TundraSoft/TundraLibs/commit/fc13ca4c0a90c2c04e646b1da115be2c683f3530))
* **drivers:** bind a whole number as INTEGER on node:sqlite ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** cast chains, SQLite -0 and a failed Neon zone check ([#926](https://github.com/TundraSoft/TundraLibs/issues/926)) ([053ee0c](https://github.com/TundraSoft/TundraLibs/commit/053ee0c92a39a8ac3861c787b3b93f60761c9616))
* **drivers:** connect to a Postgres or Neon database whatever its time zone ([3a5c4f9](https://github.com/TundraSoft/TundraLibs/commit/3a5c4f9411992b88620a186420590e73e3ff7897))
* **drivers:** give a refused MariaDB or Postgres login its own error code ([3a5c4f9](https://github.com/TundraSoft/TundraLibs/commit/3a5c4f9411992b88620a186420590e73e3ff7897))
* **drivers:** leave a :name: inside quoted text or a comment alone ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** make Neon ping run the UTC session check ([#893](https://github.com/TundraSoft/TundraLibs/issues/893)) ([f9df595](https://github.com/TundraSoft/TundraLibs/commit/f9df5953732a289b944afc83475118c704e53fe0))
* **drivers:** map three errors to the right code and name the object in more messages ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** name the key and column in error messages, never a placeholder ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** send a Date inside a MariaDB array parameter in UTC ([#875](https://github.com/TundraSoft/TundraLibs/issues/875)) ([71738aa](https://github.com/TundraSoft/TundraLibs/commit/71738aa63153ad0e90113b09b2fe42c33b7093a2))
* **drivers:** the non-UTC refusal says what to do behind a pooler ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** type a Date parameter as timestamptz on Neon ([#868](https://github.com/TundraSoft/TundraLibs/issues/868)) ([ec8a03a](https://github.com/TundraSoft/TundraLibs/commit/ec8a03aa73a12edb2a7eca4bc4971b4d1f067d47))
* **oql:** a $exists inside a CASE condition correlates to the query's table on SQL ([1a127e6](https://github.com/TundraSoft/TundraLibs/commit/1a127e6a0f28cd3efc601c6feadaa8f9625b2cb7))
* **oql:** a MongoDB LIKE pattern matches across a newline, and not before one ([1a127e6](https://github.com/TundraSoft/TundraLibs/commit/1a127e6a0f28cd3efc601c6feadaa8f9625b2cb7))
* **oql:** reject a null inside a shorthand list filter ([#920](https://github.com/TundraSoft/TundraLibs/issues/920)) ([b35d568](https://github.com/TundraSoft/TundraLibs/commit/b35d568cf848bb382a4e4826414ff435753d4216))
* **oql:** return each engine's own result again where unreleased code forced them to agree ([1a127e6](https://github.com/TundraSoft/TundraLibs/commit/1a127e6a0f28cd3efc601c6feadaa8f9625b2cb7))


### Documentation

* **drivers:** add upgrade notes for the changes since 1.8.0 ([635f64a](https://github.com/TundraSoft/TundraLibs/commit/635f64a20b17e3e8ebba959d7bb051c3b10911cf))
* **drivers:** correct the UTC session and time zone notes ([#894](https://github.com/TundraSoft/TundraLibs/issues/894)) ([770a78c](https://github.com/TundraSoft/TundraLibs/commit/770a78cc434ab80cc22e4f3af12a1f0c3aab70c0))

## [1.8.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.7.0...drivers-v1.8.0) (2026-10-23)


### Features

* **drivers:** report the engine name to MariaDB and Mongo ([#830](https://github.com/TundraSoft/TundraLibs/issues/830)) ([145125e](https://github.com/TundraSoft/TundraLibs/commit/145125e0cfa8a7c9a2fb741248a288058ea24943))

## [1.7.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.6.0...drivers-v1.7.0) (2026-10-22)


### Features

* **drivers:** multi-key getMany on the Memcached engine ([#821](https://github.com/TundraSoft/TundraLibs/issues/821)) ([bf71693](https://github.com/TundraSoft/TundraLibs/commit/bf71693b31f0b256f4a4b0c4cd7a3bbaa56f2426))
* **drivers:** verify a TLS server by ssl.servername ([#827](https://github.com/TundraSoft/TundraLibs/issues/827)) ([73db002](https://github.com/TundraSoft/TundraLibs/commit/73db002ddc06df4b0aa03f432f69c29c42bad521))

## [1.6.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.5.0...drivers-v1.6.0) (2026-10-19)


### Features

* **drivers:** add a SQLite busyTimeoutMs option ([#807](https://github.com/TundraSoft/TundraLibs/issues/807)) ([b77826d](https://github.com/TundraSoft/TundraLibs/commit/b77826d9cffd027e113a25b35bfa1765bb8b5066))


### Bug Fixes

* **drivers:** open SQLite on Deno when drivers is installed from npm ([#797](https://github.com/TundraSoft/TundraLibs/issues/797)) ([da94bc8](https://github.com/TundraSoft/TundraLibs/commit/da94bc85268ee9a16dd3ec0816ab1aa9cebdb561))

## [1.5.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.4.1...drivers-v1.5.0) (2026-10-07)


### Features

* **drivers:** pool.maxIdle — at most maxIdle idle connections; 0 is a connection per acquire ([#789](https://github.com/TundraSoft/TundraLibs/issues/789)) ([63f77ea](https://github.com/TundraSoft/TundraLibs/commit/63f77ea07c4e2742850c790c852ed986ce641a55))

## [1.4.1](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.4.0...drivers-v1.4.1) (2026-10-01)


### Bug Fixes

* **drivers:** stop a caught SQLite error resurfacing on statement eviction ([#747](https://github.com/TundraSoft/TundraLibs/issues/747)) ([cf2c167](https://github.com/TundraSoft/TundraLibs/commit/cf2c167f4608527c2d9ea5aaa1f41cb92a01f38c))
* **drivers:** stop sending Close per query so Postgres works through Hyperdrive ([#750](https://github.com/TundraSoft/TundraLibs/issues/750)) ([eebcdc2](https://github.com/TundraSoft/TundraLibs/commit/eebcdc23f8c9e8bec3c0b7f78c2e9553b8103a99))

## [1.4.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.3.0...drivers-v1.4.0) (2026-09-29)


### Features

* **drivers:** answer Postgres MD5 password auth behind allowMd5Password ([#744](https://github.com/TundraSoft/TundraLibs/issues/744)) ([f8388cc](https://github.com/TundraSoft/TundraLibs/commit/f8388cc293e38173651ddb661e7d2872f22d7ef0))

## [1.3.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.2.3...drivers-v1.3.0) (2026-09-27)


### Features

* **drivers:** accept an aggregation pipeline in Mongo updates ([#737](https://github.com/TundraSoft/TundraLibs/issues/737)) ([178f23c](https://github.com/TundraSoft/TundraLibs/commit/178f23c87c49841e64f0cdb37f121642474b74b6))

## [1.2.3](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.2.2...drivers-v1.2.3) (2026-09-26)


### Bug Fixes

* **global:** pass the Weekly Health deno-canary lane under TypeScript 7 ([#717](https://github.com/TundraSoft/TundraLibs/issues/717)) ([fee29d6](https://github.com/TundraSoft/TundraLibs/commit/fee29d6e7484b8d8010ecc81789fa939e0a29eb1))

## [1.2.2](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.2.1...drivers-v1.2.2) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [1.2.1](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.2.0...drivers-v1.2.1) (2026-09-13)


### Bug Fixes

* **oql,drivers,norm:** SQLite dbSchema is a physical name prefix, not ATTACH ([#675](https://github.com/TundraSoft/TundraLibs/issues/675)) ([45438af](https://github.com/TundraSoft/TundraLibs/commit/45438afb1aefced3a21c7425296027f9797d54dd))

## [1.2.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.1.4...drivers-v1.2.0) (2026-09-06)


### Features

* **utils:** protect the option-existence check as _hasOption ([#645](https://github.com/TundraSoft/TundraLibs/issues/645)) ([eb2800b](https://github.com/TundraSoft/TundraLibs/commit/eb2800bf54cb586d16f1042760e49d3ad5becc64))

## [1.1.4](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.1.3...drivers-v1.1.4) (2026-08-25)


### Documentation

* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))

## [1.1.3](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.1.2...drivers-v1.1.3) (2026-08-24)


### Bug Fixes

* **drivers:** pin SQLite pool to a single handle; deepen engine & error docs ([#589](https://github.com/TundraSoft/TundraLibs/issues/589)) ([4fd7e34](https://github.com/TundraSoft/TundraLibs/commit/4fd7e345661c0d593cb299b7a44d3f8bf1d3b010))

## [1.1.2](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.1.1...drivers-v1.1.2) (2026-08-23)


### Documentation

* **drivers:** correct Workers/Deno Deploy socket claims in edge docs ([#542](https://github.com/TundraSoft/TundraLibs/issues/542)) ([05f27a2](https://github.com/TundraSoft/TundraLibs/commit/05f27a2d526ff376dfdd90c03bf3cff73d23e40b))

## [1.1.1](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.1.0...drivers-v1.1.1) (2026-08-21)


### Refactoring

* **drivers:** align with repo conventions ([6374049](https://github.com/TundraSoft/TundraLibs/commit/6374049c7ea27bdff675aae0248ce3549d9be276))

## [1.1.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.8...drivers-v1.1.0) (2026-08-20)


### Features

* **compat:** cross-runtime bench harness and WebServer performance pass ([22b5000](https://github.com/TundraSoft/TundraLibs/commit/22b500054e77359902577e03b7830f2b100d47b6))

## [1.0.8](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.7...drivers-v1.0.8) (2026-08-19)


### Documentation

* **drivers:** correct stale pool-design description in PERFORMANCE.md ([#430](https://github.com/TundraSoft/TundraLibs/issues/430)) ([17d23e7](https://github.com/TundraSoft/TundraLibs/commit/17d23e758a2a8b13e3dc400deb285bd2a1ded366))

## [1.0.7](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.6...drivers-v1.0.7) (2026-08-18)


### Documentation

* **drivers:** mention the edge/serverless HTTP dialects in the package description, add a missing package.json license field ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [1.0.6](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.5...drivers-v1.0.6) (2026-08-17)


### Documentation

* **drivers:** add module docs and symbol JSDoc to engine entrypoints ([#318](https://github.com/TundraSoft/TundraLibs/issues/318)) ([9a787a7](https://github.com/TundraSoft/TundraLibs/commit/9a787a7246cc3fd44c42ec67a3ba3a3873dbab18))

## [1.0.5](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.4...drivers-v1.0.5) (2026-08-15)


### Bug Fixes

* **compat:** path fallback, barrel test leak, and the udpSocket hang on Workers ([#283](https://github.com/TundraSoft/TundraLibs/issues/283)) ([317fc0f](https://github.com/TundraSoft/TundraLibs/commit/317fc0fdbaae712ed913a40f70852188508f0e0f))
* **drivers:** move engines off the root barrel onto their subpaths ([#286](https://github.com/TundraSoft/TundraLibs/issues/286)) ([02d9d34](https://github.com/TundraSoft/TundraLibs/commit/02d9d343c51ddcf567394698531a3c72e15b28f5))


### Documentation

* note the extra install on cross-package examples ([#298](https://github.com/TundraSoft/TundraLibs/issues/298)) ([44e1eff](https://github.com/TundraSoft/TundraLibs/commit/44e1effee2ae174946e2cdb0356fbc12d8c9ed4a))

## [1.0.4](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.3...drivers-v1.0.4) (2026-08-14)


### Bug Fixes

* **drivers:** bound _processOption to keyof O for subclass option validation ([#241](https://github.com/TundraSoft/TundraLibs/issues/241)) ([99736fe](https://github.com/TundraSoft/TundraLibs/commit/99736fe8ece08b3b4d5325e9358cdb36c9769ba8))

## [1.0.3](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.2...drivers-v1.0.3) (2026-08-13)


### Bug Fixes

* **drivers:** import compat via subpaths instead of the root barrel ([c6d66b0](https://github.com/TundraSoft/TundraLibs/commit/c6d66b0a70b6cff7ff9c7d7d2d9259ea10911421))
* **drivers:** stop redis/memcached engines importing the root barrel ([7066d91](https://github.com/TundraSoft/TundraLibs/commit/7066d914e9c3aad374a603e2b1c013dd1a48dcb9))

## [1.0.2](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.1...drivers-v1.0.2) (2026-08-12)


### Bug Fixes

* **utils:** harden Events and Options; adopt across the suite ([b32ffc4](https://github.com/TundraSoft/TundraLibs/commit/b32ffc4e9f9a4971070fd1a928141678d7cd4fce))

## [1.0.1](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.0...drivers-v1.0.1) (2026-08-09)


### Documentation

* **drivers:** document the event seam for tracing and metrics ([15016dd](https://github.com/TundraSoft/TundraLibs/commit/15016dd4752510634c6b2a289288cabf8f43ac8c))

## [1.0.0](https://github.com/TundraSoft/TundraLibs/compare/drivers-v1.0.0-dev11...drivers-v1.0.0) (2026-08-01)


### Features

* TundraLibs 1.0.0 monorepo baseline (supersedes 0.8.x flat libraries) ([3512d64](https://github.com/TundraSoft/TundraLibs/commit/3512d646020b62dbae5442c921bfb086161d0402))

## [1.0.0-dev11](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/drivers-v1.0.0-dev10...drivers-v1.0.0-dev11) (2026-07-28)


### Documentation

* **drivers:** fix error-handling examples to use the real engine API ([66168de](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/66168de8a89e4c81ecc9a883edde740416eee255))

## [1.0.0-dev10](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/drivers-v1.0.0-dev9...drivers-v1.0.0-dev10) (2026-07-27)


### Bug Fixes

* **drivers:** skip backtick and [bracket] identifiers in Bun placeholder rewrite ([98d88e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/98d88e5e9af5bb04c1284dd907b2e857f60c6e78))

## [1.0.0-dev9](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/drivers-v1.0.0-dev8...drivers-v1.0.0-dev9) (2026-07-25)


### Bug Fixes

* **drivers:** resolve round-3 review findings ([9e95777](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9e9577734633a7780ce2ff9fadd28a829fe4fe25))
* **drivers:** resolve round-4 review findings ([24ba320](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/24ba320e5bdbe187950d7dd89fc48ca3cce7eb0e))

## [1.0.0-dev8](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/drivers-v1.0.0-dev7...drivers-v1.0.0-dev8) (2026-07-23)


### Bug Fixes

* **drivers:** close re-review findings — tx-timeout busy guard, SCRAM mutual-auth, memcached ttl=0 ([0f46673](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0f466732ab2440fd2f6cf08a38ba4b635bc9d469))
* **drivers:** close review findings — idle-eviction min floor, CAS injection, MULTI connection health ([71cdcfc](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/71cdcfc3a0e6cbe0ce19dfb82de623add0ed6ce5))
* **drivers:** close review findings — idle-eviction min floor, CAS injection, MULTI health ([4ae407c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4ae407c3d132bd653e39cac8c363471781fdb4ef))
* **drivers:** preserve RESP 64-bit integer precision; SASLprep SCRAM passwords ([2d2e0e9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2d2e0e9ebb23429ddb46456722c7a14e97e5002e))


### Documentation

* refine package descriptions (deno.json summaries) ([#55](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/55)) ([8325f27](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8325f2750e4591bd07ed4c0550f20f859e011a67))

## [1.0.0-dev7](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/drivers-v1.0.0-dev6...drivers-v1.0.0-dev7) (2026-07-14)


### ⚠ BREAKING CHANGES

* **dam:** remove deprecated DAM package

### Features

* **cacher:** migrate Redis engine to use @tundralibs/drivers/redis ([0fbf096](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0fbf09698d9c018071c86ff54611af7363c65ce6))
* **compat,hub:** hub package extraction; primitive WebSocketServer; runtime fixes ([24cb4b2](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/24cb4b21a3cc1afdafeb1398f4eb0e3aec2fc583))
* **drivers/mongo:** mirror SQL RETURNING on insert + upsert via re-fetch ([03ba2dc](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/03ba2dcfc1e0668f3e09dfebe7e0893539e13be6))
* **drivers/postgres:** binary parameter format ([da9cce9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/da9cce9f717511b644d8531aa31577138758e365))
* **drivers/sqlite:** file-per-schema directory mode + OQL schema support ([8858db4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8858db4ef2b55933639ea618dc30c48746b822c2))
* **drivers/sqlite:** per-connection prepared-statement cache ([e788519](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/e78851963bb374115601a5d011f5475701ac08fe))
* **drivers/sqlite:** prefer Node built-in node:sqlite, fall back to better-sqlite3 ([3f8eb8d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3f8eb8db58bf3d1f427520e03c78e88879754cf6))
* **drivers:** add MongoDB driver wrapping npm:mongodb ([3c059ac](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3c059acc7ea1ab682f60444a8107069ac7701ed3))
* **drivers:** add Postgres driver written from scratch over wire protocol ([efdb7b8](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/efdb7b8127beab8b2663d48d93913e1351ef2d8d))
* **drivers:** add Redis (RESP3 from scratch) and MariaDB drivers ([f4270fd](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f4270fdca46376b9e83153e2d3cf30cb4fa891a0))
* **drivers:** add SQLEngine abstract layer + standardized error codes ([255b554](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/255b55466e4436828c4173d6a72fcc41a83378ce))
* **drivers:** add SQLite driver with runtime-branched adapter ([7bed294](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/7bed294605bf0d845b69efc2a8a9d16d3dab1e64))
* **drivers:** callback-scoped transaction(fn) with nested savepoints ([5e18e3e](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5e18e3eb686af74ee92530f4fcec6e5705ef618d))
* **drivers:** integrate OQL surface into SQLEngine + MongoEngine ([3d42f17](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3d42f17f2386cd32f19c406ee6137308cb149035))
* **drivers:** self-declared SQL capabilities + Cockroach/PlanetScale alias engines ([06168ac](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/06168ac96739e32c1ded44eadd6f0523a75b5890))
* **drivers:** SQLite ATTACH-in-tx guard via _canRunInTransaction hook ([d58529d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d58529d603cdc551bf606d3a84ff6b77b8829375))
* **drivers:** unify the engine event surface across all engines ([2dc3b16](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2dc3b16a5c963285d6ae6bcfb9a703a13ce38985))
* NORM rewrite, drivers overhaul, and independent CI/release pipeline ([f8a0271](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f8a0271f5d023517af6b64873db6bec38b8dd466))
* **oql,drivers:** bulk UPSERT on Mongo via bulkWrite ([4b89105](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4b8910500b1b87ad106ff66480b95a4121129357))
* **oql/mongo:** discriminated union for translator actions, drop dispatcher casts ([b04c578](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b04c57884da99bad9509487965792fe3960cd14b))
* **oql/translator:** graceful dialect fallbacks + RETURNING reduced to INSERT/UPSERT ([ebdab20](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ebdab200d93ffd5b6de16fce1c7e7e40d7453c42))
* **oql/translator:** MongoTranslator + live tests ([f0c4634](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f0c4634de7495db65e919ba14a2f8252c5f0fbfb))
* **oql/translator:** unified :name: placeholders + per-op RETURNING + live tests ([2e8ec6c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2e8ec6cbc61460fce9f1aed6174463bc609f5777))
* **utils:** add protected _emit for variance-tolerant emission ([5ed7c58](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5ed7c58b47c1bb3d74385b22fa1ebbb8d4a66ae4))


### Bug Fixes

* **drivers,compat-sweep:** three audit bugs; cross-runtime testability ([4a3ff55](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4a3ff551482b02c4cfc94a30c0ae85ea5be0fb29))
* **drivers/memcached:** add()/replace() return false on NOT_STORED ([0541e19](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0541e19a4c45647a04a30a3c1fe941679c636fc7))
* **drivers/memcached:** validate keys to prevent command injection ([2fedd37](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2fedd3709960439be033a8c927e5f22398c85a23))
* **drivers/mongo:** COUNT result.count is row count of data, not the COUNT value ([6633399](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/6633399e28f25a3e04745569bd70cb90a640329f))
* **drivers/postgres:** bound tryReadMessage to live data window ([dd1cae7](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/dd1cae7f1ee4276e1275386e56e8509cb09e1a5c))
* **drivers/test:** widen createEngine return type in shared SQL suite ([d8c29a9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d8c29a9fa249073db2ad17f6c168aa47eb5083f9))
* **drivers:** Add some tests, dogfood testing. ([e187e54](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/e187e541fceeb2ad9304aed6ba72179317ec66a9))
* **drivers:** close idle-acquire race that blew past pool max ([059033a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/059033a7bb1418b5120449dd8b7d73707daf0bcc))
* **drivers:** drop unused import and redundant async (lint) ([402fa23](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/402fa23aea7ecbf4ac3843ce22be0f39cf963c7d))
* **drivers:** lossless SQLite INTEGER handling beyond 2^53 on every runtime ([0f6c483](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0f6c4835ea5c4b5e791a13e69e65907fed81601c))
* **drivers:** normalize SQLEngine COUNT result to { Count } ([cf17275](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/cf17275251adb4038919b0b2113562832d48dc1b))
* **drivers:** pin mongodb to 6.x — mongodb 7 crashes on Bun ([#28](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/28)) ([dfc9cae](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/dfc9cae78f8a9fa2646aab4961333ce8375d0d5f))
* **drivers:** Postgres param oid + SQLite foreign_keys pragma ([98324c3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/98324c316daa10ab7cd50ba990fcd20fe3b59982))
* **drivers:** resolve high/medium review findings ([a5ed0e3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/a5ed0e3184f4b1bd20ada80e00d17069f29f9178))
* **drivers:** SQLite — Bun param mapping + Node graceful skip ([c3b89ab](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c3b89ab3d12afc906cfc458b5fa6d2730544911a))
* **drivers:** use compat file helpers in sqlite attach-leak test ([0c947b4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0c947b4ed17217f26c7395ef4df4675bc7295539))
* **global:** Formatting ([beb76e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/beb76e427ab0fa202f963705d58e329553aed456))
* **oql/sqlite:** emit DELETE FROM for TRUNCATE; detect INSERT/UPDATE/DELETE … RETURNING ([411919a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/411919a3955f84b15bb379480b1e1530e812f9c8))
* **oql:** aggregates / expressions can reference joined columns ([f28d575](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f28d575a44956ff94ac7192b7909d427bcffbad7))
* **oql:** substitute aggregate alias in HAVING clause body ([f6c22cb](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f6c22cb41177e2e8918e0dcb74d7611ae82282c9))
* **oql:** treat empty columnList as 'no constraint' in ColumnIdentifier ([2a01c46](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2a01c466bc378cd50bb005337bb14ee625b67561))


### Performance

* **drivers:** growable receive buffer in PG and Redis connections ([ffc23ea](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ffc23ea63f6910a4cfaefa8d2d4c23396aaca119))


### Refactoring

* **compat:** make TLSOptions mutually exclusive (inline vs file) ([9f43454](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9f43454ad0f46841b9e192749d7dd89ec4eb432e))
* **drivers,compat,cacher:** unify TLS surface, add upgradeTls + Postgres/Redis/Memcached TLS ([34023a5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/34023a5ec1b43d34aaa29876ffb9f6243724bac5))
* **drivers:** drain easy-win TODO items ([bba65ed](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/bba65edb051fdde8f69df1011c12bde99a7dc9d4))
* **drivers:** fold pool into BaseEngine, drop Pool class ([48c81ea](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/48c81ea53c588d5e4aa05c9f6042170637dbecc8))
* **drivers:** medium TODO sweep — type safety + ssl.enforce docs ([76947e2](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/76947e2bfc7e0d1fed9db33e51cde62773d3d688))
* **drivers:** one type per file under types/ ([0efb2a7](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/0efb2a7cc76ebf3d1a95572e833e44ad15d5bfdf))
* **drivers:** privacy prefix sweep — private _x → __x ([eccf292](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/eccf292f602382ffc1309e3df7ecaa65e06b57dc))
* **drivers:** review fixes — dedup, error-mapping coverage, doc/slop cleanup ([c2fe56d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c2fe56d6a12aed5b58f187cc335db408c5685567))
* **drivers:** split multi-class files, rename _tls→tls, route raw throws through DriverError/EngineError ([3acc502](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3acc502bf2b085036e56b3dc1493d04595c7d3f7))
* **drivers:** tighten exports, enrich SQLite error meta ([1ba7f2f](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1ba7f2f770b2da2abd546594d588933e9408da6a))
* **oql/asserts:** rewrite Aggregates.ts in user style ([ee61e38](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ee61e38674a3657a76acfa46b661187b1d14b180))
* **oql/translator:** disable RETURNING on UPDATE for every dialect ([ba647ff](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ba647ffd8ea0937be0f18a72953c8fae04436dcd))
* **oql:** rename INSERT_QUERY to INSERT_FROM_QUERY, export validators, cleanup ([f2a29fd](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f2a29fdaa24de0c9325713738f1949b1cb2876be))


### Documentation

* capture OQL-in-drivers decision for next session ([a25347e](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/a25347e15b76f562a6dade06896e3fa74a42afae))
* **drivers:** edge/serverless HTTP driver build plan ([953f841](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/953f841dc649a66e5e37d7a80e58b5ce35909c2b))
* **drivers:** mark drained TODO items as fixed ([d00a330](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/d00a33005cd52ef9c18b87fc181073d82e435142))
* **drivers:** mark medium TODO items as fixed ([3cb1706](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3cb1706119bcda986ccf4770ef153a7e5be5db73))
* **drivers:** record Postgres/Maria prepared-statement cache as deferred ([012e1ec](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/012e1ecfa7b3ada008dfa12bfc40b5c2b6e16adf))
* **drivers:** rewrite Drivers.md and BaseEngine docs, add per-engine docs ([e58ed66](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/e58ed6612bc6d0695a2102c9d0b87f326c7df1c9))
* **drivers:** sync engine docs with current API ([5081045](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/508104538de34137a4a7357e2a4fd68bb5ce2040))
* **global:** drop version numbers from runtime badges in package docs ([29401e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/29401e59d2786b16ee1ee84e734b42c27d301835))
* **global:** rename package main docs to README.md, rebuild wiki sync ([34d0316](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/34d0316e8ccd6f9a370b1889d14be3fce35ba7b2))
* **non-wip:** strip \`[@since](https://github.com/since) 1.0.0\` from drivers/slogger/crypt/guardian/oql/cacher/id/hub ([4adf84d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4adf84d2a633bc2f016edd7384a657cf472af706))


### Miscellaneous

* **dam:** remove deprecated DAM package ([8ce37e9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8ce37e93d7bd876cdd713b6fda53d23488c5272a))
