// After npm run build:
// node tests/build-smoke.mjs tests/pdf-reader.smoke.ts .tmp/pdf-reader.cjs
// node_modules/.bin/electron .tmp/pdf-reader.cjs
// Opens a PDF in 2D (one and two pages, paged and scrolling, zoom, contents), goes to the 3D book
// and back on the same page, selects, highlights and searches text in both, and finds the place again after a restart. Korean text in a font the
// PDF does not carry must be drawn. PDF_SMOKE_FILE=<path> only opens that file and takes pictures.
import { app, BrowserWindow, clipboard, dialog } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { makePdf } from './helpers/make-pdf'

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-pdf-'))
app.commandLine.appendSwitch('force-prefers-reduced-motion') // 3D books are shown open at once
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'profile'))
const given = process.env.PDF_SMOKE_FILE
const file = given ?? path.join(fixture, 'sample_book.pdf')
if (!given) {
  const pages = Array.from({ length: 40 }, () => ({ width: 432, height: 648, korean: '한글 문장을 그린다' }))
  pages[5] = { width: 648, height: 432, korean: '한글 문장을 그린다' } // a wide page
  Object.assign(pages[7], { width: 648, height: 432, rotate: 90 }) // stored sideways, shown upright
  Object.assign(pages[14], { lines: ['이 문단은 줄이 끝나는 곳에서 독', '서라는 낱말이 둘로 나뉜다', 'A long word gets a hyphen-', 'ation at the end of a line'] })
  fs.writeFileSync(file, makePdf(pages, [['첫 장', 1], ['Chapter two', 10], ['Chapter three', 30]]))
}
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
fs.mkdirSync('.tmp', { recursive: true })

app.whenReady().then(async () => {
  const { registerIpcHandlers } = require('../src/main/ipc-handlers')
  registerIpcHandlers()
  const win = new BrowserWindow({ show: true, width: 1400, height: 900, webPreferences: {
    preload: path.resolve('out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: false
  } })
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) console.log('[renderer]', message.slice(0, 300)) })
  const run = (code: string) => win.webContents.executeJavaScript(code)
  const pause = (ms: number) => new Promise(r => setTimeout(r, ms))
  const wait = async (code: string, label = code) => {
    for (let i = 0; i < 200; i++) {
      if (await run(code)) return
      await pause(50)
    }
    await shot('failed')
    throw new Error('Timed out: ' + label)
  }
  const shot = async (name: string) => fs.writeFileSync(path.resolve(`.tmp/pdf-${name}.png`), (await win.webContents.capturePage()).toPNG())
  const press = (keyCode: string) => win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
  const click = (text: string) => run(`Array.from(document.querySelectorAll('.reading-stage button')).find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`)
  const footer = (text: string) => wait(`document.querySelector('.reading-footer-label')?.textContent.endsWith(${JSON.stringify(`· ${text}쪽`)})`, `footer shows ${text}`)
  const drawn = (page: number) => wait(`(() => { const p = document.querySelector('.pdf-page[data-page-number="${page}"]'); const i = p && [...p.querySelectorAll('img')]; return !!i?.length && i.every(x => x.complete && x.naturalWidth) })()`, `page ${page} drawn`).then(() => pause(150))
  /** Dark pixels in a part of a 2D page (fractions of its size). */
  const ink = async (page: number, x: number, y: number, width: number, height: number) => {
    const box = await run(`(() => { const r = document.querySelector('.pdf-page[data-page-number="${page}"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)
    const image = await win.webContents.capturePage({ x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y), width: Math.round(box.width * width), height: Math.round(box.height * height) })
    const pixels = image.toBitmap()
    let dark = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] < 300) dark++
    return dark
  }
  type Spot = { x: number; y: number }
  const mouse = (type: 'mouseDown' | 'mouseMove' | 'mouseUp', { x, y }: Spot, clickCount = 1) =>
    win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount, ...(type === 'mouseMove' && { modifiers: ['leftButtonDown'] }) })
  const drag = async (from: Spot, to: Spot) => {
    mouse('mouseDown', from)
    for (let i = 1; i <= 6; i++) { mouse('mouseMove', { x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6 }); await pause(30) }
    mouse('mouseUp', to)
  }
  const tap = (spot: Spot, clickCount = 1) => { mouse('mouseDown', spot, clickCount); mouse('mouseUp', spot, clickCount) }
  /** A spot on a 2D page, in points of a page 432 wide. */
  const spot2d = (page: number, x: number, y: number): Promise<Spot> => run(`(() => { const r = document.querySelector('.pdf-page[data-page-number="${page}"]').getBoundingClientRect(); return { x: r.x + r.width * ${x / 432}, y: r.y + r.height * ${y / 648} } })()`)
  const spot3d = (page: number, x: number, y: number): Promise<Spot> => run(`window.__mdReader3dStage.pagePointToClient(${page}, ${x / 432}, ${1 - y / 648})`)
  const menu = () => wait(`!!document.querySelector('.selection-floating-menu:not(.epub-annotation-menu)')`, 'selection menu')
  const noMenu = () => wait(`!document.querySelector('.selection-floating-menu')`, 'menus closed')
  const menuClick = (label: string) => run(`Array.from(document.querySelectorAll('.selection-floating-menu button')).find(b => b.textContent.trim() === ${JSON.stringify(label)} || b.title === ${JSON.stringify(label)}).click()`)
  const copied = async () => { await clipboard.clear(); await menuClick('Copy'); for (let i = 0; i < 40 && !(await clipboard.readText()); i++) await pause(50); return clipboard.readText() }
  const searchFor = async (query: string, count: string) => {
    if (!(await run(`!!document.querySelector('.pdf-search')`))) win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] })
    await wait(`document.activeElement?.closest('.pdf-search') != null`, 'search box focused')
    await run(`(() => { const i = document.querySelector('.pdf-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(query)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await wait(`document.querySelector('.pdf-search [role="status"]').textContent === ${JSON.stringify(count)}`, `"${query}" found ${count}`)
  }
  const stagePage = () => run('window.__mdReader3dStage.getCurrentPageIndex()')
  const start = async () => {
    await win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
    await wait(`!!document.querySelector('button[title="Open File (⌘O)"]')`)
    await run(`document.querySelector('button[title="Open File (⌘O)"]').click()`)
    win.focus()
  }

  try {
    const opened = Date.now()
    await start()
    await drawn(1)
    console.log(`first page after ${Date.now() - opened} ms`)
    await shot('2d')
    if (given) {
      const count = Number(await run(`document.querySelector('.pdf-page-input span').textContent.replace(/\\D/g, '')`))
      await click('3D')
      await wait('!!window.__mdReader3dStage')
      for (const [name, page] of [['start', 1], ['middle', Math.ceil(count / 2)], ['end', count]] as const) {
        await run(`window.__mdReader3dStage.goToPage(${page})`)
        await pause(1500)
        await shot(`3d-${name}`)
      }
      app.exit(0)
      return
    }

    await footer('1 / 40')
    assert.ok(await ink(1, 0.12, 0.2, 0.6, 0.06) > 100, 'Korean text without an embedded font is drawn')

    press('Right'); await footer('2 / 40')
    press('Left'); await footer('1 / 40')
    await run(`document.querySelector('[data-toc-toggle]').click()`)
    await wait(`document.querySelectorAll('.reading-toc-panel .p-3 button').length === 3`, 'contents')
    await run(`document.querySelectorAll('.reading-toc-panel .p-3 button')[1].click()`)
    await footer('10 / 40')
    await drawn(10)
    await wait(`document.querySelector('.reading-location-title').textContent === 'Chapter two'`, 'section title')
    await shot('contents')
    await run(`document.querySelector('[data-toc-toggle]').click()`)

    // Rotated and wide pages are drawn whole and upright.
    for (const page of [8, 6]) {
      while (!(await run(`document.querySelector('.reading-footer-label').textContent.endsWith('· ${page} / 40쪽')`))) { press('Left'); await pause(60) }
      await drawn(page)
      await shot(`page-${page}`)
    }

    // Two pages, as in a printed book: 6 faces 7.
    await click('2쪽')
    await footer('6–7 / 40')
    await drawn(7)
    await shot('two-pages')
    press('Right'); await footer('8–9 / 40')
    await click('1쪽'); await footer('8 / 40')

    // Scrolling keeps the page, and zoom applies.
    await click('스크롤')
    await wait(`!!document.querySelector('.pdf-continuous-viewport .pdf-page[data-page-number="8"]')`, 'scrolling view')
    await pause(700)
    await footer('8 / 40')
    await shot('scroll')
    await run(`document.querySelector('.pdf-continuous-viewport').scrollBy(0, document.querySelector('.pdf-page').getBoundingClientRect().height * 2)`)
    await footer('10 / 40')
    const before = await run(`parseInt(document.querySelector('.pdf-zoom-level').textContent)`)
    await run(`document.querySelector('[aria-label="축소"]').click()`)
    await wait(`parseInt(document.querySelector('.pdf-zoom-level').textContent) < ${before}`, 'zoomed out')
    await click('넘기기')
    await pause(700)
    const page = Number((await run(`document.querySelector('.pdf-page-input input').value`)))
    assert.ok(page >= 9 && page <= 11, `about the same page after zooming and changing the layout, not ${page}`)

    // 3D opens at the page, turns two at a time, and 2D follows.
    await click('3D')
    await wait('!!window.__mdReader3dStage')
    await wait(`window.__mdReader3dStage.getCurrentPageIndex() === ${page}`, '3D opens at the same page')
    // The coach asks once for each book how to help; this test reads without it.
    const intake = `Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent.trim() === '지금은 그냥 읽을게요')`
    await wait(`!!${intake}`, 'coach intake')
    await run(`${intake}.click()`)
    await wait(`!document.querySelector('[role="dialog"]')`, 'coach intake closed')
    await run(`window.__mdReader3dStage.goToPage(1)`)
    await footer('1 / 40')
    await pause(1500)
    await shot('3d-first')
    assert.deepEqual(await run('window.__mdReader3dStage.getDisplayedPages()'), [0, 1], 'page 1 lies on the right')
    press('Right'); await footer('2–3 / 40')
    await run(`window.__mdReader3dStage.goToPage(6)`)
    await footer('6–7 / 40')
    await pause(1500)
    await shot('3d-wide')
    await run(`window.__mdReader3dStage.goToPage(20)`)
    await footer('20–21 / 40')
    assert.equal(await stagePage(), 20)
    await wait(`document.querySelector('.reading-location-title').textContent === 'Chapter two'`, 'section title in 3D')
    await click('2D로')
    await footer('20 / 40')
    await drawn(20)
    await pause(800) // the position is saved a moment after the last turn

    // Search: all pages, words broken over two lines, and the page is turned to the match.
    await searchFor('그린다', '20 / 40')
    await searchFor('독서', '1 / 1')
    await footer('15 / 40')
    await wait(`document.querySelectorAll('[data-mark="active-match"]').length === 2`, 'both halves marked')
    await searchFor('hyphenation', '1 / 1')
    await searchFor('한글 문장', '15 / 40')
    press('Return'); await footer('16 / 40')
    await drawn(16)
    await shot('search')
    press('Escape'); await wait(`!document.querySelector('.pdf-search') && !document.querySelector('[data-mark]')`, 'search closed')

    // Select by dragging over two lines, copy, highlight, delete.
    await run(`document.querySelector('.pdf-page-input input').focus()`)
    press('Escape')
    press('Left'); await footer('15 / 40')
    await drawn(15)
    await drag(await spot2d(15, 62, 214), await spot2d(15, 420, 241))
    await menu()
    await shot('selection')
    assert.equal(await copied(), '이 문단은 줄이 끝나는 곳에서 독 서라는 낱말이 둘로 나뉜다')
    await noMenu()
    tap(await spot2d(15, 80, 85)); tap(await spot2d(15, 80, 85), 2)
    await menu()
    assert.equal(await copied(), 'Page', 'a double click selects the word')
    await drag(await spot2d(15, 62, 214), await spot2d(15, 200, 214))
    await menu()
    await menuClick('Highlight'); await wait(`!!document.querySelector('[title="Green highlight"]')`)
    await menuClick('Green highlight')
    await wait(`document.querySelectorAll('[data-mark="green"]').length === 1 && !document.querySelector('[data-mark="selection"]')`, 'highlighted')

    // A page stored sideways: the text runs down the page.
    await run(`document.querySelector('[data-toc-toggle]').click()`)
    for (let page = 14; page >= 8; page--) { press('Left'); await footer(`${page} / 40`) }
    await run(`document.querySelector('[data-toc-toggle]').click()`)
    await drawn(8)
    await drag(await spot2d(8, 352, 64), await spot2d(8, 352, 170))
    await menu()
    await shot('sideways-selection')
    assert.equal(await copied(), 'Page 8')

    // The same in 3D, where the highlight made in 2D is drawn too.
    await click('3D')
    await wait('!!window.__mdReader3dStage && window.__mdReader3dStage.getCurrentPageIndex() === 8', '3D at page 8')
    await pause(1500)
    await drag(await spot3d(8, 352, 64), await spot3d(8, 352, 170))
    await menu()
    await shot('3d-sideways')
    assert.equal(await copied(), 'Page 8', 'a sideways page in 3D')
    await searchFor('독서', '1 / 1')
    await footer('14–15 / 40')
    await pause(2000)
    await shot('3d-search')
    press('Escape'); await wait(`!document.querySelector('.pdf-search')`)
    await drag(await spot3d(15, 62, 241), await spot3d(15, 420, 241))
    await menu()
    await pause(500)
    await shot('3d-selection')
    assert.equal(await copied(), '서라는 낱말이 둘로 나뉜다')
    await noMenu()
    tap(await spot3d(15, 100, 214))
    await wait(`!!document.querySelector('.epub-annotation-menu')`, 'highlight menu in 3D')
    assert.deepEqual(await run('window.__mdReader3dStage.getDisplayedPages()'), [14, 15], 'the tap did not turn the page')
    await menuClick('Delete highlight')
    await noMenu()
    await drag(await spot3d(15, 62, 268), await spot3d(15, 200, 268))
    await menu()
    press('U'); await noMenu()
    await pause(700)
    await shot('3d-underline')
    await run(`window.__mdReader3dStage.goToPage(20)`)
    await footer('20–21 / 40')
    await click('2D로')
    await footer('20 / 40')
    await pause(800)

    // After a restart the PDF opens where it was left.
    await start()
    await footer('20 / 40')
    await drawn(20)
    await searchFor('독서', '1 / 1')
    await footer('15 / 40')
    await wait(`document.querySelectorAll('[data-mark="red-underline"]').length === 1 && !document.querySelector('[data-mark="green"]')`, 'the underline was kept, the deleted highlight not')
    press('Escape'); await wait(`!document.querySelector('.pdf-search')`)

    // Scrolling and enlarged: a selection over two pages, and a match brought into view.
    await click('스크롤')
    await pause(900)
    await footer('15 / 40')
    await run(`(() => { const p = document.querySelector('.pdf-page[data-page-number="16"]').getBoundingClientRect(), v = document.querySelector('.pdf-continuous-viewport'); v.scrollBy(0, p.top - v.getBoundingClientRect().top - v.clientHeight + 160) })()`)
    await drawn(15); await drawn(16)
    await drag(await spot2d(15, 62, 600), await spot2d(16, 200, 85))
    await menu()
    await shot('scroll-selection')
    assert.equal(await copied(), 'ation at the end of a line Page 16', 'a selection over two pages')
    for (let i = 0; i < 6; i++) await run(`document.querySelector('[aria-label="확대"]').click()`)
    await searchFor('Page 30', '1 / 1')
    await wait(`(() => { const m = document.querySelector('[data-mark="active-match"]')?.getBoundingClientRect(), v = document.querySelector('.pdf-surface').getBoundingClientRect(); return !!m && m.top >= v.top && m.bottom <= v.bottom && m.left >= v.left && m.right <= v.right })()`, 'the match is in view')
    await shot('scroll-search')
    press('Escape'); await wait(`!document.querySelector('.pdf-search')`)

    // Dark: the room goes dark, the printed page stays readable.
    await run(`document.querySelector('[aria-label="읽기 감각 조정"]').click()`)
    await click('심야')
    await run(`document.querySelector('.reading-senses-backdrop').click()`)
    await pause(300)
    await shot('dark')
    await click('3D')
    await pause(2500)
    await shot('dark-3d')

    // The highlighter pen: a drag from inside a word to inside another keeps both, without a menu.
    await run(`window.__mdReader3dStage.goToPage(15)`)
    const marked = (style: string) => wait(`!!window.__mdReader3dStage.textureCache.doc.marks.get(15)?.some(m => m.style === '${style}')`, `${style} on page 15`)
    await marked('red-underline')
    press('H')
    await wait(`!!document.querySelector('.pen-colors')`, 'pen in hand')
    await drag(await spot3d(15, 80, 241), await spot3d(15, 110, 241))
    await pause(1500)
    await shot('dark-3d-pen')
    assert.equal(await run(`!!document.querySelector('.selection-floating-menu')`), false, 'no menu with the pen')
    await marked('yellow')
    press('E')
    await pause(200)
    await drag(await spot3d(15, 95, 225), await spot3d(15, 95, 250))
    await wait(`!window.__mdReader3dStage.textureCache.doc.marks.get(15)?.some(m => m.style === 'yellow')`, 'erased')
    await shot('dark-3d-eraser')
    console.log('PDF reader smoke passed')
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('failed').catch(() => undefined)
    app.exit(1)
  }
})
