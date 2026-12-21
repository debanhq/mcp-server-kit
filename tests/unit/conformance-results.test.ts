import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checksRun, legPassed, parseServerScenarios, yamlList } from '../../conformance/results.ts'

const LIST = `Required for 2025-11-25 (48 scenarios, frozen; run at the 2025-11-25 wire):

Server scenarios (test against a server):
  - server-initialize
  - tools-list

Client scenarios (test against a client):
  - initialize
`

describe('parseServerScenarios', () => {
  it('reads only the server section', () => {
    expect(parseServerScenarios(LIST)).toEqual(['server-initialize', 'tools-list'])
  })

  it('returns nothing for an unexpected format', () => {
    expect(parseServerScenarios('Scenarios:\n  * tools-list\n')).toEqual([])
  })
})

describe('checksRun', () => {
  it('counts a suite total', () => {
    expect(checksRun('…\nTotal: 63 passed, 4 failed\n')).toBe(67)
  })

  it('counts a single scenario, ignoring colour codes', () => {
    expect(checksRun('Test Results:\n\u001b[32mPassed: 3/3, 0 failed, 0 warnings\u001b[0m\n')).toBe(
      3,
    )
  })

  it('is 0 when nothing ran', () => {
    expect(checksRun('Total: 0 passed, 0 failed')).toBe(0)
    expect(checksRun('no summary at all')).toBe(0)
  })
})

describe('legPassed', () => {
  it('needs a zero exit code and at least one check', () => {
    expect(legPassed(0, 12)).toBe(true)
    expect(legPassed(1, 12)).toBe(false)
    expect(legPassed(0, 0)).toBe(false)
  })
})

describe('yamlList', () => {
  it('reads each section of stateless-unsupported.yaml separately', () => {
    const text = readFileSync('conformance/stateless-unsupported.yaml', 'utf8')
    expect(yamlList(text, 'server')).toEqual([
      'tools-call-sampling',
      'tools-call-elicitation',
      'elicitation-sep1034-defaults',
      'elicitation-sep1330-enums',
    ])
    expect(yamlList(text, 'not_applicable')).toEqual([
      'server-sse-multiple-streams',
      'server-session-lifecycle',
    ])
  })
})
