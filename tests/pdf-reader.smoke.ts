// After npm run build:
// node tests/build-smoke.mjs tests/pdf-reader.smoke.ts .tmp/pdf-reader.cjs
// node_modules/.bin/electron .tmp/pdf-reader.cjs
// Opens a PDF in 2D (one and two pages, paged and scrolling, zoom, contents), goes to the 3D book
// and back on the same page, and finds the place again after a restart. Korean text in a font the
// PDF does not carry must be drawn. PDF_SMOKE_FILE=<path> only opens that file and takes pictures.
import { app, BrowserWindow, dialog } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { makePdf } from './helpers/make-pdf'

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-pdf-'))
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'profile'))
const given = process.env.PDF_SMOKE_FILE
const file = given ?? path.join(fixture, 'sample_book.pdf')
if (!given) {
  const pages = Array.from({ length: 40 }, () => ({ width: 432, height: 648, korean: '한글 문장을 그린다' }))
  pages[5] = { width: 648, height: 432, korean: '한글 문장을 그린다' } // a wide page
  Object.assign(pages[7], { width: 648, height: 432, rotate: 90 }) // stored sideways, shown upright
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

    // After a restart the PDF opens where it was left.
    await start()
    await footer('20 / 40')
    await drawn(20)

    // Dark: the room goes dark, the printed page stays readable.
    await run(`document.querySelector('[aria-label="읽기 감각 조정"]').click()`)
    await click('심야')
    await run(`document.querySelector('.reading-senses-backdrop').click()`)
    await pause(300)
    await shot('dark')
    await click('3D')
    await pause(2500)
    await shot('dark-3d')
    console.log('PDF reader smoke passed')
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('failed').catch(() => undefined)
    app.exit(1)
  }
})
