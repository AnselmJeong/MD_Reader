import { useEffect, useState } from 'react'
import { bookSize, colorsFromHue, colorsFromPixels, type BookSize, type SpineColors } from '../../../../shared/bookshelf'

export type FileStatus = 'ok' | 'missing' | 'offline'
export interface CoverInfo { title: string | null; author: string | null; cover: string | null; customCover?: boolean; wantsPageCover?: boolean; pages?: number | null }

/** A book as it stands on the shelf. */
export interface LibraryBook {
  path: string
  title: string
  author: string | null
  cover: string | null
  customCover: boolean
  status: FileStatus
  size: BookSize
  /** About how many printed pages (null: not known). */
  pages: number | null
  colors: SpineColors
}

export const filename = (path: string) => path.split('/').pop() || path
export const folder = (path: string) => path.split('/').slice(-2, -1)[0] || 'Local documents'
export const format = (path: string) => path.split('.').pop()?.toUpperCase() || 'DOC'
export const prettyName = (path: string) => filename(path).replace(/\.(epub|pdf|md|qmd|markdown|txt)$/i, '').replace(/[-_]/g, ' ')
export const coverHue = (path: string) => [...path].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7)

interface CoverLook { aspect: number; colors: SpineColors }
// By cover image, so a changed cover gets a new spine and an unchanged one is looked at once.
const looks = new Map<string, CoverLook | null>()

async function lookAt(cover: string): Promise<CoverLook | null> {
  const image = new Image()
  image.src = cover
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 48
  canvas.height = 72
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return { aspect: image.naturalWidth / image.naturalHeight, colors: colorsFromPixels(context.getImageData(0, 0, canvas.width, canvas.height).data) }
}

/** The covers' colours and proportions, as they become known. */
export function useCoverLooks(covers: string[]): (cover: string | null | undefined) => CoverLook | null {
  const [, setVersion] = useState(0)
  useEffect(() => {
    let active = true
    const unseen = covers.filter(cover => !looks.has(cover))
    if (!unseen.length) return
    void Promise.all(unseen.map(async cover => {
      looks.set(cover, await lookAt(cover).catch(() => null))
    })).then(() => { if (active) setVersion(version => version + 1) })
    return () => { active = false }
  }, [covers])
  return cover => cover ? looks.get(cover) ?? null : null
}

export function toLibraryBook(path: string, info: CoverInfo | undefined, status: FileStatus | undefined, look: CoverLook | null): LibraryBook {
  return {
    path,
    title: info?.title || prettyName(path),
    author: info?.author?.replace(/[;,\s]+$/, '') || null,
    cover: info?.cover ?? null,
    customCover: Boolean(info?.customCover),
    status: status ?? 'ok',
    pages: info?.pages ?? null,
    size: bookSize(path, info?.pages, look?.aspect),
    colors: look?.colors ?? colorsFromHue(coverHue(path))
  }
}
