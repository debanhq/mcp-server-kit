# Authorization

The MCP server is an **OAuth 2.1 resource server** (MCP authorization spec, 2026-07-28). It does
not issue tokens: an authorization server (your identity provider) does. MCP clients find it,
get the user to sign in, and send the resulting access token on every request.

```
MCP client ──(1) POST /mcp, no token──────────────▶ MCP server
           ◀─(2) 401 WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="…"
           ──(3) GET /.well-known/oauth-protected-resource/mcp ─▶ { resource, authorization_servers, scopes_supported }
           ──(4) OAuth 2.1 + PKCE with the authorization server, resource=<MCP_SERVER_URL> ─▶ access token (JWT, aud=<MCP_SERVER_URL>)
           ──(5) POST /mcp, Authorization: Bearer <token> ─▶ verified, tool runs
```

## What the server checks

On every request except an anonymous `server/discover` (allowed without an `Authorization`
header so clients can learn what the server supports before signing in; if the header is
present, the token is verified like on any other request and an invalid one gets `401`):

1. `Authorization: Bearer <token>` header (tokens in query strings are ignored).
2. JWT signature against the authorization server's JWKS; `none` and HMAC algorithms refused.
3. `iss` equals `AUTH_ISSUER`.
4. `aud` (a string or an array) contains `MCP_SERVER_URL` (RFC 8707). Both sides are normalized
   before comparing: scheme and host are case-insensitive, a default port (`:443`), a fragment
   and one trailing slash are ignored, so `https://MCP.example.com/mcp/` matches
   `https://mcp.example.com/mcp`, and `https://mcp.example.com` matches a root `MCP_SERVER_URL`
   with or without `/`. The path is case-sensitive and must match exactly (`/MCP` ≠ `/mcp`,
   `/mcp/x` ≠ `/mcp`); a query string, another port or `http` instead of `https` never match.
   Tokens minted for any other API are refused, even when signed by the same provider: this is
   what prevents token passthrough.
5. `exp` (and `nbf`) with `AUTH_CLOCK_TOLERANCE_SECONDS` of skew; `sub` must be present.
6. Per-tool scopes. Granted scopes are the union of `scope` (space separated), `scp` (array or
   string) and `permissions` (array): all claims present are merged.

Failures answer `401 invalid_token` with a `WWW-Authenticate` challenge that carries
`resource_metadata` and the supported scopes. A valid token without the scopes a tool needs gets
`403 insufficient_scope` listing **all** scopes that operation needs, so the client can step up
once.

If the authorization server's JWKS cannot be loaded (network error, timeout, non-200 answer,
invalid JSON), the server answers **`503 Service Unavailable`** with `Retry-After: 30` and
`{"error":"temporarily_unavailable"}`, and **no** `WWW-Authenticate` header. The token may be
perfectly valid; a `401` would make clients discard it and restart the OAuth flow, which cannot
help during an identity provider outage. `503` marks it as a temporary server-side failure that
is safe to retry (RFC 9110 §15.6.4); the error code is the one OAuth 2.0 uses for the same
situation (RFC 6749 §4.1.2.1). A token whose `kid` is not in a successfully loaded key set is
still `401 invalid_token`.

## Scopes

Defined in `src/auth/scopes.ts`:

| Scope          | Grants                      | Implies      |
| -------------- | --------------------------- | ------------ |
| `weather:read` | `get_weather`               | —            |
| `notes:read`   | `list_notes`, `note://{id}` | —            |
| `notes:write`  | `save_note`                 | `notes:read` |

`convert_units` only needs a valid token. Add scopes to `SCOPES`, `SUPPORTED_SCOPES` and, if one
implies another, `SCOPE_IMPLIES`. They are published as `scopes_supported` in the protected
resource metadata; configure the same scopes in your authorization server.

## Choosing an identity provider

Any provider works if it can:

- issue **JWT access tokens** signed with an asymmetric key (RS256, PS256, ES256 or EdDSA) and
  publish its keys as a JWKS;
- put **your MCP endpoint URL in `aud`**: either by honouring the RFC 8707 `resource` parameter
  MCP clients send, or by letting you register an API whose identifier/audience is exactly
  `MCP_SERVER_URL`;
- let MCP clients register: **Client ID Metadata Documents (CIMD)** are what the 2026-07-28 spec
  recommends; Dynamic Client Registration (RFC 7591) is deprecated but still used by many
  clients; pre-registered clients also work.

Provider features change often; check your provider's current documentation for MCP support.
Typical settings:

| Provider        | `AUTH_ISSUER`                                               | Audience                                           | Notes                                                                                            |
| --------------- | ----------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Auth0           | `https://<tenant>.<region>.auth0.com/` (trailing slash)     | Create an API whose identifier is `MCP_SERVER_URL` | Enable RBAC + "Add permissions in the access token" if you use `permissions` instead of `scope`. |
| WorkOS AuthKit  | your AuthKit domain, e.g. `https://<subdomain>.authkit.app` | `MCP_SERVER_URL` via the `resource` parameter      | Check the AuthKit MCP guide for client registration options.                                     |
| Clerk           | your Frontend API URL                                       | `MCP_SERVER_URL`                                   | Use OAuth access tokens in JWT format.                                                           |
| Keycloak        | `https://<host>/realms/<realm>`                             | Add an audience mapper with `MCP_SERVER_URL`       | `AUTH_JWKS_URL=https://<host>/realms/<realm>/protocol/openid-connect/certs`                      |
| Okta / Entra ID | your authorization server / tenant issuer                   | API identifier = `MCP_SERVER_URL`                  | Set `AUTH_JWKS_URL` from the discovery document.                                                 |

To find `AUTH_JWKS_URL`, open `<issuer>/.well-known/openid-configuration` (or
`/.well-known/oauth-authorization-server`) and copy `jwks_uri`.

## Calling other APIs from a tool

Never forward the MCP access token to another service, and never accept tokens issued for
other services. If a tool calls an upstream API that needs credentials, use a credential issued
for that API: an API key stored as a secret (`wrangler secret put`, environment variable), or a
token from the upstream's own authorization server obtained for the signed-in user. The
`get_weather` tool shows the pattern (its upstream needs no key) and a test asserts that no
`Authorization` header leaves the server.

## Using the user identity

Tools read the verified identity from `ctx.http?.authInfo`; `subjectOf(authInfo)` returns the
token's `sub`. Key every piece of per-user state by it, as the notes tools do. Never treat an id
the client sends back (a note id, a cursor, a session id) as proof of identity.

## Built-in authorization server

This edition connects to an external provider. The Pro edition adds a built-in OAuth 2.1
authorization server (CIMD, optional DCR, consent screen, refresh token rotation, `iss` in
authorization responses) and API keys. Coming soon.
