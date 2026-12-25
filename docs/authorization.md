# Authorization

The MCP server is an **OAuth 2.1 resource server** (MCP authorization spec, 2026-07-28). It does
not issue tokens: an authorization server (your identity provider) does. To connect one, follow
[Connect an authorization server](../README.md#connect-an-authorization-server). MCP clients find it,
get the user to sign in, and send the resulting access token on every request.

```
MCP client ──(1) POST /mcp, no token──────────────▶ MCP server
           ◀─(2) 401 WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="weather:read notes:read"
           ──(3) GET /.well-known/oauth-protected-resource/mcp ─▶ { resource, authorization_servers, scopes_supported, … }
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

### Responses

| Situation                                                                               | Status | `WWW-Authenticate`                                                                                                                        |
| --------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| No `Authorization` header                                                               | `401`  | `Bearer resource_metadata="<metadata URL>", scope="weather:read notes:read"` (no `error`, RFC 6750 §3.1)                                  |
| Header present but malformed, token invalid, expired, wrong `iss` or `aud`, unknown key | `401`  | `Bearer error="invalid_token", error_description="…", scope="weather:read notes:read", resource_metadata="<metadata URL>"`                |
| Valid token without the scopes a tool needs                                             | `403`  | `Bearer error="insufficient_scope", error_description="…", scope="<all scopes this operation needs>", resource_metadata="<metadata URL>"` |
| JWKS or issuer metadata unreachable                                                     | `503`  | none (see below)                                                                                                                          |

The `scope` in 401 challenges and `scopes_supported` in the metadata are the **basic** scopes
(`BASIC_SCOPES`), so a first authorization asks for as little as possible. A tool that needs
more answers `403 insufficient_scope` listing **all** scopes that operation needs, and the
client re-authorizes once (step-up).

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

`convert_units` only needs a valid token. Add scopes to `SCOPES` and `SUPPORTED_SCOPES` (and to
`SCOPE_IMPLIES` if one implies another). Put a scope in `BASIC_SCOPES` only if most users need
it from the start: those are published as `scopes_supported` and in 401 challenges; the others
(here `notes:write`) are requested through 403 step-up. Configure every scope in
`SUPPORTED_SCOPES` in your authorization server.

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

| Provider           | `AUTH_ISSUER`                                                    | Audience                                           | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth0              | `https://<tenant>.<region>.auth0.com/` (with the trailing slash) | Create an API whose identifier is `MCP_SERVER_URL` | Enable the tenant's **Resource Parameter Compatibility Profile**; without it Auth0 ignores the RFC 8707 `resource` parameter MCP clients send and does not issue a token for your API. With RBAC + "Add permissions in the access token", permissions are read from `permissions` (merged with `scope`).                                                                                                                                                                                          |
| WorkOS AuthKit     | your AuthKit domain, e.g. `https://<subdomain>.authkit.app`      | `MCP_SERVER_URL` via the `resource` parameter      | Check the AuthKit MCP guide for client registration options.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Clerk              | your Frontend API URL                                            | `MCP_SERVER_URL`                                   | Use OAuth access tokens in JWT format.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Keycloak           | `https://<host>/realms/<realm>`                                  | Add an audience mapper with `MCP_SERVER_URL`       | JWKS found automatically through discovery.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Okta               | your authorization server issuer                                 | API audience = `MCP_SERVER_URL`                    | Use a custom authorization server (the org server's tokens are not meant for your APIs).                                                                                                                                                                                                                                                                                                                                                                                                          |
| Microsoft Entra ID | see notes                                                        | see notes                                          | **Not supported as is.** v2.0 access tokens for your own API carry the application (client) ID, a GUID, in `aud`, which never equals `MCP_SERVER_URL`, so they are refused. v1.0 tokens (`accessTokenAcceptedVersion` 1) carry the Application ID URI instead; set that URI to `MCP_SERVER_URL` and `AUTH_ISSUER=https://sts.windows.net/<tenant-id>/`. Also set `AUTH_JWKS_URL` to the tenant's JWKS URL: discovery does not follow redirects. Verify against Microsoft's current documentation. |

`AUTH_JWKS_URL` is optional: without it the server reads `jwks_uri` from the issuer metadata,
trying the URLs in the order the MCP authorization spec prescribes for clients: RFC 8414
`/.well-known/oauth-authorization-server` first, then OpenID Connect
`/.well-known/openid-configuration` (for an issuer with a path such as
`https://idp.example.com/realms/acme`: RFC 8414 path-inserted, OIDC path-inserted, then
`<issuer>/.well-known/openid-configuration`). It only accepts metadata whose `issuer` equals
`AUTH_ISSUER`. Set `AUTH_JWKS_URL` if your provider publishes neither.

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

This edition has none: it connects to an external provider. The Pro edition is no longer on sale.
The free, MIT-licensed edition is maintained.
