/**
 * Parsing of `@modelcontextprotocol/conformance` CLI output for the runner (`run.ts`). A leg
 * that selects or runs nothing must fail: a changed output format would otherwise turn into a
 * silent "0/0 passed".
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes
const ANSI = /\u001b\[[0-9;]*m/g

/** Server scenario names from `conformance list --server …` output. */
export function parseServerScenarios(stdout: string): string[] {
  const names: string[] = []
  let inServerSection = false
  for (const line of stdout.replace(ANSI, '').split('\n')) {
    if (/^\S/.test(line)) inServerSection = line.startsWith('Server scenarios')
    const name = /^\s+-\s+([\w-]+)/.exec(line)?.[1]
    if (inServerSection && name) names.push(name)
  }
  return names
}

/**
 * Number of checks a `conformance server` run reported: the suite summary
 * (`Total: 63 passed, 4 failed`) or the single-scenario summary (`Passed: 3/3, 0 failed`).
 */
export function checksRun(stdout: string): number {
  const text = stdout.replace(ANSI, '')
  let total = 0
  for (const match of text.matchAll(/Total: (\d+) passed, (\d+) failed/g)) {
    total += Number(match[1]) + Number(match[2])
  }
  for (const match of text.matchAll(/Passed: \d+\/(\d+), \d+ failed/g)) {
    total += Number(match[1])
  }
  return total
}

/** A run passes only if the CLI succeeded and at least one check actually ran. */
export function legPassed(exitCode: number, checks: number): boolean {
  return exitCode === 0 && checks > 0
}

/** Items of a top-level list (`key:` followed by `  - item` lines) in a simple YAML file. */
export function yamlList(text: string, key: string): string[] {
  const items: string[] = []
  let inside = false
  for (const line of text.split('\n')) {
    if (/^\S/.test(line) && !line.startsWith('#')) inside = line.trim() === `${key}:`
    const item = /^\s+-\s+([\w-]+)/.exec(line)?.[1]
    if (inside && item) items.push(item)
  }
  return items
}
