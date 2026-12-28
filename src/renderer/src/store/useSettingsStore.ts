import { create } from 'zustand'

type Theme = 'light' | 'sepia' | 'dark'

/** The theme is the paper of the pages; the app around them is always dark. */
export const PAPERS: ReadonlyArray<readonly [Theme, string]> = [['light', '상아지'], ['sepia', '황혼'], ['dark', '심야']]

interface SettingsState {
  theme: Theme
  fontSize: number
  aiSidebarFontSize: number
  lineHeight: number
  contentWidth: number
  readerFontFamily: string
  /** The 3D book rustles as its pages turn. */
  pageSound: boolean

  setTheme: (theme: Theme) => void
  setFontSize: (size: number) => void
  setAiSidebarFontSize: (size: number) => void
  setLineHeight: (height: number) => void
  setContentWidth: (width: number) => void
  setReaderFontFamily: (fontFamily: string) => void
  setPageSound: (enabled: boolean) => void
  cycleTheme: () => void
}

const themeOrder: Theme[] = ['light', 'sepia', 'dark']

const persistSetting = (key: string, value: unknown) => {
  void window.api.settings.set(key, value)
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: 'light',
  fontSize: 17,
  aiSidebarFontSize: 14,
  lineHeight: 1.75,
  contentWidth: 64,
  readerFontFamily: '',
  pageSound: true,

  setTheme: (theme) => {
    set({ theme })
    persistSetting('theme', theme)
  },

  setFontSize: (size) => {
    const clamped = Math.min(22, Math.max(14, size))
    set({ fontSize: clamped })
    persistSetting('fontSize', clamped)
  },

  setAiSidebarFontSize: (size) => {
    const clamped = Math.min(20, Math.max(12, size))
    set({ aiSidebarFontSize: clamped })
    persistSetting('aiSidebarFontSize', clamped)
  },

  setLineHeight: (height) => {
    set({ lineHeight: height })
    persistSetting('lineHeight', height)
  },
  setContentWidth: (width) => {
    const clamped = Math.min(82, Math.max(52, width))
    set({ contentWidth: clamped })
    persistSetting('contentWidth', clamped)
  },
  setReaderFontFamily: (fontFamily) => {
    set({ readerFontFamily: fontFamily })
    persistSetting('readerFontFamily', fontFamily)
  },
  setPageSound: (enabled) => {
    set({ pageSound: enabled })
    persistSetting('pageSound', enabled)
  },

  cycleTheme: () => {
    const { theme } = get()
    const idx = themeOrder.indexOf(theme)
    const next = themeOrder[(idx + 1) % themeOrder.length]
    set({ theme: next })
    persistSetting('theme', next)
  }
}))
