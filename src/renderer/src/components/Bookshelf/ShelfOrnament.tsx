/** Something to fill the end of a shelf that is not full. */
export function ShelfOrnament({ kind }: { kind: number }) {
  if (kind % 2 === 0) return <svg className="shelf-ornament" width="92" height="190" viewBox="0 0 92 190" aria-hidden="true">
    <defs>
      <linearGradient id="shelf-vase" x1="0" x2="1"><stop offset="0" stopColor="#b9ad99" /><stop offset=".35" stopColor="#e9e0d0" /><stop offset="1" stopColor="#8d8271" /></linearGradient>
    </defs>
    <g fill="none" stroke="#7d8a62" strokeWidth="1.6" strokeLinecap="round">
      <path d="M46 112C44 84 36 58 22 34" /><path d="M46 112C47 76 50 46 58 12" /><path d="M47 112C52 88 62 70 76 54" />
    </g>
    <g fill="#8c9a70">
      {[[24, 38, -40], [31, 53, 40], [30, 60, -50], [37, 74, 45], [38, 84, -45], [57, 18, -20], [51, 34, -60], [57, 40, 50], [48, 56, -55], [54, 64, 50], [48, 80, -50], [74, 57, 40], [65, 64, -20], [62, 76, 60], [55, 84, -10]]
        .map(([x, y, turn]) => <ellipse key={`${x}-${y}`} cx={x} cy={y} rx="4.4" ry="8" transform={`rotate(${turn} ${x} ${y})`} />)}
    </g>
    <path d="M37 108h18c1 10-1 15 8 26 13 16 10 40-3 56H32c-13-16-16-40-3-56 9-11 7-16 8-26z" fill="url(#shelf-vase)" />
    <ellipse cx="46" cy="108.500" rx="9" ry="2.200" fill="#4a4034" />
  </svg>
  return <svg className="shelf-ornament" width="84" height="112" viewBox="0 0 84 112" aria-hidden="true">
    <defs>
      <radialGradient id="shelf-globe" cx=".36" cy=".3" r=".8"><stop offset="0" stopColor="#7fa0a3" /><stop offset=".55" stopColor="#3f6468" /><stop offset="1" stopColor="#14282b" /></radialGradient>
      <linearGradient id="shelf-brass" x1="0" x2="1"><stop offset="0" stopColor="#6e5423" /><stop offset=".4" stopColor="#dcb968" /><stop offset="1" stopColor="#5d451b" /></linearGradient>
    </defs>
    <path d="M39 88h6v14h-6z" fill="url(#shelf-brass)" /><path d="M22 112c0-7 8-11 20-11s20 4 20 11z" fill="url(#shelf-brass)" />
    <circle cx="42" cy="47" r="34" fill="url(#shelf-globe)" />
    <g fill="#c9b183" opacity=".62"><path d="M22 30c6-8 14-11 22-10 2 4-3 6-4 10-2 5-8 4-9 9-1 4-6 3-8 0s-3-6-1-9z" /><path d="M34 47c5-2 10 1 11 6 0 6-5 9-6 16-4-2-4-8-5-12s-3-7 0-10z" /><path d="M56 26c6 1 11 6 13 13-3 5-6 3-8 8-4-1-5-6-8-8 1-5-1-9 3-13z" /></g>
    <path d="M60 11A41 41 0 0 1 42 88" fill="none" stroke="url(#shelf-brass)" strokeWidth="3.500" strokeLinecap="round" />
  </svg>
}
