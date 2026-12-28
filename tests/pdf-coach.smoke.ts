// After npm run build:
// node tests/build-smoke.mjs tests/pdf-coach.smoke.ts .tmp/pdf-coach.cjs
// node_modules/.bin/electron .tmp/pdf-coach.cjs
// Coach cards on a PDF in 3D: the chapter's cards are made and marked on the page, open on hover,
// a card is made from a selection, and both are there after a restart. The model call is replaced
// by tests/helpers/coach-model-mock.ts (see build-smoke.mjs).
import { app, BrowserWindow, dialog } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { makePdf, type TestPage } from './helpers/make-pdf'
import { deckCalls } from './helpers/coach-model-mock'

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-pdf-coach-'))
app.commandLine.appendSwitch('force-prefers-reduced-motion') // 3D books are shown open at once
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'profile'))
const file = path.join(fixture, 'flowers.pdf')
const filler = ['The keeper of the garden wrote down', 'every plant that opened in the spring', 'and compared it with older drawings.', 'Nothing was left out of the record.']
const pages: TestPage[] = Array.from({ length: 60 }, () => ({ width: 432, height: 648, lines: filler }))
pages[21].lines = [...filler, 'Bees prefer zygomorphic flowers here.', '이 문단은 줄이 끝나는 곳에서 독', '서라는 낱말이 둘로 나뉜다']
pages[22].lines = [...filler, 'Again zygomorphic flowers are named.', 'The keeper of the garden is praised.']
fs.writeFileSync(file, makePdf(pages, [['Garden', 1], ['Flowers', 21], ['Seeds', 41]]))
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
  const shot = async (name: string) => fs.writeFileSync(path.resolve(`.tmp/pdf-coach-${name}.png`), (await win.webContents.capturePage()).toPNG())
  const wait = async (code: string, label = code) => {
    for (let i = 0; i < 200; i++) {
      if (await run(code)) return
      await pause(50)
    }
    throw new Error('Timed out: ' + label)
  }
  const button = (label: string) => `Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)})`
  const click = async (label: string) => { await wait(`!!${button(label)}`, `button ${label}`); await run(`${button(label)}.click()`) }
  type Spot = { x: number; y: number }
  /** A spot on a page: the row of `lines` and a distance from the left, in points. */
  const spot = async (page: number, row: number, x: number): Promise<Spot> => {
    const at = await run(`window.__mdReader3dStage.pagePointToClient(${page}, ${x / 432}, ${1 - (214 + row * 27) / 648})`)
    return { x: Math.round(at.x), y: Math.round(at.y) }
  }
  const mouse = (type: 'mouseDown' | 'mouseMove' | 'mouseUp', at: Spot, held = false) =>
    win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1, ...(held && { modifiers: ['leftButtonDown'] }) })
  const away = async () => { mouse('mouseMove', { x: 330, y: 80 }); await pause(500); await wait(`!document.querySelector('[role="dialog"][aria-label^="코치 카드"]')`, 'card closed') }
  const hover = async (at: Spot, title: string) => {
    mouse('mouseMove', { x: at.x - 2, y: at.y }); await pause(60); mouse('mouseMove', at)
    await wait(`!!document.querySelector('[role="dialog"][aria-label="코치 카드: ${title}"]')`, `card ${title}`)
  }
  const goTo = async (page: number) => {
    await run(`window.__mdReader3dStage.goToPage(${page})`)
    await wait(`window.__mdReader3dStage.getDisplayedPages().includes(${page})`)
    await pause(1500)
  }

  try {
    await win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
    await wait(`!!document.querySelector('button[title="Open File (⌘O)"]')`)
    const open = async () => {
      await run(`document.querySelector('button[title="Open File (⌘O)"]').click()`)
      win.focus()
      await wait(`!!document.querySelector('.reading-stage')`, 'the PDF')
    }
    await open()
    await wait(`!!document.querySelector('.pdf-page img')`, '2D page')
    assert.equal(await run(`!!document.querySelector('[role="tab"]')`), false, 'no coach in 2D')
    await click('3D')
    await click('이렇게 시작하기')
    await wait(`!!window.__mdReader3dStage`, '3D')
    await goTo(22)
    await wait(`document.querySelector('.reading-location-title').textContent === 'Flowers'`, 'chapter title')
    if (!(await run(`!!document.querySelector('[role="tab"]')`))) await run(`document.querySelector('[title*="AI"]')?.click()`)
    await wait(`!!document.querySelector('[role="tab"]')`, 'coach tab')
    await run(`Array.from(document.querySelectorAll('[role="tab"]')).find(b => b.textContent.trim() === '코치').click()`)
    await pause(800)
    await click('이 장 준비')
    await wait(`document.body.textContent.includes('카드 2장 준비됨')`, 'deck ready')
    const prompt = deckCalls.find(text => text.includes('zygomorphic'))!
    assert.ok(prompt.includes('Chapter: Flowers') && prompt.includes('Page 21'), 'the chapter was sent under its outline title')
    assert.ok(!prompt.includes('Page 41') && !prompt.includes('Page 20 '), 'only the chapter was sent')
    await pause(1200)
    await shot('marks')

    // The dots lie under their words in the page's picture, also when it is drawn large, as on a
    // high-DPI screen or zoomed in: words and dots are found by their colours.
    for (const width of [1024, 1600]) {
      await run(`(() => {
        const stage = window.__mdReader3dStage
        stage.textureCache.setResolution(${width}, Math.round(${width} / stage.doc.getPageAspectRatio()))
        stage.refreshStaticPageTextures()
      })()`)
      await wait(`!!window.__mdReader3dStage.textureCache.peekTexture(22)`, `page drawn ${width} wide`)
      const found = await run(`(() => {
        const canvas = window.__mdReader3dStage.textureCache.peekTexture(22).image
        const { width, height } = canvas
        const { data } = canvas.getContext('2d').getImageData(0, 0, width, height)
        const points = row => row / height * 648
        const rows = { ink: [], dots: [] }
        for (let y = Math.round(height * 309 / 648); y < height * 338 / 648; y++) {
          let ink = 0, dots = 0
          for (let x = 0; x < width; x++) {
            const [r, g, b] = data.subarray((y * width + x) * 4)
            if (b - r > 90) dots++
            else if (r + g + b < 200) ink++
          }
          if (ink > width / 100) rows.ink.push(points(y))
          if (dots > width / 100) rows.dots.push(points(y))
        }
        return { shape: width / height, ink: rows.ink, dots: rows.dots }
      })()`) as { shape: number; ink: number[]; dots: number[] }
      console.log('marks', width, JSON.stringify({ shape: found.shape, ink: [found.ink[0], found.ink.at(-1)], dots: [found.dots[0], found.dots.at(-1)] }))
      assert.ok(Math.abs(found.shape - 432 / 648) < 0.002, 'the picture has the shape of the page')
      assert.ok(found.ink.length && found.dots.length, 'words and dots')
      const gap = found.dots[0] - found.ink[found.ink.length - 1]
      assert.ok(gap > -2 && gap < 6, `the dots are under the words (${gap} pt)`)
    }

    // Hover, in the middle of the words.
    await hover(await spot(22, 4, 200), '좌우대칭 꽃')
    await pause(400)
    await shot('card')
    assert.equal(await run(`!!${button('EPUB에 넣기')}`), false, 'a PDF has no commentary to insert into')
    // A click there does not turn the page.
    const word = await spot(22, 4, 200)
    mouse('mouseDown', word); mouse('mouseUp', word)
    await pause(900)
    assert.deepEqual(await run('window.__mdReader3dStage.getDisplayedPages()'), [22, 23])
    await away()
    await hover(await spot(22, 5, 374), '독서') // the end of the line that breaks the word
    await away()
    await hover(await spot(22, 6, 90), '독서')
    await away()
    // Only the first place in the chapter is marked.
    mouse('mouseMove', await spot(23, 4, 150)); await pause(500)
    assert.equal(await run(`!!document.querySelector('[role="dialog"][aria-label^="코치 카드"]')`), false)

    // A card about a selection, marked where it was selected though the words come many times before.
    const from = await spot(23, 5, 62)
    const to = await spot(23, 5, 216)
    mouse('mouseDown', from)
    for (let i = 1; i <= 6; i++) { mouse('mouseMove', { x: Math.round(from.x + (to.x - from.x) * i / 6), y: from.y }, true); await pause(40) }
    mouse('mouseUp', to)
    await click('코치 카드')
    await wait(`document.body.textContent.includes('크립토필리아')`, 'selection card')
    await pause(900)
    await shot('selection-card')
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    await away()
    await hover(await spot(23, 5, 120), '크립토필리아 미누투스')
    await away()
    mouse('mouseMove', await spot(22, 0, 120)); await pause(500)
    assert.equal(await run(`!!document.querySelector('[role="dialog"][aria-label^="코치 카드"]')`), false, 'not at an earlier match')
    await wait(`document.body.textContent.includes('내가 요청한 카드 1장')`, 'listed in the coach tab')

    // After a restart both are there, without another call.
    const calls = deckCalls.length
    await pause(700)
    await win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
    await wait(`!!document.querySelector('button[title="Open File (⌘O)"]')`)
    await open()
    await wait(`!!window.__mdReader3dStage`, '3D again') // the view it was left in
    await goTo(22)
    await hover(await spot(22, 4, 200), '좌우대칭 꽃')
    await away()
    await hover(await spot(23, 5, 120), '크립토필리아 미누투스')
    await away()
    assert.equal(deckCalls.length, calls)

    await click('2D로')
    await wait(`!!document.querySelector('.pdf-page img')`, '2D again')
    assert.equal(await run(`!!document.querySelector('[role="tab"]')`), false, 'the coach stays in 3D')
    console.log('PDF coach smoke passed')
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('failed').catch(() => undefined)
    app.exit(1)
  }
})
