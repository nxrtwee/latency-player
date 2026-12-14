import { useId } from 'react'

/**
 * Bespoke architectural SVG iconography built exclusively for the Library view
 * and its sidebar entry — multi-layered gradients, crisp 1.5px geometry and
 * subtle inner highlights so no cheap/reused generic glyphs appear here.
 */

export function SidebarLibraryIcon({ size = 18 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="3.2"
        y="4.2"
        width="4.2"
        height="15.6"
        rx="1.3"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect
        x="9.5"
        y="4.2"
        width="4.2"
        height="15.6"
        rx="1.3"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <path
        d="M15.8 5.2 L19.4 4.3 C20.1 4.1 20.8 4.6 21.0 5.3 L22.1 18.2 C22.2 18.9 21.7 19.6 21.0 19.7 L17.3 20.2 C16.6 20.3 15.9 19.8 15.9 19.1 Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <circle cx="5.3" cy="15.8" r="0.9" fill="currentColor" />
      <line x1="11.6" y1="7.5" x2="11.6" y2="12.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

export function LibLikesArt({ size = 54 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-bg`} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff476c" />
          <stop offset="55%" stopColor="#ff1e4d" />
          <stop offset="100%" stopColor="#990b2e" />
        </linearGradient>
        <linearGradient id={`${uid}-shine`} x1="16" y1="14" x2="48" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.04" />
        </linearGradient>
      </defs>
      {/* Subtle vinyl disc tucked behind the sculpted heart */}
      <circle cx="42" cy="24" r="15" fill="#181216" stroke="rgba(255,255,255,0.16)" strokeWidth="1.2" />
      <circle cx="42" cy="24" r="10.5" stroke="rgba(255,255,255,0.12)" strokeWidth="0.9" strokeDasharray="3 2" />
      <circle cx="42" cy="24" r="3.4" fill="#ff3c64" />
      {/* Faceted floating glass heart */}
      <path
        d="M30 53.5 C29.2 53.5 28.4 53.2 27.8 52.6 C19.1 44.8 11 37.8 11 26.8 C11 20.1 16.2 15 22.6 15 C26.2 15 29.4 16.8 31.3 19.6 C33.2 16.8 36.4 15 40 15 C46.4 15 51.6 20.1 51.6 26.8 C51.6 37.8 43.5 44.8 34.8 52.6 C34.2 53.2 33.4 53.5 32.6 53.5 Z"
        fill={`url(#${uid}-bg)`}
      />
      <path
        d="M30 53.5 C29.2 53.5 28.4 53.2 27.8 52.6 C19.1 44.8 11 37.8 11 26.8 C11 20.1 16.2 15 22.6 15 C26.2 15 29.4 16.8 31.3 19.6 C33.2 16.8 36.4 15 40 15 C46.4 15 51.6 20.1 51.6 26.8 C51.6 37.8 43.5 44.8 34.8 52.6 C34.2 53.2 33.4 53.5 32.6 53.5 Z"
        stroke={`url(#${uid}-shine)`}
        strokeWidth="1.4"
      />
      {/* Precision pulse inside heart */}
      <path
        d="M21 31 H25.2 L27.6 25.2 L31.2 36.2 L34.2 28.6 L36.3 31 H41.5"
        stroke="rgba(255,255,255,0.9)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function LibPlaylistsArt({ size = 54 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-front`} x1="12" y1="16" x2="54" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#9d7bff" />
          <stop offset="55%" stopColor="#6c43ff" />
          <stop offset="100%" stopColor="#351996" />
        </linearGradient>
        <linearGradient id={`${uid}-back`} x1="18" y1="8" x2="50" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#463386" />
          <stop offset="100%" stopColor="#22174a" />
        </linearGradient>
      </defs>
      {/* Back sleeve cards */}
      <rect x="18" y="8" width="34" height="34" rx="7" fill={`url(#${uid}-back)`} stroke="rgba(255,255,255,0.12)" />
      <rect x="13" y="13" width="36" height="36" rx="8" fill="#2d1f61" stroke="rgba(255,255,255,0.16)" />
      {/* Front jewel card */}
      <rect
        x="9"
        y="18"
        width="38"
        height="38"
        rx="9"
        fill={`url(#${uid}-front)`}
        stroke="rgba(255,255,255,0.34)"
        strokeWidth="1.3"
      />
      {/* Equalizer architectural bars */}
      <rect x="18" y="34" width="3.8" height="12" rx="1.9" fill="#ffffff" fillOpacity="0.92" />
      <rect x="25.8" y="27" width="3.8" height="19" rx="1.9" fill="#ffffff" />
      <rect x="33.6" y="31" width="3.8" height="15" rx="1.9" fill="#ffffff" fillOpacity="0.86" />
      <circle cx="38" cy="24.5" r="2.2" fill="#e9dcff" />
    </svg>
  )
}

export function LibOfflineArt({ size = 54 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-orb`} x1="10" y1="8" x2="54" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#32efb0" />
          <stop offset="60%" stopColor="#0ea877" />
          <stop offset="100%" stopColor="#08563f" />
        </linearGradient>
      </defs>
      {/* Precision orbital ring */}
      <circle cx="32" cy="32" r="24" stroke="rgba(50,239,176,0.22)" strokeWidth="1.4" strokeDasharray="5 3" />
      <circle cx="32" cy="32" r="19" fill={`url(#${uid}-orb)`} stroke="rgba(255,255,255,0.32)" strokeWidth="1.3" />
      {/* Downward precision chevron & shelf */}
      <path
        d="M32 20 V36 M25.5 30.5 L32 37 L38.5 30.5"
        stroke="#06281e"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M23.5 42.5 H40.5"
        stroke="#06281e"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      {/* Corner node spark */}
      <circle cx="48" cy="16" r="3.4" fill="#70ffd1" />
    </svg>
  )
}

/* ---- Bespoke Service Emblems (44x44) ---- */

export function YandexServiceEmblem({ size = 44 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-g`} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffe14d" />
          <stop offset="55%" stopColor="#ffb300" />
          <stop offset="100%" stopColor="#ff6b00" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="13" fill={`url(#${uid}-g)`} />
      <rect x="3.6" y="3.6" width="40.8" height="40.8" rx="12.4" stroke="rgba(255,255,255,0.38)" strokeWidth="1.2" />
      {/* Sculpted harmonic acoustic ribbon + note crest */}
      <circle cx="24" cy="24" r="12.5" fill="#181205" fillOpacity="0.92" />
      <path
        d="M19 30 V20.2 C19 18.7 20.1 17.5 21.6 17.2 L29.2 15.6 C30.1 15.4 31 16.1 31 17 V26.8"
        stroke="#ffd338"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17.8" cy="30" r="2.7" fill="#ffd338" />
      <circle cx="28.3" cy="27.4" r="2.7" fill="#ff9f1c" />
    </svg>
  )
}

export function YoutubeServiceEmblem({ size = 44 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-g`} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff415b" />
          <stop offset="60%" stopColor="#ff0033" />
          <stop offset="100%" stopColor="#9e001f" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="13" fill={`url(#${uid}-g)`} />
      <rect x="3.6" y="3.6" width="40.8" height="40.8" rx="12.4" stroke="rgba(255,255,255,0.34)" strokeWidth="1.2" />
      <circle cx="24" cy="24" r="12.5" stroke="rgba(255,255,255,0.88)" strokeWidth="1.7" />
      <circle cx="24" cy="24" r="9.2" fill="#180509" fillOpacity="0.72" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
      <path d="M21.4 18.8 L30.6 24 L21.4 29.2 Z" fill="#ffffff" strokeLinejoin="round" />
    </svg>
  )
}

export function SoundCloudServiceEmblem({ size = 44 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-g`} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff8a3d" />
          <stop offset="60%" stopColor="#ff5500" />
          <stop offset="100%" stopColor="#b82b00" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="13" fill={`url(#${uid}-g)`} />
      <rect x="3.6" y="3.6" width="40.8" height="40.8" rx="12.4" stroke="rgba(255,255,255,0.34)" strokeWidth="1.2" />
      {/* Precision equalizer cloud skyline */}
      <line x1="12.5" y1="24" x2="12.5" y2="31.5" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" opacity="0.75" />
      <line x1="16.3" y1="20" x2="16.3" y2="31.5" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" opacity="0.88" />
      <line x1="20.1" y1="17.2" x2="20.1" y2="31.5" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" />
      <path
        d="M23.5 31.5 H33.2 C35.8 31.5 37.8 29.5 37.8 27 C37.8 24.6 35.9 22.7 33.5 22.6 C32.7 18.6 29.2 16 25.1 16.6 C24.3 16.7 23.5 17 23.5 17.8 Z"
        fill="#ffffff"
      />
    </svg>
  )
}

export function LocalServiceEmblem({ size = 44 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-g`} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#58f2bc" />
          <stop offset="65%" stopColor="#16b984" />
          <stop offset="100%" stopColor="#0a664a" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="13" fill={`url(#${uid}-g)`} />
      <rect x="3.6" y="3.6" width="40.8" height="40.8" rx="12.4" stroke="rgba(255,255,255,0.34)" strokeWidth="1.2" />
      <path
        d="M13 18 C13 16.6 14.1 15.5 15.5 15.5 H20.8 L23.4 18.5 H32.5 C33.9 18.5 35 19.6 35 21 V30.5 C35 31.9 33.9 33 32.5 33 H15.5 C14.1 33 13 31.9 13 30.5 Z"
        fill="#08241b"
        fillOpacity="0.88"
      />
      <path
        d="M17.5 26 H20 L21.8 22.2 L24.1 29.3 L26.3 24 L27.9 26 H30.5"
        stroke="#63ffd1"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function SpotifyServiceEmblem({ size = 44 }: { size?: number }): JSX.Element {
  const uid = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-g`} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3bf07b" />
          <stop offset="60%" stopColor="#1db954" />
          <stop offset="100%" stopColor="#0d6e30" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="13" fill={`url(#${uid}-g)`} />
      <rect x="3.6" y="3.6" width="40.8" height="40.8" rx="12.4" stroke="rgba(255,255,255,0.34)" strokeWidth="1.2" />
      <circle cx="24" cy="24" r="12.5" fill="#071e0f" fillOpacity="0.9" />
      <path d="M16.4 19.6 C21.8 17.9 28 18.3 32.5 21.1" stroke="#36eb75" strokeWidth="2.3" strokeLinecap="round" />
      <path d="M17.8 24.4 C22.1 23 27 23.4 30.7 25.7" stroke="#36eb75" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M19.2 29 C22.6 28 26.2 28.3 29 30" stroke="#36eb75" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  )
}

/* ---- Bespoke Folder Row Mini Glyphs (16x16) ---- */

export function FolderHeartGlyph({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M9 15.2 C8.7 15.2 8.4 15.1 8.2 14.9 C5.1 12.2 2.4 9.7 2.4 6.2 C2.4 4.1 4.1 2.5 6.1 2.5 C7.3 2.5 8.4 3.1 9 4.1 C9.6 3.1 10.7 2.5 11.9 2.5 C13.9 2.5 15.6 4.1 15.6 6.2 C15.6 9.7 12.9 12.2 9.8 14.9 C9.6 15.1 9.3 15.2 9 15.2 Z"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="currentColor"
        fillOpacity="0.18"
      />
    </svg>
  )
}

export function FolderListGlyph({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.2" y="3.2" width="13.6" height="11.6" rx="2.6" stroke="currentColor" strokeWidth="1.45" />
      <line x1="5.2" y1="6.8" x2="10.2" y2="6.8" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <line x1="5.2" y1="9.6" x2="9.2" y2="9.6" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <path d="M12.2 6.6 V11.4 M12.2 6.6 L14.1 7.2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <circle cx="11.4" cy="11.5" r="1.2" fill="currentColor" />
    </svg>
  )
}

export function FolderOfflineGlyph({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="6.7" stroke="currentColor" strokeWidth="1.45" />
      <path d="M9 5.2 V10.6 M6.6 8.5 L9 10.9 L11.4 8.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="6.4" y1="12.7" x2="11.6" y2="12.7" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  )
}

export function FolderImportGlyph({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.2 V9.4 M5.2 6.8 L8 9.7 L10.8 6.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 10.6 V12.3 C3 12.9 3.5 13.4 4.1 13.4 H11.9 C12.5 13.4 13 12.9 13 12.3 V10.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

export function CrumbBackArrow({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M12.5 8 H4 M7.2 4.5 L3.7 8 L7.2 11.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
