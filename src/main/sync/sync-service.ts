/**
 * Keeps books, reading positions, highlights, commentary, coach cards and reading settings in step
 * across Macs through a folder in iCloud Drive (or any folder the user picks). See sync-engine.ts
 * for how the folder is laid out and how conflicts resolve.
 *
 * MD Reader is not sandboxed and has no iCloud entitlement, so this uses iCloud Drive as an ordinary
 * folder: no CloudKit, no developer account, no provisioning profile.
 */
import { app, BrowserWindow, dialog, shell, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs/promises'
import { watch, type FSWatcher } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import Database from 'better-sqlite3'
import { SimpleStore } from '../simple-store'
import { SyncEngine, metaKey, splitMetaKey, type LocalItem, type MetaRow, type MetaStore, type SyncAdapter, type DeviceInfo } from './sync-engine'
import { applySyncedProgress, exportProgressForSync, type SyncedProgress } from '../epub-reading-progress-service'
import { applySyncedAnnotation, exportAnnotationsForSync, type SyncedAnnotation } from '../epub-annotation-service'
import { applySyncedCommentaryAsset, applySyncedCommentaryNote, exportCommentaryAssetsForSync, exportCommentaryNotesForSync } from '../commentary-service'
import { applySyncedCoachRow, exportCoachForSync } from '../coach-store'
import { applySyncedSetting, exportSettingsForSync } from '../settings-service'
import { getRecentFiles, setRecentFiles } from '../file-service'
import { applySyncedCustomCover, exportCustomCoversForSync } from '../custom-cover-service'
import type { CommentaryNote } from '../../shared/commentary'
import type { SyncStatus } from '../../shared/sync'

export const ICLOUD_ROOT = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
export const DEFAULT_SYNC_FOLDER = path.join(ICLOUD_ROOT, 'MD Reader')

interface SyncConfig { folder: string | null; deviceId: string; copyBooks: boolean }
const config = new SimpleStore<SyncConfig>('md-reader-sync', { folder: null, deviceId: '', copyBooks: true })
if (!config.get('deviceId')) config.set('deviceId', randomUUID())

const deviceInfo = () => ({ id: config.get('deviceId'), name: os.hostname().replace(/\.local$/, ''), platform: process.platform })

// ─── This device's sync bookkeeping (sync.sqlite) ───

let db: Database.Database | null = null
function database() {
  if (db) return db
  db = new Database(path.join(app.getPath('userData'), 'sync.sqlite'))
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_meta (kind TEXT NOT NULL, key TEXT NOT NULL, stamp TEXT NOT NULL, hash TEXT NOT NULL, deleted INTEGER NOT NULL, value TEXT, PRIMARY KEY (kind, key));
    CREATE TABLE IF NOT EXISTS sync_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS library (document_id TEXT PRIMARY KEY, file_name TEXT NOT NULL, doc_kind TEXT NOT NULL, opened_at INTEGER NOT NULL, location TEXT, local_path TEXT);
  `)
  return db
}

const metaStore: MetaStore = {
  load: () => {
    const rows = database().prepare('SELECT kind, key, stamp, hash, deleted, value FROM sync_meta').all() as Array<{ kind: string; key: string; stamp: string; hash: string; deleted: number; value: string | null }>
    return new Map(rows.map(row => [metaKey(row.kind, row.key), row.deleted
      ? { s: row.stamp, h: row.hash, del: true }
      : { s: row.stamp, h: row.hash, v: row.value == null ? null : JSON.parse(row.value) }] as [string, MetaRow]))
  },
  save: changes => {
    const put = database().prepare('INSERT OR REPLACE INTO sync_meta VALUES (?, ?, ?, ?, ?, ?)')
    database().transaction(() => {
      for (const [k, row] of changes) {
        const [kind, key] = splitMetaKey(k)
        put.run(kind, key, row.s, row.h, row.del ? 1 : 0, row.del ? null : JSON.stringify(row.v ?? null))
      }
    })()
  },
  getKv: key => (database().prepare('SELECT value FROM sync_kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null,
  setKv: (key, value) => { database().prepare('INSERT OR REPLACE INTO sync_kv VALUES (?, ?)').run(key, value) }
}

// ─── Where a book lives, in a form another Mac can resolve ───

interface BookLocation { root: 'icloud' | 'sync'; rel: string }

function inside(parent: string, child: string): string | null {
  const rel = path.relative(parent, child)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null
}

function locate(filePath: string): BookLocation | null {
  const resolved = path.resolve(filePath)
  const inICloud = inside(ICLOUD_ROOT, resolved)
  if (inICloud) return { root: 'icloud', rel: inICloud }
  const folder = config.get('folder')
  const inFolder = folder ? inside(folder, resolved) : null
  return inFolder ? { root: 'sync', rel: inFolder } : null
}

function resolveLocation(location: unknown): string | null {
  const loc = location as BookLocation | null
  if (!loc || typeof loc.rel !== 'string' || loc.rel.split('/').some(part => part === '..' || part === '') || path.isAbsolute(loc.rel)) return null
  if (loc.root === 'icloud') return path.join(ICLOUD_ROOT, ...loc.rel.split('/'))
  const folder = config.get('folder')
  return loc.root === 'sync' && folder ? path.join(folder, ...loc.rel.split('/')) : null
}

/** iCloud keeps files not downloaded yet as ".name.icloud" on older systems; ask for the real file. */
function requestDownload(file: string) {
  if (process.platform !== 'darwin') return
  const stub = /^\.(.+)\.icloud$/.exec(path.basename(file))
  const target = stub ? path.join(path.dirname(file), stub[1]) : file
  execFile('brctl', ['download', target], () => undefined)
}

const exists = (file: string) => fs.access(file).then(() => true, () => false)
const stubOf = (file: string) => path.join(path.dirname(file), `.${path.basename(file)}.icloud`)

/** Wait (a while) for iCloud to bring down a file that is only a placeholder here. */
export async function ensureDownloaded(filePath: string, timeoutMs = 60_000): Promise<void> {
  if (await exists(filePath) || !(await exists(stubOf(filePath)))) return
  requestDownload(filePath)
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 500))
    if (await exists(filePath)) return
  }
}

async function fileHash(file: string) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex')
}

/** Copy an EPUB that is outside iCloud Drive into the sync folder's Books, once. */
async function copyBookToCloud(filePath: string): Promise<BookLocation | null> {
  const folder = config.get('folder')
  if (!folder || !config.get('copyBooks')) return null
  const dir = path.join(folder, 'Books')
  await fs.mkdir(dir, { recursive: true })
  const parsed = path.parse(filePath)
  const size = (await fs.stat(filePath)).size
  const sourceHash = await fileHash(filePath)
  for (const name of [parsed.base, `${parsed.name} (${sourceHash.slice(0, 8)})${parsed.ext}`]) {
    const target = path.join(dir, name)
    const stat = await fs.stat(target).catch(() => null)
    if (stat) {
      if (stat.size !== size) continue
      if (await fileHash(target).catch(() => null) === sourceHash) return locate(target)
      continue
    }
    const temp = path.join(dir, `.${name}.${randomUUID()}.tmp`)
    await fs.copyFile(filePath, temp)
    await fs.rename(temp, target)
    return locate(target)
  }
  return null
}

type LibraryRow = { document_id: string; file_name: string; doc_kind: string; opened_at: number; location: string | null; local_path: string | null }
const libraryRows = () => database().prepare('SELECT * FROM library').all() as LibraryRow[]

/** Called whenever a document is opened: remembers it for the library on other Macs. */
export async function noteDocumentOpened(documentId: string, filePath: string, kind: 'epub' | 'markdown'): Promise<void> {
  try {
    const existing = database().prepare('SELECT * FROM library WHERE document_id = ?').get(documentId) as LibraryRow | undefined
    let location = locate(filePath)
    if (!location && existing?.location) {
      const previous = resolveLocation(JSON.parse(existing.location))
      if (previous && (await exists(previous) || await exists(stubOf(previous)))) location = JSON.parse(existing.location)
    }
    const write = (loc: BookLocation | null) => database().prepare(`INSERT INTO library VALUES (@id, @name, @kind, @at, @location, @path)
      ON CONFLICT(document_id) DO UPDATE SET file_name = excluded.file_name, doc_kind = excluded.doc_kind, opened_at = excluded.opened_at, location = excluded.location, local_path = excluded.local_path`)
      .run({ id: documentId, name: path.basename(filePath), kind, at: Date.now(), location: loc ? JSON.stringify(loc) : null, path: path.resolve(filePath) })
    write(location)
    scheduleSync(4000)
    if (!location && kind === 'epub' && isEnabled()) {
      const copied = await copyBookToCloud(filePath)
      if (copied) {
        database().prepare('UPDATE library SET location = ? WHERE document_id = ?').run(JSON.stringify(copied), documentId)
        scheduleSync(1000)
      }
    }
  } catch (error) {
    console.error('[Sync] could not record the opened document:', error)
  }
}

const isEpub = (file: string) => path.extname(file).toLowerCase() === '.epub'
const movesBooks = () => isEnabled() && config.get('copyBooks')

/** Swap one path for another in the recent list and in this Mac's library, keeping its place. */
function repointBook(from: string, to: string, location: BookLocation | null) {
  const recent = getRecentFiles()
  const index = recent.indexOf(from)
  if (index >= 0) setRecentFiles(recent.flatMap((p, i) => i === index ? [to] : p === to ? [] : [p]))
  database().prepare('UPDATE library SET local_path = ?, location = COALESCE(?, location) WHERE local_path = ?')
    .run(to, location ? JSON.stringify(location) : null, from)
}

/**
 * A book added by drag & drop or the open dialog: with sync on, it moves into the sync folder's Books
 * (copied, then the original goes to the Trash) and the library uses the new path from then on.
 * Returns the path to open.
 */
export async function adoptBook(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath)
  if (!movesBooks() || !isEpub(resolved) || locate(resolved) || !(await exists(resolved))) return resolved
  try {
    const location = await copyBookToCloud(resolved)
    const target = location ? resolveLocation(location) : null
    if (!target) return resolved
    repointBook(resolved, target, location)
    // The copy is checked byte for byte; the original stays recoverable in the Trash.
    await shell.trashItem(resolved).catch(error => console.warn('[Sync] kept the original, could not move it to the Trash:', error))
    return target
  } catch (error) {
    console.error('[Sync] could not move the book into the sync folder:', error)
    return resolved
  }
}

/** A book that is no longer where the library remembers it: its copy in the sync folder, if there is one. */
export async function findSyncedCopy(filePath: string): Promise<string | null> {
  const resolved = path.resolve(filePath)
  if (!isEnabled() || locate(resolved)) return null
  const withCopy = 'SELECT location FROM library WHERE location IS NOT NULL AND'
  type Row = { location: string }
  // By the path it was opened from, or (once the library already uses the copy) by its file name if only one book has it.
  const byName = () => database().prepare(`${withCopy} file_name = ? LIMIT 2`).all(path.basename(resolved)) as Row[]
  const row = database().prepare(`${withCopy} local_path = ?`).get(resolved) as Row | undefined ?? (n => n.length === 1 ? n[0] : undefined)(byName())
  const cloud = row ? resolveLocation(JSON.parse(row.location)) : null
  if (!cloud || await exists(resolved) || await exists(stubOf(resolved))) return null
  if (!(await exists(cloud) || await exists(stubOf(cloud)))) return null
  repointBook(resolved, cloud, null)
  return cloud
}

/**
 * Books added before this: point the library at their copies in the sync folder (copying any not
 * there yet), so moving or deleting an original no longer loses the book. Originals are left alone.
 */
async function adoptLibrary(): Promise<void> {
  if (!movesBooks()) return
  let changed = false
  for (const original of getRecentFiles()) {
    if (!isEpub(original) || locate(original)) continue
    try {
      let location: BookLocation | null = null
      if (await exists(original)) location = await copyBookToCloud(original)
      else {
        const row = database().prepare('SELECT location FROM library WHERE local_path = ? AND location IS NOT NULL').get(original) as { location: string } | undefined
        location = row ? JSON.parse(row.location) : null
      }
      const target = location ? resolveLocation(location) : null
      if (!target || !(await exists(target) || await exists(stubOf(target)))) continue
      repointBook(original, target, location)
      changed = true
    } catch (error) {
      console.warn('[Sync] could not move a library book into the sync folder:', original, error)
    }
  }
  if (changed) {
    broadcast('sync:changed', { library: [] })
    scheduleSync(1000)
  }
}

/** Put a path into the recent list where its open time belongs. */
function placeRecent(filePath: string, openedAt: number) {
  const times = new Map<string, number>()
  for (const row of libraryRows()) {
    if (row.local_path) times.set(row.local_path, row.opened_at)
    const cloud = row.location ? resolveLocation(JSON.parse(row.location)) : null
    if (cloud) times.set(cloud, Math.max(times.get(cloud) ?? 0, row.opened_at))
  }
  const recent = getRecentFiles().filter(p => p !== filePath)
  const index = recent.findIndex(p => (times.get(p) ?? 0) < openedAt)
  if (index < 0) recent.push(filePath)
  else recent.splice(index, 0, filePath)
  setRecentFiles(recent)
}

interface SyncedLibraryEntry { fileName: string; kind: string; openedAt: number; location: BookLocation | null }

async function applyLibraryEntry(documentId: string, value: SyncedLibraryEntry | null): Promise<boolean> {
  if (!value) {
    database().prepare('DELETE FROM library WHERE document_id = ?').run(documentId)
    return true
  }
  const existing = database().prepare('SELECT local_path FROM library WHERE document_id = ?').get(documentId) as { local_path: string | null } | undefined
  database().prepare(`INSERT INTO library VALUES (@id, @name, @kind, @at, @location, @path)
    ON CONFLICT(document_id) DO UPDATE SET file_name = excluded.file_name, doc_kind = excluded.doc_kind, opened_at = excluded.opened_at, location = excluded.location`)
    .run({ id: documentId, name: String(value.fileName), kind: String(value.kind), at: Number(value.openedAt) || 0, location: value.location ? JSON.stringify(value.location) : null, path: existing?.local_path ?? null })
  const local = existing?.local_path && await exists(existing.local_path) ? existing.local_path : null
  const cloud = resolveLocation(value.location)
  const target = local ?? (cloud && (await exists(cloud) || await exists(stubOf(cloud))) ? cloud : null)
  if (target) {
    if (target === cloud && !(await exists(cloud!))) requestDownload(cloud!)
    placeRecent(target, Number(value.openedAt) || 0)
  }
  return true
}

// ─── Adapters: one per kind of data ───

const toMap = <T>(entries: Map<string, T>, time: (value: T) => number | undefined) =>
  new Map<string, LocalItem>([...entries].map(([key, value]) => [key, { value, time: time(value) }]))

let coachSnapshot: ReturnType<typeof exportCoachForSync> | null = null
const coach = () => (coachSnapshot ??= exportCoachForSync())

function coachAdapter(kind: 'decks' | 'preferences' | 'reviews' | 'terms' | 'events' | 'kv', timeColumn: string | null, strip: string[]): SyncAdapter {
  return {
    kind: `coach-${kind}`,
    exportAll: () => toMap(new Map([...coach()[kind]].map(([key, row]) => {
      const value = { ...row }
      for (const column of strip) delete value[column]
      return [key, value]
    })), value => timeColumn ? Number((value as Record<string, unknown>)[timeColumn]) || 0 : 0),
    apply: (key, value) => { applySyncedCoachRow(kind, key, value as Record<string, unknown> | null); return true }
  }
}

const adapters: SyncAdapter[] = [
  {
    kind: 'library',
    exportAll: () => new Map(libraryRows().map(row => [row.document_id, {
      value: { fileName: row.file_name, kind: row.doc_kind, openedAt: row.opened_at, location: row.location ? JSON.parse(row.location) : null },
      time: row.opened_at
    }])),
    apply: (key, value) => applyLibraryEntry(key, value as SyncedLibraryEntry | null)
  },
  {
    kind: 'progress',
    exportAll: () => toMap(exportProgressForSync(), value => value.updatedAt),
    apply: (key, value) => { applySyncedProgress(key, value as SyncedProgress | null); return true }
  },
  {
    kind: 'annotations',
    exportAll: () => toMap(exportAnnotationsForSync(), value => value.updated_at),
    apply: (key, value) => { applySyncedAnnotation(key, value as SyncedAnnotation | null); return true }
  },
  {
    kind: 'commentary-notes',
    exportAll: () => toMap(exportCommentaryNotesForSync(), value => value.updatedAt),
    apply: (key, value) => { applySyncedCommentaryNote(key, value as CommentaryNote | null); return true }
  },
  {
    kind: 'commentary-assets',
    exportAll: async ctx => {
      const out = new Map<string, LocalItem>()
      for (const asset of exportCommentaryAssetsForSync()) out.set(`${asset.documentId}/${asset.id}`, { value: { name: asset.name, blob: await ctx.putBlob(asset.data) } })
      return out
    },
    apply: async (key, value, ctx) => {
      const [documentId, id] = key.split('/')
      if (!value) { applySyncedCommentaryAsset(documentId, id, null); return true }
      const { name, blob } = value as { name: string; blob: string }
      const data = await ctx.readBlob(blob)
      if (!data) return false
      applySyncedCommentaryAsset(documentId, id, { name, data })
      return true
    }
  },
  coachAdapter('decks', 'created_at', ['key']),
  coachAdapter('preferences', 'updated_at', ['document_id']),
  coachAdapter('reviews', 'created_at', ['id']),
  coachAdapter('terms', 'created_at', ['term_key', 'document_id']),
  coachAdapter('events', 'at', []),
  coachAdapter('kv', null, ['key']),
  {
    kind: 'coach-images',
    exportAll: async ctx => {
      const out = new Map<string, LocalItem>()
      for (const row of coach().images) {
        const { query_key: key, png, ...rest } = row
        out.set(String(key), { value: { ...rest, png: png ? await ctx.putBlob(png as Buffer) : null }, time: Number(row.created_at) || 0 })
      }
      return out
    },
    apply: async (key, value, ctx) => {
      if (!value) { applySyncedCoachRow('images', key, null); return true }
      const row = { ...(value as Record<string, unknown>) }
      if (typeof row.png === 'string') {
        const data = await ctx.readBlob(row.png)
        if (!data) return false
        row.png = data
      }
      applySyncedCoachRow('images', key, row)
      return true
    }
  },
  {
    kind: 'covers',
    exportAll: async ctx => {
      const out = new Map<string, LocalItem>()
      for (const [documentId, { data, updatedAt }] of await exportCustomCoversForSync()) out.set(documentId, { value: { blob: await ctx.putBlob(data) }, time: updatedAt })
      return out
    },
    apply: async (key, value, ctx) => {
      if (!value) { await applySyncedCustomCover(key, null); return true }
      const data = await ctx.readBlob((value as { blob: string }).blob)
      if (!data) return false
      await applySyncedCustomCover(key, data)
      return true
    }
  },
  {
    kind: 'settings',
    exportAll: () => new Map([...exportSettingsForSync()].map(([key, { value, isDefault }]) => [key, { value, time: isDefault ? 0 : 1 }])),
    apply: (key, value) => { applySyncedSetting(key, value); return true }
  }
]

// ─── Running it ───

let engine: SyncEngine | null = null
let running: Promise<void> | null = null
let again = false
let timer: NodeJS.Timeout | null = null
let interval: NodeJS.Timeout | null = null
let watcher: FSWatcher | null = null
let lastSyncedAt: number | null = null
let lastError: string | null = null
let devices: DeviceInfo[] = []

const isEnabled = () => Boolean(config.get('folder'))

function broadcast(channel: string, payload: unknown) {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(channel, payload)
}

export function getSyncStatus(): SyncStatus {
  return {
    enabled: isEnabled(), folder: config.get('folder'), defaultFolder: DEFAULT_SYNC_FOLDER,
    copyBooks: config.get('copyBooks'), deviceName: deviceInfo().name,
    state: !isEnabled() ? 'off' : running ? 'syncing' : lastError ? 'error' : 'idle',
    lastSyncedAt, error: lastError, devices
  }
}

async function runOnce() {
  const folder = config.get('folder')
  if (!folder) return
  if (!engine) engine = new SyncEngine({ folder, device: deviceInfo(), adapters, meta: metaStore, requestDownload })
  coachSnapshot = null
  try {
    await fs.mkdir(folder, { recursive: true })
    const result = await engine.sync()
    lastSyncedAt = Date.now()
    lastError = null
    devices = result.devices
    if (Object.keys(result.applied).length) broadcast('sync:changed', result.applied)
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    console.error('[Sync] failed:', error)
  } finally {
    coachSnapshot = null
  }
}

/** Sync now; joins a sync already under way (and runs once more after it). */
export function syncNow(): Promise<void> {
  if (!isEnabled()) return Promise.resolve()
  if (running) { again = true; return running }
  broadcast('sync:status', { ...getSyncStatus(), state: 'syncing' })
  running = (async () => {
    do { again = false; await runOnce() } while (again)
  })().finally(() => {
    running = null
    broadcast('sync:status', getSyncStatus())
  })
  return running
}

export function scheduleSync(delayMs = 5000) {
  if (!isEnabled()) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; void syncNow() }, delayMs)
}

/** Before opening a book: bring in other Macs' positions, but never keep the reader waiting long. */
export async function syncBeforeOpen(timeoutMs = 2500) {
  if (!isEnabled()) return
  await Promise.race([syncNow(), new Promise(resolve => setTimeout(resolve, timeoutMs))])
}

function watchFolder() {
  watcher?.close()
  watcher = null
  const folder = config.get('folder')
  if (!folder) return
  try {
    // iCloud drops other Macs' files in here; react within seconds instead of waiting for the timer.
    watcher = watch(path.join(folder, 'devices'), { recursive: true }, (_event, name) => {
      if (name && !String(name).startsWith(config.get('deviceId'))) scheduleSync(2000)
    })
    watcher.on('error', () => { watcher?.close(); watcher = null })
  } catch { /* the folder appears on the first sync; the timer covers until then */ }
}

function restart() {
  engine = null
  devices = []
  lastError = null
  watchFolder()
  if (interval) clearInterval(interval)
  interval = isEnabled() ? setInterval(() => void syncNow().then(() => { if (!watcher) watchFolder() }), 60_000) : null
  if (isEnabled()) scheduleSync(500)
  broadcast('sync:status', getSyncStatus())
  void adoptLibrary()
}

/** Data changes come in through these IPC channels; a sync follows shortly after. */
const CHANGES = /^(epub:(annotations:(save|delete)|progress:save)|commentary:(save|deleted|permanently-delete|image|image-data)|coach:(preferences:set|settings:set|deck|event|selection-card|image:save|reviews:(add|answer)|profile:reset)|settings:set)$/

export function watchDataChanges(ipcMain: IpcMain) {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = ((channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => handle(channel, !CHANGES.test(channel) ? listener : async (event, ...args) => {
    try { return await listener(event, ...args) } finally {
      // Page turns come often; gather them up.
      scheduleSync(channel === 'epub:progress:save' ? 20_000 : 5000)
    }
  })) as IpcMain['handle']
}

export function registerSyncHandlers(ipcMain: IpcMain) {
  ipcMain.handle('sync:status', () => getSyncStatus())
  ipcMain.handle('sync:now', async () => { await syncNow(); return getSyncStatus() })
  ipcMain.handle('sync:enable-icloud', async () => {
    try { await fs.access(ICLOUD_ROOT) } catch { throw new Error('iCloud Drive를 찾을 수 없습니다. 시스템 설정 > Apple 계정 > iCloud에서 iCloud Drive를 켜 주세요.') }
    await fs.mkdir(DEFAULT_SYNC_FOLDER, { recursive: true })
    config.set('folder', DEFAULT_SYNC_FOLDER)
    restart()
    return getSyncStatus()
  })
  ipcMain.handle('sync:choose-folder', async event => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { title: '동기화 폴더 선택', defaultPath: (await exists(ICLOUD_ROOT)) ? ICLOUD_ROOT : os.homedir(), properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return getSyncStatus()
    config.set('folder', result.filePaths[0])
    restart()
    return getSyncStatus()
  })
  ipcMain.handle('sync:disable', () => {
    config.set('folder', null)
    restart()
    return getSyncStatus()
  })
  ipcMain.handle('sync:set-copy-books', async (_event, on: boolean) => {
    config.set('copyBooks', Boolean(on))
    await adoptLibrary()
    return getSyncStatus()
  })
}

export function startSync() {
  app.on('browser-window-focus', () => scheduleSync(1000))
  restart()
}

let quitting = false
/** On quit, publish the last changes first (briefly). Returns true when the quit was postponed. */
export function syncBeforeQuit(event: { preventDefault: () => void }): boolean {
  if (quitting || !isEnabled()) return false
  quitting = true
  event.preventDefault()
  if (timer) clearTimeout(timer)
  void Promise.race([syncNow(), new Promise(resolve => setTimeout(resolve, 4000))]).finally(() => app.quit())
  return true
}

export function closeSyncDb() {
  watcher?.close()
  if (interval) clearInterval(interval)
  if (timer) clearTimeout(timer)
  db?.close()
  db = null
}
