import { useUIStore } from '../../store/useUIStore'

/** An opal globe on a brass foot. Touching it switches the light on the shelf, and on the reading desk, on and off. */
export function ShelfLamp() {
  const { lampOn, toggleLamp } = useUIStore()
  return <button className="shelf-lamp" role="switch" aria-checked={lampOn} aria-label="서가 램프" title={lampOn ? '램프 끄기' : '램프 켜기'} onClick={toggleLamp}>
    <svg width="96" height="122" viewBox="0 0 96 122" aria-hidden="true">
      <defs>
        <radialGradient id="lamp-glass" cx="36%" cy="30%" r="78%"><stop offset="0" stopColor="#d9d2c6" /><stop offset=".35" stopColor="#a39a8c" /><stop offset=".8" stopColor="#5e564b" /><stop offset="1" stopColor="#3d362e" /></radialGradient>
        <radialGradient id="lamp-lit" cx="50%" cy="54%" r="54%"><stop offset="0" stopColor="#fffdf4" /><stop offset=".5" stopColor="#fff3d6" /><stop offset=".85" stopColor="#ffdfa6" /><stop offset="1" stopColor="#f6c67e" /></radialGradient>
        <linearGradient id="lamp-brass" x1="0" x2="1"><stop offset="0" stopColor="#6d5223" /><stop offset=".26" stopColor="#f7e2a6" /><stop offset=".5" stopColor="#c2994a" /><stop offset="1" stopColor="#4d3714" /></linearGradient>
        <filter id="lamp-contact" x="-30%" y="-200%" width="160%" height="500%"><feGaussianBlur stdDeviation="2.4" /></filter>
      </defs>
      <ellipse cx="52" cy="119" rx="30" ry="2.6" fill="#000" opacity=".75" filter="url(#lamp-contact)" />
      <path d="M39 88h18l3 12H36z" fill="url(#lamp-brass)" />
      <path d="M24 119c0-9 10-19 24-19s24 10 24 19z" fill="url(#lamp-brass)" /><path d="M24 119c0-1.200.2-2.300.6-3.400h46.800c.4 1.100.6 2.200.6 3.400z" fill="#2c1e0a" opacity=".55" />
      <circle cx="48" cy="48" r="44" fill="url(#lamp-glass)" />
      <circle className="shelf-lamp-lit" cx="48" cy="48" r="44" fill="url(#lamp-lit)" />
      <ellipse cx="33" cy="26" rx="11" ry="7" fill="#fff" opacity=".5" transform="rotate(-38 33 26)" />
    </svg>
  </button>
}
