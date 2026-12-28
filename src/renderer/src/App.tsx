import { useEffect, useCallback, useMemo, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { NavigationRail } from './components/NavigationRail'
import { Toolbar } from './components/Toolbar'
import { DocumentReader } from './components/DocumentReader/DocumentReader'
import { ChatPanel } from './components/ChatPanel/ChatPanel'
import { StatusBar } from './components/StatusBar'
import { SettingsModal } from './components/SettingsModal'
import { WelcomeScreen } from './components/WelcomeScreen'
import { BookOpening } from './components/Bookshelf/BookOpening'
import { DocumentTabs } from './components/DocumentTabs'
import { useDocumentStore } from './store/useDocumentStore'
import { useChatStore } from './store/useChatStore'
import { useSettingsStore } from './store/useSettingsStore'
import { useUIStore } from './store/useUIStore'
import { filterSubscriptionModels } from './utils/subscription-model-filter'
import { getChatContextMeta, getProposedContextKey } from './utils/chat-context'
import { resolveAiSystemPrompt } from '../../shared/ai-prompts'

function toReaderFontStack(fontFamily: string): string {
  if (!fontFamily) return 'Newsreader, "Noto Serif KR", Georgia, serif'
  const escapedFontFamily = fontFamily.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return `"${escapedFontFamily}", "Noto Serif KR", Georgia, serif`
}

function toReaderPageWidth(contentWidth: number, spread: boolean): string {
  const normalized = Math.max(0, Math.min(1, (contentWidth - 52) / 30))
  const minimum = spread ? 75 : 58
  const maximum = spread ? 98 : 86
  return `${minimum + normalized * (maximum - minimum)}%`
}

export default function App() {
  const [showHome, setShowHome] = useState(false)
  const { activeTab, filePath, content, kind, isDirty, setDocument, setRecentFiles, markSaved } = useDocumentStore()
  
  // Use selectors to avoid re-rendering App on every token stream (streamingContent/messages updates)
  const setAvailableModels = useChatStore(s => s.setAvailableModels)
  const setSelectedModel = useChatStore(s => s.setSelectedModel)
  const setSystemPrompt = useChatStore(s => s.setSystemPrompt)
  const switchChatContext = useChatStore(s => s.switchContext)
  const saveCurrentSession = useChatStore(s => s.saveCurrentSession)
  const chatMessages = useChatStore(s => s.messages)
  const chatSessionDirty = useChatStore(s => s.sessionDirty)
  const chatIsStreaming = useChatStore(s => s.isStreaming)

  const { fontSize, aiSidebarFontSize, lineHeight, contentWidth, readerFontFamily, setTheme, setFontSize, setAiSidebarFontSize, setLineHeight, setContentWidth, setReaderFontFamily, setPageSound, cycleTheme } = useSettingsStore()
  const { showChat, showSettings, showSearch, toggleChat, toggleSettings, toggleToC, setShowSearch, chatWidth, setChatWidth, lampOn } = useUIStore()
  const atHome = showHome || !activeTab
  const chatContextMeta = useMemo(() => getChatContextMeta(activeTab), [
    activeTab?.kind,
    activeTab?.filePath,
    activeTab?.fileName,
    activeTab?.documentHash,
    activeTab?.content,
    activeTab?.kind === 'epub' ? activeTab.currentChapterHref : null,
    activeTab?.kind === 'epub' ? activeTab.currentChapterLabel : null,
    activeTab?.kind === 'epub' ? activeTab.currentLocation : null
  ])
  const proposedChatContextKey = useMemo(() => getProposedContextKey(chatContextMeta), [chatContextMeta])

  // Resize logic
  const isResizing = useRef(false)
  const sidebarWidthRef = useRef(chatWidth)

  const startResizing = useCallback(() => {
    isResizing.current = true
    document.addEventListener('mousemove', resize)
    document.addEventListener('mouseup', stopResizing)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  const stopResizing = useCallback(() => {
    isResizing.current = false
    document.removeEventListener('mousemove', resize)
    document.removeEventListener('mouseup', stopResizing)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }, [])

  const resize = useCallback((e: MouseEvent) => {
    if (isResizing.current) {
      const newWidth = window.innerWidth - e.clientX
      // Min 300px, Max 800px (or 60% of screen)
      const clampedWidth = Math.max(300, Math.min(newWidth, window.innerWidth * 0.6))
      sidebarWidthRef.current = clampedWidth
      setChatWidth(clampedWidth)
    }
  }, [setChatWidth])

  useEffect(() => { setShowHome(false) }, [activeTab?.id])
  useEffect(() => { document.documentElement.dataset.lamp = lampOn ? 'on' : 'off' }, [lampOn])
  // Floating reader UI (coach and link cards) is portalled to <body>, outside the hidden reader layer.
  useEffect(() => {
    document.body.toggleAttribute('data-reader-hidden', showHome)
    return () => document.body.removeAttribute('data-reader-hidden')
  }, [showHome])

  useEffect(() => {
    let active = true
    void window.api.file.getRecent().then(files => { if (active) setRecentFiles(files) }).catch(console.error)
    return () => { active = false }
  }, [filePath, setRecentFiles])

  // Another Mac's opens and reading settings, arriving through the sync folder.
  useEffect(() => window.api.sync.onChanged(changes => {
    if (changes.library) void window.api.file.getRecent().then(setRecentFiles).catch(console.error)
    if (changes.settings) void (window.api.settings.get() as Promise<Record<string, unknown>>).then(settings => {
      if (settings?.theme) setTheme(settings.theme as 'light' | 'sepia' | 'dark')
      if (settings?.fontSize) setFontSize(settings.fontSize as number)
      if (settings?.aiSidebarFontSize) setAiSidebarFontSize(settings.aiSidebarFontSize as number)
      if (settings?.lineHeight) setLineHeight(settings.lineHeight as number)
      if (settings?.contentWidth) setContentWidth(settings.contentWidth as number)
      if (typeof settings?.readerFontFamily === 'string') setReaderFontFamily(settings.readerFontFamily)
      if (typeof settings?.pageSound === 'boolean') setPageSound(settings.pageSound)
      if (changes.settings.includes('systemPrompt')) setSystemPrompt(resolveAiSystemPrompt(settings?.systemPrompt), false)
    }).catch(console.error)
  }), [setAiSidebarFontSize, setContentWidth, setFontSize, setLineHeight, setPageSound, setReaderFontFamily, setRecentFiles, setSystemPrompt, setTheme])

  useEffect(() => {
    if (showSearch && activeTab) setShowHome(false)
  }, [showSearch, activeTab?.id])

  // Load initial settings & models
  useEffect(() => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

    const loadModels = async (preferredModel?: string) => {
      const maxAttempts = 4
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const models = await window.api.ai.listModels()
          const modelNames = filterSubscriptionModels(models.map((m) => m.name))
          if (modelNames.length > 0) {
            setAvailableModels(modelNames)
            if (preferredModel && modelNames.includes(preferredModel)) {
              setSelectedModel(preferredModel)
            } else if (!preferredModel) {
              setSelectedModel(modelNames[0])
            }
            return
          }
        } catch (e) {
          console.error(`Model load attempt ${attempt} failed:`, e)
        }
        if (attempt < maxAttempts) await sleep(800)
      }
      setAvailableModels([])
    }

    const init = async () => {
      try {
        const settings = (await window.api.settings.get()) as Record<string, unknown>
        if (settings?.theme) setTheme(settings.theme as 'light' | 'sepia' | 'dark')
        if (settings?.fontSize) setFontSize(settings.fontSize as number)
        if (settings?.aiSidebarFontSize) setAiSidebarFontSize(settings.aiSidebarFontSize as number)
        if (settings?.lineHeight) setLineHeight(settings.lineHeight as number)
        if (settings?.contentWidth) setContentWidth(settings.contentWidth as number)
        if (typeof settings?.readerFontFamily === 'string') {
          setReaderFontFamily(settings.readerFontFamily)
        }
        if (typeof settings?.pageSound === 'boolean') setPageSound(settings.pageSound)
        setSystemPrompt(resolveAiSystemPrompt(settings?.systemPrompt), false)
        await loadModels(typeof settings?.aiModel === 'string' ? settings.aiModel : undefined)
      } catch (e) {
        console.error('Settings init error:', e)
        await loadModels()
      }

      try {
        const recent = await window.api.file.getRecent()
        setRecentFiles(recent)
      } catch (e) {
        console.error('Recent files init error:', e)
      }

    }
    init()
  }, [setAiSidebarFontSize, setAvailableModels, setContentWidth, setFontSize, setLineHeight, setPageSound, setReaderFontFamily, setRecentFiles, setSelectedModel, setSystemPrompt, setTheme])

  useEffect(() => {
    void switchChatContext(chatContextMeta, proposedChatContextKey)
  }, [chatContextMeta, proposedChatContextKey, switchChatContext, chatIsStreaming])

  useEffect(() => {
    if (!chatSessionDirty || chatIsStreaming || chatMessages.length === 0) return
    const timer = window.setTimeout(() => {
      void saveCurrentSession({ finalizeTitle: false })
    }, 900)
    return () => window.clearTimeout(timer)
  }, [chatMessages, chatSessionDirty, chatIsStreaming, saveCurrentSession])

  useEffect(() => {
    const handleBeforeUnload = () => {
      void saveCurrentSession({ finalizeTitle: false })
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [saveCurrentSession])

  // File open handler
  const handleOpenFile = useCallback(async () => {
    const result = await window.api.file.openDialog()
    if (result) {
      setDocument(result)
      setShowHome(false)
    }
  }, [setDocument])

  const handleSaveFile = useCallback(async () => {
    if (filePath && kind === 'epub') {
      window.dispatchEvent(new Event('md-reader:save-commentary'))
      return
    }
    if (!filePath || content == null || kind !== 'markdown') return
    try {
      const result = await window.api.file.save(filePath, content)
      if (!result.success) {
        console.error('Save failed:', result.error || 'Unknown error')
        return
      }
      markSaved()
    } catch (error) {
      console.error('Save failed:', error)
    }
  }, [content, filePath, kind, markSaved])

  // Drag & drop
  const [isDragging, setIsDragging] = useState(false)
  const dragCounter = useRef(0)

  useEffect(() => {
    const handleDragEnter = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (document.querySelector('.commentary-editor[open]')) {
        dragCounter.current = 0
        setIsDragging(false)
        return
      }
      dragCounter.current++
      if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
        // On the shelf an image can only become a book's cover: keep the books visible.
        const images = Array.from(e.dataTransfer.items).every(item => item.type.startsWith('image/'))
        setIsDragging(!(images && document.querySelector('.home-workspace')))
      }
    }

    const handleDragLeave = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounter.current--
      if (dragCounter.current === 0) {
        setIsDragging(false)
      }
    }

    const handleDrop = async (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(false)
      dragCounter.current = 0
      if (document.querySelector('.commentary-editor[open]')) return
      
      const files = e.dataTransfer?.files
      if (!files?.length) return

      for (const file of Array.from(files)) {
        const name = file.name.toLowerCase()
        const filePath = window.api.utils.getPathForFile(file)

        if (filePath && (name.endsWith('.qmd') || name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.txt') || name.endsWith('.epub') || name.endsWith('.pdf'))) {
          const result = await window.api.file.import(filePath)
          setDocument(result)
          setShowHome(false)
        }
      }
    }

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
    }

    document.addEventListener('dragenter', handleDragEnter)
    document.addEventListener('dragleave', handleDragLeave)
    document.addEventListener('dragover', handleDragOver)
    document.addEventListener('drop', handleDrop)
    
    return () => {
      document.removeEventListener('dragenter', handleDragEnter)
      document.removeEventListener('dragleave', handleDragLeave)
      document.removeEventListener('dragover', handleDragOver)
      document.removeEventListener('drop', handleDrop)
    }
  }, [setDocument])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (showSettings) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key === 'o') { e.preventDefault(); handleOpenFile() }
      if (mod && e.key === 's') { e.preventDefault(); handleSaveFile() }
      if (mod && e.key === '/') { e.preventDefault(); if (!atHome) toggleChat() }
      if (mod && e.shiftKey && e.key === 'T') { e.preventDefault(); toggleToC() }
      if (mod && e.key === 'f') { e.preventDefault(); setShowSearch(true) }
      if (mod && e.shiftKey && e.key === 'D') { e.preventDefault(); cycleTheme() }
      if (kind === 'pdf') return // there ⌘= and ⌘- zoom the page
      if (mod && e.key === '=') { e.preventDefault(); setFontSize(fontSize + 1) }
      if (mod && e.key === '-') { e.preventDefault(); setFontSize(fontSize - 1) }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showSettings, handleOpenFile, handleSaveFile, toggleChat, toggleToC, setShowSearch, cycleTheme, fontSize, setFontSize, kind, atHome])

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-surface text-on-surface selection:bg-accent/20">
      {/* Toolbar (Fixed Top) */}
      <div className="absolute left-0 right-0 top-0 z-20 h-[52px]">
        <Toolbar
          onOpenFile={handleOpenFile}
          onSaveFile={handleSaveFile}
          canSave={Boolean(filePath && content !== null && kind !== 'pdf')}
          isDirty={isDirty}
          showChatToggle={!atHome}
        />
      </div>

      {/* Main Content Area (Absolute Middle) */}
      <div className="absolute bottom-6 left-0 right-0 top-[52px] flex overflow-hidden">
        
        <NavigationRail home={atHome} hasDocument={Boolean(activeTab)} onHome={() => { setShowSearch(false); setShowHome(true) }} onReader={() => setShowHome(false)} onOpen={handleOpenFile} />
        {/* Document Reader */}
        <div className="flex h-full min-w-0 flex-1 flex-col">
          {activeTab && <DocumentTabs onSelect={() => setShowHome(false)} />}
          <div className="relative min-h-0 flex-1">
            <div
              className="absolute inset-0 overflow-hidden"
              style={{
                '--font-size': `${fontSize}px`,
                '--line-height': `${lineHeight}`,
                '--content-width': `${contentWidth}`,
                '--reader-page-width': toReaderPageWidth(contentWidth, false),
                '--reader-spread-width': toReaderPageWidth(contentWidth, true),
                '--reader-font-family': toReaderFontStack(readerFontFamily)
              } as React.CSSProperties}
            >
              {activeTab && <div className="reader-layer absolute inset-0" data-hidden={showHome ? 'true' : undefined} aria-hidden={showHome} inert={showHome} /* As wide as beside the assistant, so the hidden page does not reflow and lose its place. */ style={showHome && showChat ? { right: chatWidth } : undefined}><DocumentReader /></div>}
              {(showHome || !activeTab) && <WelcomeScreen onOpenFile={handleOpenFile} onDocumentOpened={() => setShowHome(false)} onResizePanel={startResizing} />}
              <BookOpening />
            </div>
          </div>
        </div>

        {/* Resizable Chat Panel. On the shelf the book's details take its place; it stays mounted there, with whatever was typed. */}
        {showChat && (
          <div className="flex h-full flex-shrink-0" style={atHome ? { display: 'none' } : undefined} aria-hidden={atHome}>
            {/* Resize Handle */}
            <div
              role="separator" aria-label="AI 패널 너비" aria-orientation="vertical"
              className="relative z-30 h-full w-px flex-shrink-0 cursor-col-resize bg-border transition-all hover:bg-[var(--hair-3)]"
              onMouseDown={startResizing}
            />
            {/* Chat Panel Wrapper */}
            <div 
              className="relative h-full flex-shrink-0 border-l border-border bg-surface" 
              style={{
                width: `${chatWidth}px`,
                maxWidth: 'min(60vw, calc(100vw - 280px))',
                '--ai-sidebar-font-size': `${aiSidebarFontSize}px`
              } as React.CSSProperties}
            >
              <div className="absolute inset-0 overflow-hidden">
                <ChatPanel />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Status Bar (Fixed Bottom) */}
      <div className="absolute bottom-0 left-0 right-0 h-6 z-20">
        <StatusBar />
      </div>

      {/* Settings Modal (Overlay) */}
      {showSettings && <SettingsModal onClose={toggleSettings} />}

      {/* Drag & Drop Overlay */}
      {isDragging && (atHome ? <div className="shelf-drop"><p><Upload />놓으면 서가에 꽂고 바로 엽니다<small>.md · .qmd · .epub · .pdf · .txt</small></p></div> : (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-surface/85 backdrop-blur-sm">
          <div className="rounded-lg border border-dashed border-accent px-12 py-10 text-center">
            <div className="small-caps mb-4 text-accent">Drop Document</div>
            <h2 className="font-serif text-3xl text-on-surface">Open this document</h2>
            <p className="mt-2 text-sm text-on-surface-muted">Release to begin reading.</p>
          </div>
        </div>
      ))}
    </div>
  )
}
