/**
 * Storage for the `save_note` / `list_notes` example tools: data that belongs to the signed-in
 * user. Every method takes the verified user id (the token's `sub`) and implementations MUST
 * scope reads and writes by it — a note id alone never grants access.
 */
export interface Note {
  id: string
  title: string
  body: string
  createdAt: string
}

export interface NotesStore {
  put(userId: string, note: Note): Promise<void>
  get(userId: string, id: string): Promise<Note | undefined>
  /** Most recent first. */
  list(userId: string, limit: number): Promise<Note[]>
}

/** Random, unguessable handle (128 bits) for server-side state referenced across calls. */
export function newHandle(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${prefix}_${encoded}`
}

/**
 * In-process store. Fine for local development, tests and a single Node instance; data is lost
 * on restart. Swap in a database-backed implementation for production.
 */
export class MemoryNotesStore implements NotesStore {
  readonly #notes = new Map<string, Map<string, Note>>()
  readonly #maxPerUser: number

  constructor(options: { maxPerUser?: number } = {}) {
    this.#maxPerUser = options.maxPerUser ?? 1000
  }

  async put(userId: string, note: Note): Promise<void> {
    let notes = this.#notes.get(userId)
    if (!notes) {
      notes = new Map()
      this.#notes.set(userId, notes)
    }
    notes.set(note.id, note)
    while (notes.size > this.#maxPerUser) {
      const oldest = notes.keys().next().value
      if (oldest === undefined) break
      notes.delete(oldest)
    }
  }

  async get(userId: string, id: string): Promise<Note | undefined> {
    return this.#notes.get(userId)?.get(id)
  }

  async list(userId: string, limit: number): Promise<Note[]> {
    const notes = [...(this.#notes.get(userId)?.values() ?? [])]
    return notes.reverse().slice(0, limit)
  }
}

/** Minimal subset of the Workers KV binding used by {@link KvNotesStore}. */
export interface KvLike {
  get(key: string): Promise<string | null>
  put(key: string, value: string): Promise<void>
  list(options: { prefix: string; limit?: number }): Promise<{ keys: { name: string }[] }>
}

/**
 * Cloudflare Workers KV store. Keys are `notes:<userId>:<createdAt>:<id>` so a prefix list
 * returns one user's notes only, in creation order. KV is eventually consistent: a note may take
 * a few seconds to show up in `list_notes` from another location.
 */
export class KvNotesStore implements NotesStore {
  constructor(private readonly kv: KvLike) {}

  async put(userId: string, note: Note): Promise<void> {
    const value = JSON.stringify(note)
    await this.kv.put(this.#indexKey(userId, note.id), `${note.createdAt}`)
    await this.kv.put(`${this.#prefix(userId)}${note.createdAt}:${note.id}`, value)
  }

  async get(userId: string, id: string): Promise<Note | undefined> {
    const createdAt = await this.kv.get(this.#indexKey(userId, id))
    if (createdAt === null) return undefined
    const value = await this.kv.get(`${this.#prefix(userId)}${createdAt}:${id}`)
    return value === null ? undefined : (JSON.parse(value) as Note)
  }

  async list(userId: string, limit: number): Promise<Note[]> {
    const { keys } = await this.kv.list({ prefix: this.#prefix(userId), limit: 1000 })
    const latest = keys.slice(-limit).reverse()
    const notes = await Promise.all(latest.map(({ name }) => this.kv.get(name)))
    return notes.filter((value) => value !== null).map((value) => JSON.parse(value) as Note)
  }

  #prefix(userId: string): string {
    return `notes:${encodeURIComponent(userId)}:`
  }

  #indexKey(userId: string, id: string): string {
    return `note-id:${encodeURIComponent(userId)}:${id}`
  }
}
