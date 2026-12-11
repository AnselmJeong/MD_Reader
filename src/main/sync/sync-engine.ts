/**
 * Sync through a folder the user owns (an iCloud Drive folder, by default), with no server.
 *
 * Every device writes only its own files, `devices/<deviceId>/<kind>.json.gz`, and only reads the
 * others'.
 * iCloud therefore never sees two devices editing the same file, so it never makes conflict copies.
 * Each file holds the device's whole merged view: one record per (kind, key), stamped with a
 * hybrid clock `<ms as 12 hex digits>~<deviceId>`. For each key the highest stamp wins, whatever
 * order files are read in, so devices that have read the same files agree. One file per kind keeps
 * a page turn from re-uploading every coach card.
 *
 * The engine never sees the databases. An adapter per kind exports the current local values and
 * applies a winning remote value (or a deletion). A local change is found by comparing each
 * exported value's hash with the one remembered at the last sync, so the services that write the
 * data don't have to know about sync at all.
 *
 * Binary data (pictures) goes into `blobs/<sha256>` once; records refer to it by hash.
 *
 * No runtime imports beyond node built-ins: the unit tests run this file directly in node.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'

export const SYNC_FORMAT = 1

export interface LocalItem {
  value: unknown
  /** When the value was last changed, if the data knows: used only for the first stamp of a key. */
  time?: number
}

export interface SyncContext {
  /** Stores bytes in the shared folder once, returns their hash. */
  putBlob: (data: Buffer) => Promise<string>
  /** Bytes of a blob, or null while it has not reached this device yet. */
  readBlob: (hash: string) => Promise<Buffer | null>
}

export interface SyncAdapter {
  kind: string
  exportAll: (ctx: SyncContext) => Promise<Map<string, LocalItem>> | Map<string, LocalItem>
  /**
   * Make the local value of `key` equal to `value` (null: delete it). Return false to leave the
   * key for a later sync (e.g. a picture still on its way); the local value must then be unchanged.
   */
  apply: (key: string, value: unknown | null, ctx: SyncContext) => Promise<boolean> | boolean
}

export interface MetaRow {
  s: string
  h: string
  v?: unknown
  del?: boolean
}

/** Remembers, per (kind, key), the winning stamp and the value hash of the last sync. */
export interface MetaStore {
  load: () => Map<string, MetaRow>
  save: (changes: Map<string, MetaRow>) => void
  getKv: (key: string) => string | null
  setKv: (key: string, value: string) => void
}

export interface RemoteRecord { s: string; v?: unknown; del?: 1 }
export interface KindFile {
  format: number
  device: string
  kind: string
  records: Record<string, RemoteRecord>
}
export interface DeviceHeader { format: number; id: string; name: string; platform: string; updatedAt: number }

export interface DeviceInfo { id: string; name: string; platform: string; updatedAt: number }

export interface SyncResult {
  /** Keys whose local value was replaced by another device's, per kind. */
  applied: Record<string, string[]>
  /** Keys stamped as changed on this device in this run. */
  localChanges: number
  /** Keys left for a later sync. */
  deferred: number
  devices: DeviceInfo[]
  /** Kind files rewritten in the shared folder. */
  wroteFiles: number
}

const SEP = '\u0000'
export const metaKey = (kind: string, key: string) => `${kind}${SEP}${key}`
export const splitMetaKey = (k: string): [string, string] => {
  const i = k.indexOf(SEP)
  return [k.slice(0, i), k.slice(i + 1)]
}

export function makeStamp(ms: number, device: string): string {
  return `${Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0')}~${device}`
}
export function stampTime(stamp: string): number {
  return parseInt(stamp.slice(0, 12), 16) || 0
}

/** JSON with object keys sorted, so equal values always hash the same. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`
}
export const hashValue = (value: unknown) => createHash('sha256').update(stableJson(value)).digest('hex')
export const hashBytes = (data: Buffer) => createHash('sha256').update(data).digest('hex')

export function encodeKindFile(file: KindFile): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(file)))
}
export function decodeKindFile(data: Buffer): KindFile | null {
  try {
    const parsed = JSON.parse(gunzipSync(data).toString('utf8')) as KindFile
    if (!parsed || typeof parsed !== 'object' || typeof parsed.records !== 'object' || typeof parsed.kind !== 'string') return null
    if (typeof parsed.format !== 'number' || parsed.format > SYNC_FORMAT) return null
    return parsed
  } catch {
    return null
  }
}

async function writeAtomic(file: string, data: Buffer) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`)
  await fs.writeFile(temp, data)
  await fs.rename(temp, file)
}

export interface SyncEngineOptions {
  folder: string
  device: { id: string; name: string; platform: string }
  adapters: SyncAdapter[]
  meta: MetaStore
  now?: () => number
  /** Asks the system to download a file iCloud has not brought down yet (`.name.icloud`). */
  requestDownload?: (file: string) => void
}

export class SyncEngine {
  private lastIssued = 0
  private knownBlobs = new Set<string>()
  /** Parsed remote files by path, reused while their size and time are unchanged. */
  private remoteCache = new Map<string, { stamp: string; file: KindFile | null }>()
  private readonly options: SyncEngineOptions
  constructor(options: SyncEngineOptions) { this.options = options }

  private get now() { return (this.options.now ?? Date.now)() }
  private devicesDir() { return path.join(this.options.folder, 'devices') }
  private blobsDir() { return path.join(this.options.folder, 'blobs') }
  ownDir() { return path.join(this.devicesDir(), this.options.device.id) }
  ownFile(kind: string) { return path.join(this.ownDir(), `${kind}.json.gz`) }

  private issue(seen: number): string {
    const t = Math.max(this.now, this.lastIssued + 1, seen + 1)
    this.lastIssued = t
    return makeStamp(t, this.options.device.id)
  }

  readonly context: SyncContext = {
    putBlob: async (data: Buffer) => {
      const hash = hashBytes(data)
      if (this.knownBlobs.has(hash)) return hash
      const file = path.join(this.blobsDir(), hash)
      try { await fs.access(file) } catch { await writeAtomic(file, data) }
      this.knownBlobs.add(hash)
      return hash
    },
    readBlob: async (hash: string) => {
      if (!/^[a-f0-9]{64}$/.test(hash)) return null
      const file = path.join(this.blobsDir(), hash)
      try {
        const data = await fs.readFile(file)
        return hashBytes(data) === hash ? data : null
      } catch {
        this.requestPlaceholder(this.blobsDir(), hash)
        return null
      }
    }
  }

  private requestPlaceholder(dir: string, name: string) {
    const stub = path.join(dir, `.${name}.icloud`)
    void fs.access(stub).then(() => this.options.requestDownload?.(stub), () => undefined)
  }

  private async readCached(file: string): Promise<KindFile | null> {
    let stat
    try { stat = await fs.stat(file) } catch { return null }
    const stamp = `${stat.size}:${stat.mtimeMs}`
    const cached = this.remoteCache.get(file)
    if (cached?.stamp === stamp) return cached.file
    let parsed: KindFile | null = null
    try { parsed = decodeKindFile(await fs.readFile(file)) } catch { /* still downloading, or removed meanwhile */ }
    this.remoteCache.set(file, { stamp, file: parsed })
    return parsed
  }

  /** The other devices: their headers and their files of the given kinds. Unreadable files are skipped. */
  async readRemote(kinds: Set<string>): Promise<{ devices: DeviceInfo[]; files: KindFile[] }> {
    let ids: string[]
    try { ids = await fs.readdir(this.devicesDir()) } catch { return { devices: [], files: [] } }
    const devices: DeviceInfo[] = []
    const files: KindFile[] = []
    for (const id of ids) {
      if (id === this.options.device.id || id.startsWith('.')) continue
      const dir = path.join(this.devicesDir(), id)
      let names: string[]
      try { names = await fs.readdir(dir) } catch { continue }
      for (const name of names) {
        if (/^\..+\.icloud$/.test(name)) this.options.requestDownload?.(path.join(dir, name))
      }
      try {
        const header = JSON.parse(await fs.readFile(path.join(dir, 'device.json'), 'utf8')) as DeviceHeader
        if (header?.id === id) devices.push({ id, name: String(header.name ?? id), platform: String(header.platform ?? ''), updatedAt: Number(header.updatedAt) || 0 })
      } catch { /* not there yet */ }
      for (const kind of kinds) {
        if (!names.includes(`${kind}.json.gz`)) continue
        const file = await this.readCached(path.join(dir, `${kind}.json.gz`))
        if (file && file.kind === kind && file.device === id) files.push(file)
      }
    }
    return { devices, files }
  }

  async sync(): Promise<SyncResult> {
    const { meta, adapters, device } = this.options
    const rows = meta.load()
    const changes = new Map<string, MetaRow>()
    const set = (k: string, row: MetaRow) => { rows.set(k, row); changes.set(k, row) }
    let maxSeen = 0
    for (const row of rows.values()) maxSeen = Math.max(maxSeen, stampTime(row.s))
    let localChanges = 0

    // 1. What changed here since the last sync.
    const exported = new Set<string>()
    for (const adapter of adapters) {
      let local: Map<string, LocalItem>
      try { local = await adapter.exportAll(this.context) } catch (error) {
        console.error(`[Sync] export ${adapter.kind} failed:`, error)
        continue
      }
      exported.add(adapter.kind)
      for (const [key, item] of local) {
        const k = metaKey(adapter.kind, key)
        const h = hashValue(item.value)
        const row = rows.get(k)
        if (row && !row.del && row.h === h) continue
        // A key this device has never synced keeps its own age, so data that was here before
        // sync was turned on does not beat newer edits made elsewhere.
        const s = row ? this.issue(maxSeen) : makeStamp(Math.min(item.time ?? 0, this.now), device.id)
        set(k, { s, h, v: item.value })
        localChanges++
      }
      for (const [k, row] of rows) {
        if (row.del) continue
        const [kind, key] = splitMetaKey(k)
        if (kind !== adapter.kind || local.has(key)) continue
        set(k, { s: this.issue(maxSeen), h: '', del: true })
        localChanges++
      }
    }

    // 2. The newest record per key among the other devices.
    const remote = await this.readRemote(exported)
    const best = new Map<string, RemoteRecord>()
    for (const file of remote.files) {
      for (const [key, record] of Object.entries(file.records)) {
        if (!record || typeof record.s !== 'string') continue
        const k = metaKey(file.kind, key)
        const current = best.get(k)
        if (!current || record.s > current.s) best.set(k, record)
      }
    }

    // 3. Apply what is newer than ours.
    const applied: Record<string, string[]> = {}
    let deferred = 0
    const byKind = new Map(adapters.map(adapter => [adapter.kind, adapter]))
    for (const [k, record] of best) {
      maxSeen = Math.max(maxSeen, stampTime(record.s))
      const row = rows.get(k)
      if (row && record.s <= row.s) continue
      const [kind, key] = splitMetaKey(k)
      const adapter = byKind.get(kind)!
      const deleted = record.del === 1
      // Already equal here (both devices made the same change): just adopt the stamp.
      const h = deleted ? '' : hashValue(record.v)
      const same = row ? (deleted ? row.del === true : !row.del && row.h === h) : false
      let ok = same
      if (!same) {
        if (!row && deleted) ok = true
        else {
          try { ok = await adapter.apply(key, deleted ? null : record.v, this.context) } catch (error) {
            console.error(`[Sync] apply ${kind} ${key} failed:`, error)
            ok = false
          }
        }
      }
      if (!ok) { deferred++; continue }
      set(k, deleted ? { s: record.s, h: '', del: true } : { s: record.s, h, v: record.v })
      if (!same && !(deleted && !row)) (applied[kind] ??= []).push(key)
    }
    this.lastIssued = Math.max(this.lastIssued, maxSeen)
    meta.save(changes)

    // 4. Publish this device's view, one file per kind that changed.
    const records = new Map<string, Record<string, RemoteRecord>>([...exported].map(kind => [kind, {}]))
    for (const [k, row] of rows) {
      const [kind, key] = splitMetaKey(k)
      const target = records.get(kind)
      if (target) target[key] = row.del ? { s: row.s, del: 1 } : { s: row.s, v: row.v }
    }
    let wroteFiles = 0
    for (const [kind, kindRecords] of records) {
      const contentHash = hashValue(kindRecords)
      const file = this.ownFile(kind)
      let exists = true
      try { await fs.access(file) } catch { exists = false }
      if (exists && contentHash === meta.getKv(`published:${kind}`)) continue
      await writeAtomic(file, encodeKindFile({ format: SYNC_FORMAT, device: device.id, kind, records: kindRecords }))
      meta.setKv(`published:${kind}`, contentHash)
      wroteFiles++
    }
    if (wroteFiles) {
      const header: DeviceHeader = { format: SYNC_FORMAT, ...device, updatedAt: this.now }
      await writeAtomic(path.join(this.ownDir(), 'device.json'), Buffer.from(JSON.stringify(header)))
    }

    return { applied, localChanges, deferred, wroteFiles, devices: remote.devices }
  }
}

/** A MetaStore in memory, for tests. */
export function memoryMetaStore(): MetaStore & { rows: Map<string, MetaRow> } {
  const rows = new Map<string, MetaRow>()
  const kv = new Map<string, string>()
  return {
    rows,
    load: () => new Map(rows),
    save: changes => { for (const [k, row] of changes) rows.set(k, row) },
    getKv: key => kv.get(key) ?? null,
    setKv: (key, value) => { kv.set(key, value) }
  }
}
