// After npm run build:
// node tests/build-smoke.mjs tests/epub-3d-marks.smoke.ts .tmp/epub-3d-marks.cjs
// node_modules/.bin/electron .tmp/epub-3d-marks.cjs
// The 3D view of an EPUB: the book opens from its cover (a key ends that), words are highlighted
// from the menu and with the pen, highlights are shared with the 2D view, search finds words over
// line breaks, and a page's corner lifts under the pointer.
import { app, BrowserWindow, dialog } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-3d-marks-'))
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'profile'))
const file = path.join(fixture, 'marks.epub')
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
const xhtml = (body: string) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Marks</title></head><body>${body}</body></html>`
const filler = (count: number) => Array.from({ length: count }, (_, i) => `<p>Filler paragraph ${i} about the slow work of naming barnacles, one specimen at a time, in Down House.</p>`).join('')

app.whenReady().then(async () => {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  zip.file('OEBPS/package.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">marks-3d-test</dc:identifier><dc:title>Marks 3D test</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="Text/chapter1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="Text/chapter2.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`)
  zip.file('OEBPS/nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="Text/chapter1.xhtml">Barnacles</a></li><li><a href="Text/chapter2.xhtml">Next</a></li></ol></nav>'))
  zip.file('OEBPS/Text/chapter1.xhtml', xhtml(`<h1>Barnacles</h1><p>Darwin described <i>Cryptophialus minutus</i>, a tiny burrowing barnacle, in his monograph.</p><p>벤야민은 마르크스가 경제와 문화 사이의 인과관계를 밝혔지만 문화 속에 표현된 경제의 실타래는 탐구하지 못했다고 썼다. 그 실타래는 경제적 토대의 상부구조나 반영이 아니라 하나의 경험이었다.</p>${filler(60)}`))
  zip.file('OEBPS/Text/chapter2.xhtml', xhtml(`<h1>Next</h1>${filler(12)}<p>The reader’s zygote is only here.</p>`))
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const { registerIpcHandlers } = require('../src/main/ipc-handlers')
  registerIpcHandlers()
  const win = new BrowserWindow({ show: true, width: 1400, height: 900, webPreferences: {
    preload: path.resolve('out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: false
  } })
  const run = (code: string) => win.webContents.executeJavaScript(code)
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const wait = async (code: string, label = code) => {
    for (let i = 0; i < 300; i++) {
      if (await run(code)) return
      await pause(50)
    }
    throw new Error('Timed out: ' + label)
  }
  const shot = async (name: string) => fs.writeFileSync(path.resolve(`.tmp/${name}.png`), (await win.webContents.capturePage()).toPNG())
  const press = (keyCode: string) => win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
  type Spot = { x: number; y: number }
  const mouse = (type: 'mouseDown' | 'mouseMove' | 'mouseUp', { x, y }: Spot, held = false) =>
    win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), clickCount: 1, ...(type !== 'mouseMove' || held ? { button: 'left' } : {}), ...(held ? { modifiers: ['leftButtonDown'] } : {}) } as Electron.MouseInputEvent)
  const drag = async (from: Spot, to: Spot) => {
    mouse('mouseMove', from)
    mouse('mouseDown', from)
    for (let i = 1; i <= 8; i++) {
      mouse('mouseMove', { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 }, true)
      await pause(30)
    }
    mouse('mouseUp', to)
  }
  const tap = async (spot: Spot) => { mouse('mouseMove', spot); mouse('mouseDown', spot); mouse('mouseUp', spot); await pause(200) }
  /** Screen points in the first and the last character of some words of chapter one. */
  const ends = (words: string): Promise<{ from: Spot; to: Spot }> => run(`(() => {
    const adapter = window.__mdReader3dAdapter, stage = window.__mdReader3dStage
    const start = adapter.getSpineTextIndex(0).text.indexOf(${JSON.stringify(words.replace(/\s/g, ''))})
    const rects = [...adapter.getRangeRects(0, start, start + ${words.replace(/\s/g, '').length})].flatMap(([page, list]) => list.map(r => ({ page, ...r })))
    const at = (r, x) => stage.pagePointToClient(r.page, x / 640, 1 - (r.y + r.height / 2) / 910)
    const last = rects[rects.length - 1]
    return { from: at(rects[0], rects[0].x + 2), to: at(last, last.x + last.width - 2) }
  })()`)
  const ink = (style: string): Promise<number> => run(`[...window.__mdReader3dAdapter.inkByPage.values()].flat().filter(r => r.style === ${JSON.stringify(style)}).length`)
  const saved = (): Promise<Array<{ text: string; style: string; cfiRange: string }>> =>
    run(`window.api.file.getRecentCover(${JSON.stringify(file)}).then(({ documentId }) => window.api.epub.listAnnotations({ documentId, fileName: 'marks.epub' }))`)
  const menuClick = (label: string) => run(`Array.from(document.querySelectorAll('[data-selection-menu] button')).find(b => b.textContent.trim() === ${JSON.stringify(label)} || b.title === ${JSON.stringify(label)}).click()`)
  const click = (label: string) => run(`Array.from(document.querySelectorAll('.epub-view-controls button')).find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`)

  try {
    await win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
    await wait(`!!document.querySelector('button[title="Open File (⌘O)"]')`)
    await run(`document.querySelector('button[title="Open File (⌘O)"]').click()`)
    await wait(`!!document.querySelector('iframe')`, 'chapter rendered')
    win.focus()
    await pause(1000)
    press('Escape') // the coach's questions
    await pause(300)

    // 1. The first time, the book lies closed and opens; a key ends that without turning a page.
    await click('3D')
    await wait(`!!window.__mdReader3dStage?.opening`, 'the book is closed')
    await wait(`window.__mdReader3dStage?.opening?.time != null`, 'the cover opens')
    await shot('3d-opening')
    press('Right')
    await wait(`!window.__mdReader3dStage.isOpening()`, 'opened')
    await pause(400)
    assert.equal(await run(`window.__mdReader3dStage.getCurrentPageIndex()`), 0, 'the key only ended the opening')

    // 2. A highlight from the menu.
    const latin = await ends('Cryptophialus minutus')
    await drag(latin.from, latin.to)
    await wait(`!!document.querySelector('[data-selection-menu]')`, 'selection menu')
    await menuClick('Highlight')
    await pause(100)
    await menuClick('Yellow highlight')
    await pause(300)
    assert.equal(await ink('yellow'), 1, 'the highlight is drawn')
    assert.deepEqual((await saved()).map(({ text }) => text), ['Cryptophialus minutus'], 'the highlight is saved')

    // 3. The pen (H): a drag from inside one word to inside another inks both, without a menu.
    press('H')
    await wait(`!!document.querySelector('.pen-colors')`, 'pen colours')
    await run(`document.querySelector('.pen-colors [aria-label="분홍"]').click()`)
    const korean = await ends('르크스가 경제와 문')
    await drag(korean.from, korean.to)
    await shot('3d-pen')
    await wait(`[...window.__mdReader3dAdapter.inkByPage.values()].flat().some(r => r.style === 'pink')`, 'pen highlight')
    await pause(300)
    assert.equal(await run(`!!document.querySelector('[data-selection-menu]')`), false, 'no menu with the pen')
    assert.deepEqual((await saved()).map(({ text, style }) => `${style}: ${text}`).sort(), ['pink: 마르크스가 경제와 문화', 'yellow: Cryptophialus minutus'], 'whole words are kept')

    // A click with the pen marks a word; beside the text it does nothing.
    await tap((await ends('burrowing')).from)
    await pause(300)
    assert.ok((await saved()).some(({ text }) => text === 'burrowing'), 'a clicked word is marked')
    await tap(await run(`window.__mdReader3dStage.pagePointToClient(1, 0.97, 0.5)`))
    await pause(700)
    assert.equal(await run(`window.__mdReader3dStage.getCurrentPageIndex()`), 0, 'no page is turned with the pen')
    press('Escape')
    await wait(`!document.querySelector('.pen-colors')`, 'pen put down')

    // 4. A click on a highlight offers to delete it.
    await tap((await ends('burrowing')).to)
    await wait(`!!document.querySelector('.epub-annotation-menu')`, 'highlight menu')
    await menuClick('Delete')
    await pause(400)
    assert.ok(!(await saved()).some(({ text }) => text === 'burrowing'), 'the highlight is deleted')
    assert.equal(await ink('pink'), 1)

    // The eraser (E): a drag takes away the highlights it crosses, a click the one under it, and no page turns.
    press('E')
    await wait(`document.querySelector('.epub-view-controls [aria-pressed="true"]')?.textContent === '지우개'`, 'eraser in hand')
    const before = await saved()
    await tap((await ends('monograph')).from)
    await pause(300)
    assert.deepEqual(await saved(), before, 'beside a highlight nothing is erased')
    const first = await ends('Cryptophialus')
    await drag({ x: first.from.x + 30, y: first.from.y - 40 }, { x: first.from.x + 30, y: first.from.y + 12 })
    await shot('3d-eraser')
    await pause(300)
    assert.deepEqual((await saved()).map(({ style }) => style), ['pink'], 'only the crossed highlight is erased')
    assert.equal(await ink('yellow'), 0, 'and it is gone from the page')
    await tap(korean.from)
    await pause(300)
    assert.deepEqual(await saved(), [], 'a click erases too')
    assert.equal(await run(`window.__mdReader3dStage.getCurrentPageIndex()`), 0, 'no page is turned with the eraser')
    // Both are drawn again for the steps below.
    press('H')
    await wait(`!!document.querySelector('.pen-colors')`, 'the pen replaces the eraser')
    await drag(korean.from, korean.to)
    await pause(300)
    await drag(latin.from, latin.to)
    await pause(300)
    assert.equal((await saved()).length, 2, 'drawn again')
    press('Escape')
    await wait(`!document.querySelector('.pen-colors')`, 'pen put down again')

    // 5. Search: over line breaks, in Korean also with spaces the book does not have, and in another chapter.
    const search = async (query: string, count: string) => {
      await run(`(() => { const i = document.querySelector('.pdf-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(query)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
      await wait(`document.querySelector('.pdf-search [role="status"]').textContent === ${JSON.stringify(count)}`, `"${query}" found ${count}`)
    }
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] })
    await wait(`!!document.querySelector('.pdf-search input')`, 'search panel')
    await search('인과 관계를 밝혔지만 문화', '1 / 1')
    await search('down house', '1 / 72')
    await wait(`[...window.__mdReader3dAdapter.inkByPage.values()].flat().some(r => r.style === 'active-match')`, 'active match drawn')
    await shot('3d-search')
    await search("reader's zygote", '1 / 1')
    const zygote = await run(`(() => { const a = window.__mdReader3dAdapter; return a.getPageForCompactOffset(1, a.getSpineTextIndex(1).text.indexOf('zygote')) })()`)
    await pause(300)
    assert.equal(await run(`Math.floor(window.__mdReader3dStage.getCurrentPageIndex() / 2)`), Math.floor(zygote / 2), 'the match is shown')
    await run(`document.querySelector('.pdf-search [aria-label="검색 닫기"]').click()`)
    await pause(300)
    assert.equal(await ink('active-match'), 0, 'matches go with the search')

    // 6. The corner of a page lifts under the pointer; a click there turns the page.
    await run(`window.__mdReader3dStage.goToPage(2)`)
    await pause(800)
    const corner = await run(`window.__mdReader3dStage.pagePointToClient(3, 0.96, 0.03)`)
    mouse('mouseMove', { x: corner.x - 40, y: corner.y - 40 })
    mouse('mouseMove', corner)
    await wait(`window.__mdReader3dStage.turnAnimator.getPeekPage('right') === 3`, 'corner up')
    await pause(500)
    await shot('3d-corner')
    mouse('mouseDown', corner)
    mouse('mouseUp', corner)
    await pause(1200)
    assert.equal(await run(`window.__mdReader3dStage.getCurrentPageIndex()`), 4, 'the click turned the page')

    // 7. The 2D view shows the same highlights, and one made there is found in 3D.
    await run(`window.__mdReader3dStage.goToPage(0)`)
    await pause(900)
    await click('2D로')
    await wait(`!!document.querySelector('iframe')`, '2D')
    await wait(`document.querySelectorAll('.md-reader-epub-annotation rect').length >= 2`, 'highlights in 2D')
    await shot('3d-marks-in-2d')
    await click('3D')
    await wait(`!!window.__mdReader3dStage && document.querySelector('[data-book-status="ready"]') != null`, '3D again')
    assert.equal(await run(`window.__mdReader3dStage.isOpening()`), false, 'the second time the book is open')
    await wait(`[...window.__mdReader3dAdapter.inkByPage.values()].flat().length === 2`, 'highlights read back')
    console.log('epub 3D marks smoke passed')
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('3d-marks-failure').catch(() => undefined)
    app.exit(1)
  }
})
