# Specification compliance

Target: **MCP 2026-07-28**, with 2025-11-25 and 2025-06-18 clients supported. Sources: the
[Streamable HTTP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http),
[authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
and [security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
chapters. Protocol mechanics come from the official SDK (`@modelcontextprotocol/server` 2.6.0);
the kit adds the HTTP layer, authorization and deployment around it.

Checked by: `npm test` (Vitest, `tests/`) and `npm run conformance`
(`@modelcontextprotocol/conformance` 0.2.0 on Workers and Node, see
[development.md](development.md#conformance-tests)).

## Transport

| #   | Requirement                                                                                                                                  | How                                                                                                                                                   | Tested in                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Single `/mcp` endpoint, POST; GET/DELETE answer `405`                                                                                        | `src/http/app.ts`; GET/DELETE reach the legacy handler only with a session id in `sessionful` mode                                                    | `transport.test.ts` T1; conformance `server-stateless`                                                                                                                                                                          |
| T2  | `server/discover`; version from `_meta` must match `MCP-Protocol-Version`; unsupported version → `400` UnsupportedProtocolVersion (`-32022`) | SDK `createMcpHandler`; discover allowed without an `Authorization` header (a present but invalid token gets `401`)                                   | `transport.test.ts` T2, `auth.test.ts` (discover); conformance `server-stateless` (scored), `http-header-validation` (run, not scored in 0.2.0)                                                                                 |
| T3  | `Mcp-Method` / `Mcp-Name` validated (incl. `=?base64?…?=`), mismatch → `400` `-32020`                                                        | SDK; the anonymous-discover shortcut also checks the body so the header cannot smuggle another method                                                 | `transport.test.ts` T3; conformance `http-header-validation`, `http-custom-header-server-validation` (both run, not scored in 0.2.0: pending in the suite)                                                                      |
| T4  | `Origin` validated (`403`); Host validated; loopback bind locally                                                                            | `@modelcontextprotocol/hono` `originValidation` / `hostHeaderValidation`; Node binds `127.0.0.1` unless `HOST` is set                                 | `transport.test.ts` T4; conformance `dns-rebinding-protection`                                                                                                                                                                  |
| T5  | `resultType` on results; `ttlMs` / `cacheScope` on list/read; deterministic `tools/list`                                                     | SDK + `cacheHints` in `src/mcp/server.ts` (public for lists, private for per-user reads)                                                              | `transport.test.ts` T5 (asserts the kit's `cacheHints` values). Conformance `caching` checks that the fields are present and well-formed; its fixture sets no `cacheHints`, so it covers the SDK defaults, not the kit's values |
| T6  | Disconnect = cancel, no resumption; SSE with `X-Accel-Buffering: no` and keep-alives                                                         | SDK per-request transport (15 s comment keep-alives); `ctx.mcpReq.signal` passed to upstream calls                                                    | `transport.test.ts` T6; `weather.test.ts`; conformance `server-sse-multiple-streams`, `tools-call-with-progress`                                                                                                                |
| T7  | No protocol sessions; cross-call state via random handles bound to the user                                                                  | Per-request server instances; `newHandle()` + `<sub>:<id>` keys (`src/mcp/tools/notes.ts`); sessionful legacy sessions are bound to the token subject | `transport.test.ts` T7, T8; `notes-store.test.ts`                                                                                                                                                                               |
| T8  | 2025-06-18 / 2025-11-25 clients (initialize)                                                                                                 | SDK stateless fallback (default, all runtimes) or `createSessionfulLegacyHandler` (Node, `LEGACY_CLIENTS=sessionful`); `reject` for modern-only       | `transport.test.ts` T8; `sdk-client.test.ts`; conformance 2025-11-25 and 2025-06-18 legs                                                                                                                                        |

### T8: older clients

|                                                                      | Workers (stateless) | Node stateless |   Node sessionful    |
| -------------------------------------------------------------------- | :-----------------: | :------------: | :------------------: |
| initialize, tools, resources, prompts, completion, logging, progress |         ✅          |       ✅       |          ✅          |
| Server-to-client requests (sampling, elicitation pushed over SSE)    |        ❌ ¹         |      ❌ ¹      |          ✅          |
| `Mcp-Session-Id`, GET stream, DELETE                                 |          —          |       —        |          ✅          |
| Multiple instances                                                   |         ✅          |       ✅       | sticky sessions only |

¹ **Not supported by the stateless fallback (Workers and Node); supported by Node
`sessionful`.** Four 2025-era conformance scenarios depend on it: `tools-call-sampling`,
`tools-call-elicitation`, `elicitation-sep1034-defaults` and `elicitation-sep1330-enums`. Reason:
the client answers a pushed request with a separate HTTP POST; the stateless fallback serves
each POST with a fresh server instance and keeps no session, so the answer never reaches the
waiting tool call, which hangs until the client times out. On Workers, workerd additionally
forbids one request from settling a promise owned by another. Measured with conformance 0.2.0:
the stateless targets fail exactly these four (2025-11-25: 63 checks passed, 4 failed;
2025-06-18: 50 passed, 2 failed), and `node-sessionful` passes them. 2026-07-28 clients are not
affected: the protocol replaced these requests with `input_required` results, which pass on
every target (`input-required-result-*` scenarios). The list lives in
`conformance/stateless-unsupported.yaml`.

How such a call fails on the stateless fallback depends on how the tool asks for input: a tool
returning `inputRequired(...)` (the recommended pattern) gets an immediate `isError` result
("per-request legacy serving cannot receive server-to-client requests", tested in
`robustness.test.ts`); a tool calling the deprecated `ctx.mcpReq.elicitInput()` /
`requestSampling()` directly, as the conformance fixture does, waits until the client times out.
See [adding-tools.md](adding-tools.md#5-asking-the-user-for-input).

## Authorization (resource server)

| #   | Requirement                                                                                 | How                                                                                                                                                                                                                                                                                                                                                                    | Tested in                                                                                                              |
| --- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| A1  | `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728), non-empty `authorization_servers` | `src/auth/protected-resource.ts`, both paths, CORS `*`                                                                                                                                                                                                                                                                                                                 | `auth.test.ts` A1                                                                                                      |
| A2  | `401` with `WWW-Authenticate: Bearer resource_metadata="…", scope="…"`                      | No header: kit-built challenge without `error` (RFC 6750 §3.1); invalid token: SDK `bearerAuthChallengeResponse` with `error="invalid_token"`; `scope` = basic scopes                                                                                                                                                                                                  | `auth.test.ts` A2                                                                                                      |
| A3  | JWT signature, `exp`, `iss`; `aud` = canonical server URI (RFC 8707)                        | `src/auth/jwt-verifier.ts` (jose; `aud` compared after normalizing scheme/host case, default port, fragment, trailing slash) (the SDK's `expectedResource` comparison is also configured but compares the configured resource with itself, so it adds no independent check); JWKS from `AUTH_JWKS_URL` or issuer metadata discovery; key set outage → `503`, not `401` | `jwt-verifier.test.ts`, `audience.test.ts`; `auth.test.ts` A3; `jwks-failures.test.ts`, `jwks-discovery.test.ts`       |
| A4  | No token passthrough; separate credentials upstream                                         | Audience check refuses foreign tokens; upstream calls never carry the client token                                                                                                                                                                                                                                                                                     | `weather.test.ts`; `auth.test.ts` A4                                                                                   |
| A5  | `403 insufficient_scope` listing all scopes the operation needs; scope hierarchy            | `src/auth/scopes.ts` `requireScopes` + SDK scope challenges                                                                                                                                                                                                                                                                                                            | `scopes.test.ts`; `auth.test.ts` A5 (2026-07-28, and 2025-11-25 on the stateless fallback and in a sessionful session) |

## Authorization server (A6–A10)

A6–A10 apply to the authorization server. This edition relies on an external identity provider
for them (see [authorization.md](authorization.md#choosing-an-identity-provider)):

| #   | Requirement                                                                   | In this edition                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A6  | RFC 8414 / OIDC metadata, `code_challenge_methods_supported: ["S256"]`, PKCE  | Provided by your identity provider                                                                                                                              |
| A7  | CIMD with SSRF protection and exact redirect matching; optional DCR           | Provided by your identity provider                                                                                                                              |
| A8  | `iss` in authorization responses (RFC 9207)                                   | Provided by your identity provider                                                                                                                              |
| A9  | HTTPS everywhere, short-lived tokens, refresh rotation, `resource` → audience | Server side: `https` enforced for `MCP_SERVER_URL` / `AUTH_ISSUER` outside localhost, audience check (A3). Token lifetimes and rotation: your identity provider |
| A10 | Per-client consent when proxying an upstream IdP                              | Not applicable: the kit does not proxy an IdP                                                                                                                   |

The Pro edition ships its own authorization server covering A6–A10.

## Conformance results

`npm run conformance` must pass in CI. Current state (conformance 0.2.0):

| Target           | 2026-07-28 requirements   | 2025-11-25 requirements                                                                            | 2025-06-18 suite                                                                                |
| ---------------- | ------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Workers          | all scored scenarios pass | 25 pass with checks; 4 push-style skipped; `server-sse-multiple-streams` not applicable (0 checks) | 24 pass with checks; 2 push-style skipped; `server-session-lifecycle` not applicable (0 checks) |
| Node, stateless  | all scored scenarios pass | 25 pass with checks; 4 push-style skipped; `server-sse-multiple-streams` not applicable (0 checks) | 24 pass with checks; 2 push-style skipped; `server-session-lifecycle` not applicable (0 checks) |
| Node, sessionful | —                         | all pass                                                                                           | all pass                                                                                        |

On the stateless targets, two session scenarios run but make no checks, because the stateless
fallback issues no `Mcp-Session-Id` (the CLI prints `Passed: 0/0`). The runner lists them as
"not applicable" (`not_applicable` in `conformance/stateless-unsupported.yaml`); any other
scenario or leg that runs zero checks, or a leg that selects no scenarios, fails.
`node-sessionful` runs both with real checks.

The `tasks` extension scenarios (`io.modelcontextprotocol/tasks`) are not implemented; they are
optional, run for visibility and not scored by the 2026-07-28 requirement set.
