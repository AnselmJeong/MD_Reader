// After npm run build:
// node tests/build-smoke.mjs tests/epub-3d-selection.smoke.ts .tmp/epub-3d-selection.cjs
// node_modules/.bin/electron .tmp/epub-3d-selection.cjs
// The model call is replaced by tests/helpers/coach-model-mock.ts (see build-smoke.mjs).
// In the 3D view a drag over the printed text selects it and opens the selection menu: Ask AI puts
// the words in the chat composer, "코치 카드" makes a card that is underlined where the reader
// selected (not at an earlier match), and a tap with text selected only clears it.
import { app, BrowserWindow, dialog } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-3d-selection-'))
app.commandLine.appendSwitch('force-prefers-reduced-motion') // 3D books are shown open at once
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'profile'))
const file = path.join(fixture, 'selection.epub')
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
const xhtml = (body: string) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Coach</title></head><body>${body}</body></html>`
const filler = Array.from({ length: 40 }, (_, i) => `<p>Filler paragraph ${i} about the slow work of naming barnacles, one specimen at a time, in Down House.</p>`).join('')

app.whenReady().then(async () => {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  zip.file('OEBPS/package.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">selection-3d-test</dc:identifier><dc:title>Selection 3D test</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="Text/chapter1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="Text/chapter2.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`)
  zip.file('OEBPS/nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="Text/chapter1.xhtml">Barnacles</a></li><li><a href="Text/chapter2.xhtml">Next</a></li></ol></nav>'))
  zip.file('OEBPS/Text/chapter1.xhtml', xhtml(`<h1>Barnacles</h1><p>The genus <i>Cryptophialus minutus</i> is named here first.</p><p>Cryptophialus minutus again, before the place the reader selects.</p><p id="target">Darwin described <i>Cryptophialus minutus</i>, a tiny burrowing barnacle, in his monograph.</p><p>벤야민은 마르크스가 경제와 문화 사이의 인과관계를 밝혔지만 문화 속에 표현된 경제의 실타래는 탐구하지 못했다고 썼다. 그 실타래는 경제적 토대의 상부구조나 반영이 아니라 하나의 경험이었다.</p>${filler}`))
  zip.file('OEBPS/Text/chapter2.xhtml', xhtml('<h1>Next</h1><p>Another chapter.</p>'))
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const { registerIpcHandlers } = require('../src/main/ipc-handlers')
  registerIpcHandlers()
  const win = new BrowserWindow({ show: true, width: 1400, height: 900, webPreferences: {
    preload: path.resolve('out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: false
  } })
  const run = (code: string) => win.webContents.executeJavaScript(code)
  const wait = async (code: string, label = code) => {
    for (let i = 0; i < 300; i++) {
      if (await run(code)) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('Timed out: ' + label)
  }
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const shot = async (name: string) => fs.writeFileSync(path.resolve(`.tmp/${name}.png`), (await win.webContents.capturePage()).toPNG())
  const send = (type: 'mouseDown' | 'mouseUp' | 'mouseMove', x: number, y: number) =>
    win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) } as Electron.MouseInputEvent)
  // Screen points just inside the first and last character of the third "Cryptophialus minutus"
  // (the one in the target paragraph), worked out from the 3D layout.
  const targetPoints = () => run(`(() => {
    const adapter = window.__mdReader3dAdapter, stage = window.__mdReader3dStage
    const text = adapter.getSpineTextIndex(0).text
    const start = text.indexOf('Cryptophialusminutus', text.indexOf('Darwindescribed'))
    const end = start + 'Cryptophialusminutus'.length
    const rects = [...adapter.getRangeRects(0, start, end)].flatMap(([page, list]) => list.map(r => ({ page, ...r })))
    const first = rects[0], last = rects[rects.length - 1]
    const at = (page, x, y) => stage.pagePointToClient(page, x / 640, 1 - y / 910)
    return { start, end, rects, from: at(first.page, first.x + 2, first.y + first.height / 2), to: at(last.page, last.x + last.width - 2, last.y + last.height / 2) }
  })()`)
  const dragSelect = async () => {
    const { from, to } = await targetPoints()
    send('mouseMove', from.x, from.y)
    send('mouseDown', from.x, from.y)
    for (let i = 1; i <= 8; i++) {
      send('mouseMove', from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8)
      await pause(30)
    }
    send('mouseUp', to.x, to.y)
    await wait(`!!document.querySelector('[data-selection-menu]')`, 'selection menu')
    await pause(200)
  }
  const menuButtons = () => run(`Array.from(document.querySelectorAll('[data-selection-menu] button')).map(b => b.textContent.trim())`)
  const clickMenu = (label: string) => run(`Array.from(document.querySelectorAll('[data-selection-menu] button')).find(b => b.textContent.includes(${JSON.stringify(label)})).click()`)
  const pageLabel = () => run(`window.__mdReader3dStage.getCurrentPageIndex()`)

  try {
    await win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
    await wait(`!!document.querySelector('button[title="Open File (⌘O)"]')`)
    await run(`document.querySelector('button[title="Open File (⌘O)"]').click()`)
    await wait(`!!document.querySelector('iframe')`, 'chapter rendered')
    win.focus()
    await pause(1000)
    if (await run(`document.body.textContent.includes('이 책, 어떻게 도와 드릴까요?')`)) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      await wait(`!document.body.textContent.includes('이 책, 어떻게 도와 드릴까요?')`, 'intake closes')
    }
    await run(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '3D').click()`)
    await wait(`!!window.__mdReader3dAdapter && !!window.__mdReader3dStage`, '3D layout')
    await pause(2500)
    const before = await pageLabel()

    // 1. A drag over the words selects them and opens the menu.
    await dragSelect()
    await shot('3d-selection-menu')
    const buttons = await menuButtons()
    console.log('menu:', buttons.join(' | '))
    assert.ok(buttons.includes('Ask AI') && buttons.some(b => b.includes('코치 카드')) && buttons.includes('Highlight') && buttons.includes('Copy'), 'Ask AI, coach card, highlight and copy are offered')
    const painted = await run(`[...window.__mdReader3dAdapter.selectionByPage.values()].flat().length`)
    assert.ok(painted >= 1, 'the selection is drawn on the page')

    // 2. Ask AI puts exactly the selected words in the chat composer.
    await clickMenu('Ask AI')
    await wait(`!!document.querySelector('.composer-context span[title]')`, 'quote in composer')
    const quoted = await run(`document.querySelector('.composer-context span[title]').getAttribute('title')`)
    assert.equal(quoted, 'Cryptophialus minutus', 'the composer quotes the selection')
    assert.equal(await run(`!!document.querySelector('[data-selection-menu]')`), false, 'menu closes')
    assert.equal(await run(`[...window.__mdReader3dAdapter.selectionByPage.values()].flat().length`), 0, 'selection cleared')
    await shot('3d-selection-ask-ai')

    // 3. A tap with text selected clears it and does not turn the page.
    await dragSelect()
    const { from } = await targetPoints()
    send('mouseDown', from.x + 200, from.y)
    send('mouseUp', from.x + 200, from.y)
    await wait(`!document.querySelector('[data-selection-menu]')`, 'menu closes on tap')
    await pause(600)
    assert.equal(await pageLabel(), before, 'the tap did not turn the page')

    // 4. "코치 카드" makes a card, underlined at the selected place (the third match, not the first).
    await dragSelect()
    const target = await targetPoints()
    await clickMenu('코치 카드')
    await wait(`document.body.textContent.includes('크립토필리아')`, 'card shown')
    await pause(500)
    const marks = await run(`(() => { const a = window.__mdReader3dAdapter; return [0, 1, 2, 3].flatMap(p => a.getMarksForPage(p).map(m => ({ page: p, x: Math.round(m.x), y: Math.round(m.y) }))) })()`)
    console.log('marks:', JSON.stringify(marks), 'selection rects:', JSON.stringify(target.rects.map((r: { page: number; x: number; y: number }) => ({ page: r.page, x: Math.round(r.x), y: Math.round(r.y) }))))
    assert.ok(marks.length >= 1, 'the new card is underlined in 3D')
    assert.equal(marks[0].y, Math.round(target.rects[0].y), 'underlined on the selected line')
    assert.equal(marks[0].x, Math.round(target.rects[0].x), 'underlined at the selected words')
    await shot('3d-selection-card')
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    await pause(300)

    // 5. A drag over several lines (Korean, wrapped) gives the words with the book's own spacing.
    const korean = await run(`(() => {
      const adapter = window.__mdReader3dAdapter, stage = window.__mdReader3dStage
      const text = adapter.getSpineTextIndex(0).text
      const start = text.indexOf('마르크스가'), end = text.indexOf('경험이었다') + '경험이었다'.length
      const rects = [...adapter.getRangeRects(0, start, end)].flatMap(([page, list]) => list.map(r => ({ page, ...r })))
      const first = rects[0], last = rects[rects.length - 1]
      const at = (page, x, y) => stage.pagePointToClient(page, x / 640, 1 - y / 910)
      return { lines: rects.length, from: at(first.page, first.x + 2, first.y + first.height / 2), to: at(last.page, last.x + last.width - 2, last.y + last.height / 2) }
    })()`)
    assert.ok(korean.lines >= 2, 'the Korean passage wraps')
    send('mouseMove', korean.from.x, korean.from.y)
    send('mouseDown', korean.from.x, korean.from.y)
    for (let i = 1; i <= 8; i++) {
      send('mouseMove', korean.from.x + ((korean.to.x - korean.from.x) * i) / 8, korean.from.y + ((korean.to.y - korean.from.y) * i) / 8)
      await pause(30)
    }
    send('mouseUp', korean.to.x, korean.to.y)
    await wait(`!!document.querySelector('[data-selection-menu]')`, 'menu for the Korean passage')
    await clickMenu('Ask AI')
    await wait(`!!document.querySelector('.composer-context span[title]')`, 'Korean quote in composer')
    const koreanQuote = await run(`document.querySelector('.composer-context span[title]').getAttribute('title')`)
    assert.equal(koreanQuote, '마르크스가 경제와 문화 사이의 인과관계를 밝혔지만 문화 속에 표현된 경제의 실타래는 탐구하지 못했다고 썼다. 그 실타래는 경제적 토대의 상부구조나 반영이 아니라 하나의 경험이었다', 'spacing follows the book')

    // 6. A drag that starts in the outer margin still turns the page.
    const margin = await run(`window.__mdReader3dStage.pagePointToClient(1, 0.97, 0.5)`)
    send('mouseMove', margin.x, margin.y)
    send('mouseDown', margin.x, margin.y)
    for (let i = 1; i <= 12; i++) {
      send('mouseMove', margin.x - i * 40, margin.y)
      await pause(30)
    }
    send('mouseUp', margin.x - 480, margin.y)
    await pause(1500)
    assert.notEqual(await pageLabel(), before, 'a drag from the margin turned the page')
    assert.equal(await run(`!!document.querySelector('[data-selection-menu]')`), false, 'no selection from the margin drag')
    console.log('epub 3D selection smoke passed')
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('3d-selection-failure').catch(() => undefined)
    app.exit(1)
  }
})
