import {
  getOAuthProtectedResourceMetadataUrl,
  type OAuthProtectedResourceMetadata,
} from '@modelcontextprotocol/server'
import { resourceIdentifier } from '../config.ts'

export interface ProtectedResourceOptions {
  /** Canonical MCP endpoint URL (the RFC 8707 resource identifier). */
  resourceUrl: URL
  authorizationServers: string[]
  scopesSupported: readonly string[]
  resourceName?: string
  documentationUrl?: string
}

/** RFC 9728 Protected Resource Metadata for this MCP server. */
export function protectedResourceMetadata(
  options: ProtectedResourceOptions,
): OAuthProtectedResourceMetadata {
  if (options.authorizationServers.length === 0) {
    throw new Error('At least one authorization server is required (RFC 9728 / MCP authorization)')
  }
  return {
    resource: resourceIdentifier(options.resourceUrl),
    authorization_servers: options.authorizationServers,
    scopes_supported: [...options.scopesSupported],
    bearer_methods_supported: ['header'],
    ...(options.resourceName ? { resource_name: options.resourceName } : {}),
    ...(options.documentationUrl ? { resource_documentation: options.documentationUrl } : {}),
  }
}

/**
 * Well-known paths serving the metadata: the path-inserted form
 * (`/.well-known/oauth-protected-resource/mcp`) that clients try first, and the root form.
 */
export function protectedResourceMetadataPaths(resourceUrl: URL): string[] {
  const inserted = new URL(getOAuthProtectedResourceMetadataUrl(resourceUrl)).pathname
  return [...new Set([inserted, '/.well-known/oauth-protected-resource'])]
}

export function protectedResourceMetadataUrl(resourceUrl: URL): string {
  return getOAuthProtectedResourceMetadataUrl(resourceUrl)
}
