import { ConfigError, loadConfig } from '../src/config.ts'

/** Remove // and /* *\/ comments and trailing commas from JSONC, leaving strings untouched. */
export function stripJsonc(text: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const next = text[i + 1]
    if (inString) {
      out += char
      if (char === '\\') {
        out += next ?? ''
        i++
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      inString = true
      out += char
    } else if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (char === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else {
      out += char
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}

const PLACEHOLDERS = ['REPLACE_WITH', 'example.workers.dev', 'your-tenant.example.com']

/**
 * Problems that would only surface on the first request after `wrangler deploy`: invalid vars
 * (the same parser as the Worker) and values still copied from the template.
 */
export function checkWorkerConfig(wranglerJsonc: string, env?: string): string[] {
  const config = JSON.parse(stripJsonc(wranglerJsonc)) as {
    vars?: Record<string, unknown>
    kv_namespaces?: { binding: string; id?: string }[]
    env?: Record<
      string,
      { vars?: Record<string, unknown>; kv_namespaces?: { binding: string; id?: string }[] }
    >
  }
  const scoped = env ? config.env?.[env] : undefined
  if (env && !scoped) return [`No [env.${env}] section in wrangler.jsonc`]
  const vars = { ...config.vars, ...scoped?.vars }
  const kv = scoped?.kv_namespaces ?? config.kv_namespaces ?? []

  const problems: string[] = []
  try {
    loadConfig(vars, { runtime: 'workers' })
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    problems.push(
      `${error.message}\n  (Variables stored with "wrangler secret put" are not visible to this check.)`,
    )
  }
  for (const [name, value] of Object.entries(vars)) {
    if (typeof value === 'string' && PLACEHOLDERS.some((p) => value.includes(p))) {
      problems.push(`vars.${name} still has the template value ${value}`)
    }
  }
  for (const namespace of kv) {
    if (!namespace.id || PLACEHOLDERS.some((p) => namespace.id?.includes(p))) {
      problems.push(
        `kv_namespaces ${namespace.binding}: set the id from "npx wrangler kv namespace create ${namespace.binding}"`,
      )
    }
  }
  return problems
}
