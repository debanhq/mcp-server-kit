import { describe, expect, it } from 'vitest'
import {
  type KvLike,
  KvNotesStore,
  MemoryNotesStore,
  type Note,
  type NotesStore,
  newHandle,
} from '../../src/storage/notes-store.ts'

class FakeKv implements KvLike {
  readonly data = new Map<string, string>()
  async get(key: string) {
    return this.data.get(key) ?? null
  }
  async put(key: string, value: string) {
    this.data.set(key, value)
  }
  async list({ prefix, limit }: { prefix: string; limit?: number }) {
    const keys = [...this.data.keys()].filter((key) => key.startsWith(prefix)).sort()
    return { keys: keys.slice(0, limit).map((name) => ({ name })) }
  }
}

const note = (id: string, createdAt: string): Note => ({ id, title: id, body: '', createdAt })

describe.each<[string, () => NotesStore]>([
  ['MemoryNotesStore', () => new MemoryNotesStore()],
  ['KvNotesStore', () => new KvNotesStore(new FakeKv())],
])('%s', (_name, create) => {
  it('scopes notes by user', async () => {
    const store = create()
    await store.put('alice', note('n1', '2026-01-01T00:00:00.000Z'))
    expect(await store.get('alice', 'n1')).toMatchObject({ id: 'n1' })
    expect(await store.get('bob', 'n1')).toBeUndefined()
    expect(await store.list('bob', 10)).toEqual([])
  })

  it('lists newest first with a limit', async () => {
    const store = create()
    await store.put('alice', note('a', '2026-01-01T00:00:00.000Z'))
    await store.put('alice', note('b', '2026-01-02T00:00:00.000Z'))
    await store.put('alice', note('c', '2026-01-03T00:00:00.000Z'))
    expect((await store.list('alice', 2)).map((n) => n.id)).toEqual(['c', 'b'])
  })
})

describe('newHandle', () => {
  it('creates unguessable, url-safe handles', () => {
    const handles = new Set(Array.from({ length: 100 }, () => newHandle('note')))
    expect(handles.size).toBe(100)
    for (const handle of handles) expect(handle).toMatch(/^note_[A-Za-z0-9_-]{22}$/)
  })
})
