# Changelog

## [1.7.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.6.1...crypt-v1.7.0) (2026-12-16)


### Features

* **crypt:** add a JWE module for direct AES-GCM encryption ([#1268](https://github.com/TundraSoft/TundraLibs/issues/1268)) ([906d2bd](https://github.com/TundraSoft/TundraLibs/commit/906d2bd9664e851fe7a5575f837b2b10ae5e5e45))
* **crypt:** add randomBytes, base64url and byte digests, byte compare ([#1264](https://github.com/TundraSoft/TundraLibs/issues/1264)) ([071e1c9](https://github.com/TundraSoft/TundraLibs/commit/071e1c9954612b8258f19f0421600756578e5d95))
* **crypt:** read Ed25519 COSE keys in coseToJwk ([#1265](https://github.com/TundraSoft/TundraLibs/issues/1265)) ([1d26a41](https://github.com/TundraSoft/TundraLibs/commit/1d26a4104f1a87307c74072f9412c2332ca3f67f))


### Bug Fixes

* **crypt:** refuse OTP lengths outside 6 to 9 digits, per RFC 4226 ([#1269](https://github.com/TundraSoft/TundraLibs/issues/1269)) ([7609048](https://github.com/TundraSoft/TundraLibs/commit/76090487d132ed5808dc88ba0362fd0891a0b987))
* error classes keep their names in bundles without keepNames ([#1249](https://github.com/TundraSoft/TundraLibs/issues/1249)) ([d1025c6](https://github.com/TundraSoft/TundraLibs/commit/d1025c611935ebadbe54d0fa28c3a60b3e7eea5d))

## [1.6.1](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.6.0...crypt-v1.6.1) (2026-12-10)


### Bug Fixes

* every error class names its own instances, so a bundler cannot rename err.name ([#1219](https://github.com/TundraSoft/TundraLibs/issues/1219)) ([d54ef74](https://github.com/TundraSoft/TundraLibs/commit/d54ef7402608ef2a39f7d624c042d350ee750cfa))

## [1.6.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.5.0...crypt-v1.6.0) (2026-11-16)


### Features

* **crypt:** bind the mode, key length and PBKDF2 settings into the CBC/CTR MAC ([#846](https://github.com/TundraSoft/TundraLibs/issues/846)) ([f6fc84b](https://github.com/TundraSoft/TundraLibs/commit/f6fc84bbd30b2ee941391afa5ba19f5eb08ddcc1))

## [1.5.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.4.1...crypt-v1.5.0) (2026-10-01)


### Features

* **crypt:** configurable PBKDF2 key derivation, deriveHKDFKey, and DigestError ([#752](https://github.com/TundraSoft/TundraLibs/issues/752)) ([670275b](https://github.com/TundraSoft/TundraLibs/commit/670275b5bda4cd9c53adafc32cb7938602cc96fd))

## [1.4.1](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.4.0...crypt-v1.4.1) (2026-09-18)


### Documentation

* point package READMEs at the wiki and fix the wiki sync dropping 68 pages ([#685](https://github.com/TundraSoft/TundraLibs/issues/685)) ([97810ec](https://github.com/TundraSoft/TundraLibs/commit/97810eced5073e3fc8da0f2b8be602f480966862))

## [1.4.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.3.0...crypt-v1.4.0) (2026-08-28)


### Features

* **crypt:** reorganize KDF exports, add Ed25519, key-based AES, otpauth parser ([#621](https://github.com/TundraSoft/TundraLibs/issues/621)) ([a5ea357](https://github.com/TundraSoft/TundraLibs/commit/a5ea357579abbb4fe48bc268738a7360dab64bd8))

## [1.3.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.2.0...crypt-v1.3.0) (2026-08-25)


### Features

* **crypt:** CBOR/COSE decoder + ecdsaDerToRaw (WebAuthn primitives) ([#609](https://github.com/TundraSoft/TundraLibs/issues/609)) ([2edc076](https://github.com/TundraSoft/TundraLibs/commit/2edc07619eb980daf33491bcfe91d50a8d20bb6f))
* **crypt:** digest-aware default PBKDF2 iterations for password storage ([#615](https://github.com/TundraSoft/TundraLibs/issues/615)) ([453ba1d](https://github.com/TundraSoft/TundraLibs/commit/453ba1d6a354340d4256b606f71916933e929341))


### Documentation

* JSR/CI badges + discoverability pass (READMEs, keywords) ([#612](https://github.com/TundraSoft/TundraLibs/issues/612)) ([734e111](https://github.com/TundraSoft/TundraLibs/commit/734e1111517c452288bd7b78413abdf3899b1e6d))

## [1.2.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.1.1...crypt-v1.2.0) (2026-08-24)


### Features

* **crypt:** export constantTimeEqual as a public primitive ([#601](https://github.com/TundraSoft/TundraLibs/issues/601)) ([ff5bbc3](https://github.com/TundraSoft/TundraLibs/commit/ff5bbc3b06de4c5955a5bf3bb164fe112f25aecd))


### Documentation

* **crypt:** document generators random/preset gaps, fix RSA/EC option types ([#562](https://github.com/TundraSoft/TundraLibs/issues/562)) ([2d9e479](https://github.com/TundraSoft/TundraLibs/commit/2d9e4798963b28003b823dae2d949c08b1b6aae4))

## [1.1.1](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.1.0...crypt-v1.1.1) (2026-08-21)


### Refactoring

* **crypt:** tidy imports and document Workers/browser support ([#503](https://github.com/TundraSoft/TundraLibs/issues/503)) ([95a8302](https://github.com/TundraSoft/TundraLibs/commit/95a8302583e01bf3f72cbb5495c476eaa90597f9))

## [1.1.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.5...crypt-v1.1.0) (2026-08-20)


### Features

* **compat:** cross-runtime bench harness and WebServer performance pass ([22b5000](https://github.com/TundraSoft/TundraLibs/commit/22b500054e77359902577e03b7830f2b100d47b6))

## [1.0.5](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.4...crypt-v1.0.5) (2026-08-19)


### Documentation

* **crypt:** fix RSAKeyOptions optionality and verifyTOTP options type in docs ([#431](https://github.com/TundraSoft/TundraLibs/issues/431)) ([b0fe296](https://github.com/TundraSoft/TundraLibs/commit/b0fe2965d1a6ceba8c604098cc4d1bfb2dfab1ed))

## [1.0.4](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.3...crypt-v1.0.4) (2026-08-18)


### Documentation

* **crypt:** add Browser and Cloudflare Workers badges, sync the package.json description ([e585073](https://github.com/TundraSoft/TundraLibs/commit/e58507320570db77ed3e9d1cb5d5c45ef93f4600))

## [1.0.3](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.2...crypt-v1.0.3) (2026-08-15)


### Bug Fixes

* **compat:** path fallback, barrel test leak, and the udpSocket hang on Workers ([#283](https://github.com/TundraSoft/TundraLibs/issues/283)) ([317fc0f](https://github.com/TundraSoft/TundraLibs/commit/317fc0fdbaae712ed913a40f70852188508f0e0f))

## [1.0.2](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.1...crypt-v1.0.2) (2026-08-14)


### Bug Fixes

* **crypt:** drop the causeMessage placeholder when no cause is supplied ([#250](https://github.com/TundraSoft/TundraLibs/issues/250)) ([9bf75e7](https://github.com/TundraSoft/TundraLibs/commit/9bf75e70c68b2ffb6a458c94107c149d89bb2257))

## [1.0.1](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.0...crypt-v1.0.1) (2026-08-09)


### Bug Fixes

* **crypt:** bound the label length in PEM_ARMOUR too ([3e94ad9](https://github.com/TundraSoft/TundraLibs/commit/3e94ad9d0b595bf7ffd74730d866d44718b42e30))
* **crypt:** remove polynomial-ReDoS backtracking from PEM parsing ([541a405](https://github.com/TundraSoft/TundraLibs/commit/541a405e5bf70b7318015ec9d4497b0ab0099105))

## [1.0.0](https://github.com/TundraSoft/TundraLibs/compare/crypt-v1.0.0-dev12...crypt-v1.0.0) (2026-08-01)


### Features

* TundraLibs 1.0.0 monorepo baseline (supersedes 0.8.x flat libraries) ([3512d64](https://github.com/TundraSoft/TundraLibs/commit/3512d646020b62dbae5442c921bfb086161d0402))

## [1.0.0-dev12](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/crypt-v1.0.0-dev11...crypt-v1.0.0-dev12) (2026-07-28)


### Documentation

* **crypt:** fix non-exported import example + AES MAC description ([8791da5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8791da5c3d679fb9b7ad1417559551cf49051974))

## [1.0.0-dev11](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/crypt-v1.0.0-dev10...crypt-v1.0.0-dev11) (2026-07-27)


### Bug Fixes

* **crypt:** pbkdf2Verify returns false on malformed hash instead of throwing ([efcc1cd](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/efcc1cd4f9ce7e31058992b8545c70bc72152040))

## [1.0.0-dev10](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/crypt-v1.0.0-dev9...crypt-v1.0.0-dev10) (2026-07-25)


### Bug Fixes

* **crypt:** resolve round-3 review findings ([2e027a4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2e027a47e5a5954b124c436034131ca7162877e6))
* **crypt:** resolve round-4 review findings ([41189c6](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/41189c65f4ab9b505d9cc09d9befbec4d726ecf2))
* **crypt:** resolve round-6 review findings ([1b4b7f7](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1b4b7f7844dd7123267b5d6a7f2fd2fb4890fc0e))

## [1.0.0-dev9](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/crypt-v1.0.0-dev8...crypt-v1.0.0-dev9) (2026-07-23)


### Features

* **crypt:** accept RFC 9068 typ values in verifyJWT ([9df39a3](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9df39a380609ddf1f77596e008e637a37e498904))
* **crypt:** add ECDSA (ES256/384/512) and accept CryptoKey/JWK keys ([fdf5aa2](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/fdf5aa2450c4d4bce43d387e43de20f37e067013))


### Bug Fixes

* **crypt:** close re-review findings — BIP39 NFKD normalization, doc drift ([174f9d0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/174f9d0ecc1a250d24040fe994c7b6c6d0c9754b))
* **crypt:** close review findings — honest RSA sizing, OTP SHA-1 defaults, PS* refresh, 12-byte GCM nonce ([b457c8f](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b457c8fbca02cdb4304c1f73ea560a4dff9c675a))
* **crypt:** treat JWT typ as optional per RFC 7519 §5.1 ([4272b62](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4272b62af629e0acddea0f3978d7bf3c44333a6c))


### Documentation

* refine package descriptions (deno.json summaries) ([#55](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/55)) ([8325f27](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/8325f2750e4591bd07ed4c0550f20f859e011a67))

## [1.0.0-dev8](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/crypt-v1.0.0-dev7...crypt-v1.0.0-dev8) (2026-07-14)


### Features

* **crypt:** add HKDF (RFC 5869) key derivation ([f130e25](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f130e25037639ff0d6bd431a94a895551f014547))
* **pact:** authentication & authorization kernel (+ crypt HKDF) ([07e6ab4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/07e6ab4ca82b45bb2d581c2b3ca3ae74c2ee2e4f))

## [1.0.0-dev7](https://github.com/TundraSoft/TundraLibs-1.0.0/compare/crypt-v1.0.0-dev6...crypt-v1.0.0-dev7) (2026-07-14)


### Features

* **compat,hub:** hub package extraction; primitive WebSocketServer; runtime fixes ([24cb4b2](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/24cb4b21a3cc1afdafeb1398f4eb0e3aec2fc583))
* **crypt:** expose PBKDF2 as a public hash function + password hash/verify ([b0dd75d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b0dd75db0adafae9e7bd0c4679d664015cdace95))
* NORM rewrite, drivers overhaul, and independent CI/release pipeline ([f8a0271](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/f8a0271f5d023517af6b64873db6bec38b8dd466))


### Bug Fixes

* **crypt/encrypt:** replace zero-pad key derivation with PBKDF2-SHA-256 ([76592ba](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/76592ba77a8baa1a9b59c78071c34a308b964a67))
* **crypt/JWT:** prevent JWT algorithm-confusion attack in verifyJWT ([b087d4b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/b087d4bb38bb905f99a51ada2e6bf832c11af0d8))
* **crypt:** add some tests ([2d8ef1a](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/2d8ef1a67fa2f674f57e261651d52ff3c48b7103))
* **crypt:** authenticate AES-CBC/CTR via encrypt-then-MAC ([7fda45f](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/7fda45ffe6b6671b833a7524577e59ec983dbb41))
* **crypt:** emit JWT signatures as base64url (RFC 7515) ([84514c0](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/84514c03deb32357f874d08951f265df778d84ea))
* **crypt:** make JWT RS* real PKCS[#1](https://github.com/TundraSoft/TundraLibs-1.0.0/issues/1) v1.5 and add PS* (RSA-PSS) ([1e32905](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1e3290533eeea826b8dc666259acc432613b254d))
* **crypt:** resolve high/medium review findings ([9df7462](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9df74623401e02f07b79f29734cad4af7814fb18))
* **crypt:** Update tests for better coverage ([1a4a032](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/1a4a0325461485ec5fdd06bdfa794d3148cb40ac))
* node test-suite compatibility (restler deps, doctor gates, crypt invariant) ([9b433e4](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/9b433e461bcff072c99addd5d35fcf4008eaa9ec))


### Refactoring

* **crypt:** convention fixes — types/ folders + JWT/errors/ ([acd822b](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/acd822b5ddb5775158a3c6461b63669048129175))


### Documentation

* **global:** drop version numbers from runtime badges in package docs ([29401e5](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/29401e59d2786b16ee1ee84e734b42c27d301835))
* **global:** rename package main docs to README.md, rebuild wiki sync ([34d0316](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/34d0316e8ccd6f9a370b1889d14be3fce35ba7b2))
* **non-wip:** strip \`[@since](https://github.com/since) 1.0.0\` from drivers/slogger/crypt/guardian/oql/cacher/id/hub ([4adf84d](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/4adf84d2a633bc2f016edd7384a657cf472af706))
* rename [@tundrasoft](https://github.com/tundrasoft) → [@tundralibs](https://github.com/tundralibs) across all package docs; add cacher docs ([5f7fffd](https://github.com/TundraSoft/TundraLibs-1.0.0/commit/5f7fffdb410a6fa199a77231b304cdb4245158a0))
