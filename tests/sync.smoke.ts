// Two Macs sharing one iCloud Drive folder, played by two app profiles in turn (one HOME, so one "iCloud Drive").
// npm run build
// node tests/build-smoke.mjs tests/sync.smoke.ts .tmp/sync-smoke.cjs
// MDR_SYNC_ROOT=$(mktemp -d) sh -c 'for r in A1 B1 A2 A3; do MDR_SYNC_ROLE=$r HOME=$MDR_SYNC_ROOT/home xvfb-run -a node_modules/.bin/electron --no-sandbox .tmp/sync-smoke.cjs || exit 1; done'
import { app, BrowserWindow, nativeImage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const root = process.env.MDR_SYNC_ROOT!
const role = process.env.MDR_SYNC_ROLE!
const mac = role[0]
app.setPath('userData', path.join(root, `profile-${mac}`))
fs.mkdirSync(path.join(root, `profile-${mac}`), { recursive: true })
const book = path.join(root, 'downloads-A', 'sync-test.epub')
const iCloudBooks = path.join(root, 'home', 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'MD Reader', 'Books')
fs.mkdirSync(path.dirname(iCloudBooks), { recursive: true })

const xhtml = (body: string) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" lang="ko"><head><title>t</title></head><body>${body}</body></html>`
async function makeBook(book: string, title = '동기화 책') {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  zip.file('EPUB/package.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">sync-test</dc:identifier><dc:title>${title}</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="c1"/></spine></package>`)
  zip.file('EPUB/nav.xhtml', xhtml('<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol><li><a href="c1.xhtml">1장</a></li></ol></nav>'))
  zip.file('EPUB/c1.xhtml', xhtml('<h1>1장</h1><p id="p">동기화되는 문장입니다.</p>'))
  fs.mkdirSync(path.dirname(book), { recursive: true })
  fs.writeFileSync(book, await zip.generateAsync({ type: 'nodebuffer' }))
}

app.whenReady().then(async () => {
  const { registerIpcHandlers } = require('../src/main/ipc-handlers')
  const { startSync } = require('../src/main/sync/sync-service')
  registerIpcHandlers()
  const win = new BrowserWindow({ show: false, webPreferences: { preload: path.resolve('out/preload/index.js'), contextIsolation: true, sandbox: false } })
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) console.log('renderer:', message) })
  await win.loadFile(path.resolve('out/renderer/index.html'))
  const run = (code: string) => win.webContents.executeJavaScript(code)
  const api = (call: string) => run(`window.api.${call}`)
  // Listen before the startup sync, as an open book window would.
  await run(`window.__changes = []; window.api.sync.onChanged(c => window.__changes.push(c)); 0`)
  startSync()
  try {
    if (role === 'A1') {
      await makeBook(book)
      const status = await api('sync.enableICloud()')
      assert.equal(status.enabled, true)
      const doc = await api(`file.read(${JSON.stringify(book)})`)
      const id = doc.documentHash
      await api(`epub.saveProgress({ documentId: '${id}', fileName: 'sync-test.epub', filePath: ${JSON.stringify(book)}, cfi: 'epubcfi(/6/2!/4/2/1:0)', chapterHref: 'c1.xhtml', chapterLabel: '1장', progress: 0.4 })`)
      await api(`epub.saveAnnotation({ documentId: '${id}', fileName: 'sync-test.epub', cfiRange: 'epubcfi(/6/2!/4/4,/1:0,/1:5)', text: '동기화되는', style: 'green', kind: 'highlight' })`)
      await api(`commentary.save({ documentId: '${id}', parentId: null, anchor: { chapterHref: 'c1.xhtml', path: [1], quote: '동기화되는 문장' }, markdown: 'A에서 쓴 주석' })`)
      await api(`settings.set('fontSize', 20)`)
      // The book has no cover: give it one without touching the EPUB.
      const bookBytes = fs.readFileSync(book)
      const before = await api(`file.getRecentCover(${JSON.stringify(book)})`)
      assert.equal(before.cover, null)
      assert.equal(before.documentId, id, 'the home screen finds the same id as the reader')
      const coverPng = path.join(root, 'cover.png')
      fs.writeFileSync(coverPng, nativeImage.createFromBitmap(Buffer.alloc(40 * 60 * 4, 0x80), { width: 40, height: 60 }).toPNG())
      const custom = await api(`file.setRecentCover(${JSON.stringify(book)}, ${JSON.stringify(coverPng)})`)
      assert.equal(custom.customCover, true)
      assert.match(custom.cover, /^data:image\/jpeg;base64,/)
      assert.ok(fs.readFileSync(book).equals(bookBytes), 'the EPUB itself is unchanged')
      assert.equal((await api(`file.read(${JSON.stringify(book)})`)).documentHash, id, 'same id after the cover change')
      // Let the copy into Books finish, then publish.
      for (let i = 0; i < 50 && !fs.existsSync(path.join(iCloudBooks, 'sync-test.epub')); i++) await new Promise(r => setTimeout(r, 100))
      await new Promise(r => setTimeout(r, 300))
      const after = await api('sync.syncNow()')
      assert.equal(after.error, null)
      assert.ok(fs.existsSync(path.join(iCloudBooks, 'sync-test.epub')), 'book copied into iCloud Drive')
      fs.writeFileSync(path.join(root, 'doc-id'), id)
      console.log('A1 ok')
    }
    if (role === 'B1') {
      const id = fs.readFileSync(path.join(root, 'doc-id'), 'utf8')
      const status = await api('sync.enableICloud()')
      await api('sync.syncNow()')
      const final = await api('sync.status()')
      assert.equal(final.error, null)
      assert.deepEqual(final.devices.map((d: { id: string }) => d.id).length, 1)
      const recent: string[] = await api('file.getRecent()')
      const cloudBook = path.join(iCloudBooks, 'sync-test.epub')
      assert.deepEqual(recent, [cloudBook], 'the book opened on A shows up in recents')
      const doc = await api(`file.read(${JSON.stringify(cloudBook)})`)
      assert.equal(doc.documentHash, id, 'same book, same id')
      assert.equal(doc.lastCfi, 'epubcfi(/6/2!/4/2/1:0)')
      assert.equal(doc.lastProgress, 0.4)
      const annotations = await api(`epub.listAnnotations({ documentId: '${id}', fileName: 'x' })`)
      assert.equal(annotations.length, 1)
      assert.equal(annotations[0].style, 'green')
      const commentary = await api(`commentary.list('${id}')`)
      assert.equal(commentary.notes[0].markdown, 'A에서 쓴 주석')
      assert.equal(await api(`settings.get('fontSize')`), 20)
      assert.equal((await api(`file.getRecentCover(${JSON.stringify(cloudBook)})`)).customCover, true, 'the cover set on A shows on B')
      const reset = await api(`file.resetRecentCover(${JSON.stringify(cloudBook)})`)
      assert.equal(reset.customCover, false)
      assert.equal(reset.cover, null)
      // B reads further and removes the highlight.
      await new Promise(r => setTimeout(r, 20))
      await api(`epub.saveProgress({ documentId: '${id}', fileName: 'sync-test.epub', filePath: ${JSON.stringify(cloudBook)}, cfi: 'epubcfi(/6/2!/4/4/1:3)', chapterHref: 'c1.xhtml', chapterLabel: '1장', progress: 0.9 })`)
      await api(`epub.deleteAnnotation({ documentId: '${id}', cfiRange: 'epubcfi(/6/2!/4/4,/1:0,/1:5)' })`)
      await api('sync.syncNow()')
      void status
      console.log('B1 ok')
    }
    if (role === 'A2') {
      const id = fs.readFileSync(path.join(root, 'doc-id'), 'utf8')
      await api('sync.syncNow()')
      const changes = await run('window.__changes')
      assert.ok(changes.some((c: Record<string, string[]>) => c.progress?.includes(id)), 'open windows hear about the new position')
      const doc = await api(`file.read(${JSON.stringify(book)})`)
      assert.equal(doc.lastCfi, 'epubcfi(/6/2!/4/4/1:3)')
      assert.equal(doc.lastProgress, 0.9)
      const annotations = await api(`epub.listAnnotations({ documentId: '${id}', fileName: 'x' })`)
      assert.equal(annotations.length, 0, 'the highlight removed on B is gone on A')
      assert.ok(changes.some((c: Record<string, string[]>) => c.covers?.includes(id)), 'the home screen hears about the cover reset')
      assert.equal((await api(`file.getRecentCover(${JSON.stringify(book)})`)).customCover, false, 'the cover reset on B is undone on A')
      const status = await api('sync.status()')
      assert.equal(status.devices.length, 1)
      console.log('A2 ok')
    }
    if (role === 'A3') {
      const id = fs.readFileSync(path.join(root, 'doc-id'), 'utf8')
      const cloudBook = path.join(iCloudBooks, 'sync-test.epub')
      // Books already in the library now open from their copy in the sync folder.
      let recent: string[] = []
      for (let i = 0; i < 50; i++) {
        recent = await api('file.getRecent()')
        if (!recent.includes(book)) break
        await new Promise(r => setTimeout(r, 100))
      }
      assert.deepEqual(recent, [cloudBook], 'the library points at the iCloud copy, not the original')
      assert.ok(fs.existsSync(book), 'originals already in the library are left where they are')
      // Moving the original away no longer loses the book.
      fs.renameSync(book, path.join(root, 'moved.epub'))
      const fallback = await api(`file.read(${JSON.stringify(book)})`)
      assert.equal(fallback.filePath, cloudBook, 'a missing original opens from the iCloud copy')
      assert.equal(fallback.documentHash, id)
      // A book dropped in now moves into the sync folder and the library uses that path.
      const dropped = path.join(root, 'downloads-A', 'dropped.epub')
      await makeBook(dropped, '새 책')
      const doc = await api(`file.import(${JSON.stringify(dropped)})`)
      const target = path.join(iCloudBooks, 'dropped.epub')
      assert.equal(doc.filePath, target, 'the dropped book opens from the sync folder')
      assert.ok(fs.existsSync(target))
      recent = await api('file.getRecent()')
      assert.equal(recent[0], target)
      assert.ok(!recent.includes(dropped))
      console.log(`A3 ok (original ${fs.existsSync(dropped) ? 'kept: no Trash here' : 'moved to the Trash'})`)
    }
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
