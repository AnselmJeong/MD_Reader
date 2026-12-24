// After npm run build:
// node tests/build-smoke.mjs tests/pdf-cover.smoke.ts .tmp/pdf-cover.cjs
// node_modules/.bin/electron .tmp/pdf-cover.cjs
// The library shows a PDF's first page as its cover: for PDFs whose cover was cached before that
// was possible too, not over a cover the user chose, and a broken PDF keeps the drawn-up one.
// PDF_SMOKE_FILE=<path> adds that file, for a look at .tmp/pdf-cover.png.
import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makePdf } from './helpers/make-pdf'

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-cover-'))
app.setPath('userData', path.join(fixture, 'profile'))
fs.mkdirSync(path.join(fixture, 'profile', 'covers'), { recursive: true })
const write = (name: string, bytes: Buffer) => { const file = path.join(fixture, name); fs.writeFileSync(file, bytes); return file }
const a4 = write('old_book.pdf', makePdf([{ width: 595, height: 842, korean: '표지 제목' }, { width: 595, height: 842 }], [['첫 장', 1]]))
const files = [
  a4,
  write('slides.pdf', makePdf([{ width: 960, height: 540, korean: '가로 표지' }], [['첫 장', 1]])),
  write('broken.pdf', Buffer.from('%PDF-1.7\nnot really')),
  ...(process.env.PDF_SMOKE_FILE ? [process.env.PDF_SMOKE_FILE] : [])
]
// As 0.14.0 left it: cached without a cover.
const stat = fs.statSync(a4)
const key = createHash('sha1').update(`${a4}\0${stat.size}\0${stat.mtimeMs}`).digest('hex')
const cacheFile = path.join(fixture, 'profile', 'covers', `${key}.json`)
fs.writeFileSync(cacheFile, JSON.stringify({ title: null, author: null, cover: null, documentId: createHash('sha256').update(fs.readFileSync(a4)).digest('hex') }))

app.whenReady().then(async () => {
  const { registerIpcHandlers } = require('../src/main/ipc-handlers')
  const { addRecentFile } = require('../src/main/file-service')
  registerIpcHandlers()
  for (const file of files) await addRecentFile(file)
  const win = new BrowserWindow({ show: true, width: 1300, height: 900, webPreferences: {
    preload: path.resolve('out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: false
  } })
  const run = (code: string) => win.webContents.executeJavaScript(code)
  const pause = (ms: number) => new Promise(r => setTimeout(r, ms))
  const wait = async (code: string, label: string) => {
    for (let i = 0; i < 200; i++) { if (await run(code)) return; await pause(50) }
    throw new Error('Timed out: ' + label)
  }
  const card = (file: string) => `[...document.querySelectorAll('.book-card')].find(c => c.querySelector('.book-open').title === ${JSON.stringify(file)})`
  const cover = (file: string) => wait(`!!${card(file)}?.querySelector('.book-cover-image')?.naturalWidth`, `cover of ${path.basename(file)}`)
  const load = () => win.loadFile(path.resolve('out/renderer/index.html')).catch(() => undefined)
  try {
    await load()
    await cover(files[0]); await cover(files[1])
    if (files[3]) await cover(files[3])
    assert.equal(await run(`${card(files[0])}.querySelector('img').naturalHeight / ${card(files[0])}.querySelector('img').naturalWidth`), 1.5)
    const { getRecentFileCover } = require('../src/main/recent-library-service')
    for (let i = 0; i < 100 && (await getRecentFileCover(files[2])).pageCover !== 'none'; i++) await pause(50)
    assert.deepEqual([(await getRecentFileCover(files[2])).cover, (await getRecentFileCover(files[2])).wantsPageCover], [null, false], 'a broken PDF is not tried again')
    assert.ok(await run(`!!${card(files[2])}.querySelector('.book-cover-placeholder')`))
    await pause(300)
    fs.mkdirSync('.tmp', { recursive: true })
    fs.writeFileSync('.tmp/pdf-cover.png', (await win.webContents.capturePage()).toPNG())
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).pageCover, 'page', 'the cover is kept')

    // A cover of the user's own wins, and removing it brings the first page back.
    const own = write('own.png', (await win.webContents.capturePage({ x: 0, y: 0, width: 100, height: 150 })).toPNG())
    const custom = await run(`window.api.file.setRecentCover(${JSON.stringify(a4)}, ${JSON.stringify(own)})`)
    const back = await run(`window.api.file.resetRecentCover(${JSON.stringify(a4)})`)
    assert.ok(custom.customCover && !back.customCover && back.cover && back.cover !== custom.cover)
    await load()
    await cover(files[0])
    console.log('PDF cover smoke passed')
    app.exit(0)
  } catch (error) { console.error(error); app.exit(1) }
})
