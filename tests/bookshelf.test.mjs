import assert from 'node:assert/strict'
import test from 'node:test'
import { arrangeShelves, bookSize, colorPlace, colorsFromHue, colorsFromPixels, estimatePages, fitSpineText, LAMP_WIDTH, layoutShelves, LEAN_DEGREES, shelfLabel, sortBooks, spineTitle } from '../src/shared/bookshelf.ts'

const books = count => Array.from({ length: count }, (_, i) => ({ id: `/books/${i}.epub`, ...bookSize(`/books/${i}.epub`, 80 + i * 37 % 900, 0.66) }))
const idsOf = shelves => shelves.flatMap(shelf => shelf.items.flatMap(item => item.kind === 'stack' ? item.ids : [item.id]))

test('every book stands on the shelf exactly once, and no shelf is overfull', () => {
  for (const layout of [layoutShelves, arrangeShelves]) for (const count of [1, 2, 5, 7, 20, 93, 300]) for (const width of [260, 480, 700, 1080, 1170, 1900]) {
    const list = books(count)
    const byId = new Map(list.map(book => [book.id, book]))
    const shelves = layout(list, width)
    assert.deepEqual(idsOf(shelves).sort(), list.map(book => book.id).sort(), `${count} books at ${width}`)
    assert.equal(shelves.reduce((sum, shelf) => sum + shelf.count, 0), count)
    for (const shelf of shelves) {
      let used = (shelf.decor ? 132 : 0) + (shelf.lamp ? LAMP_WIDTH : 0)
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

test('the lamp stands on the top shelf when there is room for it and a book', () => {
  for (const layout of [layoutShelves, arrangeShelves]) {
    assert.deepEqual([...new Set(layout(books(60), 1170).map((shelf, row) => shelf.lamp === (row === 0)))], [true])
    assert.ok(layout(books(20), 260).every(shelf => !shelf.lamp))
  }
})

test('books in a chosen order stand in that order, apart from piles', () => {
  const list = books(60)
  const shelves = arrangeShelves(list, 1170)
  let next = 0
  for (const shelf of shelves) for (const item of shelf.items) {
    const ids = item.kind === 'stack' ? item.ids : [item.id]
    assert.deepEqual([...ids].sort(), list.slice(next, next + ids.length).map(book => book.id).sort())
    next += ids.length
  }
  assert.ok(shelves.some(shelf => shelf.items.some(item => item.pose === 'cover')) && shelves.some(shelf => shelf.items.some(item => item.kind === 'stack')))
})

test('books are sorted by length, colour, author and title', () => {
  const book = (title, author, pages, background) => ({ path: title, title, author, pages, colors: { background } })
  const list = [
    book('The Waves', 'Virginia Woolf', 280, 'rgb(20, 60, 160)'), book('광장', '최인훈', null, 'rgb(240, 240, 238)'),
    book('Emma', 'Jane Austen; Someone Else', 450, 'rgb(180, 40, 40)'), book('소년이 온다', '한강', 210, 'rgb(40, 120, 60)'), book('Notes', null, 12, 'rgb(20, 20, 20)')
  ]
  const by = order => sortBooks(list, order).map(item => item.title)
  assert.deepEqual(by('recent'), list.map(item => item.title))
  assert.deepEqual(by('length'), ['Notes', '소년이 온다', 'The Waves', 'Emma', '광장'])
  assert.deepEqual(by('color'), ['Emma', '소년이 온다', 'The Waves', '광장', 'Notes'])
  assert.deepEqual(by('author'), ['광장', '소년이 온다', 'Emma', 'The Waves', 'Notes'])
  assert.deepEqual(by('title'), ['광장', '소년이 온다', 'Emma', 'Notes', 'The Waves'])
  assert.equal(shelfLabel(sortBooks(list, 'length'), 'length'), '12 – 450쪽')
  assert.equal(shelfLabel(sortBooks(list, 'color'), 'color'), '빨강 – 검정')
  assert.equal(shelfLabel(sortBooks(list, 'author'), 'author'), 'ㅊ – W')
  assert.equal(shelfLabel([list[4]], 'author'), '저자 모름')
  assert.equal(colorPlace(colorsFromHue(250).background).name, '파랑')
  assert.equal(colorPlace(colorsFromHue(145).background).name, '초록')
})

test('the most recently read books face the reader, in order', () => {
  const shelves = layoutShelves(books(20), 1170 + LAMP_WIDTH)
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
