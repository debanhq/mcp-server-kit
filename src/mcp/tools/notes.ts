import {
  type AuthInfo,
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import { subjectOf } from '../../auth/jwt-verifier.ts'
import { requireScopes, SCOPES } from '../../auth/scopes.ts'
import { type Note, type NotesStore, newHandle } from '../../storage/notes-store.ts'

export interface NotesDeps {
  notes: NotesStore
  /** Clock, injectable for tests. */
  now?: () => Date
}

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
})

/**
 * The verified user id. State is always keyed by `<user id>:<handle>` — holding a handle is
 * never proof of identity (MCP security best practices, "state handle hijacking").
 */
function requireUser(authInfo: AuthInfo | undefined): string {
  const userId = subjectOf(authInfo)
  if (!userId) {
    throw new ProtocolError(ProtocolErrorCode.InvalidRequest, 'This tool requires a signed-in user')
  }
  return userId
}

function noteUri(id: string): string {
  return `note://${id}`
}

export function registerNotesTools(server: McpServer, deps: NotesDeps): void {
  const now = deps.now ?? (() => new Date())

  server.registerTool(
    'save_note',
    {
      title: 'Save a note',
      description:
        "Save a short note to the signed-in user's own notebook. Returns the note id, which list_notes and the note:// resource accept.",
      inputSchema: z.object({
        title: z.string().min(1).max(200),
        body: z.string().max(10_000),
      }),
      outputSchema: noteSchema.extend({ uri: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      scopeChallenge: requireScopes(SCOPES.notesWrite),
    },
    async ({ title, body }, ctx) => {
      const userId = requireUser(ctx.http?.authInfo)
      const note: Note = { id: newHandle('note'), title, body, createdAt: now().toISOString() }
      await deps.notes.put(userId, note)
      return {
        content: [
          { type: 'text', text: `Saved note "${title}" as ${note.id}` },
          { type: 'resource_link', uri: noteUri(note.id), name: title, mimeType: 'text/markdown' },
        ],
        structuredContent: { ...note, uri: noteUri(note.id) },
      }
    },
  )

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description: "List the signed-in user's most recent notes (newest first).",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(10),
      }),
      outputSchema: z.object({ notes: z.array(noteSchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      scopeChallenge: requireScopes(SCOPES.notesRead),
    },
    async ({ limit }, ctx) => {
      const userId = requireUser(ctx.http?.authInfo)
      const notes = await deps.notes.list(userId, limit)
      const text =
        notes.length === 0
          ? 'No notes yet.'
          : notes.map((note) => `- ${note.title} (${note.id}, ${note.createdAt})`).join('\n')
      return { content: [{ type: 'text', text }], structuredContent: { notes } }
    },
  )

  server.registerResource(
    'note',
    new ResourceTemplate('note://{id}', { list: undefined }),
    {
      title: 'Note',
      description: 'A note from the signed-in user’s notebook.',
      mimeType: 'text/markdown',
      // Per-user data: only the requesting client may cache it, and only briefly.
      cacheHint: { ttlMs: 30_000, cacheScope: 'private' },
      scopeChallenge: requireScopes(SCOPES.notesRead),
    },
    async (uri, variables, ctx) => {
      const userId = requireUser(ctx.http?.authInfo)
      const id = String(variables.id)
      const note = await deps.notes.get(userId, id)
      if (!note) {
        // Same answer whether the id does not exist or belongs to someone else.
        throw new ResourceNotFoundError(uri.href, `Note not found: ${id}`)
      }
      return {
        contents: [
          { uri: uri.href, mimeType: 'text/markdown', text: `# ${note.title}\n\n${note.body}` },
        ],
      }
    },
  )
}
