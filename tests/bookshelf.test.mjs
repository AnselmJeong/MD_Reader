import assert from 'node:assert/strict'
import test from 'node:test'
import { readCover, spineDesign, arrangeShelves, bookSize, colorPlace, colorsFromHue, colorsFromPixels, estimatePages, fitSpineText, LAMP_WIDTH, layoutShelves, LEAN_DEGREES, shelfLabel, sortBooks, spineTitle } from '../src/shared/bookshelf.ts'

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

/** A cover of 96 x 144 pixels, coloured by `at(x, y)` with both from 0 to 1. */
const cover = at => Array.from({ length: 96 * 144 }, (_, i) => [...at((i % 96) / 96, Math.floor(i / 96) / 144), 255]).flat()
const scene = (x, y) => [90 + 120 * Math.sin(x * 9 + y * 4), 120 + 100 * Math.sin(y * 11), 128 + 110 * Math.sin(x * 5 - y * 9)].map(Math.round)

test('a spine takes the colour its cover has at the binding, and the bands there', () => {
  // Mostly red, but blue where it meets the spine.
  const blueEdge = readCover(cover(x => x < 0.3 ? [20, 40, 140] : [200, 30, 30]), 96, 144)
  assert.equal(blueEdge.colors.background, 'rgb(20, 40, 140)')
  assert.deepEqual([blueEdge.edge, blueEdge.top, blueEdge.bottom, blueEdge.art], ['plain', null, null, null])
  const banded = readCover(cover((_, y) => y < 0.25 ? [200, 30, 30] : [245, 240, 230]), 96, 144)
  assert.equal(banded.top.color, 'rgb(200, 30, 30)')
  assert.ok(Math.abs(banded.top.size - 0.25) < 0.02)
  assert.equal(banded.bottom, null)
  assert.equal(spineDesign('/a.epub', banded).style, 'edge')
})

test('a picture runs on round the spine, or lends it a detail', () => {
  const full = readCover(cover(scene), 96, 144)
  assert.deepEqual([full.edge, full.frame], ['picture', 0])
  assert.equal(spineDesign('/a.epub', full).style, 'wrap')
  const framed = readCover(cover((x, y) => x < 0.04 || x > 0.96 || y < 0.03 || y > 0.97 ? [255, 255, 255] : scene(x, y)), 96, 144)
  assert.ok(framed.frame > 0.03 && framed.frame < 0.08, String(framed.frame))
  // Set on a plain ground, the detail comes from inside the picture.
  const set = readCover(cover((x, y) => x > 0.2 && x < 0.9 && y > 0.4 && y < 0.9 ? scene(x, y) : [30, 60, 50]), 96, 144)
  assert.equal(set.edge, 'plain')
  assert.equal(set.colors.background, 'rgb(30, 60, 50)')
  assert.ok(set.art.x >= 0.19 && set.art.y >= 0.39 && set.art.x + set.art.width <= 0.91 && set.art.y + set.art.height <= 0.91, JSON.stringify(set.art))
})

test('books without a picture still differ, each always in the same way', () => {
  const designs = Array.from({ length: 60 }, (_, i) => spineDesign(`/books/${i}.epub`, null))
  assert.deepEqual(designs[3], spineDesign('/books/3.epub', null))
  assert.deepEqual([...new Set(designs.map(design => design.style))].sort(), ['band', 'classic', 'label', 'plain'])
  assert.ok(new Set(designs.map(design => JSON.stringify(design))).size > 30)
})
