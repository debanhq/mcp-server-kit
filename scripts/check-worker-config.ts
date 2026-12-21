/**
 * Validates wrangler.jsonc before `wrangler deploy` (run by `npm run deploy`): a Worker with an
 * invalid configuration deploys fine and only fails on its first request.
 *
 *   npm run check:worker-config [-- --env production]
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { checkWorkerConfig } from './worker-config.ts'

const { values } = parseArgs({
  options: { env: { type: 'string' }, config: { type: 'string', default: 'wrangler.jsonc' } },
})
const problems = checkWorkerConfig(readFileSync(values.config, 'utf8'), values.env)
if (problems.length > 0) {
  console.error(`${values.config} is not ready to deploy:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.info(`${values.config}: configuration OK`)
