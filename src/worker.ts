import type { KVNamespace } from '@cloudflare/workers-types'
import { type AppConfig, loadConfig } from './config.ts'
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
    const config = loadConfig(env)
    const app = buildApp({ config, notes: new KvNotesStore(env.NOTES) })
    cached = { env, app, config }
  }
  return cached.app
}

export default {
  fetch(request: Request, env: WorkerEnv): Response | Promise<Response> {
    return appFor(env).app.fetch(request)
  },
}
