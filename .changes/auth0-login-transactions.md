---
"@simulacrum/auth0-simulator": minor
---

A login on the hosted page is now a transaction that `/authorize` opens and the login page carries as its `state`, and an authorization code is an opaque reference to what it was issued for: the user, the client's nonce and the `/authorize` query. A login no longer needs a `nonce`, the callback returns the client's own `state`, a refresh token from a grant without a nonce (such as `password`) can be refreshed, and a silent (`web_message`) login's Actions see its `/authorize` query.

Behaviour that changes for existing callers:

- An authorization code can be exchanged only once, as in Auth0. A test that exchanges the same code twice now gets `403` `invalid_grant` the second time.
- An unknown code gets `403` `invalid_grant` with `Invalid authorization code`, as Auth0 is reported to answer, rather than `401`.
- A code is no longer base64 of the nonce and username, so it can't be decoded or made up.
- `/usernamepassword/login` needs a `state` rather than a `nonce`. A caller that drives it and `/login/callback` without `/authorize` names its own `state` and passes it on in `wctx`. A login without one gets Auth0's `403` `Invalid state` instead of a `500`.
- The store's `sessions` table is gone. Logins in progress are in `transactions` and issued codes in `authorizationCodes`.
