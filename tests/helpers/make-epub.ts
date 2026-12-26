// A small EPUB with a cover, for smoke tests of the library.
import { zipSync, strToU8 } from 'fflate'
import { deflateSync, crc32 } from 'node:zlib'

type Rgb = [number, number, number]
export interface EpubFixture { title: string; author?: string; description?: string; paragraphs: string[]; cover?: { background: Rgb; accent: Rgb; aspect?: number } }

/** A cover: a field of colour, a block of another for the title, and a disc. */
function coverPng({ background, accent, aspect = 0.66 }: NonNullable<EpubFixture['cover']>): Uint8Array {
  const height = 480
  const width = Math.round(height * aspect)
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const block = y > 50 && y < 150 && x > 30 && x < width - 30
    const disc = Math.hypot(x - width / 2, y - 310) < 80 && Math.floor(Math.hypot(x - width / 2, y - 310) / 14) % 2 === 0
    raw.set(block || disc ? accent : background, y * (width * 3 + 1) + 1 + x * 3)
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

export function makeEpub({ title, author, description, paragraphs, cover }: EpubFixture): Buffer {
  const page = (body: string) => strToU8(`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escape(title)}</title></head><body>${body}</body></html>`)
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OPS/book.opf': strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${escape(title)}</dc:identifier><dc:title>${escape(title)}</dc:title><dc:language>ko</dc:language>${author ? `<dc:creator>${escape(author)}</dc:creator>` : ''}${description ? `<dc:description>${escape(description)}</dc:description>` : ''}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>${cover ? '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' : ''}</manifest><spine><itemref idref="c1"/></spine></package>`),
    'OPS/nav.xhtml': page('<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol><li><a href="c1.xhtml">첫 장</a></li></ol></nav>'),
    'OPS/c1.xhtml': page(`<h1>첫 장</h1>${paragraphs.map(text => `<p>${escape(text)}</p>`).join('')}`),
    ...(cover ? { 'OPS/cover.png': coverPng(cover) } : {})
  }))
}
