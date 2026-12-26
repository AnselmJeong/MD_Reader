import { app } from 'electron'
import path from 'path'
import Database from 'better-sqlite3'

export interface PdfReadingProgress {
  /** 1-based. */
  page: number
  /** Null: the page was fitted to the window. */
  zoom: number | null
}

export interface StoredPdfReadingProgress extends PdfReadingProgress { pageCount: number; updatedAt: number }

export interface SavePdfReadingProgressParams extends PdfReadingProgress {
  documentId: string
  fileName: string
  filePath: string
  pageCount: number
}

let db: Database.Database | null = null

function getDb(): Database.Database {
  if (db) return db
  db = new Database(path.join(app.getPath('userData'), 'pdf-reading-progress.sqlite'))
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS pdf_reading_progress (
      document_id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      page INTEGER NOT NULL,
      page_count INTEGER NOT NULL,
      zoom REAL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pdf_reading_progress_file_path ON pdf_reading_progress(file_path);
  `)
  return db
}

/** By content, or by path for a file that was edited (annotated in another app, say) since. */
export function getPdfReadingProgress(documentId: string, filePath: string): StoredPdfReadingProgress | null {
  const database = getDb()
  const columns = 'page, zoom, page_count AS pageCount, updated_at AS updatedAt'
  const row = database.prepare(`SELECT ${columns} FROM pdf_reading_progress WHERE document_id = ?`).get(documentId)
    ?? database.prepare(`SELECT ${columns} FROM pdf_reading_progress WHERE file_path = ? ORDER BY updated_at DESC LIMIT 1`).get(filePath)
  return (row as StoredPdfReadingProgress | undefined) ?? null
}

export function savePdfReadingProgress(params: SavePdfReadingProgressParams): void {
  getDb().prepare(`
    INSERT INTO pdf_reading_progress (document_id, file_name, file_path, page, page_count, zoom, updated_at)
    VALUES (@documentId, @fileName, @filePath, @page, @pageCount, @zoom, @now)
    ON CONFLICT(document_id) DO UPDATE SET
      file_name = excluded.file_name, file_path = excluded.file_path, page = excluded.page,
      page_count = excluded.page_count, zoom = excluded.zoom, updated_at = excluded.updated_at
  `).run({ ...params, now: Date.now() })
}

export function closePdfReadingProgressDb(): void {
  db?.close()
  db = null
}
