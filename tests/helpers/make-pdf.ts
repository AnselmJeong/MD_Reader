export interface TestPage { width: number; height: number; rotate?: number; korean?: string; lines?: string[] }

/**
 * A small PDF: every page says "Page N" in Helvetica, and `korean` in a Korean font that is named
 * but not embedded (as many Korean PDFs do), then `lines` in Helvetica or that font. `outline` pairs a title with a 1-based page.
 */
export function makePdf(pages: TestPage[], outline: Array<[string, number]>): Buffer {
  const objects: string[] = []
  const add = (body: string) => objects.push(body) // returns the object's number
  const hex = (text: string) => Buffer.from(text, 'utf16le').swap16().toString('hex')
  add('<< /Type /Catalog /Pages 2 0 R /Outlines 3 0 R >>')
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${7 + i * 2} 0 R`).join(' ')}] >>`)
  const firstItem = 7 + pages.length * 2
  add(`<< /Type /Outlines /Count ${outline.length} /First ${firstItem} 0 R /Last ${firstItem + outline.length - 1} 0 R >>`)
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  add('<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /UniKS-UCS2-H /DescendantFonts [6 0 R] >>')
  add('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /DW 1000 >>')
  pages.forEach(({ width, height, rotate = 0, korean, lines = [] }, i) => {
    const text = `BT /F1 36 Tf 60 ${height - 90} Td (Page ${i + 1}) Tj ET`
      + (korean ? ` BT /F2 24 Tf 60 ${height - 160} Td <${hex(korean)}> Tj ET` : '')
      + lines.map((line, row) => ` BT /${/^[ -~]*$/.test(line) ? 'F1' : 'F2'} 18 Tf 60 ${height - 220 - row * 27} Td ${/^[ -~]*$/.test(line) ? `(${line})` : `<${hex(line)}>`} Tj ET`).join('')
      + ` 2 w 20 20 ${width - 40} ${height - 40} re S`
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${rotate} /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents ${8 + i * 2} 0 R >>`)
    add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  })
  outline.forEach(([title, page], i) => add(`<< /Title <feff${hex(title)}> /Parent 3 0 R /Dest [${7 + (page - 1) * 2} 0 R /Fit]`
    + (i ? ` /Prev ${firstItem + i - 1} 0 R` : '') + (i < outline.length - 1 ? ` /Next ${firstItem + i + 1} 0 R` : '') + ' >>'))
  let file = '%PDF-1.7\n'
  const offsets = objects.map((body, i) => { const at = file.length; file += `${i + 1} 0 obj\n${body}\nendobj\n`; return at })
  const xref = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`
  file += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(file, 'latin1')
}
