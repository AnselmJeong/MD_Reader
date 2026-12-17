/** Sync through an iCloud Drive folder (main: src/main/sync). */
export interface SyncDevice { id: string; name: string; platform: string; updatedAt: number }

export interface SyncStatus {
  enabled: boolean
  folder: string | null
  defaultFolder: string
  /** Move EPUBs added from outside iCloud Drive into the folder's Books (library entries use that copy), so every Mac opens the same file. */
  copyBooks: boolean
  deviceName: string
  state: 'off' | 'idle' | 'syncing' | 'error'
  lastSyncedAt: number | null
  error: string | null
  /** The other Macs seen in the folder. */
  devices: SyncDevice[]
}

/** Keys replaced by another Mac's values in the last sync, per kind (progress, annotations, library, settings, …). */
export type SyncChanges = Record<string, string[]>

export interface SyncAPI {
  status: () => Promise<SyncStatus>
  syncNow: () => Promise<SyncStatus>
  enableICloud: () => Promise<SyncStatus>
  chooseFolder: () => Promise<SyncStatus>
  disable: () => Promise<SyncStatus>
  setCopyBooks: (on: boolean) => Promise<SyncStatus>
  onStatus: (callback: (status: SyncStatus) => void) => () => void
  onChanged: (callback: (changes: SyncChanges) => void) => () => void
}
