# MCP Server Kit

A production-ready TypeScript template for building, securing and deploying **remote MCP
servers**: Streamable HTTP on the **MCP 2026-07-28** protocol, backward compatible with
2025-11-25 and 2025-06-18 clients, protected as an **OAuth 2.1 resource server**, and deployable
to **Cloudflare Workers** or **Node** from one codebase.

It is developer tooling: a server-side template and the auth plumbing around it. You bring the
tools; the kit handles the protocol, authorization and deployment. MCP clients such as Claude,
ChatGPT, Cursor or VS Code call your server on behalf of their users.

- Built on the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.6) and Hono.
- Checked in CI with the official conformance suite (`@modelcontextprotocol/conformance` 0.2.0)
  on both the Workers runtime and Node.
- MIT licensed.

## Features

- **Streamable HTTP, 2026-07-28 first**: stateless per-request serving, `server/discover`,
  `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` header validation, `resultType`,
  `ttlMs` / `cacheScope` cache hints, deterministic `tools/list`, SSE with keep-alives and
  `X-Accel-Buffering: no`, client disconnect = cancellation.
- **Older clients keep working**: 2025-11-25 and 2025-06-18 clients (initialize handshake) are
  served by a stateless fallback everywhere, or with real protocol sessions on Node. Server-pushed
  sampling/elicitation needs the Node session mode, see
  [Compatibility of 2025-era clients](#compatibility-of-2025-era-clients).
- **OAuth 2.1 resource server**: RFC 9728 protected resource metadata, `401` challenges with
  `resource_metadata` and `scope`, local JWT verification (signature, `iss`, `exp`, and `aud`
  bound to the server's canonical URI per RFC 8707), per-tool scopes with `403
  insufficient_scope` step-up and scope hierarchy, no token passthrough.
- **Works with any OIDC / OAuth provider** that issues JWT access tokens: Auth0, WorkOS, Clerk,
  Keycloak, Okta, Microsoft Entra ID… See [docs/authorization.md](docs/authorization.md).
- **Security defaults**: Host and Origin validation (DNS rebinding), loopback-only binding for
  local development, request body limits, state handles bound to the authenticated user.
- **Three example tools** with tests, to copy from:
  - `convert_units`: unit conversion (pure function).
  - `get_weather`: calls an upstream HTTP API (Open-Meteo), with timeouts and cancellation.
  - `save_note` / `list_notes` / `note://{id}`: the signed-in user's own data, scoped by the
    token's `sub` (KV on Workers, pluggable store on Node).
- **Deploy targets**: Cloudflare Workers (`wrangler deploy`) and Node with Hono (Docker image
  included).
- **MCP Registry ready**: `server.json` and a GitHub Actions workflow that publishes with OIDC
  (manual trigger).
- **Tooling**: TypeScript strict, Biome, Vitest, GitHub Actions CI, `AGENTS.md` / `CLAUDE.md`
  for coding agents.

## Quick start

Requires Node 22.12+.

```bash
git clone https://github.com/mvoties/mcp-server-kit.git
cd mcp-server-kit
npm install

# Local signing key + env vars, so you can call the server without an identity provider
npm run dev:auth -- init     # prints MCP_SERVER_URL, AUTH_ISSUER and AUTH_JWKS
cp .env.example .env         # paste the AUTH_JWKS line from above into .env

npm run dev                  # Node, http://127.0.0.1:8787/mcp
# or
cp .dev.vars.example .dev.vars   # paste AUTH_JWKS here too
npm run dev:worker               # Cloudflare Workers runtime (workerd), same port
```

Call it:

```bash
TOKEN=$(npm run -s dev:auth -- token)
curl -s http://localhost:8787/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'mcp-method: tools/call' -H 'mcp-name: convert_units' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"convert_units","arguments":{"value":10,"from":"km","to":"mi"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Without a token you get `401` with a `WWW-Authenticate` header pointing to
`/.well-known/oauth-protected-resource/mcp`, which is how MCP clients discover your
authorization server. To debug interactively, see [Testing with MCP Inspector](docs/development.md#mcp-inspector).

## Free vs Pro

This repository is the free, open-source edition. A paid **Pro** edition that adds the parts
needed to charge for an MCP server is in preparation.

|                                                                                                                                       | Free (this repo, MIT) | Pro |
| ------------------------------------------------------------------------------------------------------------------------------------- | :-------------------: | :-: |
| Streamable HTTP on MCP 2026-07-28, compatible with 2025-11-25 / 2025-06-18 clients                                                    |          ✅           | ✅  |
| Example tools, conventions and tests for writing new tools                                                                            |          ✅           | ✅  |
| OAuth 2.1 resource server: metadata, 401/403 challenges, JWT + audience checks, per-tool scopes                                       |          ✅           | ✅  |
| Configuration examples for external identity providers (Auth0, WorkOS, Clerk, Keycloak…)                                              |          ✅           | ✅  |
| Cloudflare Workers and Node (Hono, Docker) deployment                                                                                 |          ✅           | ✅  |
| `server.json` and MCP Registry publishing workflow (GitHub OIDC)                                                                      |          ✅           | ✅  |
| Conformance tests in CI, MCP Inspector instructions                                                                                   |          ✅           | ✅  |
| Built-in OAuth 2.1 authorization server: CIMD on by default, optional DCR, consent screen, refresh token rotation, `iss` in responses |           —           | ✅  |
| API keys: create, name, rotate, revoke, last used; OAuth and API keys for the same user                                               |           —           | ✅  |
| Usage metering: idempotent counting, no charge for failed or aborted calls, per-tool weights                                          |           —           | ✅  |
| Plans and quotas: free tier, monthly quotas, hard limits, overage billing, per-key plans                                              |           —           | ✅  |
| Billing with Stripe (subscriptions + usage) and Polar (subscriptions + meters), reconciliation                                        |           —           | ✅  |
| Multi-tenancy: organizations, invitations, roles, per-tenant data and usage                                                           |           —           | ✅  |
| Usage dashboards for your users and for you (revenue, calls, errors, top tools)                                                       |           —           | ✅  |
| Consistent quotas across instances (Durable Objects on Workers, Postgres/Redis on Node)                                               |           —           | ✅  |
| Landing and pricing page templates                                                                                                    |           —           | ✅  |
| 12 months of updates that track new MCP spec revisions, with a client compatibility matrix                                            |           —           | ✅  |

A Pro edition is coming soon.

## Compatibility of 2025-era clients

`LEGACY_CLIENTS` selects how 2025-11-25 / 2025-06-18 clients (initialize handshake) are served:

| Feature for 2025-era clients                                                       | `stateless` (default; Workers and Node) | `sessionful` (Node only) |
| ---------------------------------------------------------------------------------- | :-------------------------------------: | :----------------------: |
| initialize, tools, resources, prompts, completion, logging, progress               |                   ✅                    |            ✅            |
| Server-initiated `sampling/createMessage` and `elicitation/create` pushed over SSE |                   ❌                    |            ✅            |
| `Mcp-Session-Id`, GET notification stream, DELETE                                  |                    —                    |            ✅            |
| Several instances without sticky sessions                                          |                   ✅                    |            ❌            |

**Not supported with the stateless fallback, so never on Cloudflare Workers:** the four 2025-era
conformance scenarios in which the server pushes a request to the client
(`tools-call-sampling`, `tools-call-elicitation`, `elicitation-sep1034-defaults`,
`elicitation-sep1330-enums`). In the 2025 protocol the client answers such a request with a
separate HTTP POST. The stateless fallback serves every POST with a fresh server instance, so
the answer never reaches the tool call that is waiting for it and the call hangs until the
client gives up. Workers add a second obstacle: one request cannot settle a promise owned by
another request. **Node with `LEGACY_CLIENTS=sessionful` supports and passes all four**
(in-memory sessions: one instance or sticky sessions). 2026-07-28 clients are not affected on
any target: the current protocol replaced server-pushed requests with `input_required` results,
which pass everywhere. Details: [docs/compliance.md](docs/compliance.md#t8-older-clients).

## Deployment

### Cloudflare Workers (primary)

```bash
npx wrangler login
npx wrangler kv namespace create NOTES      # paste the id into wrangler.jsonc
# edit wrangler.jsonc vars: MCP_SERVER_URL (https://<your-worker>/mcp), AUTH_ISSUER, ALLOWED_ORIGINS
npm run deploy
```

### Node (Hono) / Docker

```bash
docker build -t mcp-server-kit .
docker run -p 8080:8080 \
  -e MCP_SERVER_URL=https://mcp.example.com/mcp \
  -e AUTH_ISSUER=https://your-tenant.example.com/ \
  mcp-server-kit
```

Run it behind a TLS-terminating proxy or load balancer; `MCP_SERVER_URL` must be the public
`https://` URL clients use. Without Docker: `npm run build && npm start`.

Full instructions, including custom domains, multiple instances and the registry, are in
[docs/deployment.md](docs/deployment.md). Every environment variable is listed in
[docs/configuration.md](docs/configuration.md).

## Project layout

```
src/
  worker.ts             Cloudflare Workers entry
  node.ts               Node entry (@hono/node-server)
  config.ts             environment schema (zod), shared by both runtimes
  http/app.ts           Hono app: /mcp, protected resource metadata, Host/Origin checks, auth gate
  http/legacy-sessions.ts  optional sessionful serving of 2025-era clients (Node)
  auth/                 JWT verifier, scopes, protected resource metadata
  mcp/server.ts         per-request MCP server factory
  mcp/tools/            example tools: units, weather, notes
  storage/              notes store (memory, Workers KV)
tests/                  Vitest unit + integration tests (T1–T8, A1–A5)
conformance/            conformance fixture server and runner
scripts/dev-auth.ts     local signing key and token minter
```

## Development

```bash
npm run lint         # Biome
npm run typecheck    # tsc --noEmit (strict)
npm test             # Vitest unit + integration
npm run conformance  # official MCP conformance suite on Workers (wrangler dev) and Node
npm run check        # all of the above
```

How to add a tool, scopes and storage: [docs/adding-tools.md](docs/adding-tools.md). How each
requirement of the MCP specification is met and tested: [docs/compliance.md](docs/compliance.md).

## Documentation

- [docs/authorization.md](docs/authorization.md): how auth works, connecting an identity provider
- [docs/configuration.md](docs/configuration.md): environment variables
- [docs/deployment.md](docs/deployment.md): Workers, Node/Docker, MCP Registry
- [docs/adding-tools.md](docs/adding-tools.md): writing tools, scopes and per-user state
- [docs/development.md](docs/development.md): local development, tests, MCP Inspector
- [docs/compliance.md](docs/compliance.md): spec requirements and where they are tested

## License

[MIT](LICENSE) © Mvoties. The conformance fixture in `conformance/fixture.ts` is adapted from
the MCP TypeScript SDK (MIT, © Anthropic, PBC).
