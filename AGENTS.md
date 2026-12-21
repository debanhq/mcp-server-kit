# AGENTS.md

Guidance for AI coding agents (Codex, Cursor, Claude Code, Copilot…) working in this repo.

## Project

A template for remote MCP servers: MCP 2026-07-28 Streamable HTTP (2025-11-25 / 2025-06-18
clients still served), OAuth 2.1 resource server, deployable to Cloudflare Workers and Node from
the same code. Built on the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`) and
Hono 4. See `docs/compliance.md` for the spec requirements and where each is tested.

## Commands

```bash
npm run dev            # Node, http://127.0.0.1:8787/mcp (reads .env)
npm run dev:worker     # Workers runtime via wrangler dev (reads .dev.vars)
npm run dev:auth -- init | token   # local signing key / test tokens
npm run lint           # Biome (lint + format check). Auto-fix: npm run lint:fix
npm run typecheck      # tsc --noEmit (TypeScript 7, strict)
npm test               # Vitest unit + integration
npm run conformance    # official MCP conformance suite on Workers and Node
npm run check:worker-config   # validate wrangler.jsonc (run by npm run deploy)
npm run check          # everything CI runs
```

Before you finish a change, run `npm run check`. CI runs the same gates plus the Worker,
Node and Docker builds.

## Layout

```
src/worker.ts  src/node.ts   runtime entry points: build deps (storage, fetch) and call buildApp
src/config.ts                env schema (zod) shared by both runtimes
src/http/app.ts              createMcpApp: routes, Host/Origin checks, CORS, auth gate, legacy routing
src/http/build.ts            wires config + verifier + tools into createMcpApp
src/http/legacy-sessions.ts  optional sessionful serving of 2025-era clients (Node only)
src/auth/                    jwt-verifier.ts, scopes.ts, protected-resource.ts
src/mcp/server.ts            per-request McpServer factory; registers tools in a fixed order
src/mcp/tools/               one file per tool family
src/storage/                 storage interfaces + memory/KV implementations
tests/unit  tests/integration  tests/helpers.ts
conformance/                 fixture.ts (scenario tools), everything-server.ts (Node), worker.ts, run.ts
scripts/                     dev-auth.ts, check-worker-config.ts (+ worker-config.ts)
schemas/                     vendored MCP Registry server.json schema (do not reformat)
```

## Rules

- **Runtime-neutral core.** Code under `src/` (except `node.ts`) must run on Workers: web APIs
  only (`fetch`, `crypto`, `Request`/`Response`), no `node:` imports, no random values or I/O at
  module scope. Runtime specifics go in the entry points.
- **Env vars** go through `src/config.ts`. Add new ones to the schema, `.env.example`,
  `wrangler.jsonc` (if relevant) and `docs/configuration.md`. Do not read `process.env` elsewhere
  (entry points excepted).
- **Stateless per request.** The MCP server factory runs once per request. Keep no per-user state
  in module scope; inject storage through `ServerDeps`.
- **Authorization:**
  - User identity comes only from `ctx.http?.authInfo` (`subjectOf()`), never from tool arguments.
  - Key per-user data by that id; ids returned to clients come from `newHandle()`.
  - Protect tools with `scopeChallenge: requireScopes(...)`; new scopes go in `src/auth/scopes.ts`
    (`SUPPORTED_SCOPES`; add to `BASIC_SCOPES` only what most users need on first sign-in).
  - Never forward the client's access token upstream, never relax the audience check, never
    accept HMAC or `none` JWTs. A JWKS/metadata outage is `503`, never `401`.
  - Tools that need user input return `inputRequired(...)`; never call `ctx.mcpReq.elicitInput()`
    or `requestSampling()`.
- **Tools:** zod `inputSchema`, `outputSchema` when returning `structuredContent`, annotations,
  `isError: true` for expected failures, pass `ctx.mcpReq.signal` to long operations. See
  `docs/adding-tools.md`.
- **Spec behaviour belongs to the SDK.** Do not re-implement header/version validation or session
  handling; configure `createMcpHandler` instead. If you change transport code, run
  `npm run conformance`.
- **Conformance fixture:** `conformance/fixture.ts` mirrors the SDK's conformance server; keep its
  tool names and behaviour. `conformance/stateless-unsupported.yaml` may only shrink.
- **Product wording:** this is developer tooling (a server template and auth infrastructure).
  Example tools are non-generative (conversion, weather, the user's own data). Billing in the
  Pro edition is Stripe and Polar only.
- **Style:** Biome formats (2 spaces, single quotes, no semicolons, 100 cols). No `any`, no
  non-null assertions, `import type` for types, `.ts` extensions in relative imports.
- **Tests:** pure logic → unit test; anything touching HTTP, auth or tools → integration test with
  `tests/helpers.ts` (`createTestApp`, `mintToken`, `rpcRequest`). Map new spec requirements in
  `docs/compliance.md`.
