import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SyncEngine, memoryMetaStore, makeStamp, stableJson, decodeKindFile } from '../src/main/sync/sync-engine.ts'

/** A device: a key-value "database" per kind, a meta store and an engine on a shared folder. */
function device(folder, id, clock, { blobKind = false } = {}) {
  const data = { notes: new Map(), pics: new Map() }
  const meta = memoryMetaStore()
  const adapters = [{
    kind: 'notes',
    exportAll: () => new Map([...data.notes].map(([key, entry]) => [key, { value: entry.value, time: entry.time }])),
    apply: (key, value) => {
      if (value === null) data.notes.delete(key)
      else data.notes.set(key, { value, time: 0 })
      return true
    }
  }]
  if (blobKind) adapters.push({
    kind: 'pics',
    exportAll: async ctx => {
      const out = new Map()
      for (const [key, bytes] of data.pics) out.set(key, { value: { blob: await ctx.putBlob(bytes) } })
      return out
    },
    apply: async (key, value, ctx) => {
      if (value === null) { data.pics.delete(key); return true }
      const bytes = await ctx.readBlob(value.blob)
      if (!bytes) return false
      data.pics.set(key, bytes)
      return true
    }
  })
  const engine = new SyncEngine({ folder, device: { id, name: id, platform: 'darwin' }, adapters, meta, now: () => clock.t })
  return { data, meta, engine }
}

async function tempFolder() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'mdr-sync-'))
}

test('stamps order by time, then device', () => {
  assert.ok(makeStamp(2, 'a') > makeStamp(1, 'z'))
  assert.ok(makeStamp(1, 'b') > makeStamp(1, 'a'))
  assert.ok(makeStamp(0x10000000000, 'a') > makeStamp(0xfffffffff, 'a'))
  assert.equal(stableJson({ b: 1, a: [1, { d: 2, c: 3 }] }), '{"a":[1,{"c":3,"d":2}],"b":1}')
})

test('a change on one device reaches the other', async () => {
  const folder = await tempFolder()
  const clock = { t: 1000 }
  const a = device(folder, 'A', clock), b = device(folder, 'B', clock)
  a.data.notes.set('book1', { value: { cfi: 'one' }, time: 900 })
  await a.engine.sync()
  const result = await b.engine.sync()
  assert.deepEqual(b.data.notes.get('book1').value, { cfi: 'one' })
  assert.deepEqual(result.applied, { notes: ['book1'] })
  assert.equal(result.devices[0].id, 'A')

  clock.t = 2000
  b.data.notes.set('book1', { value: { cfi: 'two' }, time: 2000 })
  await b.engine.sync()
  await a.engine.sync()
  assert.deepEqual(a.data.notes.get('book1').value, { cfi: 'two' })

  // Nothing changed: nobody rewrites their file.
  assert.equal((await a.engine.sync()).wroteFiles, 0)
  assert.equal((await b.engine.sync()).wroteFiles, 0)
})

test('old data on a newly synced device does not beat newer edits elsewhere', async () => {
  const folder = await tempFolder()
  const clock = { t: 10_000 }
  const a = device(folder, 'A', clock), b = device(folder, 'B', clock)
  a.data.notes.set('book1', { value: { cfi: 'chapter 10' }, time: 9_000 })
  await a.engine.sync()
  // B had read the same book a month ago and turns sync on later.
  clock.t = 20_000
  b.data.notes.set('book1', { value: { cfi: 'chapter 2' }, time: 1_000 })
  await b.engine.sync()
  assert.deepEqual(b.data.notes.get('book1').value, { cfi: 'chapter 10' })
  await a.engine.sync()
  assert.deepEqual(a.data.notes.get('book1').value, { cfi: 'chapter 10' })
})

test('concurrent edits: the later one wins on both devices', async () => {
  const folder = await tempFolder()
  const clock = { t: 1000 }
  const a = device(folder, 'A', clock), b = device(folder, 'B', clock)
  a.data.notes.set('k', { value: 'base', time: 500 })
  await a.engine.sync(); await b.engine.sync()
  clock.t = 2000; a.data.notes.set('k', { value: 'from A', time: 2000 })
  clock.t = 3000; b.data.notes.set('k', { value: 'from B', time: 3000 })
  await a.engine.sync()
  await b.engine.sync()
  await a.engine.sync()
  assert.equal(a.data.notes.get('k').value, 'from B')
  assert.equal(b.data.notes.get('k').value, 'from B')
})

test('deletions travel and do not come back', async () => {
  const folder = await tempFolder()
  const clock = { t: 1000 }
  const a = device(folder, 'A', clock), b = device(folder, 'B', clock)
  a.data.notes.set('k', { value: 'x', time: 900 })
  await a.engine.sync(); await b.engine.sync()
  clock.t = 2000
  b.data.notes.delete('k')
  await b.engine.sync()
  await a.engine.sync()
  assert.equal(a.data.notes.has('k'), false)
  await b.engine.sync(); await a.engine.sync()
  assert.equal(a.data.notes.has('k'), false)
  assert.equal(b.data.notes.has('k'), false)
})

test('a third device learns everything from either file', async () => {
  const folder = await tempFolder()
  const clock = { t: 1000 }
  const a = device(folder, 'A', clock), b = device(folder, 'B', clock)
  a.data.notes.set('a', { value: 1, time: 1 })
  b.data.notes.set('b', { value: 2, time: 1 })
  await a.engine.sync(); await b.engine.sync(); await a.engine.sync()
  const aFile = decodeKindFile(await fs.readFile(a.engine.ownFile('notes')))
  assert.deepEqual(Object.keys(aFile.records).sort(), ['a', 'b'])
  await fs.rm(b.engine.ownDir(), { recursive: true })
  const c = device(folder, 'C', clock)
  await c.engine.sync()
  assert.equal(c.data.notes.get('b').value, 2)
})

test('pictures wait until their bytes arrive', async () => {
  const folder = await tempFolder()
  const clock = { t: 1000 }
  const a = device(folder, 'A', clock, { blobKind: true }), b = device(folder, 'B', clock, { blobKind: true })
  a.data.pics.set('p', Buffer.from('png bytes'))
  await a.engine.sync()
  const blobs = path.join(folder, 'blobs')
  const [name] = await fs.readdir(blobs)
  await fs.rename(path.join(blobs, name), path.join(folder, 'hidden'))
  const first = await b.engine.sync()
  assert.equal(first.deferred, 1)
  assert.equal(b.data.pics.has('p'), false)
  await fs.rename(path.join(folder, 'hidden'), path.join(blobs, name))
  await b.engine.sync()
  assert.equal(b.data.pics.get('p').toString(), 'png bytes')
})
