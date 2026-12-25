// node --test tests/pdf-coach.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: { contents: "export * from './src/shared/pdf-chapters'; export * from './src/renderer/src/components/DocumentReader/pdf/pdfChapterText'; export { parseCoachDeck } from './src/shared/coach'", resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm'
})
const { pdfChapters, PdfChapterText, compactIndex, parseCoachDeck } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
const spans = chapters => chapters.map(({ label, first, last }) => [label, first, last])
const entry = (label, page, depth = 0) => ({ label, page, depth })

test('chapters follow the outline, with the pages before the first entry', () => {
  assert.deepEqual(spans(pdfChapters([entry('One', 5), entry('1.1', 8, 1), entry('Two', 30), entry('gone', null)], 60, 'Book')),
    [['Book', 1, 4], ['One', 5, 29], ['Two', 30, 60]])
})

test('a part, or a root entry that holds the whole book, is divided into its chapters', () => {
  const outline = [entry('Book', 1), entry('Part I', 1, 1), entry('Ch 1', 3, 2), entry('Ch 2', 30, 2), entry('Part II', 60, 1), entry('Ch 3', 60, 2), entry('Ch 4', 90, 2)]
  assert.deepEqual(spans(pdfChapters(outline, 120, 'T')), [['Part I', 1, 2], ['Ch 1', 3, 29], ['Ch 2', 30, 59], ['Ch 3', 60, 89], ['Ch 4', 90, 120]])
})

test('short papers stay whole, long chapters are not cut into crumbs, and no outline means runs of pages', () => {
  assert.deepEqual(spans(pdfChapters([entry('Intro', 1), entry('Methods', 3)], 12, 'Paper')), [['Paper', 1, 12]])
  const crumbs = Array.from({ length: 30 }, (_, i) => entry(`s${i}`, 1 + i * 2, 1))
  assert.deepEqual(spans(pdfChapters([entry('Long', 1), ...crumbs, entry('Next', 61)], 80, 'B')), [['Long', 1, 60], ['Next', 61, 80]])
  assert.deepEqual(spans(pdfChapters([], 45, 'B')), [['1–20쪽', 1, 20], ['21–40쪽', 21, 40], ['41–45쪽', 41, 45]])
  assert.deepEqual(spans(pdfChapters([entry('Cover', 1)], 45, 'B')).length, 3)
  assert.deepEqual(pdfChapters([], 0, 'B'), [])
})

const chapter = new PdfChapterText('pdf:10-13', 10, [
  'The Axial Age\r\nKarl Jaspers named the axial\r\nage. A well-\r\nknown idea.\r\n10',
  '11 The Axial Age\r\n이 문단은 독\r\n서라는 낱말이 나뉜다. The ﬁrst sages end here and',
  'The Axial Age 12\r\ngo on. Karl Jaspers again.',
  ''
])

test('the coach reads prose without page numbers and repeated running heads', () => {
  assert.equal(chapter.text, 'The Axial Age Karl Jaspers named the axial age. A wellknown idea.\n이 문단은 독 서라는 낱말이 나뉜다. The first sages end here and\ngo on. Karl Jaspers again.')
  assert.equal(chapter.pageText(12), 'go on. Karl Jaspers again.')
  assert.equal(new PdfChapterText('x', 1, ['', '']).text, '')
})

test('quotes are found over line breaks, hyphens, ligatures and a page break', () => {
  const pages = quote => chapter.locate(quote).map(part => part.page)
  for (const [quote, page] of [['axial age', 10], ['well-known', 10], ['wellknown', 10], ['독서라는', 11], ['독 서라는', 11], ['first sages', 11]]) assert.deepEqual(pages(quote), [page], quote)
  assert.deepEqual(pages('end here and The Axial Age 12 go on'), [11, 12])
  assert.deepEqual(pages('not here'), [])
  assert.deepEqual(chapter.locate('Karl Jaspers', 1).map(part => part.page), [12])
})

test('a selection keeps its own occurrence, and its passage is the text around it', () => {
  const [second] = chapter.locate('Karl Jaspers', 1)
  assert.equal(chapter.occurrenceAt('Karl Jaspers', 12, second.from), 1)
  assert.match(chapter.passage('Karl Jaspers', 1), /go on\. Karl Jaspers again\./)
})

test('decomposed Korean and accents count as the letters they form', () => {
  assert.equal(compactIndex('독서 café'.normalize('NFD')).text, '독서café')
})

test('a quote that a line break cut in two still belongs to the chapter', () => {
  const card = { kind: 'term', difficulty: 2, quote: '독서라는', title: '독서', gloss: '설명' }
  assert.equal(parseCoachDeck({ cards: [card] }, chapter.text).cards.length, 1)
})
