import assert from 'node:assert/strict'
import test from 'node:test'
import { bookSize, colorsFromPixels, estimatePages, fitSpineText, layoutShelves, LEAN_DEGREES, spineTitle } from '../src/shared/bookshelf.ts'

const books = count => Array.from({ length: count }, (_, i) => ({ id: `/books/${i}.epub`, ...bookSize(`/books/${i}.epub`, 80 + i * 37 % 900, 0.66) }))
const idsOf = shelves => shelves.flatMap(shelf => shelf.items.flatMap(item => item.kind === 'stack' ? item.ids : [item.id]))

test('every book stands on the shelf exactly once, and no shelf is overfull', () => {
  for (const count of [1, 2, 5, 7, 20, 93, 300]) for (const width of [260, 480, 700, 1080, 1170]) {
    const list = books(count)
    const byId = new Map(list.map(book => [book.id, book]))
    const shelves = layoutShelves(list, width)
    assert.deepEqual(idsOf(shelves).sort(), list.map(book => book.id).sort(), `${count} books at ${width}`)
    assert.equal(shelves.reduce((sum, shelf) => sum + shelf.count, 0), count)
    for (const shelf of shelves) {
      let used = shelf.decor ? 132 : 0
      shelf.items.forEach((item, index) => {
        if (item.kind === 'stack') { used += 26 + Math.max(...item.ids.map(id => byId.get(id).height)); return }
        const book = byId.get(item.id)
        used += item.pose === 'cover' ? book.coverWidth + (index ? 26 : 0) : book.thickness
        if (item.pose === 'lean') used += Math.ceil(book.height * Math.sin(LEAN_DEGREES * Math.PI / 180))
      })
      assert.ok(used <= width, `${used} of ${width} px used with ${count} books`)
    }
  }
})

test('the most recently read books face the reader, in order', () => {
  const shelves = layoutShelves(books(20), 1170)
  assert.deepEqual(shelves[0].items.map(item => [item.id, item.pose]), [0, 1, 2, 3, 4, 5].map(i => [`/books/${i}.epub`, 'cover']))
  assert.ok(shelves.slice(1).every(shelf => shelf.items.every(item => item.pose !== 'cover')))
  assert.deepEqual(layoutShelves([], 1000), [])
})

test('a book keeps its size, and a longer one is thicker', () => {
  assert.deepEqual(bookSize('/a.epub', 300, 0.7), bookSize('/a.epub', 300, 0.7))
  assert.ok(bookSize('/a.epub', 700, 0.7).thickness > bookSize('/a.epub', 200, 0.7).thickness)
  assert.equal(estimatePages('가'.repeat(60_000)), 100)
  assert.equal(estimatePages('a '.repeat(150_000)), 100)
})

test('spines carry the main title only', () => {
  assert.equal(spineTitle('시간 속에서 살기 — 앙리 베르그손의 철학 · 한국어 축약판'), '시간 속에서 살기')
  assert.equal(spineTitle('베르그손 한국어 축약판'), '베르그손')
  assert.equal(spineTitle('들뢰즈 베르그손 메를로퐁티: 한국어 축약판'), '들뢰즈 베르그손 메를로퐁티')
  assert.equal(spineTitle('Knife-Woman — 한국어 축약 교정본'), 'Knife-Woman')
  assert.equal(spineTitle('한국어 번역의 역사'), '한국어 번역의 역사')
})

test('short Korean titles stand upright, thin books and long titles are set sideways', () => {
  assert.equal(fitSpineText('불가능한 바다', 54, 200).upright, true)
  assert.equal(fitSpineText('불가능한 바다', 40, 200).upright, false)
  assert.equal(fitSpineText('The World According to Proust', 54, 200).upright, false)
  assert.equal(fitSpineText('The Long and Winding History of Everything Ever Written', 60, 200).lines, 2)
  assert.ok(fitSpineText('시간 속에서 살기', 51, 190).fontSize >= 20)
})

test('spine colours come from the cover and stay readable', () => {
  const pixels = []
  for (let i = 0; i < 1000; i++) pixels.push(...(i < 800 ? [20, 40, 120] : [240, 200, 40]), 255)
  assert.deepEqual(colorsFromPixels(pixels), { background: 'rgb(20, 40, 120)', foreground: 'rgb(250, 244, 230)', accent: 'rgb(240, 200, 40)', onAccent: 'rgb(30, 26, 24)', detail: 'rgb(240, 200, 40)' })
  assert.equal(colorsFromPixels([250, 250, 250, 255]).foreground, 'rgb(30, 26, 24)')
})
