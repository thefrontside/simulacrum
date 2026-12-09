---
"@simulacrum/auth0-simulator": minor
---

Sign in OAuth clients that don't use OIDC, such as MCP clients: `/.well-known/oauth-authorization-server` and a fuller `openid-configuration` advertise PKCE, client ID metadata documents and `/oidc/register` (dynamic client registration). An RFC 8707 `resource` sets the token's `aud` like `audience` does; a code exchange keeps the audience of its authorization request, and a refresh that of its login. A PKCE `code_verifier` is checked against the authorization request's challenge. The callback carries `iss` (RFC 9207), and access tokens carry `azp`.
