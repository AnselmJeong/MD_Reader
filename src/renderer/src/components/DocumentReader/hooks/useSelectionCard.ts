import { useCallback, useEffect, useRef, useState } from 'react'
import { COACH_USER_PART, normalizeCoachText, type CoachCard, type CoachDeck } from '../../../../../shared/coach'
import { useCoachStore } from '../../../store/useCoachStore'
import { useChatStore } from '../../../store/useChatStore'

export interface SelectionCardRequest {
  /** The chapter being read: the card is listed in the coach tab with that chapter's cards. */
  chapterHref: string
  selectedText: string
  /** The paragraph around the selection, as context for the coach. */
  paragraph: string
  /** Where the words are: the chapter file and which match of them (the same words often appear earlier). */
  at?: { href: string; occurrence: number }
  rect: DOMRect
}

interface Options {
  documentId: string
  bookTitle: string
  chapterLabel: string | null
  /** Changes on every page turn: a failed request's notice is closed then. */
  currentLocation: string | null
  showCard: (card: CoachCard, deck: CoachDeck, rect: DOMRect) => void
  hide: () => void
}

/** "코치 카드" in the selection menu: ask the coach for a card about the selected text (2D and 3D). */
export function useSelectionCard({ documentId, bookTitle, chapterLabel, currentLocation, showCard, hide }: Options) {
  const [pendingCard, setPendingCard] = useState<{ rect: DOMRect; text: string; error?: string } | null>(null)
  const pendingRun = useRef(0)
  const createCard = useCallback(async ({ chapterHref, selectedText, paragraph, at, rect }: SelectionCardRequest) => {
    const run = ++pendingRun.current
    hide()
    setPendingCard({ rect, text: selectedText })
    try {
      const { deck, card } = await window.api.coach.createSelectionCard({
        documentId, chapterHref, bookTitle, chapterTitle: chapterLabel ?? '', selectedText,
        paragraph: normalizeCoachText(paragraph).slice(0, 3000), chatModel: useChatStore.getState().selectedModel || 'codex:default',
        ...(at ? { at } : {})
      })
      useCoachStore.getState().applyDeckUpdate({ documentId, chapterHref: deck.chapterHref, part: COACH_USER_PART, status: 'ready', deck })
      if (run !== pendingRun.current) return
      setPendingCard(null)
      showCard(card, deck, rect)
    } catch (error) {
      if (run === pendingRun.current) setPendingCard({ rect, text: selectedText, error: error instanceof Error ? error.message : String(error) })
    }
  }, [bookTitle, chapterLabel, documentId, hide, showCard])
  const closePending = useCallback(() => { pendingRun.current += 1; setPendingCard(null) }, [])
  useEffect(() => { if (pendingCard?.error) closePending() }, [currentLocation]) // eslint-disable-line react-hooks/exhaustive-deps
  return { createCard, pendingCard, closePending }
}
