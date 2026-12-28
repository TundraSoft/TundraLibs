# Changelog

## [0.17.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.16.0...pact-v0.17.0) (2026-12-28)


### Features

* **pact:** a sign-in server for AI clients ([#1324](https://github.com/TundraSoft/TundraLibs/issues/1324)) ([c37ade5](https://github.com/TundraSoft/TundraLibs/commit/c37ade5df77bb15c1260efd8966332c7a2c152bc))
* **pact:** accept OAuth access tokens, and keep keys and tokens within their owner ([#1320](https://github.com/TundraSoft/TundraLibs/issues/1320)) ([d46dc58](https://github.com/TundraSoft/TundraLibs/commit/d46dc58d41df374cd8ac41c0bb35e183535dbc1a))
* **pact:** one Pact serves passkeys for several sites ([#1319](https://github.com/TundraSoft/TundraLibs/issues/1319)) ([47c59b1](https://github.com/TundraSoft/TundraLibs/commit/47c59b1d5394bc605c40be46c7c09a9af40d9a97))

## [0.16.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.15.1...pact-v0.16.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* **pact:** a MICROSOFT client with emailTrust 'ALWAYS' or allowedDomains on a multi-tenant alias - common, organizations or consumers - or on the personal MSA tenant GUID now throws INVALID_OPTION at construction and in updateOAuth. Pin a concrete organization tenant GUID or domain instead, or inspect profile.idTokenClaims for multi-tenant verification rules.

### Features

* **pact:** accept ES384, ES512, RS384 and RS512 passkeys ([#1263](https://github.com/TundraSoft/TundraLibs/issues/1263)) ([6f5c78d](https://github.com/TundraSoft/TundraLibs/commit/6f5c78d86851da29a726cc8adb224d0bc0b227ed))
* **pact:** add hook-backed magic link and email OTP verification ([#1261](https://github.com/TundraSoft/TundraLibs/issues/1261)) ([ecb50d1](https://github.com/TundraSoft/TundraLibs/commit/ecb50d1404d52b867209a54977a7595bbca6e41c))
* **pact:** asymmetric session signing with session.signing and jwks() ([#1266](https://github.com/TundraSoft/TundraLibs/issues/1266)) ([d5e4a16](https://github.com/TundraSoft/TundraLibs/commit/d5e4a1661e3899a88c9fecbccbf6a13d84aaa61f))
* **pact:** expand OAuth2/OIDC SSO client, standalone oauth subpath, and presets ([77e8263](https://github.com/TundraSoft/TundraLibs/commit/77e8263321a5cae1cd78fc4013e51da87c0f6068))
* **pact:** requests can be signed with a registered public key ([#1267](https://github.com/TundraSoft/TundraLibs/issues/1267)) ([707f758](https://github.com/TundraSoft/TundraLibs/commit/707f7585be3be3e25828356ff7e5bcffa60b075c))


### Bug Fixes

* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))
* **pact:** harden revocation races, OAuth JWKS, HMAC/Basic parsing, and refresh tokens ([#1230](https://github.com/TundraSoft/TundraLibs/issues/1230)) ([8bc4a0a](https://github.com/TundraSoft/TundraLibs/commit/8bc4a0a5d98cf1571e8fa295c7c2d1400be85b74))
* **pact:** refuse padded key ids and claim nonces under the resolved key ([#1270](https://github.com/TundraSoft/TundraLibs/issues/1270)) ([a23030c](https://github.com/TundraSoft/TundraLibs/commit/a23030c04f95e22ac2b969d68286a8a7f6c63320))


### Refactoring

* **pact:** use crypt for the content digest and OAuth randomness ([#1262](https://github.com/TundraSoft/TundraLibs/issues/1262)) ([fd37678](https://github.com/TundraSoft/TundraLibs/commit/fd37678d7efee9f230a6f65794c90a370a469239))

## [0.15.1](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.15.0...pact-v0.15.1) (2026-12-10)


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))

## [0.15.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.14.0...pact-v0.15.0) (2026-12-02)


### Features

* **pact:** authenticate exposes the loaded session record ([#1022](https://github.com/TundraSoft/TundraLibs/issues/1022)) ([e120c3d](https://github.com/TundraSoft/TundraLibs/commit/e120c3dbb19345a2f05dd3b0bc6fe697ba3d581e)), closes [#1007](https://github.com/TundraSoft/TundraLibs/issues/1007)

## [0.14.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.13.0...pact-v0.14.0) (2026-10-05)


### Features

* **pact:** attemptMFA returns an MFA lockout instead of throwing ([#772](https://github.com/TundraSoft/TundraLibs/issues/772)) ([ec8de67](https://github.com/TundraSoft/TundraLibs/commit/ec8de6776818b1c2115d48e8be5baa795c6a3cb0))
* **pact:** password pepper for PBKDF2 hashes ([#771](https://github.com/TundraSoft/TundraLibs/issues/771)) ([9dae25f](https://github.com/TundraSoft/TundraLibs/commit/9dae25f6080cf040509ad5dbb772a0e69d51ef9a))
* **pact:** per-session ttl on createSession, and verifyPasskeyLogin ([#774](https://github.com/TundraSoft/TundraLibs/issues/774)) ([b9211aa](https://github.com/TundraSoft/TundraLibs/commit/b9211aa1fe7d671c6f5dfb447a04601212c2710b))
* **pact:** principalsOf resolves many actors, with a getPrincipals batch hook ([#773](https://github.com/TundraSoft/TundraLibs/issues/773)) ([813c54d](https://github.com/TundraSoft/TundraLibs/commit/813c54d7f8214c62c276ad11a5bdba6316518a30))
* **pact:** six-digit email verification codes with a guess budget ([#776](https://github.com/TundraSoft/TundraLibs/issues/776)) ([97a3250](https://github.com/TundraSoft/TundraLibs/commit/97a325068f433c749334d75fa3a2e7e0cbf49e6f))
* **pact:** verifyOAuth, per-provider emailTrust, and verified-email account linking ([#775](https://github.com/TundraSoft/TundraLibs/issues/775)) ([1b74804](https://github.com/TundraSoft/TundraLibs/commit/1b74804e99e07011dbee9c4ae4affec24dc15367))


### Bug Fixes

* **pact:** enforce single-use HMAC nonces when the template signs one ([#769](https://github.com/TundraSoft/TundraLibs/issues/769)) ([803251b](https://github.com/TundraSoft/TundraLibs/commit/803251b47fba2405051832f8d43936aefd72fc04))
* **pact:** refuse OIDC discovery endpoints off the issuer's host ([#770](https://github.com/TundraSoft/TundraLibs/issues/770)) ([4b95f78](https://github.com/TundraSoft/TundraLibs/commit/4b95f78cba05e87107b0c9969a1b14fcafa3f459))

## [0.13.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.12.1...pact-v0.13.0) (2026-10-01)


### Features

* **pact:** configurable password hashing via a password option or hooks ([#753](https://github.com/TundraSoft/TundraLibs/issues/753)) ([0e2e3cf](https://github.com/TundraSoft/TundraLibs/commit/0e2e3cf90cbb7a8a14b3c87aaf67ccfc51bb5cbf))

## [0.12.1](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.12.0...pact-v0.12.1) (2026-09-27)


### Documentation

* **pact:** lead the tenants guide with derived grant keys ([#732](https://github.com/TundraSoft/TundraLibs/issues/732)) ([09d4acd](https://github.com/TundraSoft/TundraLibs/commit/09d4acd693aed7a1323500d4d1773fd6e67e291f))

## [0.12.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.11.0...pact-v0.12.0) (2026-09-27)


### ⚠ BREAKING CHANGES

* **pact:** verifyMFA refuses a reused code and throws MFA_LOCKED after options.mfa.maxAttempts attempts. Passkey registrations and assertions without the user-verification flag are rejected unless userVerification is set to PREFERRED or DISCOURAGED.

### Features

* **pact:** single-use TOTP codes, MFA attempt limits, passkey UV by default ([#723](https://github.com/TundraSoft/TundraLibs/issues/723)) ([76b5693](https://github.com/TundraSoft/TundraLibs/commit/76b5693e23b0b2ab225fab0324669f4cfc3288d1))

## [0.11.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.10.0...pact-v0.11.0) (2026-09-26)


### Features

* **pact:** scope grants to a tenant with TENANT::MODULE keys ([#720](https://github.com/TundraSoft/TundraLibs/issues/720)) ([33fd601](https://github.com/TundraSoft/TundraLibs/commit/33fd601547c8d1fbb495a4e72d47fc599ac5deb7))

## [0.10.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.9.1...pact-v0.10.0) (2026-09-22)


### Features

* **pact:** purpose-tagged action tokens and email verification ([#701](https://github.com/TundraSoft/TundraLibs/issues/701)) ([956f1ef](https://github.com/TundraSoft/TundraLibs/commit/956f1ef9304732eb0dfd46ae558f6e35c7a140f2))

## [0.9.1](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.9.0...pact-v0.9.1) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [0.9.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.8.0...pact-v0.9.0) (2026-09-13)


### Features

* **pact:** runtime OAuth provider registration for multi-tenant IdPs ([#674](https://github.com/TundraSoft/TundraLibs/issues/674)) ([45313bf](https://github.com/TundraSoft/TundraLibs/commit/45313bfc771b05fe5ae10dfc85a582d54b484a35))

## [0.8.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.7.0...pact-v0.8.0) (2026-09-08)


### ⚠ BREAKING CHANGES

* **pact:** expressAuth, fastifyAuth, oakAuth, honoAuth and the matching Guard functions are replaced by expressPact, fastifyPact, oakPact and honoPact. hmac.canonical is replaced by hmac.template. HMAC requests must carry a fresh x-timestamp and include the body digest in the signed string. extractCredential is async. Array-valued headers are comma-joined, so a duplicated Authorization header no longer authenticates.

### Features

* **pact:** middleware factories with configurable carriers, templated HMAC signing, and JWE payloads ([#650](https://github.com/TundraSoft/TundraLibs/issues/650)) ([1abb38a](https://github.com/TundraSoft/TundraLibs/commit/1abb38a8a6707c44946503f3ed487fd7f0ba49b8))

## [0.7.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.6.0...pact-v0.7.0) (2026-09-06)


### ⚠ BREAKING CHANGES

* **pact:** rebuild core as hook-driven authz and auth kernel ([#643](https://github.com/TundraSoft/TundraLibs/issues/643))

### Features

* **crypt:** reorganize KDF exports, add Ed25519, key-based AES, otpauth parser ([#621](https://github.com/TundraSoft/TundraLibs/issues/621)) ([a5ea357](https://github.com/TundraSoft/TundraLibs/commit/a5ea357579abbb4fe48bc268738a7360dab64bd8))
* **pact:** passkeys — WebAuthn registration and login ([#644](https://github.com/TundraSoft/TundraLibs/issues/644)) ([ba49561](https://github.com/TundraSoft/TundraLibs/commit/ba4956106678dcede34886ff76cd460ad53520e0))
* **pact:** rebuild core as hook-driven authz and auth kernel ([#643](https://github.com/TundraSoft/TundraLibs/issues/643)) ([325f39c](https://github.com/TundraSoft/TundraLibs/commit/325f39c61c4e13c9ef0e444301251d1410dd7aba))

## [0.6.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.5.0...pact-v0.6.0) (2026-08-26)


### ⚠ BREAKING CHANGES

* **pact:** Pact.can() and Pact.assert() swap their 2nd and 3rd parameters — (principal, permission, module) is now (principal, module, permission). The `denied` event listener signature changes the same way: (principal, module, permission).

### Features

* **pact:** add signAs() for response signing, reorder can()/assert() to (module, permission) ([#618](https://github.com/TundraSoft/TundraLibs/issues/618)) ([e2623e5](https://github.com/TundraSoft/TundraLibs/commit/e2623e517963725a5c5df4d9517ef2f6e8201f38))

## [0.5.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.8...pact-v0.5.0) (2026-08-25)


### ⚠ BREAKING CHANGES

* **pact:** the entire public surface is new. PACT is now Pact; groupResolver and the Groups cache, the oauth map callback, generateJWT and verifyJWT, and every PACT-prefixed type name are gone. See README.md and docs/ for the new API.

### Features

* **pact:** rebuild as a transport-agnostic auth toolkit ([#606](https://github.com/TundraSoft/TundraLibs/issues/606)) ([4baa574](https://github.com/TundraSoft/TundraLibs/commit/4baa574ddc5e000ebc683d502b2fb270fd788422))

## [0.4.8](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.7...pact-v0.4.8) (2026-08-21)


### Refactoring

* **pact:** route timer unref through compat and align error-file naming ([#509](https://github.com/TundraSoft/TundraLibs/issues/509)) ([b384925](https://github.com/TundraSoft/TundraLibs/commit/b384925db4189d71b8b3275ff8ff266f0c563e84))

## [0.4.7](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.6...pact-v0.4.7) (2026-08-18)


### Documentation

* **pact:** add Browser and Cloudflare Workers badges, sync the package.json description ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [0.4.6](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.5...pact-v0.4.6) (2026-08-15)


### Bug Fixes

* **compat:** path fallback, barrel test leak, and the udpSocket hang on Workers ([#283](https://github.com/TundraSoft/TundraLibs/issues/283)) ([317fc0f](https://github.com/TundraSoft/TundraLibs/commit/317fc0fdbaae712ed913a40f70852188508f0e0f))

## [0.4.5](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.4...pact-v0.4.5) (2026-08-14)


### Documentation

* **pact:** verify documentation examples and document the public API ([#245](https://github.com/TundraSoft/TundraLibs/issues/245)) ([3ad43ad](https://github.com/TundraSoft/TundraLibs/commit/3ad43ad58897a5b5f3465d7940df96a1c0dc2d5e))

## [0.4.4](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.3...pact-v0.4.4) (2026-08-13)


### Bug Fixes

* **pact:** import compat via subpaths instead of the root barrel ([f9a71e7](https://github.com/TundraSoft/TundraLibs/commit/f9a71e76c1dcb87c7e0b6a997f0165a67858accf))

## [0.4.3](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.2...pact-v0.4.3) (2026-08-12)


### Bug Fixes

* **utils:** harden Events and Options; adopt across the suite ([b32ffc4](https://github.com/TundraSoft/TundraLibs/commit/b32ffc4e9f9a4971070fd1a928141678d7cd4fce))

## [0.4.2](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.1...pact-v0.4.2) (2026-08-09)


### Documentation

* **pact:** remove stale unpublished-status banner ([#161](https://github.com/TundraSoft/TundraLibs/issues/161)) ([4b963d0](https://github.com/TundraSoft/TundraLibs/commit/4b963d09a3f81d571561e070a44b501168c8f929))

## [0.4.1](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.4.0...pact-v0.4.1) (2026-08-09)


### Documentation

* **pact:** add Observability section ([b5372fd](https://github.com/TundraSoft/TundraLibs/commit/b5372fd6666526928c02ba45ec6e6edf153fd2d0))

## [0.4.0](https://github.com/TundraSoft/TundraLibs/compare/pact-v0.3.3...pact-v0.4.0) (2026-08-09)


### Features

* TundraLibs 1.0.0 monorepo baseline (supersedes 0.8.x flat libraries) ([3512d64](https://github.com/TundraSoft/TundraLibs/commit/3512d646020b62dbae5442c921bfb086161d0402))

## [0.3.3](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/pact-v0.3.2...pact-v0.3.3) (2026-07-28)


### Documentation

* **pact:** correct the sync event's fires-when description ([58800b5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/58800b5d86280752591f4d132f3dec60889dc002))

## [0.3.2](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/pact-v0.3.1...pact-v0.3.2) (2026-07-27)


### Bug Fixes

* **pact:** enforce RFC 7518 per-algorithm HMAC secret minimums (HS384&gt;=48B, HS512&gt;=64B) ([04c02e6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/04c02e6617e2c45d122f8a3664709cb4e22b8728))


### Documentation

* **pact:** document per-algorithm HMAC secret minimums (companion to [#208](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/208)) ([3d0c3be](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3d0c3be83f125b0e8337a009a402b9491a694b29))

## [0.3.1](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/pact-v0.3.0...pact-v0.3.1) (2026-07-25)


### Bug Fixes

* **pact:** resolve round-3 review findings ([24fd7b1](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/24fd7b1f36a3ac82f320eb2b3a8c04494be29d73))
* **pact:** resolve round-4 review findings ([ca10d7a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/ca10d7a456c8c4ed07b3662864ce72fc985e8e3f))
* **pact:** resolve round-6 review findings ([3e5f263](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/3e5f263d06dc7a1156acb8d578bd998c98ab2c03))


### Documentation

* **pact:** align docs with round-3 isolation and OAuth-subject fixes ([8469d16](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8469d167d77e74b6df22b97645446a18480f2074))

## [0.3.0](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/pact-v0.2.0...pact-v0.3.0) (2026-07-23)


### Features

* **pact:** verify OIDC id_token signatures via JWKS ([65cf623](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/65cf6235eb5e929b057702d7965f6f6b307e1d29))


### Bug Fixes

* **pact:** close re-review findings — prototype-safe Permissions map ([e44159c](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/e44159c0506c3e6e13cd557324b4d4bca5852163))
* **pact:** close review findings — isolate success-event listeners, null-proto grants, OAuthClient rename ([5b6aeb9](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5b6aeb9ce99c774aba5a5f2521d326eea187318a))
* **pact:** close review findings — success-event isolation, null-proto grants, OAuthClient rename ([8f98dcc](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8f98dcc4fbf211d30b24412f493e62ebdf8b603b))


### Refactoring

* **pact:** delegate id_token verification to crypt ([c070395](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/c0703952b8607b3da89cfd2b3fc59fdddbf7633f))


### Documentation

* **pact:** mark the JWKS gap closed in DESIGN.md ([94b0947](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/94b0947049464565623c79eb9621a4146fa763d2))
* refine package descriptions (deno.json summaries) ([#55](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/55)) ([8325f27](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8325f2750e4591bd07ed4c0550f20f859e011a67))

## [0.2.0](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/pact-v0.1.0...pact-v0.2.0) (2026-07-14)


### Features

* **pact:** authentication & authorization kernel (+ crypt HKDF) ([07e6ab4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/07e6ab4ca82b45bb2d581c2b3ca3ae74c2ee2e4f))
* **pact:** implement authentication & authorization kernel ([b559e1a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b559e1ab76551ce11a5021d85a4a31719d0340c6))
