import { createJwtVerifier } from '../auth/jwt-verifier.ts'
import { BASIC_SCOPES } from '../auth/scopes.ts'
import { type AppConfig, ConfigError } from '../config.ts'
import { createServerFactory, SERVER_INFO, type ServerDeps } from '../mcp/server.ts'
import { createMcpApp, type McpApp } from './app.ts'
import { createSessionfulLegacyHandler } from './legacy-sessions.ts'

export interface BuildOptions {
  config: AppConfig
  notes: ServerDeps['notes']
  fetch?: typeof fetch
  /** Whether this runtime can keep sessions in memory (Node yes, Workers no). */
  allowSessionful?: boolean
}

/** Wires configuration, auth, tools and transport into the HTTP app used by both runtimes. */
export function buildApp({
  config,
  notes,
  fetch: fetchImpl,
  allowSessionful,
}: BuildOptions): McpApp {
  const serverFactory = createServerFactory({
    notes,
    fetch: fetchImpl ?? ((input, init) => fetch(input, init)),
    weatherApiUrl: config.weatherApiUrl,
    geocodingApiUrl: config.geocodingApiUrl,
  })

  if (config.legacyClients === 'sessionful' && !allowSessionful) {
    throw new ConfigError('LEGACY_CLIENTS=sessionful is only supported on the Node target')
  }

  return createMcpApp({
    serverFactory,
    resourceUrl: config.resourceUrl,
    allowedHosts: config.allowedHosts,
    allowedOrigins: config.allowedOrigins,
    resourceName: SERVER_INFO.title,
    ...(config.documentationUrl ? { documentationUrl: config.documentationUrl } : {}),
    auth: {
      verifier: createJwtVerifier({
        issuer: config.auth.issuer,
        resource: config.resourceUrl,
        ...(config.auth.jwksUrl ? { jwksUrl: config.auth.jwksUrl } : {}),
        ...(config.auth.jwks ? { jwks: config.auth.jwks } : {}),
        algorithms: config.auth.algorithms,
        clockToleranceSeconds: config.auth.clockToleranceSeconds,
      }),
      authorizationServers: config.auth.authorizationServers,
      scopesSupported: BASIC_SCOPES,
    },
    legacy:
      config.legacyClients === 'sessionful'
        ? createSessionfulLegacyHandler(serverFactory)
        : config.legacyClients,
  })
}
