// Both ornaments are lit like the books, from the upper left: a highlight there, the dark side at
// the lower right with a little light coming back off the wood, and a shadow thrown to the right.

const LEAVES: Array<[x: number, y: number, turn: number]> = [
  [24, 38, -40], [31, 53, 40], [30, 60, -50], [37, 74, 45], [38, 84, -45], [57, 18, -20], [51, 34, -60], [57, 40, 50],
  [48, 56, -55], [54, 64, 50], [48, 80, -50], [74, 57, 40], [65, 64, -20], [62, 76, 60], [55, 84, -10]
]
const VASE = 'M37 108h18c1 10-1 15 8 26 13 16 10 40-3 56H32c-13-16-16-40-3-56 9-11 7-16 8-26z'

function Vase() {
  return <svg className="shelf-ornament" width="120" height="194" viewBox="0 0 120 194" aria-hidden="true">
    <defs>
      <linearGradient id="vase-body" x1="19" x2="73" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="#b3a68f" /><stop offset=".2" stopColor="#efe7d8" /><stop offset=".4" stopColor="#ddd1bd" /><stop offset=".72" stopColor="#8f826e" /><stop offset=".93" stopColor="#4d4336" /><stop offset="1" stopColor="#75685a" />
      </linearGradient>
      <linearGradient id="vase-fall" y1="108" y2="190" x1="0" x2="0" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="#000" stopOpacity=".34" /><stop offset=".22" stopColor="#000" stopOpacity="0" /><stop offset=".42" stopColor="#1a100a" stopOpacity=".02" /><stop offset=".62" stopColor="#1a100a" stopOpacity=".14" /><stop offset=".82" stopColor="#1a100a" stopOpacity=".36" /><stop offset="1" stopColor="#1a100a" stopOpacity=".64" />
      </linearGradient>
      <radialGradient id="vase-shine"><stop offset="0" stopColor="#fff" stopOpacity=".95" /><stop offset=".4" stopColor="#fff" stopOpacity=".4" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
      <linearGradient id="leaf" x1="0" y1=".2" x2="1" y2=".8"><stop offset="0" stopColor="#c3cfa0" /><stop offset=".45" stopColor="#87976a" /><stop offset="1" stopColor="#3f4b30" /></linearGradient>
      <filter id="vase-blur" x="-40%" y="-20%" width="180%" height="140%"><feGaussianBlur stdDeviation="5" /></filter>
      <filter id="vase-contact" x="-30%" y="-200%" width="160%" height="500%"><feGaussianBlur stdDeviation="2.4" /></filter>
      <clipPath id="vase-clip"><path d={VASE} /></clipPath>
    </defs>
    <g transform="translate(17 9)" fill="#000" opacity=".5" filter="url(#vase-blur)">
      <path d={VASE} />
      {LEAVES.map(([x, y, turn]) => <ellipse key={`${x}-${y}`} cx={x} cy={y} rx="4" ry="7.500" transform={`rotate(${turn} ${x} ${y})`} />)}
    </g>
    <ellipse cx="54" cy="191" rx="32" ry="3" fill="#000" opacity=".8" filter="url(#vase-contact)" />
    <g fill="none" strokeLinecap="round">
      <g stroke="#454f34" strokeWidth="2"><path d="M46 112C44 84 36 58 22 34" /><path d="M46 112C47 76 50 46 58 12" /><path d="M47 112C52 88 62 70 76 54" /></g>
      <g stroke="#a4b083" strokeWidth=".7" transform="translate(-.5 0)"><path d="M46 112C44 84 36 58 22 34" /><path d="M46 112C47 76 50 46 58 12" /><path d="M47 112C52 88 62 70 76 54" /></g>
    </g>
    {LEAVES.map(([x, y, turn]) => <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
      {/* The gradient stays upright while the leaf turns, so every leaf is lit from the same side. */}
      <path fill="url(#leaf)" d={leafPath(turn)} />
      <path d={`M${tip(turn, -6)}L${tip(turn, 6)}`} stroke="#2f3a24" strokeOpacity=".5" strokeWidth=".6" />
    </g>)}
    <path d={VASE} fill="url(#vase-body)" />
    <g clipPath="url(#vase-clip)">
      <path d={VASE} fill="url(#vase-fall)" />
      <ellipse cx="32" cy="147" rx="7.500" ry="21" fill="url(#vase-shine)" transform="rotate(9 32 149)" />
      <ellipse cx="41" cy="118" rx="2.200" ry="8" fill="url(#vase-shine)" />
    </g>
    <ellipse cx="46" cy="108.500" rx="9.500" ry="2.600" fill="#d9cdb8" /><ellipse cx="46.500" cy="108.800" rx="7.600" ry="1.700" fill="#241b14" />
  </svg>
}

const point = (turn: number, along: number, across: number) => {
  const angle = turn * Math.PI / 180
  return `${(across * Math.cos(angle) - along * Math.sin(angle)).toFixed(2)} ${(across * Math.sin(angle) + along * Math.cos(angle)).toFixed(2)}`
}
const tip = (turn: number, along: number) => point(turn, along, 0)
const leafPath = (turn: number) => `M${tip(turn, -8.5)}C${point(turn, -4, 6)} ${point(turn, 4, 6)} ${tip(turn, 8.5)}C${point(turn, 4, -6)} ${point(turn, -4, -6)} ${tip(turn, -8.5)}Z`

function Globe() {
  return <svg className="shelf-ornament" width="124" height="120" viewBox="0 0 124 120" aria-hidden="true">
    <defs>
      <radialGradient id="globe-sea" cx="28" cy="33" r="58" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#a5c6c6" /><stop offset=".35" stopColor="#5b8a8d" /><stop offset="1" stopColor="#24474c" /></radialGradient>
      <radialGradient id="globe-shade" cx="29" cy="34" r="54" gradientUnits="userSpaceOnUse"><stop offset=".3" stopColor="#04100f" stopOpacity="0" /><stop offset=".7" stopColor="#04100f" stopOpacity=".5" /><stop offset=".93" stopColor="#020808" stopOpacity=".86" /><stop offset="1" stopColor="#20160d" stopOpacity=".7" /></radialGradient>
      <radialGradient id="globe-shine"><stop offset="0" stopColor="#fff" stopOpacity=".95" /><stop offset=".3" stopColor="#fff" stopOpacity=".5" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
      <linearGradient id="brass" x1="0" x2="1"><stop offset="0" stopColor="#7c5f2a" /><stop offset=".22" stopColor="#fff0bd" /><stop offset=".42" stopColor="#cfa853" /><stop offset=".8" stopColor="#59411a" /><stop offset="1" stopColor="#8a6b33" /></linearGradient>
      <linearGradient id="brass-ring" x1="0" y1="0" x2=".5" y2="1"><stop offset="0" stopColor="#fff0bd" /><stop offset=".35" stopColor="#c99f4b" /><stop offset="1" stopColor="#4a3413" /></linearGradient>
      <filter id="globe-blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="5" /></filter>
      <filter id="globe-contact" x="-30%" y="-200%" width="160%" height="500%"><feGaussianBlur stdDeviation="2.200" /></filter>
      <clipPath id="globe-clip"><circle cx="42" cy="51" r="34" /></clipPath>
    </defs>
    <g transform="translate(17 9)" fill="#000" opacity=".52" filter="url(#globe-blur)"><circle cx="42" cy="51" r="36" /><path d="M38 86h8v18h14v12H24v-12h14z" /></g>
    <ellipse cx="50" cy="116" rx="28" ry="3" fill="#000" opacity=".8" filter="url(#globe-contact)" />
    <path d="M39 91h6v14h-6z" fill="url(#brass)" />
    <path d="M20 116c0-7 9-11 22-11s22 4 22 11z" fill="url(#brass)" /><path d="M20 116c0-1 .3-2 .8-3h42.400c.5 1 .8 2 .8 3z" fill="#2c1e0a" opacity=".55" />
    <circle cx="42" cy="51" r="34" fill="url(#globe-sea)" />
    <g clipPath="url(#globe-clip)">
      <g fill="none" stroke="#e6e0c4" strokeOpacity=".2" strokeWidth=".6"><ellipse cx="42" cy="51" rx="14" ry="34" /><ellipse cx="42" cy="51" rx="26" ry="34" /><path d="M8 51q34 9 68 0M12 34q30 8 60 0M12 68q30 9 60 0" /></g>
      <g fill="#d3bd8b"><path d="M20 35c6-9 15-12 23-11 2 4-3 6-4 10-2 5-8 4-9 9-1 4-6 3-8 0s-4-5-2-8z" /><path d="M33 51c5-2 11 1 12 6 0 6-5 9-6 16-4-2-5-8-6-12s-3-7 0-10z" /><path d="M56 29c7 1 12 6 15 14-3 5-7 4-9 9-4-1-6-6-8-9 1-5-2-9 2-14z" /></g>
      <circle cx="42" cy="51" r="34.500" fill="url(#globe-shade)" />
      {/* Light coming back off the shelf, along the dark edge. */}
      <path d="M71 64A32 32 0 0 1 48 82" fill="none" stroke="#c79a68" strokeOpacity=".16" strokeWidth="1.600" strokeLinecap="round" />
      <ellipse cx="29" cy="35" rx="13" ry="9" fill="url(#globe-shine)" transform="rotate(-38 29 35)" />
    </g>
    <path d="M60 15A41 41 0 0 1 42 92" fill="none" stroke="#1b1206" strokeOpacity=".5" strokeWidth="5" strokeLinecap="round" />
    <path d="M60 15A41 41 0 0 1 42 92" fill="none" stroke="url(#brass-ring)" strokeWidth="3.600" strokeLinecap="round" />
    <circle cx="60" cy="15" r="3" fill="url(#brass)" />
  </svg>
}

/** Something to fill the end of a shelf that is not full. */
export function ShelfOrnament({ kind }: { kind: number }) {
  return kind % 2 === 0 ? <Vase /> : <Globe />
}
