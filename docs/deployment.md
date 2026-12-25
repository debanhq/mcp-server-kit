# Deployment

The same code runs on Cloudflare Workers (`src/worker.ts`) and Node (`src/node.ts`). Pick one;
both are covered by the conformance suite in CI.

Before deploying, decide the **canonical URL** of your endpoint, e.g.
`https://mcp.example.com/mcp`. It is `MCP_SERVER_URL`, the audience your authorization server
must put in tokens, and what users paste into their MCP client. Changing it later invalidates
issued tokens.

## Check without an account

These need no Cloudflare account, no identity provider and deploy nothing:

```bash
npm run build                 # Node bundle in dist/node.mjs
npm run build:worker          # Worker bundle (wrangler dry run) in dist/worker
npm run check:worker-config   # fails until wrangler.jsonc has your own values
```

## Cloudflare Workers

1. Authenticate and create the KV namespace used by the notes example:

   ```bash
   npx wrangler login
   npx wrangler kv namespace create NOTES
   ```

   Let Wrangler add it (binding `NOTES`) and answer "no" to the remote-resource question, or paste
   the printed id into `kv_namespaces` in `wrangler.jsonc` yourself. If you remove the notes tools,
   remove the binding and `KvNotesStore` from `src/worker.ts`.

2. Set the variables in `wrangler.jsonc` (`vars`): `MCP_SERVER_URL`, `AUTH_ISSUER`, optionally
   `AUTH_JWKS_URL`, `ALLOWED_ORIGINS`. They are not secret. Put real secrets your own tools need
   in `npx wrangler secret put NAME`.

3. Deploy:

   ```bash
   npm run deploy
   ```

   `npm run deploy` first runs `npm run check:worker-config`, which validates `vars` with the
   same parser as the Worker and refuses template placeholders, a missing KV id and
   `LEGACY_CLIENTS=sessionful` (Node only) (variables
   stored as secrets are not visible to it; a Worker whose configuration is still invalid answers
   `500 server_misconfigured` and logs the reason, see `npx wrangler tail`).

   The endpoint is `https://<name>.<your-subdomain>.workers.dev/mcp`, or a custom domain (see
   below). Make sure `MCP_SERVER_URL` matches the URL clients use.

Notes for Workers:

- The handler is stateless, so it scales across isolates and locations with no extra setup.
- 2025-era clients are served by the stateless fallback. Their server-to-client requests
  (sampling, elicitation pushed over SSE) cannot complete with it, on Workers or Node; only Node
  with `LEGACY_CLIENTS=sessionful` supports them. 2026-07-28 clients use `input_required`
  results instead, which work everywhere. See [compliance.md](compliance.md#t8-older-clients).
- KV is eventually consistent; a new note may take a few seconds to appear in another region.
  Use D1 or a Durable Object for data that must be read back immediately everywhere.
- `wrangler dev` (`npm run dev:worker`) runs the real Workers runtime locally with local KV.

## Node (Hono)

```bash
npm ci
npm run build          # bundles src/node.ts into dist/node.mjs
MCP_SERVER_URL=https://mcp.example.com/mcp \
AUTH_ISSUER=https://your-tenant.example.com/ \
HOST=0.0.0.0 PORT=8080 npm start
```

**The dev setup cannot go to production.** A server is production when `NODE_ENV=production`
(the Docker image sets it) or `MCP_SERVER_URL` is not a local address. It then refuses to start
(a Worker answers `500 server_misconfigured`) if `AUTH_JWKS` is set or `AUTH_ISSUER` is local.
`npm start` also reads `.env`, so in a checkout where you ran `npm run setup`, empty `AUTH_JWKS`
there first, or deploy from a clean checkout.

If a server older than v0.1.1 ran with the dev key in `AUTH_JWKS`, anyone holding
`.dev/signing-key.json` could sign tokens for any user. Remove `AUTH_JWKS`, restart or redeploy
(this invalidates every token signed with that key), then delete `.dev/` and run
`npm run setup` again for local development.

### Docker

```bash
docker build -t mcp-server-kit .
docker run -p 8080:8080 \
  -e MCP_SERVER_URL=https://mcp.example.com/mcp \
  -e AUTH_ISSUER=https://your-tenant.example.com/ \
  mcp-server-kit
```

The image runs as the `node` user, listens on `0.0.0.0:8080` and has a `/healthz` health check.
Any container platform works (Fly.io, Railway, Render, Cloud Run, ECS, Kubernetes).

Notes for Node:

- Terminate TLS in front of the server (load balancer, reverse proxy, platform ingress). MCP
  authorization requires HTTPS.
- If a proxy buffers responses, disable buffering for `/mcp` so SSE streams flow (the server
  sends `X-Accel-Buffering: no`, which nginx honours).
- The example `MemoryNotesStore` keeps notes in memory. Implement `NotesStore` on your database
  before running more than one instance.
- `LEGACY_CLIENTS=sessionful` keeps 2025-era protocol sessions in memory: use it only with a
  single instance or sticky sessions.
- Locally, keep `HOST=127.0.0.1` (the default) so the server is not reachable from the network.

## Custom domains

The `Host` header is checked against the host of `MCP_SERVER_URL` (DNS rebinding protection):
any other host name is answered `403`. When you serve the endpoint on a custom domain:

1. Point the domain at the deployment: on Workers add it under `routes` in `wrangler.jsonc`
   (`{ "pattern": "mcp.example.com", "custom_domain": true }`); on Node, configure your proxy or
   platform.
2. Set `MCP_SERVER_URL` to the custom domain URL, e.g. `https://mcp.example.com/mcp`. This is
   also the audience your authorization server must put in tokens.
3. If the same deployment must also answer on another name (the `*.workers.dev` URL, a second
   domain, an internal host name used by health checks through the proxy), list those names in
   `ALLOWED_HOSTS` (comma separated). Without it they get `403`. Tokens are still only accepted
   for the single `MCP_SERVER_URL` audience.

For local development a `localhost` `MCP_SERVER_URL` accepts `localhost`, `127.0.0.1` and
`[::1]` automatically.

## Health and monitoring

- `GET /healthz` returns `{"status":"ok"}` without authentication.
- Rejected MCP requests and handler errors are logged as one-line warnings. Pass `onError` to
  `createMcpApp` (`src/http/build.ts`) to send them to your monitoring.

## Publishing to the MCP Registry

The official registry (`registry.modelcontextprotocol.io`) lists servers by name. This
repository ships:

- `server.json`: the registry entry (`io.github.debanhq/mcp-server-kit`). For your own server,
  change `name` to `io.github.<your-github-user-or-org>/<server>` and keep `mcpName` in
  `package.json` in sync.
- `.github/workflows/publish-mcp-registry.yml`: runs only when started by hand (Actions → Publish
  to MCP Registry → Run workflow). It installs `mcp-publisher` v1.8.41, verifies its Sigstore
  signature with cosign, and validates `server.json`. With **publish** ticked it also logs in
  with GitHub Actions OIDC (`id-token: write`, no secrets needed: the registry grants the
  `io.github.<repository owner>/*` namespace from the OIDC token) and publishes.

`server.json` ships with a **template remote**, `https://{host}/mcp`, whose `host` variable is
described in the entry. It validates against the official schema (the test
`tests/unit/server-json.test.ts` checks it offline against the vendored
`schemas/server.schema.2025-12-11.json`, and the workflow runs `mcp-publisher validate`), but it
is not a reachable server. Before publishing, replace it with your deployed endpoint:

```json
"remotes": [{ "type": "streamable-http", "url": "https://mcp.example.com/mcp" }]
```

and/or add a package under `packages`. The workflow refuses to publish an entry with neither,
or one that still contains the `{host}` template.
Registry versions are immutable: bump `version` (in `server.json` and `package.json`) for every
publish. Anyone who can run workflows in the repository can publish under its namespace, so
protect the default branch and `v*` tags.
