import { useEffect, useState } from 'react'
import { bookSize, colorsFromHue, readCover, spineDesign, type BookSize, type CoverArea, type CoverReading, type SpineColors, type SpineDesign } from '../../../../shared/bookshelf'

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
  design: SpineDesign
  /** What the spine takes from the cover's picture. */
  edges: Pick<CoverReading, 'top' | 'bottom'> | null
  picture: string | null
}

export const filename = (path: string) => path.split('/').pop() || path
export const folder = (path: string) => path.split('/').slice(-2, -1)[0] || 'Local documents'
export const format = (path: string) => path.split('.').pop()?.toUpperCase() || 'DOC'
export const prettyName = (path: string) => filename(path).replace(/\.(epub|pdf|md|qmd|markdown|txt)$/i, '').replace(/[-_]/g, ' ')
export const coverHue = (path: string) => [...path].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7)

interface CoverLook { aspect: number; reading: CoverReading; /** The picture's most eventful square. */ art: string | null; /** The strip along the binding, turned over so that it runs on from the cover's edge. */ wrap: string | null }
// By cover image, so a changed cover gets a new spine and an unchanged one is looked at once.
const looks = new Map<string, CoverLook | null>()

/** The strip of cover that is carried on round the spine, as a fraction of its width: narrower than the spine, to stop short of the title. */
const WRAP_WIDTH = 0.15

function cutOut(image: HTMLImageElement, area: CoverArea, width: number, height: number, turned = false): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  if (turned) { context.translate(width, 0); context.scale(-1, 1) }
  const { naturalWidth, naturalHeight } = image
  context.drawImage(image, area.x * naturalWidth, area.y * naturalHeight, area.width * naturalWidth, area.height * naturalHeight, 0, 0, width, height)
  return canvas.toDataURL('image/jpeg', 0.85)
}

async function lookAt(cover: string): Promise<CoverLook | null> {
  const image = new Image()
  image.src = cover
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 96
  canvas.height = 144
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const reading = readCover(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
  const aspect = image.naturalWidth / image.naturalHeight
  return {
    aspect,
    reading,
    art: reading.art && cutOut(image, reading.art, 192, 192),
    wrap: reading.edge === 'picture' ? cutOut(image, { x: reading.frame, y: reading.frame * aspect, width: WRAP_WIDTH - reading.frame, height: 1 - 2 * reading.frame * aspect }, 100, 600, true) : null
  }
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
  const design = spineDesign(path, look?.reading ?? null)
  return {
    path,
    title: info?.title || prettyName(path),
    author: info?.author?.replace(/[;,\s]+$/, '') || null,
    cover: info?.cover ?? null,
    customCover: Boolean(info?.customCover),
    status: status ?? 'ok',
    pages: info?.pages ?? null,
    size: bookSize(path, info?.pages, look?.aspect),
    colors: look?.reading.colors ?? colorsFromHue(coverHue(path)),
    design,
    edges: look?.reading ?? null,
    picture: design.style === 'wrap' ? look?.wrap ?? null : design.style === 'art' ? look?.art ?? null : null
  }
}
