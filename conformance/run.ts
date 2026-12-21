/**
 * Runs the MCP conformance suite (@modelcontextprotocol/conformance) against the fixture server
 * in `everything-server.ts`, which is served by this kit's HTTP stack.
 *
 * Legs (each must pass, otherwise the process exits non-zero):
 *   - 2026-07-28 requirement set (stateless, per-request `_meta`)
 *   - 2025-11-25 requirement set and the 2025-06-18 suite, once per legacy mode:
 *     `stateless` (Cloudflare Workers default) and `sessionful` (Node option)
 *
 *   npm run conformance
 *   npm run conformance -- --leg 2026-07-28     # run a single leg
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { parseArgs } from 'node:util'

interface Leg {
  name: string
  legacy: 'stateless' | 'sessionful'
  args: string[]
}

const LEGS: Leg[] = [
  { name: '2026-07-28', legacy: 'stateless', args: ['--requirements', '2026-07-28'] },
  { name: '2025-11-25/stateless', legacy: 'stateless', args: ['--requirements', '2025-11-25'] },
  { name: '2025-06-18/stateless', legacy: 'stateless', args: ['--spec-version', '2025-06-18'] },
  { name: '2025-11-25/sessionful', legacy: 'sessionful', args: ['--requirements', '2025-11-25'] },
  { name: '2025-06-18/sessionful', legacy: 'sessionful', args: ['--spec-version', '2025-06-18'] },
]

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitForServer(url: string, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error('Fixture server exited before becoming ready')
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error(`Fixture server did not start: ${url}`)
}

function run(command: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

async function runLeg(leg: Leg): Promise<boolean> {
  const port = await freePort()
  const url = `http://localhost:${port}/mcp`
  const server = spawn(process.execPath, ['--import', 'tsx', 'conformance/everything-server.ts'], {
    env: { ...process.env, PORT: String(port), LEGACY: leg.legacy },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  try {
    await waitForServer(url, server)
    console.info(`\n=== Conformance leg ${leg.name} (${url}) ===`)
    const code = await run('npx', ['conformance', 'server', '--url', url, ...leg.args])
    return code === 0
  } finally {
    server.kill('SIGTERM')
  }
}

const { values } = parseArgs({ options: { leg: { type: 'string', multiple: true } } })
const selected = values.leg ? LEGS.filter((leg) => values.leg?.includes(leg.name)) : LEGS
if (selected.length === 0) {
  console.error(`Unknown leg. Available: ${LEGS.map((leg) => leg.name).join(', ')}`)
  process.exit(1)
}

const results: [string, boolean][] = []
for (const leg of selected) results.push([leg.name, await runLeg(leg)])

console.info('\n=== Conformance summary ===')
for (const [name, ok] of results) console.info(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
process.exit(results.every(([, ok]) => ok) ? 0 : 1)
