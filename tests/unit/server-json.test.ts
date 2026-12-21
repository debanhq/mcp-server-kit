/**
 * server.json must validate against the official MCP Registry schema (vendored in schemas/,
 * from https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json) and stay
 * in sync with package.json. Runs offline; the publish workflow additionally runs
 * `mcp-publisher validate` against the live registry.
 */
import { readFileSync } from 'node:fs'
import { Ajv } from 'ajv'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'

const read = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>

const schema = read('schemas/server.schema.2025-12-11.json')
const server = read('server.json')
const pkg = read('package.json')

function validator() {
  const ajv = new Ajv({ allErrors: true, strict: false })
  addFormats.default(ajv)
  return ajv.compile(schema)
}

describe('server.json', () => {
  it('uses the vendored schema version', () => {
    expect(server.$schema).toBe(schema.$id)
  })

  it('validates against the official MCP Registry schema', () => {
    const validate = validator()
    const valid = validate(server)
    expect(validate.errors ?? []).toEqual([])
    expect(valid).toBe(true)
  })

  it('declares how the server is reached (remotes or packages)', () => {
    const remotes = (server.remotes as unknown[] | undefined) ?? []
    const packages = (server.packages as unknown[] | undefined) ?? []
    expect(remotes.length + packages.length).toBeGreaterThan(0)
  })

  it('matches package.json name and version', () => {
    expect(server.name).toBe(pkg.mcpName)
    expect(server.version).toBe(pkg.version)
  })

  it('the schema rejects an entry without required fields', () => {
    expect(validator()({ name: 'io.github.x/y' })).toBe(false)
  })
})
