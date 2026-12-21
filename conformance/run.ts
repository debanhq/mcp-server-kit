/**
 * Runs the MCP conformance suite (@modelcontextprotocol/conformance) against the fixture server
 * in `everything-server.ts`, which is served by this kit's HTTP stack.
 *
 * Targets and legs (each must pass, otherwise the process exits non-zero):
 *   - worker:          Cloudflare Workers runtime via `wrangler dev`
 *   - node-stateless:  Node, stateless fallback for 2025-era clients (the default)
 *   On both stateless targets the push-style 2025 scenarios in stateless-unsupported.yaml are
 *   skipped; node-sessionful runs them.
 *   - node-sessionful: Node, in-memory sessions for 2025-era clients (LEGACY_CLIENTS=sessionful)
 *   Legs: the 2026-07-28 requirement set, the 2025-11-25 requirement set, the 2025-06-18 suite.
 *
 *   npm run conformance
 *   npm run conformance -- --target worker --leg 2026-07-28
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { parseArgs } from 'node:util'

interface Leg {
  name: string
  args: string[]
  /** Run scenario by scenario, skipping these (see stateless-unsupported.yaml). */
  skip?: string[]
}

const CONFORMANCE_BIN = 'node_modules/@modelcontextprotocol/conformance/dist/index.js'

function listEntries(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => /^\s+-\s+([\w-]+)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined)
}

const STATELESS_UNSUPPORTED = listEntries('conformance/stateless-unsupported.yaml')

interface Target {
  name: string
  /** Command that starts the fixture server on the given port. */
  start(port: number): ChildProcess
  legs: Leg[]
}

const MODERN: Leg = { name: '2026-07-28', args: ['--requirements', '2026-07-28'] }
const LEGACY_LEGS: Leg[] = [
  { name: '2025-11-25', args: ['--requirements', '2025-11-25'] },
  { name: '2025-06-18', args: ['--spec-version', '2025-06-18'] },
]

function nodeFixture(legacy: 'stateless' | 'sessionful') {
  return (port: number) =>
    spawn(process.execPath, ['--import', 'tsx', 'conformance/everything-server.ts'], {
      env: { ...process.env, PORT: String(port), LEGACY: legacy },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
}

const TARGETS: Target[] = [
  {
    // Cloudflare Workers runtime (workerd via wrangler dev), stateless legacy fallback.
    name: 'worker',
    start: (port) =>
      spawn(
        'npx',
        [
          'wrangler',
          'dev',
          '--config',
          'conformance/wrangler.jsonc',
          '--ip',
          '127.0.0.1',
          '--port',
          String(port),
        ],
        {
          env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
          stdio: ['ignore', 'ignore', 'inherit'],
          detached: true,
        },
      ),
    legs: [MODERN, ...LEGACY_LEGS.map((leg) => ({ ...leg, skip: STATELESS_UNSUPPORTED }))],
  },
  {
    name: 'node-stateless',
    start: nodeFixture('stateless'),
    legs: [MODERN, ...LEGACY_LEGS.map((leg) => ({ ...leg, skip: STATELESS_UNSUPPORTED }))],
  },
  { name: 'node-sessionful', start: nodeFixture('sessionful'), legs: LEGACY_LEGS },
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

function conformance(args: string[], capture = false): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CONFORMANCE_BIN, ...args], {
      stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    })
    let stdout = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.on('exit', (code) => resolve({ code: code ?? 1, stdout }))
  })
}

/** Server scenario names `conformance list` selects for the given leg arguments. */
async function scenariosOf(leg: Leg): Promise<string[]> {
  const { stdout } = await conformance(['list', '--server', ...leg.args], true)
  const names: string[] = []
  let inServerSection = false
  for (const line of stdout.split('\n')) {
    if (/^\S/.test(line)) inServerSection = line.startsWith('Server scenarios')
    const name = /^\s+-\s+([\w-]+)/.exec(line)?.[1]
    if (inServerSection && name) names.push(name)
  }
  return names
}

async function runLeg(leg: Leg, url: string): Promise<boolean> {
  if (!leg.skip) return (await conformance(['server', '--url', url, ...leg.args])).code === 0
  // Leg args are `--requirements <version>` or `--spec-version <version>`.
  const version = leg.args[1] ?? ''
  const scenarios = (await scenariosOf(leg)).filter((name) => !leg.skip?.includes(name))
  const failed: string[] = []
  for (const scenario of scenarios) {
    const { code } = await conformance([
      'server',
      '--url',
      url,
      '--scenario',
      scenario,
      '--spec-version',
      version,
    ])
    if (code !== 0) failed.push(scenario)
  }
  console.info(
    `${scenarios.length - failed.length}/${scenarios.length} scenarios passed; skipped as unsupported: ${leg.skip.join(', ')}`,
  )
  if (failed.length > 0) console.error(`Failed: ${failed.join(', ')}`)
  return failed.length === 0
}

function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return
  try {
    // Detached children (wrangler) get their own process group: stop the whole group.
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
}

async function runTarget(target: Target, legFilter?: string[]): Promise<[string, boolean][]> {
  const legs = legFilter ? target.legs.filter((leg) => legFilter.includes(leg.name)) : target.legs
  if (legs.length === 0) return []
  const port = await freePort()
  const url = `http://localhost:${port}/mcp`
  const server = target.start(port)
  const results: [string, boolean][] = []
  try {
    await waitForServer(url, server)
    for (const leg of legs) {
      console.info(`\n=== Conformance ${target.name} ${leg.name} (${url}) ===`)
      results.push([`${target.name} ${leg.name}`, await runLeg(leg, url)])
    }
  } finally {
    stop(server)
  }
  return results
}

const { values } = parseArgs({
  options: { target: { type: 'string', multiple: true }, leg: { type: 'string', multiple: true } },
})
const targets = values.target ? TARGETS.filter((t) => values.target?.includes(t.name)) : TARGETS
if (targets.length === 0) {
  console.error(`Unknown target. Available: ${TARGETS.map((t) => t.name).join(', ')}`)
  process.exit(1)
}

const results: [string, boolean][] = []
for (const target of targets) results.push(...(await runTarget(target, values.leg)))

console.info('\n=== Conformance summary ===')
for (const [name, ok] of results) console.info(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
process.exit(results.length > 0 && results.every(([, ok]) => ok) ? 0 : 1)
