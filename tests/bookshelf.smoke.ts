// After npm run build:
// node tests/build-smoke.mjs tests/bookshelf.smoke.ts .tmp/bookshelf.cjs
// node_modules/.bin/electron .tmp/bookshelf.cjs
// The home screen is a bookcase: recent books show their covers, the rest their spines. A chosen
// book is shown in the sidebar with its introduction first, and reading it opens the 3D view. Pictures in .tmp/.
import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeEpub } from './helpers/make-epub'
import { makePdf } from './helpers/make-pdf'

if (process.env.SMOKE_SCALE) app.commandLine.appendSwitch('force-device-scale-factor', process.env.SMOKE_SCALE)
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-shelf-'))
app.commandLine.appendSwitch('force-prefers-reduced-motion') // 3D books are shown open at once
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'books'))
const write = (name: string, bytes: Buffer) => { const file = path.join(fixture, 'books', name); fs.writeFileSync(file, bytes); return file }
const line = '책을 읽는다는 것은 다른 사람의 시간을 잠시 빌려 사는 일이며, 그 시간은 우리가 책을 덮은 뒤에도 한동안 우리 곁에 남아 천천히 흐른다. '
const titles: Array<[string, string, number]> = [
  ['시간 속에서 살기 — 앙리 베르그손의 철학 · 한국어 축약판', 'Barry Allen', 260], ['Living and Dying with Marcel Proust — 한국어 축약판', 'Christopher Prendergast', 310],
  ['Electric Brain — 한국어 축약해설판', 'R. Douglas Fields,', 420], ['Marcel Proust — 한국어 해석축약판', 'Joshua Landy', 120], ['The World According to Proust · 한국어 축약판', 'Joshua Landy', 150],
  ['메를로퐁티 · 한국어 해설 축약판', 'Taylor Carman', 330], ['앙리 푸앵카레 · 과학적 전기 — 한국어 축약판', 'Jeremy Gray', 700], ['들뢰즈 베르그손 메를로퐁티: 한국어 축약판', 'Dorothea E. Olkowski', 220],
  ['Merleau-Ponty — 한국어 축약판', 'Eric Matthews', 180], ['베르그손 한국어 축약판', 'Mark Sinclair', 380], ['Herald of a Restless World', 'Emily Herring;', 350], ['불가능한 바다의 파동', 'Matt Strassler', 450],
  ['Knife-Woman — 한국어 축약 교정본', 'Marie-Laure Bernadac', 520], ['바이마르: 파국의 벼랑에서', 'Katja Hoyer', 480], ['오토 딕스의 삶과 예술', 'Eva Karcher', 90], ['바이마르 문화 — 한국어 축약판', 'Peter Gay', 240], ['Otto Dix in Detail', 'James A. van Dyke', 300], ['발터 벤야민', 'Eli Zaretsky', 130]
]
const palettes: Array<[[number, number, number], [number, number, number]]> = [[[222, 160, 60], [28, 30, 38]], [[236, 232, 222], [150, 40, 30]], [[150, 200, 222], [200, 60, 90]], [[70, 60, 160], [230, 220, 240]], [[96, 152, 232], [232, 232, 70]], [[70, 70, 74], [170, 140, 50]], [[245, 245, 243], [60, 60, 64]], [[44, 36, 58], [220, 200, 70]], [[84, 160, 184], [20, 40, 50]], [[110, 98, 94], [20, 18, 18]], [[92, 172, 164], [234, 226, 70]], [[22, 48, 92], [240, 232, 210]], [[30, 26, 22], [110, 150, 210]], [[120, 118, 116], [190, 50, 36]], [[120, 34, 24], [222, 216, 200]], [[96, 104, 52], [240, 236, 226]], [[78, 96, 110], [230, 190, 80]], [[88, 60, 150], [90, 180, 150]]]
const books = titles.map(([title, author, pages], i) => write(`book-${i}.epub`, makeEpub({
  title, author, description: i === 1 ? '<p>프루스트를 <b>삶과 죽음</b>의 작가로 읽는다.</p><p>둘째 문단.</p>' : undefined,
  paragraphs: Array.from({ length: Math.round(pages * 600 / (line.length * 6)) }, () => line.repeat(6).trim()),
  cover: i === 14 ? undefined : { background: palettes[i][0], accent: palettes[i][1], aspect: 0.62 + (i % 4) * 0.04, picture: i === 6 ? 'full' : i === 9 ? 'lower' : undefined }
})))
const pdf = write('proust_guidebook.pdf', makePdf([{ width: 420, height: 640, korean: '마들렌에서' }, { width: 420, height: 640 }, { width: 420, height: 640 }], [['첫 장', 1]]))
const gone = path.join(fixture, 'books', '사라진 책.epub')
const files = [pdf, ...books.slice(0, 12), gone, ...books.slice(12)]

app.whenReady().then(async () => {
  require('../src/main/ipc-handlers').registerIpcHandlers()
  const { addRecentFile } = require('../src/main/file-service')
  for (const file of [...files].reverse()) await addRecentFile(file)
  const win = new BrowserWindow({ show: true, width: 1454, height: 1000, webPreferences: { preload: path.resolve('out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } })
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3 && !/net::|Failed to load resource/.test(message)) console.log('[window]', message) })
  const run = (code: string) => win.webContents.executeJavaScript(code)
  const pause = (ms: number) => new Promise(r => setTimeout(r, ms))
  const wait = async (code: string, label: string, tries = 300) => { for (let i = 0; i < tries; i++) { if (await run(code)) return; await pause(50) } throw new Error('Timed out: ' + label) }
  /** Without a graphics card, animations can take longer than they are told to: ask until they are there. */
  const settled = async <T>(read: () => Promise<T>, done: (value: T) => boolean) => { let value = await read(); for (let i = 0; i < 60 && !done(value); i++) { await pause(50); value = await read() } return value }
  const card = (file: string) => `document.querySelector('.book-card[data-path=${JSON.stringify(file)}]')`
  const pick = async (file: string) => { await run(`${card(file)}.querySelector('.book-open').click()`); await wait(`${card(file)}.dataset.out === ''`, 'the book is taken out') }
  const read = () => run(`document.querySelector('.detail-read').click()`)
  const shot = async (name: string) => fs.writeFileSync(path.resolve(`.tmp/bookshelf-${name}.png`), (await win.webContents.capturePage()).toPNG())
  const menu = async (label: string) => {
    await run(`document.querySelector('[aria-label="다른 작업"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`)
    await wait(`!!document.querySelector('[role=menuitem]')`, 'menu')
    await run(`[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent === ${JSON.stringify(label)}).click()`)
  }
  fs.mkdirSync('.tmp', { recursive: true })
  try {
    await win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
    await run(`localStorage.setItem('md-reader-layout', JSON.stringify({ state: { showChat: true }, version: 1 })); location.reload()`).catch(() => undefined)
    await wait(`document.querySelectorAll('.book-card').length === ${files.length}`, 'all books')
    await wait(`(() => { const spine = ${card(books[17])}?.querySelector('.spine-face'); return !!spine && (getComputedStyle(spine).getPropertyValue('--spine-bg').match(/\\d+/g) ?? []).every((v, i) => Math.abs(v - [88, 60, 150][i]) < 8) })()`, 'the last spine takes its cover\'s colour')
    await wait(`!!${card(pdf)}.querySelector('img')`, 'the PDF has a cover')

    // Recent books face the reader; the rest are spines that hold their titles.
    const facing = await run(`document.querySelectorAll('.shelf:first-of-type .book-card').length`)
    assert.ok(facing >= 4 && facing <= 6, String(facing))
    assert.deepEqual(await run(`[...document.querySelectorAll('.shelf:first-of-type .book-card')].map(c => c.dataset.path)`), files.slice(0, facing))
    assert.ok(await run(`[...document.querySelectorAll('.shelf:not(:first-of-type) .book-card')].every(c => c.querySelector('.spine-face'))`))
    assert.ok(await run(`(${card(books[6])}.offsetWidth) > (${card(books[8])}.offsetWidth)`), 'a longer book is thicker')
    assert.deepEqual(await run(`[...document.querySelectorAll('.spine-title')].filter(t => t.scrollHeight > t.clientHeight + 2 || t.scrollWidth > t.clientWidth + 2).map(t => t.textContent)`), [], 'every title fits its spine')
    await wait(`${card(gone)}.dataset.status === 'missing'`, 'the lost book is marked')
    // The sidebar belongs to the books: it shows the one read last, and the assistant is away.
    assert.equal(await run(`document.querySelector('.detail-title').textContent`), await run(`${card(pdf)}.querySelector('.book-open').title.split('\\n')[0]`))
    assert.ok(await run(`!document.querySelector('[data-out]') && document.querySelector('textarea').offsetParent === null && !document.querySelector('[title^="Toggle Chat"]')`), 'no assistant on the shelf')
    assert.ok(await run(`[...document.querySelectorAll('.shelf-books .spine-title')].every(t => parseFloat(getComputedStyle(t).fontSize) >= 13)`))
    // A spine takes after its cover: a picture runs on round the binding, a plain cover gives its colour.
    await wait(`!!${card(books[6])}.querySelector('.spine-wrap')`, 'the picture runs on round the spine')
    assert.ok(await run(`getComputedStyle(${card(books[6])}.querySelector('.spine-wrap')).backgroundImage.includes('data:image/jpeg')`))
    assert.ok(await run(`!${card(books[8])}.querySelector('.spine-wrap, .spine-art')`), 'no picture on a cover of flat colour')
    // Facing the reader or spine out, books are of one size.
    assert.ok(await run(`Math.abs(Math.max(...[...document.querySelectorAll('[data-pose=cover]')].map(c => c.getBoundingClientRect().height)) - Math.max(...[...document.querySelectorAll('[data-pose=upright]')].map(c => c.getBoundingClientRect().height))) < 40`))
    await pause(400); await shot('home')

    // A book under the pointer moves out of its row and its neighbour a little; both go back.
    const lift = (file: string) => run(`new DOMMatrix(getComputedStyle(${card(file)}.querySelector('.book-open')).transform).f`)
    const at = await run(`(() => { const r = ${card(books[8])}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 3) } })()`)
    win.webContents.sendInputEvent({ type: 'mouseMove', ...at })
    await pause(700)
    const lifts = async () => { win.webContents.sendInputEvent({ type: 'mouseMove', ...at }); return [await lift(books[8]), await lift(books[7]), await lift(books[6])] }
    assert.deepEqual(await settled(lifts, value => value.join() === '-9,-3,0'), [-9, -3, 0])
    assert.ok(await run(`document.elementFromPoint(${at.x}, ${at.y}).closest('.book-open') === ${card(books[8])}.querySelector('.book-open')`), 'its lower edge can still be clicked')
    await shot('hover')
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 400 })
    await pause(800)
    assert.equal(await lift(books[8]), 0)

    // The slider makes the whole shelf larger or smaller, without anything sticking out, and is remembered.
    const size = async (value: number) => {
      await run(`(() => { const e = document.querySelector('[aria-label="책 크기"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '${value}'); e.dispatchEvent(new Event('input', { bubbles: true })) })()`)
      await pause(250)
      assert.ok(await run(`[...document.querySelectorAll('.shelf-books')].every(s => s.scrollWidth <= s.clientWidth + 1) && document.querySelectorAll('.book-card').length === ${files.length}`), 'the shelf is whole at ' + value)
      return run(`${card(books[8])}.getBoundingClientRect().height`) as Promise<number>
    }
    const small = await size(0.5); await shot('small')
    const large = await size(1.2); await shot('large')
    assert.ok(Math.abs(large / small - 2.4) < 0.05, `${large} / ${small}`)
    assert.equal(await run(`JSON.parse(localStorage.getItem('md-reader-layout')).state.shelfScale`), 1.2)
    await size(0.8)

    // The lamp lights the shelf; the switch beside the settings is the same one, and it is remembered.
    const glow = () => run(`getComputedStyle(${card(books[8])}.querySelector('.book-open')).filter`)
    assert.equal(await run(`document.documentElement.dataset.lamp`), 'on')
    await run(`document.querySelector('.shelf-lamp').click()`); await pause(700)
    assert.equal(await run(`document.documentElement.dataset.lamp`), 'off')
    assert.match(await settled(glow, value => value.includes('brightness(0.44)')), /brightness\(0\.44\)/)
    assert.equal(await run(`JSON.parse(localStorage.getItem('md-reader-layout')).state.lampOn`), false)
    await shot('lamp-off')
    await run(`document.querySelector('.rail-lamp').click()`); await pause(700)
    assert.equal(await glow(), 'none')

    // Other orders keep every book, say on the plates what stands where, and are remembered.
    const order = async (name: string) => {
      await run(`[...document.querySelectorAll('.shelf-order button')].find(b => b.textContent === ${JSON.stringify(name)}).click()`)
      await pause(150)
      assert.equal(await run(`document.querySelectorAll('.book-card').length`), files.length, name)
      const whole = () => run(`[...document.querySelectorAll('.shelf-books')].every(s => s.scrollWidth <= s.clientWidth + 1)`)
      assert.ok(await settled(whole, Boolean), 'the shelf is whole by ' + name)
      await shot('by-' + name)
      return run(`[...document.querySelectorAll('.shelf-plate')].map(p => p.textContent)`) as Promise<string[]>
    }
    assert.match((await order('길이'))[0], /^\d+ – \d+쪽$/)
    // The book without a cover has a cloth colour that follows its path, which differs from run to run.
    assert.match((await order('색'))[0], /^(빨강|주황) – /)
    await order('저자')
    const titled = await order('제목')
    assert.match(titled[0], /^ㄷ/)
    assert.equal(await run(`JSON.parse(localStorage.getItem('md-reader-layout')).state.shelfOrder`), 'title')
    await order('최근')
    assert.deepEqual(await run(`[...document.querySelectorAll('.shelf:first-of-type .book-card')].map(c => c.dataset.path)`), files.slice(0, facing))

    // A book that has its own description.
    await pick(books[1])
    await wait(`document.querySelector('.detail-about').textContent === '프루스트를 삶과 죽음의 작가로 읽는다.둘째 문단.'`, 'description')
    await pause(700); await shot('detail')
    assert.equal(await run(`document.querySelector('.detail-read').textContent`), '읽기')
    assert.ok(await run(`!!document.querySelector('.home-workspace')`), 'choosing a book does not open it')
    assert.ok(await run(`!document.querySelector('[role=dialog]')`), 'no dialog')
    await run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await wait(`!document.querySelector('[data-out]')`, 'put back')
    // Another book can be picked while one is out, and its empty place takes it back.
    await pick(books[1]); await pick(books[8])
    assert.equal(await run(`document.querySelectorAll('[data-out]').length`), 1)
    await run(`${card(books[8])}.querySelector('.book-open').click()`)
    await wait(`!document.querySelector('[data-out]')`, 'put back by its place')

    // One without: how it begins, then an introduction by the AI, which is kept.
    await pick(books[10])
    await wait(`document.querySelector('.detail-about h3')?.textContent === '책의 첫머리'`, 'excerpt')
    await pause(150); await shot('detail-turning'); await pause(600); await shot('detail-spine')
    await run(`document.querySelector('.detail-intro').click()`)
    await wait(`document.querySelector('.detail-about h3')?.textContent === 'AI 소개'`, 'AI introduction')
    assert.ok((await run(`window.api.file.getRecentDetails(${JSON.stringify(books[10])})`)).intro)

    // Reading opens the 3D book, whatever view was used last.
    await read()
    await wait(`!!document.querySelector('.book-opening')`, 'the cover comes to the front')
    await pause(500); await shot('opening')
    await wait(`document.querySelector('[data-book-status]')?.dataset.bookStatus === 'ready'`, '3D book')
    await wait(`!document.querySelector('.book-opening')`, 'the cover is gone')
    assert.ok(await run(`!document.querySelector('.home-workspace') && document.querySelector('textarea').offsetParent !== null`), 'the assistant is back with an open book')
    await shot('reading')
    await run(`document.querySelector('[role=dialog] [data-slot="dialog-close"]')?.click()`)

    // Back on the shelf it is the most recent book; the PDF opens in 3D too, or in 2D from the menu.
    await run(`document.querySelector('[aria-label="홈"]').click()`)
    await wait(`document.querySelector('.book-card')?.dataset.path === ${JSON.stringify(books[10])}`, 'read book comes first')
    await pick(pdf); await read()
    await wait(`document.querySelector('.reader-layer:not([data-hidden]) [data-book-status]')?.dataset.bookStatus === 'ready' && !document.querySelector('.book-opening')`, 'PDF in 3D')
    await pause(900)
    await run(`document.querySelector('[role=dialog] [data-slot="dialog-close"]')?.click()`)
    await run(`document.querySelector('[aria-label="홈"]').click()`)
    await pick(pdf)
    await wait(`document.querySelector('.detail-progress')?.textContent.includes('3쪽 중')`, 'reading position')
    assert.equal(await run(`document.querySelector('.detail-read').textContent`), '이어 읽기')
    await run(`document.querySelector('.detail-intro').click()`)
    await wait(`document.querySelector('.detail-about h3')?.textContent === 'AI 소개'`, 'AI introduction of a PDF')
    await menu('2D로 읽기')
    await wait(`!document.querySelector('.home-workspace') && !document.querySelector('[data-book-status]')`, 'PDF in 2D')

    // The whole shelf, books included, offers to take a dragged file.
    await run(`document.querySelector('[aria-label="홈"]').click()`)
    await wait(`!!document.querySelector('.book-card')`, 'shelf')
    const spot = await run(`(() => { const r = ${card(books[0])}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    const dragEvent = (type: string, file: string) => run(`(() => { const data = new DataTransfer(); data.items.add(${file}); document.elementFromPoint(${spot.x}, ${spot.y}).dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: data })) })()`)
    await dragEvent('dragenter', `new File([''], 'cover.png', { type: 'image/png' })`); await pause(100)
    assert.ok(await run(`!document.querySelector('.shelf-drop')`), 'an image is for a cover')
    const file = `new File([''], 'book.epub')`
    await dragEvent('dragenter', file)
    await wait(`!!document.querySelector('.shelf-drop')`, 'the shelf offers to take the file')
    await pause(150); await shot('drop')
    // Only a file from outside the page has a path to open, so here the drop just ends.
    await dragEvent('drop', file)
    await wait(`!document.querySelector('.shelf-drop')`, 'the drop ends')

    // A lost book can only be taken off the shelf; search and narrow windows keep the shelf whole.
    await run(`document.querySelector('[aria-label="홈"]').click()`)
    await pick(gone)
    await wait(`document.querySelector('.detail-read').textContent === '서가에서 빼기'`, 'lost book')
    await read()
    await wait(`document.querySelectorAll('.book-card').length === ${files.length - 1}`, 'taken off')
    await run(`(() => { const e = document.querySelector('[aria-label="서가 검색"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, 'landy'); e.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await wait(`document.querySelectorAll('.book-card').length === 2`, 'search by author')
    await run(`(() => { const e = document.querySelector('[aria-label="서가 검색"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    for (const width of [1200, 900, 700]) {
      win.setSize(width, 900); await pause(300)
      assert.ok(await settled(() => run(`(() => { const w = document.querySelector('.home-workspace'); return w.scrollWidth <= w.clientWidth + 1 && [...document.querySelectorAll('.shelf-books')].every(s => s.scrollWidth <= s.clientWidth + 1) })()`), Boolean), 'nothing sticks out at ' + width)
      if (width === 900) await shot('narrow')
    }
    console.log('Bookshelf smoke passed')
    app.exit(0)
  } catch (error) { console.error(error); await shot('failure').catch(() => undefined); app.exit(1) }
}).finally(() => undefined)
