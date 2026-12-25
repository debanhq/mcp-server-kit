# Development

## Commands

First run: `npm install && npm run setup`.

| Command                                                          | What it does                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `npm run setup`                                                  | Creates the dev key, then `.env` / `.dev.vars` with `AUTH_JWKS` filled in       |
| `npm run dev`                                                    | Node server with reload on change, `http://127.0.0.1:8787/mcp`, reads `.env`    |
| `npm run dev:worker`                                             | Workers runtime via `wrangler dev`, reads `.dev.vars`                           |
| `npm run dev:auth -- init`                                       | Creates `.dev/signing-key.json` and prints `AUTH_JWKS` for `.env` / `.dev.vars` |
| `npm run dev:auth -- token [--sub id] [--scope "a b"] [--ttl s]` | Mints a local access token                                                      |
| `npm run lint` / `lint:fix`                                      | Biome lint + format check / auto-fix                                            |
| `npm run typecheck`                                              | `tsc --noEmit`, TypeScript strict                                               |
| `npm test`                                                       | Vitest unit + integration tests                                                 |
| `npm run conformance`                                            | Official MCP conformance suite on Workers and Node (see below)                  |
| `npm run check`                                                  | Lint, typecheck, tests and conformance (CI runs more, see below)                |
| `npm run build`                                                  | Node bundle in `dist/node.mjs`                                                  |
| `npm run build:worker`                                           | Worker bundle (wrangler dry run) in `dist/worker`                               |

CI also runs `npm run test:workers`, the Worker, Node and Docker builds, and a job on the minimum
Node version (22.19.0).

The dev signing key is for local use only. A production server (public `MCP_SERVER_URL` or
`NODE_ENV=production`) refuses to start with `AUTH_JWKS` set or with a local issuer, see
[Production checks](configuration.md#production-checks).

## Making it your own

After copying the template, rename it in these places (two tests assert the names, so
`npm test` tells you if you miss them):

| What                                | Where                                                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Server name, title, version         | `SERVER_INFO` in `src/mcp/server.ts`; update `tests/integration/transport.test.ts` and `auth.test.ts` |
| `instructions` shown to clients     | `createServerFactory` in `src/mcp/server.ts`                                                          |
| Package name, repository, `mcpName` | `package.json` (then run `npm install` to refresh the lockfile)                                       |
| Worker name and variables           | `wrangler.jsonc`                                                                                      |
| Registry entry                      | `server.json` (`name` must equal `mcpName`)                                                           |
| Upstream `user-agent`               | `src/mcp/tools/weather.ts`                                                                            |
| Security contact, license holder    | `SECURITY.md`, `LICENSE` (keep the MIT notice of the original)                                        |

## MCP Inspector

[MCP Inspector](https://github.com/modelcontextprotocol/inspector) is the official debugging UI.

```bash
npm run dev                                   # terminal 1
npm run -s dev:auth -- token                  # copy the token
npx @modelcontextprotocol/inspector           # terminal 2, opens the browser
```

In the Inspector choose the **Streamable HTTP** transport, URL `http://localhost:8787/mcp`, and
add the header `Authorization: Bearer <token>` (or paste the token into the bearer token field).
If the Inspector connects from the browser directly, `ALLOWED_ORIGINS` must contain `localhost`
(as in `.env.example` and `.dev.vars.example`); otherwise the server answers `403`.

The local dev issuer (`AUTH_ISSUER=http://localhost:8787/dev-issuer`) is only a name for the
`iss` claim of tokens you mint yourself: nothing answers at that URL, it has no metadata,
authorization or token endpoint. Clients that start the OAuth flow by themselves after a `401`
(the Inspector's OAuth mode, Claude, ChatGPT, Cursor…) therefore cannot sign in against it;
paste a minted token as a header instead. To try the real OAuth flow, point `AUTH_ISSUER` at a
provider (see [authorization.md](authorization.md)) and expose the server where the client can
reach it.

## Conformance tests

`npm run conformance` starts the fixture server in `conformance/` and runs
`@modelcontextprotocol/conformance` against it:

| Target            | How it runs                                         | Legs                                                               |
| ----------------- | --------------------------------------------------- | ------------------------------------------------------------------ |
| `worker`          | `wrangler dev` (workerd), stateless legacy fallback | 2026-07-28 requirements, 2025-11-25 requirements, 2025-06-18 suite |
| `node-stateless`  | Node, stateless legacy fallback                     | same three                                                         |
| `node-sessionful` | Node, `LEGACY_CLIENTS=sessionful`                   | 2025-11-25, 2025-06-18                                             |

The fixture (`conformance/fixture.ts`) provides the tools, resources and prompts the scenarios
call (`test_simple_text`, `test://static-text`…), but it is served through the kit's own
`createMcpApp`, so the transport, header validation, Host/Origin checks and legacy handling under
test are the ones you ship. Authentication is off for the fixture because the server scenarios
are unauthenticated; the auth layer is covered by `tests/integration/auth.test.ts`.

Run a subset with `npm run conformance -- --target node-stateless --leg 2026-07-28`. Results are
written to `results/`.

## Authentication on the Workers runtime

`npm run test:workers` (`scripts/workers-auth-smoke.ts`, CI job "Authentication on the Workers
runtime") starts the Worker with `wrangler dev` and the default `wrangler.jsonc` (no
`AUTH_JWKS_URL`) against a local stub authorization server, and checks that a valid access
token is accepted after the key set is discovered from the RFC 8414 metadata, that a forged
token gets 401, and that an issuer whose metadata redirects gets 503 + `Retry-After` without
the redirect being followed.

It exists because the other suites could not catch a runtime difference: unit tests run on
Node, whose `fetch` accepts `redirect: 'error'` while workerd throws on it, and the conformance
fixture runs with authentication off. That combination let every authenticated request on
Workers fail with 503 when `AUTH_JWKS_URL` was unset (fixed in PR #1).

On the two stateless targets (`worker`, `node-stateless`), four 2025-era scenarios that rely on
server-to-client requests are skipped; `conformance/stateless-unsupported.yaml` explains why.
The `node-sessionful` target runs them and must pass them.
On the same targets, the two session scenarios `server-sse-multiple-streams` and
`server-session-lifecycle` run zero checks (no sessions to test) and are reported as "not
applicable". A leg that selects no scenarios, or a scenario or suite run that reports zero
checks without being listed there, fails, so a changed CLI output format cannot pass as "0/0". The fixture reads `LEGACY`
(`stateless` or `sessionful`) to pick the mode, and prints it on startup.
