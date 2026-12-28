const CJK = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/
const escaped = (char: string) => char.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')

/**
 * The words as a printed page may have them: broken over two lines (Korean anywhere in a word,
 * Latin at a hyphen), and in Korean with or without the space.
 */
export function searchPattern(query: string): RegExp | null {
  const chars = [...query.normalize('NFC').trim().replace(/\s+/g, ' ')]
  if (!chars.length) return null
  let source = ''
  chars.forEach((char, i) => {
    if (char === ' ') return
    const previous = chars[i - 1]
    if (previous === ' ') source += CJK.test(char) && CJK.test(chars[i - 2]) ? '\\s*' : '\\s+'
    else if (previous) source += CJK.test(char) && CJK.test(previous) ? '(?:\\s*[\\r\\n]\\s*)?' : '(?:-?[\\r\\n]+)?'
    source += escaped(char)
  })
  return new RegExp(source, 'giu')
}
