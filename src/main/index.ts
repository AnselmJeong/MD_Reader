import { closeSubscriptions } from './subscription-client'
import { app, BrowserWindow, shell } from 'electron'
import path, { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { registerIpcHandlers } from './ipc-handlers'
import { closeChatSessionDb } from './chat-session-service'
import { closeEpubAnnotationDb } from './epub-annotation-service'
import { closeEpubReadingProgressDb } from './epub-reading-progress-service'
import { closePdfReadingProgressDb } from './pdf-reading-progress-service'
import { initializeAgentMemoryStartupRoutine } from './agent-memory-service'
import { closeCommentaryDb } from './commentary-service'
import { closeCoachDb } from './coach-store'
import { closeSyncDb, startSync, syncBeforeQuit } from './sync/sync-service'
import { readWindowState, rememberWindowState } from './window-state-service'

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  const windowState = readWindowState()
  mainWindow = new BrowserWindow({
    ...windowState.bounds,
    minWidth: Math.min(800, windowState.bounds.width),
    minHeight: Math.min(600, windowState.bounds.height),
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 15, y: 15 },
    backgroundColor: '#fafaf9',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  rememberWindowState(mainWindow, windowState)

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Disable sandbox for development (required for unsigned apps)
app.commandLine.appendSwitch('no-sandbox')

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.md-reader')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers()
  createWindow()
  void initializeAgentMemoryStartupRoutine()
  startSync()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', (event) => {
  // With sync on, the first quit waits a few seconds to publish the last changes, then quits again.
  if (syncBeforeQuit(event)) return
  closeSubscriptions()
  closeSyncDb()
  closeChatSessionDb()
  closeEpubAnnotationDb()
  closeEpubReadingProgressDb()
  closePdfReadingProgressDb()
  closeCommentaryDb()
  closeCoachDb()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
