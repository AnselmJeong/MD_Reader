/**
 * Covers the user picked for a book, kept beside the library rather than in the EPUB.
 *
 * The book file is never touched: a cover lives in `custom-covers/<documentId>.jpg`, keyed by the
 * same document id as reading positions, highlights and coach cards, so it follows the book when
 * the file moves and syncs to other Macs like the rest of the book's data.
 */
import { app, nativeImage } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** Wide enough for the home screen's featured cover on a Retina display. */
const STORED_WIDTH = 640
const MAX_SOURCE_BYTES = 40 * 1024 * 1024
const ID = /^[a-f0-9]{64}$/

const coverDir = () => path.join(app.getPath('userData'), 'custom-covers')
function coverFile(documentId: string) {
  if (!ID.test(documentId)) throw new Error('책 식별자가 올바르지 않습니다.')
  return path.join(coverDir(), `${documentId}.jpg`)
}

const toDataUrl = (bytes: Buffer) => `data:image/jpeg;base64,${bytes.toString('base64')}`

/** The user's cover for a book as a data URL, or null when the book has none. */
export async function readCustomCover(documentId: string | null | undefined): Promise<string | null> {
  if (!documentId || !ID.test(documentId)) return null
  try { return toDataUrl(await fs.readFile(coverFile(documentId))) } catch { return null }
}

async function writeAtomically(target: string, bytes: Buffer) {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = `${target}.${randomUUID()}.tmp`
  await fs.writeFile(temp, bytes)
  await fs.rename(temp, target)
}

/** Read any image the system can decode and store it, scaled down, as the book's cover. */
export async function setCustomCoverFromFile(documentId: string, imagePath: string): Promise<void> {
  const target = coverFile(documentId)
  const stat = await fs.stat(imagePath)
  if (!stat.isFile()) throw new Error('이미지 파일을 선택해 주세요.')
  if (stat.size > MAX_SOURCE_BYTES) throw new Error('이미지가 너무 큽니다 (최대 40 MB).')
  let image = nativeImage.createFromBuffer(await fs.readFile(imagePath))
  // HEIC, TIFF and the like: let macOS make a thumbnail when Chromium cannot decode the bytes.
  if (image.isEmpty() && process.platform === 'darwin') {
    image = await nativeImage.createThumbnailFromPath(imagePath, { width: STORED_WIDTH * 2, height: STORED_WIDTH * 3 }).catch(() => image)
  }
  if (image.isEmpty()) throw new Error('이 이미지를 읽을 수 없습니다. JPG나 PNG 파일을 사용해 주세요.')
  const resized = image.getSize().width > STORED_WIDTH ? image.resize({ width: STORED_WIDTH, quality: 'best' }) : image
  await writeAtomically(target, resized.toJPEG(88))
}

export async function removeCustomCover(documentId: string): Promise<void> {
  await fs.rm(coverFile(documentId), { force: true })
}

// ─── Sync ───

/** Every custom cover on this Mac, with when it was set. */
export async function exportCustomCoversForSync(): Promise<Map<string, { data: Buffer; updatedAt: number }>> {
  const out = new Map<string, { data: Buffer; updatedAt: number }>()
  let names: string[] = []
  try { names = await fs.readdir(coverDir()) } catch { return out }
  for (const name of names) {
    const id = name.replace(/\.jpg$/, '')
    if (!name.endsWith('.jpg') || !ID.test(id)) continue
    try {
      const file = path.join(coverDir(), name)
      const [data, stat] = await Promise.all([fs.readFile(file), fs.stat(file)])
      out.set(id, { data, updatedAt: stat.mtimeMs })
    } catch { /* removed while listing */ }
  }
  return out
}

export async function applySyncedCustomCover(documentId: string, data: Buffer | null): Promise<void> {
  if (!ID.test(documentId)) return
  if (data) await writeAtomically(coverFile(documentId), data)
  else await removeCustomCover(documentId)
}
