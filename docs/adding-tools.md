# Adding tools

Tools live in `src/mcp/tools/` and are registered in `createServerFactory` (`src/mcp/server.ts`).

## 1. Write the tool

```ts
// src/mcp/tools/time.ts
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

export function registerTimeTools(server: McpServer): void {
  server.registerTool(
    'current_time',
    {
      title: 'Current time',
      description: 'Current time in an IANA time zone, e.g. "Europe/Berlin".',
      inputSchema: z.object({ timeZone: z.string().min(1).max(64) }),
      outputSchema: z.object({ timeZone: z.string(), iso: z.string(), local: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timeZone }) => {
      const now = new Date()
      let local: string
      try {
        local = now.toLocaleString('en-US', { timeZone })
      } catch {
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown time zone: ${timeZone}` }],
        }
      }
      const output = { timeZone, iso: now.toISOString(), local }
      return {
        content: [{ type: 'text', text: `${local} (${timeZone})` }],
        structuredContent: output,
      }
    },
  )
}
```

Then, in `src/mcp/server.ts`, import it and call it in `createServerFactory`:

```ts
import { registerTimeTools } from './tools/time.ts'
// … after the other register calls
registerTimeTools(server)
```

Tools appear in `tools/list` in registration order, so the list stays stable between calls
(clients cache it). A test pins that list: **add your tool name to the expected array** in
`tests/integration/transport.test.ts` ("tools/list carries resultType…"), otherwise `npm test`
fails. Also update the `instructions` string in `createServerFactory` if it should mention the
new tool. Then run `npm run lint:fix` (the longer array has to be re-wrapped).

Conventions:

- **Validate input with zod** (`inputSchema`) and declare an `outputSchema` when you return
  `structuredContent`; the SDK validates both.
- **Expected failures are results**, not exceptions: return `isError: true` with a message the
  model can act on. Throw only for bugs; the SDK turns them into JSON-RPC errors.
- **Annotations** (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) help
  clients decide when to ask the user for confirmation.
- **Cancellation**: pass `ctx.mcpReq.signal` to `fetch` and other long operations. A client
  that disconnects cancels the request.
- **No module-level state** that depends on the user: the factory runs once per request, and on
  Workers isolates are shared between users.

## 2. Protect it with a scope

```ts
import { requireScopes, SCOPES } from '../../auth/scopes.ts'
// …
{
  /* tool config */ scopeChallenge: requireScopes(SCOPES.notesWrite)
}
```

Add new scopes to `SCOPES` and `SUPPORTED_SCOPES` in `src/auth/scopes.ts` (and to
`SCOPE_IMPLIES` if one implies another), and configure them in your authorization server. A
caller without the scope gets `403 insufficient_scope` naming the scopes to request.

Also decide whether the scope belongs in `BASIC_SCOPES`. Those are the only scopes advertised
as `scopes_supported` and in the `scope` parameter of 401 challenges, so clients request them on
first sign-in. Add a scope there only if most users need it from the start; leave out write or
admin scopes, which clients then obtain through the 403 step-up when a tool first needs them.

Import `requireScopes` from `src/auth/scopes.ts`, **not** from `@modelcontextprotocol/server`.
The SDK exports a function with the same name that requires every scope literally and ignores
`SCOPE_IMPLIES`, so with it a `notes:write` token would be refused by a tool that needs
`notes:read`.

## 3. Per-user data

Read the user from the verified token, never from tool arguments:

```ts
import { subjectOf } from '../../auth/jwt-verifier.ts'

;async (args, ctx) => {
  const userId = subjectOf(ctx.http?.authInfo) // the token's `sub`
  // read/write only rows that belong to userId
}
```

When a tool returns an id the client passes back later (a note id, a job id, a cursor),
generate it with `newHandle()` (128 random bits) and store it under the user id, as
`src/mcp/tools/notes.ts` does. Looking up `<userId>:<id>` means a leaked or guessed id never
exposes another user's data. Answer "not found" for ids that belong to someone else.

Storage is injected through `ServerDeps` (`src/mcp/server.ts`): Workers builds it from bindings
in `src/worker.ts`, Node in `src/node.ts`. Implement the interface on D1, KV, Postgres or
whatever you use.

## 4. Upstream APIs

Use `deps.fetch` (injected, so tests can fake it), set a timeout, and authenticate to the
upstream with its own credential (a secret), never with the MCP access token. See
`src/mcp/tools/weather.ts`.

## 5. Asking the user for input

To ask the client for something mid-call (a confirmation, a choice, a sampled answer), return
`inputRequired(...)` from the handler and read the answer from `ctx.mcpReq.inputResponses` when
the client retries (multi round-trip requests, 2026-07-28). Do **not** call the deprecated
`ctx.mcpReq.elicitInput()` / `requestSampling()` push APIs:

| Client                                               | `inputRequired(...)`                              | `elicitInput()` / `requestSampling()` |
| ---------------------------------------------------- | ------------------------------------------------- | ------------------------------------- |
| 2026-07-28                                           | works on every target                             | throws                                |
| 2025-era, stateless fallback (Workers, Node default) | fails fast with an `isError` result               | hangs until the client times out      |
| 2025-era, Node `LEGACY_CLIENTS=sessionful`           | works (the SDK pushes the request on the session) | works                                 |

The fail-fast behaviour is covered by `tests/integration/robustness.test.ts`.

## 6. Test it

- Pure logic: a unit test in `tests/unit/` (see `units.test.ts`).
- The tool through the HTTP app, including scopes and user isolation: an integration test in
  `tests/integration/` using `createTestApp`, `mintToken` and `rpcRequest` from
  `tests/helpers.ts` (see `auth.test.ts` and `transport.test.ts`).

For the example above, `tests/integration/time.test.ts`:

```ts
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createKeys,
  createTestApp,
  mintToken,
  readMessage,
  resultOf,
  rpcRequest,
  type TestKeys,
} from '../helpers.ts'

describe('current_time', () => {
  let keys: TestKeys
  beforeAll(async () => {
    keys = await createKeys()
  })

  it('returns the time of a known zone and an error for an unknown one', async () => {
    const app = createTestApp(keys)
    const token = await mintToken(keys)
    const call = async (timeZone: string) => {
      const params = { name: 'current_time', arguments: { timeZone } }
      const request = rpcRequest('tools/call', params, { token, name: 'current_time' })
      return resultOf(await readMessage(await app.app.fetch(request)))
    }
    expect(await call('Europe/Berlin')).toMatchObject({
      structuredContent: { timeZone: 'Europe/Berlin' },
    })
    expect(await call('Nowhere/City')).toMatchObject({ isError: true })
  })
})
```

Run `npm run check` before you push.
