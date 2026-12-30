# Changelog

## [1.21.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.20.1...norm-v1.21.0) (2026-12-30)


### Features

* **norm:** a JSON column can hold a list ([#1367](https://github.com/TundraSoft/TundraLibs/issues/1367)) ([4e5b5a1](https://github.com/TundraSoft/TundraLibs/commit/4e5b5a13612b4e763ea1c3ecbb7057b3b03e4180)), refs [#1283](https://github.com/TundraSoft/TundraLibs/issues/1283)


### Bug Fixes

* **norm:** an encrypted column refuses its own ciphertext, and its errors never quote the value ([#1366](https://github.com/TundraSoft/TundraLibs/issues/1366)) ([2e7645f](https://github.com/TundraSoft/TundraLibs/commit/2e7645fc93475e27b12cb03a7ade7ba2cb50f0c7)), refs [#1307](https://github.com/TundraSoft/TundraLibs/issues/1307)


### Documentation

* **norm:** how a lost migration lock shows with one connection ([#1360](https://github.com/TundraSoft/TundraLibs/issues/1360)) ([692e76a](https://github.com/TundraSoft/TundraLibs/commit/692e76ab63e6f76d3b2c08d50998d82deb325c21))

## [1.20.1](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.20.0...norm-v1.20.1) (2026-12-29)


### Documentation

* **norm:** add NORM-OQL wiki guide on repos, OQL IR, locking, and Workers ([#1356](https://github.com/TundraSoft/TundraLibs/issues/1356)) ([787ef13](https://github.com/TundraSoft/TundraLibs/commit/787ef1373150ba2f01bb6e21ae98460b7f138211))

## [1.20.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.19.0...norm-v1.20.0) (2026-12-29)


### Features

* **norm:** a new page for norm design, with undo and a full-page diagram ([#1343](https://github.com/TundraSoft/TundraLibs/issues/1343)) ([7b74636](https://github.com/TundraSoft/TundraLibs/commit/7b746369c8e43b71165d34a0e82be85596612094))
* **norm:** a new table is created with its columns in the declared order ([#1352](https://github.com/TundraSoft/TundraLibs/issues/1352)) ([8035da8](https://github.com/TundraSoft/TundraLibs/commit/8035da8621c6496c4dd0c9260cfb671ccb9d01ca))
* **norm:** the designer lists tables as a tree and explains problems at the field ([#1350](https://github.com/TundraSoft/TundraLibs/issues/1350)) ([acd8bed](https://github.com/TundraSoft/TundraLibs/commit/acd8bed12a89ab6e44830c2ff2dfd15d190549b9))


### Bug Fixes

* **norm:** a command's --help prints its options instead of running it ([#1337](https://github.com/TundraSoft/TundraLibs/issues/1337)) ([b67d4df](https://github.com/TundraSoft/TundraLibs/commit/b67d4df492b14340311fa613e332275154352de0))
* **norm:** a project from norm init connects from a folder with a space in its path ([#1344](https://github.com/TundraSoft/TundraLibs/issues/1344)) ([c2a8952](https://github.com/TundraSoft/TundraLibs/commit/c2a8952ee7d5b9028f76d2c6b5e1c7d91b926ab3))
* **norm:** init and upgrade pick versions that Deno installs ([#1347](https://github.com/TundraSoft/TundraLibs/issues/1347)) ([f971d6f](https://github.com/TundraSoft/TundraLibs/commit/f971d6f6d52498d6a7fd2e003bdebb79f690ad47))
* **norm:** validate findAndLock query before SQLite lock and narrow filter type ([#1336](https://github.com/TundraSoft/TundraLibs/issues/1336)) ([cc39274](https://github.com/TundraSoft/TundraLibs/commit/cc392748a0724e37b05567441d3e8fd5bc4b8a65))


### Documentation

* **norm:** highlight visual schema designer in main README ([#1339](https://github.com/TundraSoft/TundraLibs/issues/1339)) ([39e3e66](https://github.com/TundraSoft/TundraLibs/commit/39e3e662d608fc1cf2a56de64cc6fbd46156b6a8))

## [1.19.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.18.0...norm-v1.19.0) (2026-12-28)


### Features

* **norm:** design files and norm generate ([#1301](https://github.com/TundraSoft/TundraLibs/issues/1301)) ([a9ed1f7](https://github.com/TundraSoft/TundraLibs/commit/a9ed1f7f41b0118a8e213bf8ed78fff83d4df18d))
* **norm:** findAndLock reads rows and holds them until the transaction ends ([#1328](https://github.com/TundraSoft/TundraLibs/issues/1328)) ([66d0414](https://github.com/TundraSoft/TundraLibs/commit/66d0414dfdfbc6d7b00151b5e82e9b51e60c2151))
* **norm:** norm design, a local page to draw and edit a design file ([#1305](https://github.com/TundraSoft/TundraLibs/issues/1305)) ([1744786](https://github.com/TundraSoft/TundraLibs/commit/1744786523d94dd45b21b66813561a9e4ba55520))
* **norm:** the audit replica keeps a source column named auditId; its version key is now _auditId ([#1300](https://github.com/TundraSoft/TundraLibs/issues/1300)) ([b10b19f](https://github.com/TundraSoft/TundraLibs/commit/b10b19f8843b3cd3b268c4b9d7154a86e573c08a))


### Bug Fixes

* **norm:** a binary column takes a Uint8Array default ([#1303](https://github.com/TundraSoft/TundraLibs/issues/1303)) ([cc81213](https://github.com/TundraSoft/TundraLibs/commit/cc81213016640760a76b200d11aa0a9d1402f859))
* **norm:** a MongoDB rebuild copies a renamed column under its new name ([#1299](https://github.com/TundraSoft/TundraLibs/issues/1299)) ([8b811b8](https://github.com/TundraSoft/TundraLibs/commit/8b811b844a925ad2c372a72008f031c87735007c))


### Documentation

* **norm:** a column or entity comment is documentation only and never reaches the database ([#1302](https://github.com/TundraSoft/TundraLibs/issues/1302)) ([abcbc8b](https://github.com/TundraSoft/TundraLibs/commit/abcbc8bd280cbb83f925499afe45e93e441f649b))
* **norm:** a guard may chain before or after encrypt and always checks the plaintext ([#1304](https://github.com/TundraSoft/TundraLibs/issues/1304)) ([c4c2b8a](https://github.com/TundraSoft/TundraLibs/commit/c4c2b8ac3acdf2caffc1da17954bc50e13403b69))
* **norm:** Column.hash documents PBKDF2 and keyed digests, and __proto__ is not a column name ([#1298](https://github.com/TundraSoft/TundraLibs/issues/1298)) ([ac3a13b](https://github.com/TundraSoft/TundraLibs/commit/ac3a13b34f715e9d23c3fa5e31bc42e7658c6f34))

## [1.18.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.17.0...norm-v1.18.0) (2026-12-16)


### Features

* **norm:** DbOf names the type of the handle norm.use returns ([#1289](https://github.com/TundraSoft/TundraLibs/issues/1289)) ([2adce5e](https://github.com/TundraSoft/TundraLibs/commit/2adce5ec9d3e81642ea438ef9df0a6fc11030030)), closes [#1285](https://github.com/TundraSoft/TundraLibs/issues/1285)

## [1.17.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.16.0...norm-v1.17.0) (2026-12-16)


### Features

* **norm:** a cached read can expire a fixed time after it was stored ([#1279](https://github.com/TundraSoft/TundraLibs/issues/1279)) ([02744e3](https://github.com/TundraSoft/TundraLibs/commit/02744e3180dc2e394e40a93018e06a125fb9a26e)), closes [#1272](https://github.com/TundraSoft/TundraLibs/issues/1272)
* **norm:** filterOn and projectOn type-check a column picked at run time ([#1281](https://github.com/TundraSoft/TundraLibs/issues/1281)) ([eff19ca](https://github.com/TundraSoft/TundraLibs/commit/eff19caac33b1b8b56b5d5a76e0bdd937575f359))
* **norm:** rotateKey lists the primary keys of undecryptable cells and finds them in a dry run ([#1246](https://github.com/TundraSoft/TundraLibs/issues/1246)) ([d25e364](https://github.com/TundraSoft/TundraLibs/commit/d25e364b48eb1ebdf1da0482a4ce79fcbae24f2f))
* **norm:** status reports a half-applied version, clearProgress deletes its checkpoint, and verify checks primary keys and foreign-key actions ([#1250](https://github.com/TundraSoft/TundraLibs/issues/1250)) ([dd8be42](https://github.com/TundraSoft/TundraLibs/commit/dd8be427e3070f5d386e328d5b68c35f26a4f8b6))
* **norm:** upsert mirrors audit rows a foreign-key action changes, and re-reads missed conflicts in one query ([#1247](https://github.com/TundraSoft/TundraLibs/issues/1247)) ([f526b31](https://github.com/TundraSoft/TundraLibs/commit/f526b31a28339d172c5615c5e6b61bef6b9ae1d7))


### Bug Fixes

* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))
* **norm:** a MariaDB binary column reads as a plain Uint8Array ([#1228](https://github.com/TundraSoft/TundraLibs/issues/1228)) ([8f00644](https://github.com/TundraSoft/TundraLibs/commit/8f00644d4397f0c5fd0c021c72b7087b95e3f1eb))
* **norm:** a scoped upsert's scope check reads '@' key values as data ([#1251](https://github.com/TundraSoft/TundraLibs/issues/1251)) ([adcd048](https://github.com/TundraSoft/TundraLibs/commit/adcd048040b5aa79dd84bf3f243d9b096d427e22))
* **norm:** a SQLite rebuild waits for the version's index changes, and every call reads snapshots again ([#1248](https://github.com/TundraSoft/TundraLibs/issues/1248)) ([4ca3068](https://github.com/TundraSoft/TundraLibs/commit/4ca30681da7c688f116dfd8408b50a1cb8c25553))
* **norm:** cuid2 loads on Workers, two 1.15 definitions work again, misuse throws norm errors ([#1243](https://github.com/TundraSoft/TundraLibs/issues/1243)) ([18a3b55](https://github.com/TundraSoft/TundraLibs/commit/18a3b55a4fad57e41860e23021330bcec73d1f4d))
* **norm:** every engine locks migrations across hosts, and rollback reads its head inside the locks ([#1242](https://github.com/TundraSoft/TundraLibs/issues/1242)) ([59ce61b](https://github.com/TundraSoft/TundraLibs/commit/59ce61b9ac659e17917f2e37b13313e8fc7de03f))
* **norm:** EXISTS filters keep JSON lists with their relation, and audit follows timestamp and expression keys ([#1241](https://github.com/TundraSoft/TundraLibs/issues/1241)) ([fd89518](https://github.com/TundraSoft/TundraLibs/commit/fd895182d044bac7d1a055c58392eaf284dcd82e))
* **norm:** on a one-connection pool a second advisory-lock caller waits for the first ([#1255](https://github.com/TundraSoft/TundraLibs/issues/1255)) ([46893b1](https://github.com/TundraSoft/TundraLibs/commit/46893b105d26bbd12c374497275556bad683e000))
* **norm:** truncate keeps audit and temporal history, and a lifted relation filter reads null and patterns as a join does ([#1254](https://github.com/TundraSoft/TundraLibs/issues/1254)) ([e403d75](https://github.com/TundraSoft/TundraLibs/commit/e403d7517c28b79710e1537a5780d7cbc9e933c5))


### Documentation

* **norm:** correct the review findings in the norm docs ([#1239](https://github.com/TundraSoft/TundraLibs/issues/1239)) ([765926b](https://github.com/TundraSoft/TundraLibs/commit/765926b9ce995c3a2cfc0a835360297d911d27af))
* **norm:** file the unreleased 1.16.1 upgrade notes under 1.17.0 ([#1259](https://github.com/TundraSoft/TundraLibs/issues/1259)) ([33ca797](https://github.com/TundraSoft/TundraLibs/commit/33ca79704fb02c9609d616f73d6171e597b6580b))
* **norm:** the d1 dialect runs through a Worker's D1 binding ([#1276](https://github.com/TundraSoft/TundraLibs/issues/1276)) ([dac72f8](https://github.com/TundraSoft/TundraLibs/commit/dac72f856c5c286fde1c379cb4c49e709a4fa21e))
* **norm:** the MariaDB repair query and the migration notes cover MySQL ([#1258](https://github.com/TundraSoft/TundraLibs/issues/1258)) ([eb82572](https://github.com/TundraSoft/TundraLibs/commit/eb82572d1203e44d43ba87b1d24f245eea393408))

## [1.16.0](https://github.com/TundraSoft/TundraLibs/compare/norm-v1.15.1...norm-v1.16.0) (2026-12-10)


### Features

* **norm:** a temporal entity can replace a scheduled version that has not started ([#1162](https://github.com/TundraSoft/TundraLibs/issues/1162)) ([21666e2](https://github.com/TundraSoft/TundraLibs/commit/21666e2a76d35627dd9c4bc72f1701a4abd9da8e))
* **norm:** EngineError is exported, and the docs say database errors arrive as it ([#1116](https://github.com/TundraSoft/TundraLibs/issues/1116)) ([55628e4](https://github.com/TundraSoft/TundraLibs/commit/55628e421f67203229caef041823f64f4c367e87))
* **norm:** Migrator.verify reports where the live database differs from the applied snapshot ([#1163](https://github.com/TundraSoft/TundraLibs/issues/1163)) ([3da8e61](https://github.com/TundraSoft/TundraLibs/commit/3da8e61ebb7c4514835bf73e0e50a52ef7455c7e))
* **norm:** rotateKey can skip cells that will not decrypt and report them ([#1110](https://github.com/TundraSoft/TundraLibs/issues/1110)) ([017d824](https://github.com/TundraSoft/TundraLibs/commit/017d824ba5eefbab2f486a89385826870c28244a))
* **norm:** the engine's capabilities are readable from Norm and NormDb ([#1096](https://github.com/TundraSoft/TundraLibs/issues/1096)) ([0473925](https://github.com/TundraSoft/TundraLibs/commit/047392583f83b394d718fcf80ec127ced0d8f3f7))
* **norm:** truncate cascade empties the referencing tables on every engine ([#1082](https://github.com/TundraSoft/TundraLibs/issues/1082)) ([94e3ca9](https://github.com/TundraSoft/TundraLibs/commit/94e3ca9eaf29790a866a02d14899dc4ce30eabbe))


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))
* **norm:** a binary column filters by its bytes and reads as a Uint8Array ([#1197](https://github.com/TundraSoft/TundraLibs/issues/1197)) ([cf5b686](https://github.com/TundraSoft/TundraLibs/commit/cf5b68680d875db99e63527add245b609c0b55a3))
* **norm:** a binary column read through a relation is a Uint8Array ([#1212](https://github.com/TundraSoft/TundraLibs/issues/1212)) ([d102d55](https://github.com/TundraSoft/TundraLibs/commit/d102d550b47286f1afe8cbb13b0f0b99eaf8fc3b))
* **norm:** a bit column is a SMALLINT on Postgres ([#1223](https://github.com/TundraSoft/TundraLibs/issues/1223)) ([89278bc](https://github.com/TundraSoft/TundraLibs/commit/89278bc24816881248a93737fbfa00c8800ad612))
* **norm:** a cached read no longer returns another projection's masked or unmasked value ([#1087](https://github.com/TundraSoft/TundraLibs/issues/1087)) ([ae4a55c](https://github.com/TundraSoft/TundraLibs/commit/ae4a55c355281b009c75010f86d5a1c82ea407cc))
* **norm:** a dbSchema on MongoDB is no longer reported as ignored ([#1135](https://github.com/TundraSoft/TundraLibs/issues/1135)) ([bc4153b](https://github.com/TundraSoft/TundraLibs/commit/bc4153bf3bdbff1e508a21149c4862ecc04f3ed9))
* **norm:** a decimal column reads as a number on Postgres ([#1214](https://github.com/TundraSoft/TundraLibs/issues/1214)) ([ecce83c](https://github.com/TundraSoft/TundraLibs/commit/ecce83c4a248cf88bc353fa9fbf7f407bb502a6c))
* **norm:** a default on a column outside the pick-list is stored as the column's guardian returns it ([#1143](https://github.com/TundraSoft/TundraLibs/issues/1143)) ([57f9146](https://github.com/TundraSoft/TundraLibs/commit/57f91462882f89b28fd1a803c28018ba10539ba9))
* **norm:** a default on a column outside the pick-list obeys the column's rules ([#1101](https://github.com/TundraSoft/TundraLibs/issues/1101)) ([0a9a03d](https://github.com/TundraSoft/TundraLibs/commit/0a9a03dd72852efa8cc2cdf162810504da6d2ad3))
* **norm:** a default takes beforeWrite before its guard, as a written value does ([#1193](https://github.com/TundraSoft/TundraLibs/issues/1193)) ([de151bd](https://github.com/TundraSoft/TundraLibs/commit/de151bd3dc482c7f2c8ceff5a647a714cf71b6b3))
* **norm:** a failed migration resumes at the statement that failed ([#1115](https://github.com/TundraSoft/TundraLibs/issues/1115)) ([26722cd](https://github.com/TundraSoft/TundraLibs/commit/26722cd131a72a5d70f99f17ff3f70ed98443338))
* **norm:** a filter through a to-many relation can ask for rows with no related row, and can compare with a column of the row itself ([#1113](https://github.com/TundraSoft/TundraLibs/issues/1113)) ([5211364](https://github.com/TundraSoft/TundraLibs/commit/52113648b3c24012f563e242ad176c9cac9fcc8c))
* **norm:** a filter value spelled like a relation column is text again on update and delete ([#1149](https://github.com/TundraSoft/TundraLibs/issues/1149)) ([2827d06](https://github.com/TundraSoft/TundraLibs/commit/2827d06473ce221fac549076acc9281b496ff917))
* **norm:** a foreign key to a view no longer creates a constraint that fails every insert ([#1099](https://github.com/TundraSoft/TundraLibs/issues/1099)) ([1a0b1b7](https://github.com/TundraSoft/TundraLibs/commit/1a0b1b758146b40be3c13ad4f6e19fcb0261cdad))
* **norm:** a foreign key to columns that are not unique no longer creates a constraint the database cannot hold ([#1132](https://github.com/TundraSoft/TundraLibs/issues/1132)) ([654990f](https://github.com/TundraSoft/TundraLibs/commit/654990f264d996a0c5ddc728e746b28795901675))
* **norm:** a foreign key whose columns are in another order than its target key now migrates on MariaDB ([#1138](https://github.com/TundraSoft/TundraLibs/issues/1138)) ([c4bd3de](https://github.com/TundraSoft/TundraLibs/commit/c4bd3dea145b2733e9ed7ddfd02a4e0d216cd4f9))
* **norm:** a JSON column can be filtered by a whole value ([#1119](https://github.com/TundraSoft/TundraLibs/issues/1119)) ([5511f59](https://github.com/TundraSoft/TundraLibs/commit/5511f59d0afa1206a9a19d4726362111c9bf727b))
* **norm:** a JSON column declared with a shape can be filtered without a cast ([#1141](https://github.com/TundraSoft/TundraLibs/issues/1141)) ([da840a6](https://github.com/TundraSoft/TundraLibs/commit/da840a61f4b3cbe0303ee1c49e033e582b229bd3))
* **norm:** a key or scope value that spells a column is data ([#1080](https://github.com/TundraSoft/TundraLibs/issues/1080)) ([e26e00f](https://github.com/TundraSoft/TundraLibs/commit/e26e00fba6b9952109735be07f8d31cc07b47ecb))
* **norm:** a migration source on Neon no longer runs without a lock ([#1111](https://github.com/TundraSoft/TundraLibs/issues/1111)) ([8a45103](https://github.com/TundraSoft/TundraLibs/commit/8a4510319cafae80ffa1eece5f63917db3797c65))
* **norm:** a migration stops when the server closes the connection holding its advisory lock ([#1153](https://github.com/TundraSoft/TundraLibs/issues/1153)) ([28a8146](https://github.com/TundraSoft/TundraLibs/commit/28a8146abecce63604e8d7457fe6db2460fde6e8))
* **norm:** a migration with a dbSchema applies on MongoDB instead of throwing ([#1130](https://github.com/TundraSoft/TundraLibs/issues/1130)) ([a7abc1d](https://github.com/TundraSoft/TundraLibs/commit/a7abc1de6a1c6cf8040c78d83cfcdb29b5417a13))
* **norm:** a migrator whose lock was taken over stops with LOCK_LOST ([#1194](https://github.com/TundraSoft/TundraLibs/issues/1194)) ([b083498](https://github.com/TundraSoft/TundraLibs/commit/b083498bf7be4d0754dce06730bcce9ce16b592d))
* **norm:** a MongoDB unique index over a nullable column lets in any number of documents without a value ([#1181](https://github.com/TundraSoft/TundraLibs/issues/1181)) ([5c3ddc9](https://github.com/TundraSoft/TundraLibs/commit/5c3ddc957c2d287451252ec37af0ec466757412c))
* **norm:** a NOT NULL column outside the insert pick-list with no value fails validation before any query ([#1161](https://github.com/TundraSoft/TundraLibs/issues/1161)) ([ff77243](https://github.com/TundraSoft/TundraLibs/commit/ff7724395fe9759dad9a1a48e6f6f161acb39d9f))
* **norm:** a numeric expression written to a text column is stored as text on every engine ([#1078](https://github.com/TundraSoft/TundraLibs/issues/1078)) ([904e8c7](https://github.com/TundraSoft/TundraLibs/commit/904e8c70983d7c1c85138c1d02d4fe3ce8a64378))
* **norm:** a pattern on find that names no relation column is matched as text ([#1188](https://github.com/TundraSoft/TundraLibs/issues/1188)) ([f4ac47f](https://github.com/TundraSoft/TundraLibs/commit/f4ac47f76a8a5f3aaad6c0ce04e3c13a30155237))
* **norm:** a pending migration snapshot edited by hand is refused before it is applied ([#1147](https://github.com/TundraSoft/TundraLibs/issues/1147)) ([ed475e3](https://github.com/TundraSoft/TundraLibs/commit/ed475e324d8930bf9b5bc8d3e83c226ec5fe6178))
* **norm:** a projection that returns two values under one key is refused before the query is built ([#1098](https://github.com/TundraSoft/TundraLibs/issues/1098)) ([03325b9](https://github.com/TundraSoft/TundraLibs/commit/03325b934a504f748c61671a4ed3180228f04448))
* **norm:** a read in flight during a write no longer leaves stale rows in the cache ([#1108](https://github.com/TundraSoft/TundraLibs/issues/1108)) ([9ed56d9](https://github.com/TundraSoft/TundraLibs/commit/9ed56d9bda7560553660536acf4e6fd89174f8bb))
* **norm:** a rebuilt table keeps its rows when its parent is dropped, and views over it keep working ([#1084](https://github.com/TundraSoft/TundraLibs/issues/1084)) ([e2a0e84](https://github.com/TundraSoft/TundraLibs/commit/e2a0e844d650f377569ec89bfa370b16114002df))
* **norm:** a relation column as a filter value on update or delete is refused ([#1140](https://github.com/TundraSoft/TundraLibs/issues/1140)) ([582664b](https://github.com/TundraSoft/TundraLibs/commit/582664b30cad8b328dceaddeed9713427abc094e))
* **norm:** a renamed projected column comes back as the same type as the unrenamed one ([#1105](https://github.com/TundraSoft/TundraLibs/issues/1105)) ([b579d30](https://github.com/TundraSoft/TundraLibs/commit/b579d30ba617bb99f5dca19cf645178c970c1b5b))
* **norm:** a renamed table's foreign keys can be dropped in a later version ([#1107](https://github.com/TundraSoft/TundraLibs/issues/1107)) ([8b1c794](https://github.com/TundraSoft/TundraLibs/commit/8b1c794951467d0880443bcb8610d5be686b044f))
* **norm:** a table or view can move to another dbSchema ([#1103](https://github.com/TundraSoft/TundraLibs/issues/1103)) ([c218eaa](https://github.com/TundraSoft/TundraLibs/commit/c218eaab78672fa429329d8f1d38e85f017b4dc2))
* **norm:** a table rebuild no longer deletes or orphans rows in tables that reference it ([#1074](https://github.com/TundraSoft/TundraLibs/issues/1074)) ([3d33b4b](https://github.com/TundraSoft/TundraLibs/commit/3d33b4b48730beb3bbf97fbaba5060cd43c20567))
* **norm:** a table rebuild works when a foreign key points at a unique column of the same table ([#1190](https://github.com/TundraSoft/TundraLibs/issues/1190)) ([1cccc28](https://github.com/TundraSoft/TundraLibs/commit/1cccc283b39b9abc93b3a396a895c43ab8895d48))
* **norm:** a table with a foreign key to itself rebuilds on Postgres and MariaDB ([#1215](https://github.com/TundraSoft/TundraLibs/issues/1215)) ([db57098](https://github.com/TundraSoft/TundraLibs/commit/db5709850137432e8757f86abaae14d70d80c94c))
* **norm:** a temporal key can be written before its scheduled first version, and twice in one batch ([#1102](https://github.com/TundraSoft/TundraLibs/issues/1102)) ([56ccf4d](https://github.com/TundraSoft/TundraLibs/commit/56ccf4d53ae4258598df86f0766c85285196b594))
* **norm:** a temporal key on a peppered digest closes the version written before the pepper ([#1144](https://github.com/TundraSoft/TundraLibs/issues/1144)) ([32b3edc](https://github.com/TundraSoft/TundraLibs/commit/32b3edc1fd2489339208f6e403f065b9240f9e02))
* **norm:** a temporal table keyed on a hashed column can take a second version ([#1097](https://github.com/TundraSoft/TundraLibs/issues/1097)) ([ea6b838](https://github.com/TundraSoft/TundraLibs/commit/ea6b838f02ecf3dab84052d7fd8f34489e87b116))
* **norm:** a value filter on a view's encrypted hashed column fails with a clear error ([#1104](https://github.com/TundraSoft/TundraLibs/issues/1104)) ([db1842e](https://github.com/TundraSoft/TundraLibs/commit/db1842e7b04e70db1a9bffd660056aef21e57ae5))
* **norm:** an applied snapshot edited by hand is reported as drift ([#1122](https://github.com/TundraSoft/TundraLibs/issues/1122)) ([a715399](https://github.com/TundraSoft/TundraLibs/commit/a7153997acb9112d8a3206b34fb5ae4ac0db8b6c))
* **norm:** an audited truncate on MariaDB commits or rolls back with its audit replica ([#1173](https://github.com/TundraSoft/TundraLibs/issues/1173)) ([2af2558](https://github.com/TundraSoft/TundraLibs/commit/2af255876c1d9c79e1270758d93951a8d1669ea7))
* **norm:** an enum column of numbers with a fraction is stored as DOUBLE ([#1127](https://github.com/TundraSoft/TundraLibs/issues/1127)) ([6c38ce7](https://github.com/TundraSoft/TundraLibs/commit/6c38ce7bdf3ba79e9bcb998553070da32732e6b0))
* **norm:** an upsert batch with null conflict keys returns each row once ([#1187](https://github.com/TundraSoft/TundraLibs/issues/1187)) ([0b11aaa](https://github.com/TundraSoft/TundraLibs/commit/0b11aaa35bb02f6312112bdbe9eeed1ebf769be7))
* **norm:** an upsert that leaves a conflict alone returns the row whatever form the engine holds its key in ([#1142](https://github.com/TundraSoft/TundraLibs/issues/1142)) ([c91c543](https://github.com/TundraSoft/TundraLibs/commit/c91c54356b88961a532ccbb513f21b79986e1ac4))
* **norm:** an upsert that leaves a conflict alone returns the row when a conflict key is a boolean ([#1109](https://github.com/TundraSoft/TundraLibs/issues/1109)) ([60ecdcf](https://github.com/TundraSoft/TundraLibs/commit/60ecdcfd574e74f0d5a6dbbf519efee8df761ac9))
* **norm:** an upsert with a JSON conflict key returns the row a conflict left alone ([#1201](https://github.com/TundraSoft/TundraLibs/issues/1201)) ([f829989](https://github.com/TundraSoft/TundraLibs/commit/f829989e5a10aeae559f1921e4143ed3c200fd2b))
* **norm:** definitions that can never work are refused when they are defined ([#1126](https://github.com/TundraSoft/TundraLibs/issues/1126)) ([60da347](https://github.com/TundraSoft/TundraLibs/commit/60da34739db1020f27b19ff89e6635f726979e60))
* **norm:** disconnect closes the read cache's backend connections ([#1112](https://github.com/TundraSoft/TundraLibs/issues/1112)) ([daa698b](https://github.com/TundraSoft/TundraLibs/commit/daa698b0b81ef502d2ecf8f498a4668cd2dcd8a9))
* **norm:** empty payloads, empty filter lists, bad paging and relation filters on update or delete are norm errors with a code ([#1117](https://github.com/TundraSoft/TundraLibs/issues/1117)) ([2df07bf](https://github.com/TundraSoft/TundraLibs/commit/2df07bfd49f38559282e2282a8309a322b614c7e))
* **norm:** every begun transaction ends with a commit or a rollback event ([#1106](https://github.com/TundraSoft/TundraLibs/issues/1106)) ([ec33b1b](https://github.com/TundraSoft/TundraLibs/commit/ec33b1b081672d6dd6b0ee2f22699d35480843f5))
* **norm:** flipping a view's materialized flag recreates the view ([#1095](https://github.com/TundraSoft/TundraLibs/issues/1095)) ([af40902](https://github.com/TundraSoft/TundraLibs/commit/af40902d4c2abd5b2bd7ebc42c1f6c3dde894f27))
* **norm:** hiding an encrypted hashed column hides its hash column too ([#1092](https://github.com/TundraSoft/TundraLibs/issues/1092)) ([f9ee136](https://github.com/TundraSoft/TundraLibs/commit/f9ee13613e9cc167dce60c6d864ccd51a200574c))
* **norm:** Migrator.status lists pending snapshots edited by hand ([#1189](https://github.com/TundraSoft/TundraLibs/issues/1189)) ([3b72333](https://github.com/TundraSoft/TundraLibs/commit/3b72333295a4ea9dc23c5232d52549f181077e8b))
* **norm:** on MariaDB a bit column reads as a number and relation bytes keep every byte ([#1213](https://github.com/TundraSoft/TundraLibs/issues/1213)) ([50ce33a](https://github.com/TundraSoft/TundraLibs/commit/50ce33a0d001a8c548cbb1bc66c556a23c4a05c4))
* **norm:** on MariaDB a foreign key from a table with a dbSchema to a table without one reaches the right table ([#1134](https://github.com/TundraSoft/TundraLibs/issues/1134)) ([d62e5fa](https://github.com/TundraSoft/TundraLibs/commit/d62e5fa5d4d7e9c86b383d636a71e22f7c10e93d))
* **norm:** on MariaDB a table with its own foreign keys can be rebuilt ([#1146](https://github.com/TundraSoft/TundraLibs/issues/1146)) ([9ec68ad](https://github.com/TundraSoft/TundraLibs/commit/9ec68ad35099c01884f9d356b9cd0d9c272ff643))
* **norm:** on MongoDB an insert that leaves a NOT NULL column without a value fails validation ([#1196](https://github.com/TundraSoft/TundraLibs/issues/1196)) ([37d4983](https://github.com/TundraSoft/TundraLibs/commit/37d4983cfd39b6cdd706b32a5d7a076c67758ff9))
* **norm:** replacing a scheduled temporal version updates it in place ([#1171](https://github.com/TundraSoft/TundraLibs/issues/1171)) ([b22def2](https://github.com/TundraSoft/TundraLibs/commit/b22def246bd2d4ca4befee52ae3d41589f63e90b))
* **norm:** rolling back a rename keeps the data ([#1083](https://github.com/TundraSoft/TundraLibs/issues/1083)) ([c27ff5c](https://github.com/TundraSoft/TundraLibs/commit/c27ff5cc0504b34164517b57855f4c7733563782))
* **norm:** rotateKey re-encrypts audit tables ([#1089](https://github.com/TundraSoft/TundraLibs/issues/1089)) ([05f7696](https://github.com/TundraSoft/TundraLibs/commit/05f76969fb8db97f0fac8e6234823ee2778259a1))
* **norm:** silence the ping command in tests, removing a Node 22 test-runner trigger ([#1220](https://github.com/TundraSoft/TundraLibs/issues/1220)) ([cc42f4c](https://github.com/TundraSoft/TundraLibs/commit/cc42f4c58b9a1bab74b4c7d41db696a697bb0fd1))
* **norm:** SQLite creates a table with a key to its own unique column, and two tables with keys to each other ([#1216](https://github.com/TundraSoft/TundraLibs/issues/1216)) ([29bfa80](https://github.com/TundraSoft/TundraLibs/commit/29bfa809fbcd860f84985afd81372ac94916b4d6))
* **norm:** the audit table follows filter-changing updates, key changes and foreign-key cascades ([#1091](https://github.com/TundraSoft/TundraLibs/issues/1091)) ([3872caf](https://github.com/TundraSoft/TundraLibs/commit/3872caf4e3821c20b2a8e0833a8ca8208ea28d55))
* **norm:** the migration advisory lock is released on the connection that took it ([#1124](https://github.com/TundraSoft/TundraLibs/issues/1124)) ([9aa4807](https://github.com/TundraSoft/TundraLibs/commit/9aa48074c8d523b6a1d5414b0628c7c2c83f9a97))
* **norm:** the NOT NULL warning on MongoDB says what happens there ([#1191](https://github.com/TundraSoft/TundraLibs/issues/1191)) ([fc43213](https://github.com/TundraSoft/TundraLibs/commit/fc43213b57dc34c9184345ab2b95bccf7e19ac2a))
* **norm:** the read cache of a child table follows every foreign-key action ([#1100](https://github.com/TundraSoft/TundraLibs/issues/1100)) ([6f215cb](https://github.com/TundraSoft/TundraLibs/commit/6f215cb5c44968b137c98a0e7d3b201ee9e9e73a))
* **norm:** Turso and D1 rebuild a table with a foreign key to itself by copying parents first ([#1218](https://github.com/TundraSoft/TundraLibs/issues/1218)) ([b280a98](https://github.com/TundraSoft/TundraLibs/commit/b280a9815f0ee184f539629218c501fa138384ad))
* **norm:** update and delete name an unknown relation in a filter key the way find does ([#1150](https://github.com/TundraSoft/TundraLibs/issues/1150)) ([509d0a0](https://github.com/TundraSoft/TundraLibs/commit/509d0a0ce40411aed657e5aa1c5a6d9482970c59))


### Performance

* **norm:** a table moves to another dbSchema in place, without a copy ([#1128](https://github.com/TundraSoft/TundraLibs/issues/1128)) ([b5a06f3](https://github.com/TundraSoft/TundraLibs/commit/b5a06f3e1139cc5e3378878e36a6d171f02a9b04))


### Refactoring

* **norm:** validateRows drops its workaround for guardian's old strict-mode error ([#1203](https://github.com/TundraSoft/TundraLibs/issues/1203)) ([2f766a8](https://github.com/TundraSoft/TundraLibs/commit/2f766a819f510d48a19d3c6824f88b8e85b9ffbf))


### Documentation

* **norm:** a MongoDB column rename moves the field in every document ([#1176](https://github.com/TundraSoft/TundraLibs/issues/1176)) ([8702883](https://github.com/TundraSoft/TundraLibs/commit/8702883f761d695cafd0a25cfa7f1074a532bacd))
* **norm:** a scope does not reach related rows, and an unknown scope key is skipped ([#1088](https://github.com/TundraSoft/TundraLibs/issues/1088)) ([29ae18e](https://github.com/TundraSoft/TundraLibs/commit/29ae18e714116f9731cc2875f7607e0ec7493d71))
* **norm:** char padding per engine, and a QUERY entity is outside a scope ([#1081](https://github.com/TundraSoft/TundraLibs/issues/1081)) ([7886568](https://github.com/TundraSoft/TundraLibs/commit/7886568548e5f8a6852533bb9aead95ea8cf4913))
* **norm:** correct eleven statements the code does not back ([#1094](https://github.com/TundraSoft/TundraLibs/issues/1094)) ([6f8c448](https://github.com/TundraSoft/TundraLibs/commit/6f8c448c1221470ac7b31a1e00d785e6d8a2c05a))
* **norm:** drop the identity-counter notes and correct the CREATE_SCHEMA comment ([#1182](https://github.com/TundraSoft/TundraLibs/issues/1182)) ([f6a970e](https://github.com/TundraSoft/TundraLibs/commit/f6a970ec366182b72f7792e5d08d31aae7628628))
* **norm:** MariaDB TEXT and BLOB hold 64 KB, float and real are single precision on Postgres ([#1210](https://github.com/TundraSoft/TundraLibs/issues/1210)) ([182ebe6](https://github.com/TundraSoft/TundraLibs/commit/182ebe697492ea75ffa43f5284b3371eff858713))
* **norm:** SQLite does not enforce integer width or binary length ([#1093](https://github.com/TundraSoft/TundraLibs/issues/1093)) ([2b39168](https://github.com/TundraSoft/TundraLibs/commit/2b3916808f0ab2444939bd98d44487a6c5e8474f))
* **norm:** the docs say what the Migrator does on MongoDB instead of telling you not to run it ([#1137](https://github.com/TundraSoft/TundraLibs/issues/1137)) ([3ceb652](https://github.com/TundraSoft/TundraLibs/commit/3ceb65249fad0738cf0e4491b873f4be24f1b1e2))
* **norm:** the project-tracker example runs again, and the guide says to use tx inside a transaction ([#1129](https://github.com/TundraSoft/TundraLibs/issues/1129)) ([d7c64fe](https://github.com/TundraSoft/TundraLibs/commit/d7c64fee84dee9b3d26e5a7ea5017d880d517b04))
* **norm:** the README lists what a database migrated by 1.15 or earlier needs fixed by hand ([#1160](https://github.com/TundraSoft/TundraLibs/issues/1160)) ([d769f77](https://github.com/TundraSoft/TundraLibs/commit/d769f77913f521d2380927ba0aee2aa3b224c3fe))
* **norm:** the README upgrade block points at verify() ([#1169](https://github.com/TundraSoft/TundraLibs/issues/1169)) ([61eae55](https://github.com/TundraSoft/TundraLibs/commit/61eae55bf863f5a8bd9f8fa57373098c1ef1f8d2))
* **norm:** the subscription-billing example prints the strict guardian's per-key error ([#1166](https://github.com/TundraSoft/TundraLibs/issues/1166)) ([685b3fa](https://github.com/TundraSoft/TundraLibs/commit/685b3fa5a8693954699c17a1b103d6294be1c824))
* **norm:** the upgrade notes say which rows a number enum with a fraction rounded, and how to find them ([#1155](https://github.com/TundraSoft/TundraLibs/issues/1155)) ([4b093ac](https://github.com/TundraSoft/TundraLibs/commit/4b093aceb07bfde9b92b0d400b98eb2825eeac73))
* **norm:** with a hashPepper set, the pepper wins over a crypto.hash override ([#1121](https://github.com/TundraSoft/TundraLibs/issues/1121)) ([2455740](https://github.com/TundraSoft/TundraLibs/commit/245574010b5d3a9d49dbc6da1cb636a67c6d0ba7))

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
