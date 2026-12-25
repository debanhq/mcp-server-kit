# MCP Server Kit

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-mvoties-mcp-server-kit-1057b9e5/badge.svg)](https://www.tensorblock.co/mcp/servers/github-mvoties-mcp-server-kit-1057b9e5)

TypeScript template for **remote MCP servers** (Streamable HTTP, OAuth 2.1) on Cloudflare Workers or Node.

This project was previously at `mvoties/mcp-server-kit`; it moved to [`debanhq/mcp-server-kit`](https://github.com/debanhq/mcp-server-kit) in December 2026 when the company was renamed, and the maintainer is unchanged.

Needs Node 22.19+. No account or identity provider for local development.

```bash
git clone https://github.com/debanhq/mcp-server-kit.git && cd mcp-server-kit && npm install && npm run setup && npm run dev
```

- **For:** developers and coding agents building an HTTP MCP server in TypeScript that signs users in with OAuth.
- **Not for:** stdio-only local servers, non-TypeScript stacks, or if you need login, API keys or billing built in.
- **No authorization server included:** this is a resource server only. Bring a third-party one: [connect it](#connect-an-authorization-server).
- **Already written for you:** MCP transport, token verification and scopes, Host/Origin checks, example tools, tests, conformance runner, CI, deploy config.
- **[Known limits](#known-limits):** no rate limiting; Node keeps example notes in memory; 2025-era server-pushed requests need Node session mode.

It is developer tooling: you bring the tools; the kit handles the protocol, authorization checks
and deployment. MCP clients such as Claude, ChatGPT, Cursor or VS Code call your server on behalf
of their users.

- Speaks the **MCP 2026-07-28** protocol and still serves 2025-11-25 and 2025-06-18 clients.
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
- **Works with OIDC / OAuth providers** that issue JWT access tokens with your URL in `aud`.
  Settings for Auth0, WorkOS, Clerk, Keycloak and Okta are in
  [docs/authorization.md](docs/authorization.md), written from their documentation: CI tests
  against a stub authorization server, not these providers. (Microsoft Entra ID v2.0 access
  tokens are not accepted.)
- **Security defaults**: Host and Origin validation (DNS rebinding; origins are matched by
  hostname, any scheme or port), loopback-only binding for local development, request body
  limits, state handles bound to the authenticated user.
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

Requires Node 22.19+. No account or identity provider needed for local development.

```bash
git clone https://github.com/debanhq/mcp-server-kit.git
cd mcp-server-kit
npm install
npm run setup        # local signing key, .env and .dev.vars; keeps what you already set
npm run dev          # Node, http://127.0.0.1:8787/mcp (keeps running)
# or: npm run dev:worker   # Cloudflare Workers runtime (workerd), same port
```

Wait for `MCP server listening` (Workers: `Ready on`), then call it from a **second terminal** in
the same directory:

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

The result contains `10 km = 6.213711922 mi`. If port 8787 is taken, `npm run dev` prints
`EADDRINUSE` and keeps waiting instead of exiting: start it with `PORT=8788 npm run dev` (Workers:
`npm run dev:worker -- --port 8788`) and change the port in the curl URL. If you keep that port,
also change it in `MCP_SERVER_URL` in `.env` and `.dev.vars` (the token command reads `.env`).

Without a token you get `401` with a `WWW-Authenticate` header pointing to
`/.well-known/oauth-protected-resource/mcp`, which is how MCP clients discover your
authorization server. To debug interactively, see [Testing with MCP Inspector](docs/development.md#mcp-inspector).

## Connect an authorization server

The server never issues tokens and has no login page: it verifies JWT access tokens issued by an
OAuth / OIDC provider that you choose.

1. At the provider, register an API / resource whose audience is exactly your endpoint URL (the
   value of `MCP_SERVER_URL`), with the scopes `weather:read`, `notes:read` and `notes:write`.
   Make sure your MCP clients can register with the provider, see
   [Choosing an identity provider](docs/authorization.md#choosing-an-identity-provider).
2. Set `AUTH_ISSUER` to the provider's issuer URL. Local runs read `.env` (Node) or `.dev.vars`
   (`wrangler dev`, which overrides `wrangler.jsonc`): change it there and **empty `AUTH_JWKS`**,
   because an inline key replaces the provider's keys (a production server, one with a public
   `MCP_SERVER_URL` or `NODE_ENV=production`, refuses to start with it). Deployed Workers read
   `wrangler.jsonc`.
3. Restart and check `http://localhost:8787/.well-known/oauth-protected-resource/mcp`:
   `authorization_servers` must show your issuer. The signing keys are discovered from the issuer
   metadata on the first request with a token (or set `AUTH_JWKS_URL`).
4. To test end to end, expose the server over https, set `MCP_SERVER_URL` to that public URL
   (also as the audience at the provider) and add it to an MCP client. A public `MCP_SERVER_URL`
   turns on the production checks, and dev tokens stop working once `AUTH_JWKS` is empty.

## Pro edition

The Pro edition is no longer on sale. The free, MIT-licensed edition is maintained.

## Known limits

- **Resource server only.** No authorization server, login or consent page, API keys, usage
  metering or billing.
- **No rate limiting.** Add it in front of the server or in your app.
- **Example storage is for demos.** Notes live in memory on Node (lost on restart) and in
  eventually consistent KV on Workers.
- **2025-era clients** get no server-pushed sampling or elicitation on Workers or in Node's
  default mode, see [Compatibility](#compatibility-of-2025-era-clients).
- **Local dev tokens are not an OAuth flow.** A client that tries to sign in by itself after a
  `401` cannot use the dev issuer; paste a minted token as a header.
- **Microsoft Entra ID** v2.0 access tokens are not accepted, see
  [docs/authorization.md](docs/authorization.md#choosing-an-identity-provider).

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
npx wrangler kv namespace create NOTES      # let Wrangler add it (binding NOTES), answer "no" to
                                            # the remote-resource question (or paste the id yourself)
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

To try the image locally, add `-e ALLOWED_HOSTS=localhost` or call it with
`-H 'host: mcp.example.com'`; other `Host` headers get `403`.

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
npm run setup        # first run: local dev key, .env and .dev.vars
npm run lint         # Biome
npm run typecheck    # tsc --noEmit (strict)
npm test             # Vitest unit + integration
npm run conformance  # official MCP conformance suite on Workers (wrangler dev) and Node
npm run test:workers # token auth on Workers (wrangler dev) with the default config
npm run check        # lint, typecheck, test and conformance
                     # CI also runs test:workers, the builds and a minimum-Node (22.19.0) job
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

## Tutorials

Step-by-step articles built on this kit:

- [MCP Protected Resource Metadata (RFC 9728): How a Remote MCP Server Goes from 401 to Access Token](https://deban.app/tutorials/mcp-protected-resource-metadata/)
- [MCP Server JWT Authentication: Verify Access Tokens and the OAuth Audience (RFC 8707)](https://deban.app/tutorials/mcp-server-jwt-authentication-audience/)
- [MCP insufficient_scope and Step-Up Authorization: Per-Tool Scopes in a TypeScript MCP Server](https://deban.app/tutorials/mcp-per-tool-scopes-insufficient-scope/)
- [MCP Conformance Tests in CI: Running the Official Suite Against a TypeScript Server on Node and Cloudflare Workers](https://deban.app/tutorials/mcp-conformance-tests-ci/)
- [Hono MCP Server on Cloudflare Workers and Node: Stateless Streamable HTTP in TypeScript (MCP 2026-07-28)](https://deban.app/tutorials/hono-mcp-server-streamable-http-cloudflare-workers/)

## License

[MIT](LICENSE) © Deban. The conformance fixture in `conformance/fixture.ts` is adapted from
the MCP TypeScript SDK (MIT, © Anthropic, PBC).
