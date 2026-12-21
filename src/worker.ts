import type { KVNamespace } from '@cloudflare/workers-types'
import { type AppConfig, ConfigError, loadConfig } from './config.ts'
import type { McpApp } from './http/app.ts'
import { buildApp } from './http/build.ts'
import { KvNotesStore } from './storage/notes-store.ts'

/** Bindings and vars declared in `wrangler.jsonc`. */
export interface WorkerEnv {
  NOTES: KVNamespace
  [key: string]: unknown
}

let cached: { env: WorkerEnv; app: McpApp; config: AppConfig } | undefined

function appFor(env: WorkerEnv): McpApp {
  // Workers reuse isolates between requests: build once per environment object.
  if (cached?.env !== env) {
    const config = loadConfig(env, { runtime: 'workers' })
    const app = buildApp({ config, notes: new KvNotesStore(env.NOTES) })
    cached = { env, app, config }
  }
  return cached.app
}

export default {
  fetch(request: Request, env: WorkerEnv): Response | Promise<Response> {
    let app: McpApp
    try {
      app = appFor(env)
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error
      // Invalid vars: log the details for `wrangler tail`, answer a clear (but non-revealing) 500
      // instead of an uncaught exception. `npm run deploy` checks the config before deploying.
      console.error(error.message)
      return Response.json(
        { error: 'server_misconfigured', error_description: 'The server configuration is invalid' },
        { status: 500 },
      )
    }
    return app.app.fetch(request)
  },
}
