# Changelog

## [0.15.0]

- [`65cf287`](https://github.com/thefrontside/simulacrum/commit/65cf287c239bcedc19660ae1a756d6cb4f00dc37) ([#392](https://github.com/thefrontside/simulacrum/pull/392) by [@daaain](https://github.com/thefrontside/simulacrum/../../daaain)) A login on the hosted page is now a transaction that `/authorize` opens and the login page carries as its `state`, and an authorization code is an opaque reference to what it was issued for: the user, the client's nonce and the `/authorize` query. A login no longer needs a `nonce`, the callback returns the client's own `state`, a refresh token from a grant without a nonce (such as `password`) can be refreshed, and a silent (`web_message`) login's Actions see its `/authorize` query.
  Behaviour that changes for existing callers:
  - An authorization code can be exchanged only once, as in Auth0. A test that exchanges the same code twice now gets `403` `invalid_grant` the second time.
  - An unknown code gets `403` `invalid_grant` with `Invalid authorization code`, as Auth0 is reported to answer, rather than `401`.
  - A code is no longer base64 of the nonce and username, so it can't be decoded or made up.
  - `/usernamepassword/login` needs a `state` rather than a `nonce`. A caller that drives it and `/login/callback` without `/authorize` names its own `state` and passes it on in `wctx`. A login without one gets Auth0's `403` `Invalid state` instead of a `500`.
  - The store's `sessions` table is gone. Logins in progress are in `transactions` and issued codes in `authorizationCodes`.

## [0.14.0]

- [`2a67e64`](https://github.com/thefrontside/simulacrum/commit/2a67e649a2817695c0bc32b492edd68122d3a328) ([#380](https://github.com/thefrontside/simulacrum/pull/380) by [@daaain](https://github.com/thefrontside/simulacrum/../../daaain)) Add a store-backed subset of the Management API (`/api/v2/users`, `/api/v2/users-by-email`, `/api/v2/tickets/password-change`) plus a `/lo/reset` page to redeem password-change tickets. Users now carry `email_verified` (default `true` for seeded users), which the tokens and `/userinfo` report. In the authorization code flow, actions now see the `/authorize` query as `event.request.query`, as in Auth0.
- [`7549297`](https://github.com/thefrontside/simulacrum/commit/7549297a0777deeeaee6491a1be2230a7157c0fd) ([#383](https://github.com/thefrontside/simulacrum/pull/383) by [@daaain](https://github.com/thefrontside/simulacrum/../../daaain)) Add signup: `/authorize` forwards `screen_hint` and `login_hint` to `/login`, which renders a signup form for `screen_hint=signup` and prefills the email from `login_hint`. The form posts to a new `/dbconnections/signup` endpoint that adds the user to the store, then logs them in. Set `disableSignup: true` to turn it off.
- [`1076983`](https://github.com/thefrontside/simulacrum/commit/107698350b469979a87fea671d3dfb01c314777b) ([#379](https://github.com/thefrontside/simulacrum/pull/379) by [@daaain](https://github.com/thefrontside/simulacrum/../../daaain)) Run Auth0 post-login Actions through the new `actions` option. Users can carry `user_metadata`, `app_metadata` and `logins_count` (seeded via `initialState`), which actions read from `event.user` and update with `api.user.setUserMetadata` and `api.user.setAppMetadata`.

### Enhancements

- [`7d2706f`](https://github.com/thefrontside/simulacrum/commit/7d2706f6d1106d62f67f6fec2ee2ad53ebbc6259) ([#391](https://github.com/thefrontside/simulacrum/pull/391) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Use Foundation's shared CLI options and Router export in Auth0. Enables usage of `--delay-responses` or `DELAY_RESPONSES` to simulate response latency with a single value or a range such as `100-300` ms. Programmatic callers can pass a number or a `{ minimum, maximum }` range to `simulation()`.
- [`1e601b0`](https://github.com/thefrontside/simulacrum/commit/1e601b0a353e72ce81e2735c7ab958ab0463a141) ([#384](https://github.com/thefrontside/simulacrum/pull/384) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Migrate to `@bomb.sh/router` which allows us to normalize our config, CLI args, and environment variable handling.
  Possibly breaking: We now discover `auth0Simulator.config.json` or accept a path to a JSON config file through the `--config` / `-c` CLI option or `CONFIG` environment variable. We also adjusted the accepted configuration to `clientID` where `ID` is capitalized to align with Auth0 usage. The legacy `clientId` used in some situations now produces an error in configuration.

### Dependencies

- [`1e601b0`](https://github.com/thefrontside/simulacrum/commit/1e601b0a353e72ce81e2735c7ab958ab0463a141) ([#384](https://github.com/thefrontside/simulacrum/pull/384) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Update to `zod` to v4.
- [`b00a8d0`](https://github.com/thefrontside/simulacrum/commit/b00a8d0f8b94f8eeca06c5824ba842d2d6692908) ([#387](https://github.com/thefrontside/simulacrum/pull/387) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Use the workspace catalog for `@faker-js/faker` v10.6.0 in Auth0 and GitHub API.

## \[0.13.1]

- [`d4edee7`](https://github.com/thefrontside/simulacrum/commit/d4edee78aed5b00636b4c38031e8085c4830998d) ([#375](https://github.com/thefrontside/simulacrum/pull/375) by [@joergjaeckel](https://github.com/thefrontside/simulacrum/../../joergjaeckel)) Include kid (`JWKS.keys[0].kid`) in `SignJWT().setProtectedHeader()` for `access_token` and `id_token` so clients performing JWKS-based signature verification can find the correct public key.

## \[0.13.0]

### Enhancements

- [`3317d15`](https://github.com/thefrontside/simulacrum/commit/3317d1537922042db1cd9994a5916b8d75e249af) ([#365](https://github.com/thefrontside/simulacrum/pull/365) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Convert package to ESM only. All LTS are able to import ESM, both from an ESM or CJS context.
- [`024cc24`](https://github.com/thefrontside/simulacrum/commit/024cc24517fe4e28d9854f25a54591b5d457bd28) ([#369](https://github.com/thefrontside/simulacrum/pull/369) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Swap from `jsonwebtoken` to `jose` which provides better compatibility with ESM. This _should_ be a non-breaking change. If tokens are generated differently, we would consider it a bug.

### Dependencies

- [`b0313de`](https://github.com/thefrontside/simulacrum/commit/b0313decf4cc835b2ffd1c9e516576be166a438e) ([#370](https://github.com/thefrontside/simulacrum/pull/370) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Workspace deps with pnpm unintentionally expanded the dep range for `@simulacrum/foundation-simulator`. Clamp it down to only exact range defined.

## \[0.12.0]

- [`9ef139f`](https://github.com/thefrontside/simulacrum/commit/9ef139f80b0403b4b66163ee7005b552640394c2) ([#359](https://github.com/thefrontside/simulacrum/pull/359) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Enabling oxfmt and oxlint for more consistency.
- [`a3a8108`](https://github.com/thefrontside/simulacrum/commit/a3a8108f58e2523a3700b19900abbc53552c3e15) ([#357](https://github.com/thefrontside/simulacrum/pull/357) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Swap to pnpm within monorepo.

### Enhancements

- [`a3a8108`](https://github.com/thefrontside/simulacrum/commit/a3a8108f58e2523a3700b19900abbc53552c3e15) ([#357](https://github.com/thefrontside/simulacrum/pull/357) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Pass in global fetch to rules runner.
- [`fd1d673`](https://github.com/thefrontside/simulacrum/commit/fd1d6734ead5b723e8d83962775851517778b695) ([#350](https://github.com/thefrontside/simulacrum/pull/350) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Upgrades the foundation simulator to `starfx@0.16.0` which in turn upgrades to `effection@^4`. Highly unlikely to be a breaking change, but bumping a minor for safety.

## \[0.11.4]

- [`86957dd`](https://github.com/thefrontside/simulacrum/commit/86957dd0e8ecd8a6bc536fd289df5e393c1774e3) ([#352](https://github.com/thefrontside/simulacrum/pull/352) by [@a-kriya](https://github.com/thefrontside/simulacrum/../../a-kriya)) preserve user-provided id in initialState instead of overwriting

## \[0.11.3]

- [`d4f2be5`](https://github.com/thefrontside/simulacrum/commit/d4f2be576503e2fd374b996c26e33682d592e5ac) ([#349](https://github.com/thefrontside/simulacrum/pull/349) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Skip simulator asset minification. Also remove usage of `String.raw`. This was breaking the `/login` view in the Auth0 simulator with the way `tsdown` was escaping the strings.

### Dependencies

- Upgraded to `@simulacrum/foundation-simulator@0.6.1`

## \[0.11.2]

### Bug Fixes

- [`a78fa61`](https://github.com/thefrontside/simulacrum/commit/a78fa610a0d3a5f5f3e15dce739b6c4c6174141e) ([#341](https://github.com/thefrontside/simulacrum/pull/341) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Use the `extend` options and properly pass the `extendRouter` that will allow the user to add or change route handling. Closes #317.

### Dependencies

- Upgraded to `@simulacrum/foundation-simulator@0.6.0`

## \[0.11.1]

### Bug Fixes

- [`356bfdd`](https://github.com/thefrontside/simulacrum/commit/356bfddfd55203d0f444922e6fcef087ed461252) Fix `typesVersion` pointing to old directories. Update `tsdown`.

### Dependencies

- Upgraded to `@simulacrum/foundation-simulator@0.5.1`

## \[0.11.0]

### New Features

- [`467e783`](https://github.com/thefrontside/simulacrum/commit/467e783d8330bc729444ef85dab25eada34a51f2) ([#326](https://github.com/thefrontside/simulacrum/pull/326) by [@rparet](https://github.com/thefrontside/simulacrum/../../rparet)) Add support for passwordless auth

### Enhancements

- [`c52b964`](https://github.com/thefrontside/simulacrum/commit/c52b9649ad7505bf41e43a640d05d6ee5b9b73a7) ([#322](https://github.com/thefrontside/simulacrum/pull/322) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) POSSIBLY BREAKING: Switch to ESM modules with a dual published CJS option. This was enabled by swapping out lodash for defu to merge OpenAPI specifications.
- [`95bc2cf`](https://github.com/thefrontside/simulacrum/commit/95bc2cf102839e7f869498f0bf9d7e3f0dce7d84) ([#323](https://github.com/thefrontside/simulacrum/pull/323) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) POSSIBLY BREAKING: Update the express v5. If you are using the extended router, you may need to confirm your routes against the express v5 migration guide.
- [`33efe53`](https://github.com/thefrontside/simulacrum/commit/33efe53806407c2b36d6c3c927301473bcf6fd31) ([#329](https://github.com/thefrontside/simulacrum/pull/329) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Add additional TypeScript configure in workspace to further refine type checks. Run `tsc` in CI for every package.
- [`6b452c3`](https://github.com/thefrontside/simulacrum/commit/6b452c3cf3c8bd5f025a1993cf4ad63a5597e242) ([#320](https://github.com/thefrontside/simulacrum/pull/320) by [@jbolda](https://github.com/thefrontside/simulacrum/../../jbolda)) Switch to using `tsdown` to help build both ESM and CJS versions of the package. This also includes helpers to ensure that the published package has all of the required properties and configuration.

### Dependencies

- Upgraded to `@simulacrum/foundation-simulator@0.5.0`

## \[0.10.2]

- [`496b98b`](https://github.com/thefrontside/simulacrum/commit/496b98b53bff4faf1310bebff1c43fc469cb52c5) ([#313](https://github.com/thefrontside/simulacrum/pull/313) by [@taylorreece](https://www.github.com/taylorreece)) Update the auth0 simulator to include an email claim in the access token when email is present in scope.

## \[0.10.1]

### Bug Fixes

- [`dd8a08c`](https://github.com/thefrontside/simulacrum/commit/dd8a08cebc1c527e358d187b1292844bc864b190) Add extensions to all imports including bare `/index` imports. With an updated version of TypeScript, this allowed a build which correctly added extensions to every relative import improving compatibility with Node and file resolution.

### Dependencies

- Upgraded to `@simulacrum/foundation-simulator@0.4.1`
- [`5cfed5e`](https://github.com/thefrontside/simulacrum/commit/5cfed5e28ca154b48d3457fb320c92ec7e521a4b) Add missing dependency on the `@simulacrum/foundation-simulator` and `@faker-js/faker`.

## \[0.10.0]

### Enhancements

- [`2a51566`](https://github.com/thefrontside/simulacrum/commit/2a5156698652f9a4ae206d0e0a9b379c140ff0b0) Rebuild Auth0 Simulator on top of the Foundation simulator. This simplifies the configuration required to run it. It also provides some flexibility for the future in handling the data store, and building out other APIs.

## \[0.9.0]

- Add the `refresh_token` flow
  - [7e4e918](https://github.com/thefrontside/simulacrum/commit/7e4e918b83484116021b06eeb0f5407ea3458628) Refresh token ([#252](https://github.com/thefrontside/simulacrum/pull/252)) on 2023-02-11

## \[0.8.3]

- The auth0-simulator `/login/callback` is difficult to inspect. We need the `client_id` passed, but it seems safe to pass the whole `wctx` object as query strings.
  - [6b18117](https://github.com/thefrontside/simulacrum/commit/6b18117093e650713fe00d5b0614ba085186db9f) /login/callback should pass all wctx ([#241](https://github.com/thefrontside/simulacrum/pull/241)) on 2022-11-30
- The auth0-simulator userData does not consider the Auth0 email verification functionality. Set it to `true` as a default to enable minimal functionality.
  - [547ef7f](https://github.com/thefrontside/simulacrum/commit/547ef7f3a9f7d99023078ff18307bed2b30223af) default auth0 simulator userData email_verified to true on 2022-11-29
- The login form needs `event.preventDefault()` to allow the Auth0 library functions to run instead of default form functionality.
  - [046f49f](https://github.com/thefrontside/simulacrum/commit/046f49f3603a7865f3e62c84d81851637971f97f) add event.preventDefault() to login form for submit event on 2022-11-29
- The auth0-simulator uses a logger that was refactored and broke the middleware logging. As a stopgap to the required, involved refactor, log out based on the debug flag.
  - [67e2f7f](https://github.com/thefrontside/simulacrum/commit/67e2f7f18d90a2fa53f2f216291ee770aab60440) add stopgap debug in auth0-simulator ([#237](https://github.com/thefrontside/simulacrum/pull/237)) on 2022-11-30

## \[0.8.2]

- Added specific support for the `grant_type` `client_credentials` which is required for machine-to-machine tokens. This grant_type specifically does not run the rules. The `scope` option now accepts an array of objects to specify specific scopes for specific clients.
  - [4ffde63](https://github.com/thefrontside/simulacrum/commit/4ffde63842c0984f7bf5d6b3bd0f3d98ad938799) support client_credentials grant_type on 2022-11-17
  - [9bb1b43](https://github.com/thefrontside/simulacrum/commit/9bb1b43bb80332e5357123550d72eef8681ae416) update change file with note about scope adjustments on 2022-11-23
- Tweaks the login form so the button is a true form submission button. This allows the form to input validate, and enables all form submission options (enter primarily the addition).
  - [fa4a9e2](https://github.com/thefrontside/simulacrum/commit/fa4a9e27f72b6609419ee93d3c55b620a5feb6bc) auth0 submit as form button on 2022-11-21
- The simulator should consider the audience and client_id passed in the request. The values may be important for logic in user defined rules, and is used in validating the token, e.g. in `auth0-react`.
  - [86cd7d0](https://github.com/thefrontside/simulacrum/commit/86cd7d06d5747c81d31a241726999955425a8e65) consider client_id and audience in auth0 sim request on 2022-11-16

## \[0.8.1]

- Async rules were not properly processing and would run as a race condition mutating the `user` and `context` objects. This would mean part of the rule might be applied. This adds some additional wrappers in the rule running to properly handle and `await` on async code.
  - [013b5db](https://github.com/thefrontside/simulacrum/commit/013b5dbf12d1995efe1fb6fba90b55d3fe05f523) change file on 2022-11-03

## \[0.8.0]

- export `createAuth0Server` operation for running Auth0 server standalone.
  - [cd2f869](https://github.com/thefrontside/simulacrum/commit/cd2f8695ef8f4d4088a7fd37a8383fb7cc0d8c49) Export standalone Auth0 creation function on 2022-11-01

## \[0.7.1]

- The auth0 simulator `/userinfo` endpoint will fall back to check for the `access_token` query parameter if the authorization header is not set.
  - [e3c55cd](https://github.com/thefrontside/simulacrum/commit/e3c55cdb3b0087a7e1be95d4c68674074956dfa2) change file on 2022-10-27
- The auth0 simulator `/oauth/token` endpoint passes the user data through which is important as input for rules.
  - [f039985](https://github.com/thefrontside/simulacrum/commit/f039985b8768aa0c447b9304f2a624170f5e5782) pass user data at /oauth/token on 2022-10-31

## \[0.7.0]

- now exports a `createAuth0Server` operation which can be used directly without
  starting a Simulacrum server
  - [875def0](https://github.com/thefrontside/simulacrum/commit/875def0277a9c6d6d1f5ea05d8dbffcfcc65d1a2) Add change entry on 2022-10-01

## \[0.6.3]

- The simulation server can return null events on shutdown, and the logger did not consider this. Check for undefined within the filter.
  - Bumped due to a bump in @simulacrum/server.
  - [43bb4cf](https://github.com/thefrontside/simulacrum/commit/43bb4cfde8884595496ecdd27f6c94ceff95765d) simulation filter may include null, include check ([#210](https://github.com/thefrontside/simulacrum/pull/210)) on 2022-08-23

## \[0.6.2]

- add missing @simulacrum/client to auth0 package
  - [6b0c7d1](https://github.com/thefrontside/simulacrum/commit/6b0c7d1cdca0f19455b5e9017216520bcae06ff2) add missing @simulacrum/client to auth0 package ([#205](https://github.com/thefrontside/simulacrum/pull/205)) on 2022-04-20

## \[0.6.1]

- Add cosmiconfig as a dependency to the auth0-simulator
  - [7bd03b4](https://github.com/thefrontside/simulacrum/commit/7bd03b4313bd34a498c06bf8823f9e1559df4d38) add cosmiconfig as a dependency to @simularcurm/auth0-simulator ([#203](https://github.com/thefrontside/simulacrum/pull/203)) on 2022-04-20

## \[0.6.0]

- Add cosmiconfig and zod to @simulacrum/auth0-simulator
  - [3dfacdc](https://github.com/thefrontside/simulacrum/commit/3dfacdcf84ca55a7f965dd297675245efb794f69) Add Cosmiconfig and zod to @simulacrum/auth0-config ([#190](https://github.com/thefrontside/simulacrum/pull/190)) on 2022-04-01

## \[0.5.1]

- Make the iat field epoch time.
  - [6e08689](https://github.com/thefrontside/simulacrum/commit/6e086899eaf085d1e12e2c8edfea56139d8b705b) make iat field epoch time ([#187](https://github.com/thefrontside/simulacrum/pull/187)) on 2022-03-15

## \[0.5.0]

- apply @typescript/consistent-types
  - [746a2ab](https://github.com/thefrontside/simulacrum/commit/746a2ab46333ff836808dd4d1bf8e98f2a20afae) Eslint consitent types ([#181](https://github.com/thefrontside/simulacrum/pull/181)) on 2022-02-22
- Apply rules changes to the accessToken
  - [ad51c3a](https://github.com/thefrontside/simulacrum/commit/ad51c3af6f74aad72b00e3ea71fc01042a6287c5) Rules tests ([#183](https://github.com/thefrontside/simulacrum/pull/183)) on 2022-03-14

## \[0.4.1]

- Simplify createSimulation and destroySimulation by removing them from the effects.
  - Bumped due to a bump in @simulacrum/server.
  - [04d5aaf](https://github.com/thefrontside/simulacrum/commit/04d5aaf0077d744badd8739936aad328156d64e2) Simplify createSimulation and destroySimulation ([#174](https://github.com/thefrontside/simulacrum/pull/174)) on 2022-01-19
- wait for simulation to be destroyed before creating a new one
  - Bumped due to a bump in @simulacrum/server.
  - [b1412da](https://github.com/thefrontside/simulacrum/commit/b1412daa2d7846ec4c8eefeea2dfbf94e19b7261) wait for simulation to be destroyed before creating a new one ([#171](https://github.com/thefrontside/simulacrum/pull/171)) on 2022-01-18

## \[0.4.0]

- Enable @simulacrum/auth0-cypress to run against nextjs-auth0.
  - [79a6f11](https://github.com/thefrontside/simulacrum/commit/79a6f11e6a5d516314182d5466f0d9657465c92e) Get user tokens ([#162](https://github.com/thefrontside/simulacrum/pull/162)) on 2022-01-04
- Update eslint-config and typescript versions
  - [f852573](https://github.com/thefrontside/simulacrum/commit/f852573daefaf3da2675b1233c3c2db38a2b43ba) update eslint-config and typescript on 2021-10-26

## \[0.3.0]

- Add @simulacrum/auth0-cypress package
  - [cb1ce68](https://github.com/thefrontside/simulacrum/commit/cb1ce68e6892532e1a4da82f736baaefe5ea2c09) update config.json on 2021-08-04
  - [d0d2b33](https://github.com/thefrontside/simulacrum/commit/d0d2b33be40aaec3c2496a2439f9b3539df3b081) fix changes file auth0 reference on 2021-08-09
  - [5ddc11e](https://github.com/thefrontside/simulacrum/commit/5ddc11e8a533241b4db3883595e0b2badcd05a9c) rename remaining cypress-auth0 => auth0-cypress on 2021-08-12
- Upgrade to effection 2.0
  - [993857e](https://github.com/thefrontside/simulacrum/commit/993857e98b2d74a2cfbca255c5b82573f2db7a80) Upgrade to Effection 2.0 on 2021-10-12
- - [d0f1cc1](https://github.com/thefrontside/simulacrum/commit/d0f1cc192fd1266bbb1eef2e644f8042546e060b) Upgrade effection to latest buffer / stream APIs on 2021-09-30
- Upgrade effection to 2.0.0-beta.15
  - [938e9bf](https://github.com/thefrontside/simulacrum/commit/938e9bfcabfcdc5806ecba01a909432b3de29971) Upgrade effection on 2021-09-07

## \[0.2.3]

- Increment all of the `effection` and related `@effection` packages. There was an issue in `@effection/core` with `dist` assets and this ensures it won't exist in the user's lock file.
  - [30d575b](https://github.com/thefrontside/simulacrum/commit/30d575bc652a5329d67568b013f657691d1d86b6) upgrade past @effection/core dist issue on 2021-08-13
- Add bin script to auth0-simulator so it can be started via npx.
  - [88292f4](https://github.com/thefrontside/simulacrum/commit/88292f4f7f0f73ad8832943abcf342d7756fa2b5) add bin script to enable npx auth0-simulator via [#113](https://github.com/thefrontside/simulacrum/pull/113) on 2021-08-16

## \[0.2.2]

- Fix bug where person scenario was not passing parameters down
  - [cfe6862](https://github.com/thefrontside/simulacrum/commit/cfe68622e3609336e0cde6ea40c3d144710c3734) Transparently pass through person scenario on 2021-08-05
- fix malformed token that had `mail` field, not `email` field
  - [da75afd](https://github.com/thefrontside/simulacrum/commit/da75afdd0b5c47901e05ae7df5a4f968d0d2d613) add changefile on 2021-08-05
- Add a `debug` option to server that will log errors when
  createSimulation() fails
  - [7db8e11](https://github.com/thefrontside/simulacrum/commit/7db8e110f5d262f37d7dbf670d10a98cfe29f066) add changeset on 2021-07-15
  - [c2525dc](https://github.com/thefrontside/simulacrum/commit/c2525dcab303cc37a638c7cefe180ef9926ab9ee) remove redundant task.halt from logging effect on 2021-07-27
  - [6c2f83e](https://github.com/thefrontside/simulacrum/commit/6c2f83e5b183906a0a45ec6f3b8c8b06369dbfdb) add description to change file on 2021-07-30

## \[0.2.1]

- rollback effection to beta-5.
  - Bumped due to a bump in @simulacrum/client.
  - [793c074](https://github.com/thefrontside/simulacrum/commit/793c074c73d4958a9db5231b7ffdd54b5f103d4a) rollback effection to beta-5 on 2021-07-30

## \[0.2.0]

- Fix auth0-simulator dependencies in examples
  - [e2ba50a](https://github.com/thefrontside/simulacrum/commit/e2ba50ae8371dea129d5e981d91da93c07fd5e5c) Fix auth0-simulator dependencies in examples on 2021-07-30

## \[0.1.0]

- rename @simualcrum/auth0 to @simualcrum/auth0-simulator
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Add initial /authorize endpoint.
  - [c27dd61](https://github.com/thefrontside/simulacrum/commit/c27dd61c86eb675d66f4a770cb588e0711f0fc88) flesh out /authorize endpoint and add /login stub on 2021-06-29
  - [8caabd3](https://github.com/thefrontside/simulacrum/commit/8caabd3295580b6c94fb7f6347487db0654cf040) add /login view on 2021-06-29
  - [7c22f79](https://github.com/thefrontside/simulacrum/commit/7c22f799629e69859c04938f9dbedc7f775bf1a8) flow up until /oauth/token on 2021-06-29
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Fix public directory resolution in auth0.
  - [7ce0767](https://github.com/thefrontside/simulacrum/commit/7ce076758d3c25e07ee8a62715518b9c3d87dd5e) Fix public directory resolution in auth0 on 2021-07-22
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Implement login functionality.
  - [7c22f79](https://github.com/thefrontside/simulacrum/commit/7c22f799629e69859c04938f9dbedc7f775bf1a8) flow up until /oauth/token on 2021-06-29
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Add `/v2/logout` and remaining pieces
  - [0430761](https://github.com/thefrontside/simulacrum/commit/0430761982c8819b3eb4fe7335c2b2f0505b9a92) add logout route on 2021-07-14
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Add openid endpoints `/.well-known/jwks.json` and `/.well-known/openid-configuration`.
  - [1e15e42](https://github.com/thefrontside/simulacrum/commit/1e15e42c57bb4208d30f12afe14d000c47e400b9) Add openid endpoints and . on 2021-07-09
  - [b36ca42](https://github.com/thefrontside/simulacrum/commit/b36ca42a0fd0c77c16a6139b0ac3a1303f40ebd9) fix ./well-known/openid-configuration typo on 2021-07-14
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Add the initial rules-runner code
  - [f60f31e](https://github.com/thefrontside/simulacrum/commit/f60f31e8ea65d08f45c472e5a945cc7f2c2dfd1e) add changeset on 2021-07-14
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Ensure the same auth0 state exists throughout and fix issuer forward slash issues.
  - [3487d1b](https://github.com/thefrontside/simulacrum/commit/3487d1bd056ca105dde3283a164f672724b5f92d) pass state to auth0-js and fix trailing for openid endpoints on 2021-07-27
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Add the /oauth/token endpoint that actually issues the jwt.
  - [258673e](https://github.com/thefrontside/simulacrum/commit/258673e6dd815f102c5893c1c13a49c3a1b2dfb4) add /oauth/token test on 2021-07-07
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
- Add a handler for `/authorize` for `response_mode` web_message
  - [43cbc9c](https://github.com/thefrontside/simulacrum/commit/43cbc9c513c8f27dddbade8733c5f61d7bc17348) add /authorize web_message handler on 2021-07-08
  - [089d67f](https://github.com/thefrontside/simulacrum/commit/089d67f270fa3f9706ed69099631a19fffc822c3) rename @simualcrum/auth0 to @simualcrum/auth0-simulator on 2021-07-27
