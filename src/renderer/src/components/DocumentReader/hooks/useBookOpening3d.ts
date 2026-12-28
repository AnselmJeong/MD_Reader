import { useEffect } from 'react'
import { setPageSoundEnabled } from '../../../book3d/core/pageSound'
import type { BookStage } from '../../../book3d/stage/bookStage'
import { drawClothCover } from '../../../book3d/stage/trim'
import { useSettingsStore } from '../../../store/useSettingsStore'

/** Wide enough for the closed book on the desk. */
const COVER_WIDTH = 900

// A book opens from its cover once; going to the 2D view and back, or to another tab, shows it open.
const openedBooks = new Set<string>()
export const isFirstOpening = (documentId: string) => !openedBooks.has(documentId)

async function coverPicture(filePath: string | null, title: string, cloth: string): Promise<HTMLCanvasElement> {
  const onShelf = filePath ? await window.api.file.getRecentCover(filePath).catch(() => null) : null
  if (!onShelf?.cover) return drawClothCover(onShelf?.title || title, cloth)
  const image = new Image()
  image.src = onShelf.cover
  await image.decode()
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, COVER_WIDTH / image.naturalWidth)
  canvas.width = Math.round(image.naturalWidth * scale)
  canvas.height = Math.round(image.naturalHeight * scale)
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** Dresses the closed book in the cover it has on the shelf. */
export async function dressBook(stage: BookStage, book: { filePath: string | null; title: string; cloth: string }): Promise<void> {
  if (!stage.isOpening()) return
  try {
    const picture = await coverPicture(book.filePath, book.title, book.cloth)
    if (stage.isOpening()) stage.setCover(picture)
  } catch (cause) {
    console.error('[3D] Failed to draw the cover:', cause)
  }
}

/** Opens the book now that its pages are there. */
export function openBook(stage: BookStage, documentId: string, cover: Promise<void>): void {
  openedBooks.add(documentId)
  void stage.open(cover)
}

/** While the book opens, a click on it or a key only ends the animation. Also applies the sound setting. */
export function useBookOpening3d(getStage: () => BookStage | null, getHost: () => HTMLElement | null): void {
  const hasPageSound = useSettingsStore(state => state.pageSound)
  useEffect(() => setPageSoundEnabled(hasPageSound), [hasPageSound])

  useEffect(() => {
    const skip = (event: Event) => {
      const stage = getStage()
      if (!stage?.isOpening()) return
      stage.finishOpening()
      event.preventDefault()
      event.stopPropagation()
    }
    const handlePointerDown = (event: PointerEvent) => { if (getHost()?.contains(event.target as Node)) skip(event) }
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.metaKey || event.ctrlKey || event.altKey || ['Shift', 'Meta', 'Control', 'Alt', 'Tab'].includes(event.key)) return
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      skip(event)
    }
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
}
