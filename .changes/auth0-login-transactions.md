---
"@simulacrum/auth0-simulator": patch
---

A login on the hosted page is now a transaction that `/authorize` opens and the login page carries as its `state`, and an authorization code is an opaque reference to what it was issued for: the user, the client's nonce and the `/authorize` query. A login no longer needs a `nonce`, the callback returns the client's own `state`, a refresh token from a grant without a nonce (such as `password`) can be refreshed, a silent (`web_message`) login's Actions see its `/authorize` query, and an unknown code gets `400` `invalid_grant` rather than `401`.
