# Configuration

Both runtimes read the same variables (`src/config.ts`). On Node they come from the process
environment or `.env`; on Cloudflare Workers from `vars` in `wrangler.jsonc`, secrets
(`wrangler secret put`), or `.dev.vars` during `wrangler dev`. Invalid values stop the server at
startup with a message listing every problem.

| Variable                       | Required | Default                                | Description                                                                                                                                                                                                                             |
| ------------------------------ | -------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_SERVER_URL`               | yes      | —                                      | Canonical URL of the MCP endpoint, e.g. `https://mcp.example.com/mcp`. It is the RFC 8707 resource identifier: access tokens must carry it in `aud`. Its path is where the endpoint is mounted. Must be `https` except for `localhost`. |
| `AUTH_ISSUER`                  | yes      | —                                      | Issuer (`iss`) of access tokens: your authorization server. Must be `https` except for `localhost`.                                                                                                                                     |
| `AUTH_JWKS_URL`                | no       | `<AUTH_ISSUER>/.well-known/jwks.json`  | JWKS endpoint used to verify token signatures. Look it up in your provider's OIDC discovery document (`jwks_uri`).                                                                                                                      |
| `AUTH_JWKS`                    | no       | —                                      | Inline JWKS (public keys only). Overrides `AUTH_JWKS_URL`. For local development and tests (`npm run dev:auth -- init`).                                                                                                                |
| `AUTH_AUTHORIZATION_SERVERS`   | no       | `AUTH_ISSUER`                          | Comma-separated authorization server issuers advertised in the protected resource metadata.                                                                                                                                             |
| `AUTH_ALGORITHMS`              | no       | `RS256,PS256,ES256,EdDSA`              | Accepted JWS algorithms. `none` and HMAC (`HS*`) are always refused.                                                                                                                                                                    |
| `AUTH_CLOCK_TOLERANCE_SECONDS` | no       | `30`                                   | Allowed clock skew for `exp` / `nbf` (0–300).                                                                                                                                                                                           |
| `ALLOWED_ORIGINS`              | no       | empty                                  | Hostnames allowed in the `Origin` header of browser requests (comma separated, no scheme or port). Requests without `Origin` (non-browser clients) are always allowed; any other origin gets `403`.                                     |
| `ALLOWED_HOSTS`                | no       | host of `MCP_SERVER_URL`               | Extra hostnames accepted in the `Host` header (DNS rebinding protection), e.g. a second domain.                                                                                                                                         |
| `LEGACY_CLIENTS`               | no       | `stateless`                            | How 2025-era clients are served: `stateless`, `sessionful` (Node only, single instance) or `reject`. See [compliance.md](compliance.md#t8-older-clients).                                                                               |
| `WEATHER_API_URL`              | no       | `https://api.open-meteo.com`           | Upstream API of the `get_weather` example tool.                                                                                                                                                                                         |
| `GEOCODING_API_URL`            | no       | `https://geocoding-api.open-meteo.com` | Geocoding API of the `get_weather` example tool.                                                                                                                                                                                        |
| `HOST`                         | no       | `127.0.0.1`                            | Node only: listen address. The Docker image sets `0.0.0.0`.                                                                                                                                                                             |
| `PORT`                         | no       | `8787`                                 | Node only: listen port. The Docker image sets `8080`.                                                                                                                                                                                   |

Cloudflare bindings (`wrangler.jsonc`):

| Binding | Type         | Used for                            |
| ------- | ------------ | ----------------------------------- |
| `NOTES` | KV namespace | Storage of the notes example tools. |
