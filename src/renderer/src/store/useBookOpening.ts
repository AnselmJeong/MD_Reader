import { create } from 'zustand'
import type { LibraryBook } from '../components/Bookshelf/book'

interface BookOpeningState {
  /** The book on its way from the shelf to the 3D view, and where its cover was. */
  opening: { book: LibraryBook; from: DOMRect } | null
  start: (book: LibraryBook, from: DOMRect) => void
  end: () => void
}

export const useBookOpening = create<BookOpeningState>(set => ({
  opening: null,
  start: (book, from) => set({ opening: { book, from } }),
  end: () => set({ opening: null })
}))
