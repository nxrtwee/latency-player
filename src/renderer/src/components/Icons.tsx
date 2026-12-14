// Minimal inline SVG icon set (lucide-style). All use currentColor so existing
// color CSS keeps working. Filled glyphs for transport controls, stroked for the rest.
import type { SVGProps, ReactNode } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function Svg({ size = 18, children, ...rest }: IconProps & { children: ReactNode }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}

export const PlayIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <polygon points="6 4 20 12 6 20" fill="currentColor" stroke="none" />
  </Svg>
)

export const RadioIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M16.5 4.5 7 8" />
    <rect x="3" y="8" width="18" height="12" rx="2" />
    <circle cx="8" cy="14" r="3" />
    <line x1="16" y1="12" x2="17" y2="12" />
    <line x1="16" y1="16" x2="17" y2="16" />
  </Svg>
)

export const PauseIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
    <rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
  </Svg>
)

export const PrevIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <polygon points="19 20 9 12 19 4" fill="currentColor" stroke="none" />
    <rect x="5" y="4" width="2.4" height="16" rx="1" fill="currentColor" stroke="none" />
  </Svg>
)

export const NextIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <polygon points="5 4 15 12 5 20" fill="currentColor" stroke="none" />
    <rect x="16.6" y="4" width="2.4" height="16" rx="1" fill="currentColor" stroke="none" />
  </Svg>
)

export const ShuffleIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M16 3h5v5" />
    <path d="M4 20 21 3" />
    <path d="M21 16v5h-5" />
    <path d="M15 15l6 6" />
    <path d="M4 4l5 5" />
  </Svg>
)

export const RepeatIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="m17 2 4 4-4 4" />
    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
    <path d="m7 22-4-4 4-4" />
    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
  </Svg>
)

export const RepeatOneIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="m17 2 4 4-4 4" />
    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
    <path d="m7 22-4-4 4-4" />
    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    <path d="M11 10h1v4" />
  </Svg>
)

export const VolumeIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19" fill="currentColor" stroke="none" />
    <path d="M16 9a3 3 0 0 1 0 6" />
    <path d="M19.5 6.5a7 7 0 0 1 0 11" />
  </Svg>
)

export const PlusIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Svg>
)

export const RefreshIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v5h-5" />
  </Svg>
)

export const CloseIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </Svg>
)

export const KeyboardIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="2" y="6" width="20" height="12" rx="2" />
    <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
  </Svg>
)

export const MouseIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="6" y="3" width="12" height="18" rx="6" />
    <path d="M12 7v4" />
  </Svg>
)

export const SearchIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </Svg>
)

const heartPath =
  'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z'

export const HeartIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d={heartPath} />
  </Svg>
)

export const HeartFilledIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d={heartPath} fill="currentColor" />
  </Svg>
)

export const HomeIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5 9.5V21h14V9.5" />
  </Svg>
)

export const CompassIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <polygon points="16 8 14 14 8 16 10 10" fill="currentColor" stroke="none" />
  </Svg>
)

/** Back navigation (components/BackButton.tsx). Arrow, not a bare chevron: a
    chevron alone reads as "collapse" here — Sidebar already uses one for that. */
export const BackIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M19 12H5" />
    <path d="m11 18-6-6 6-6" />
  </Svg>
)

/**
 * Personal radio. Broadcast arcs coming off a heart: the station is built out of what
 * you liked, which is the one thing that distinguishes it from RadioIcon above (a
 * receiver — a station someone else programmed).
 */
export const PersonalRadioIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path
      d="M12 20s-5.5-3.6-7.2-6.5A4.2 4.2 0 0 1 12 8.6a4.2 4.2 0 0 1 7.2 4.9C17.5 16.4 12 20 12 20z"
      fill="currentColor"
      stroke="none"
    />
    <path d="M5.6 6.1a9 9 0 0 1 12.8 0" opacity="0.85" />
    <path d="M8.4 3.1a13 13 0 0 1 7.2 0" opacity="0.5" />
  </Svg>
)

export const ActivityIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M3 12h4l2.5 7 5-16 2.5 9H21" />
  </Svg>
)

export const ClockIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Svg>
)

export const FolderIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
  </Svg>
)

export const SoundCloudIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 16v-4" />
    <path d="M7 16v-6" />
    <path d="M10 16V8" />
    <path d="M13 16V7" />
    <path d="M13 9.5a4 4 0 0 1 7 2.5 3 3 0 0 1-1 4h-6" />
  </Svg>
)

export const YandexIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M14.5 7v10" />
    <path d="M14.5 7h-2a2.5 2.5 0 0 0 0 5h2" />
    <path d="M14 12 9.5 17" />
  </Svg>
)

export const YandexMusicIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <polygon points="10 8.5 16 12 10 15.5" fill="currentColor" stroke="none" />
  </Svg>
)

export const YouTubeMusicIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" opacity="0.6" />
    <polygon points="10.5 9.2 15.2 12 10.5 14.8" fill="currentColor" stroke="none" />
  </Svg>
)

export const RealYouTubeMusicIcon = ({
  size = 18,
  className,
  bg = true
}: {
  size?: number
  className?: string
  bg?: boolean
}): JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    {bg && <circle cx="12" cy="12" r="11" fill="#FF0033" />}
    <circle
      cx="12"
      cy="12"
      r={bg ? 6.8 : 9}
      stroke="#fff"
      strokeWidth={bg ? 1.5 : 1.7}
      fill={bg ? 'none' : '#FF0033'}
    />
    <polygon points="10.2,8.8 15.6,12 10.2,15.2" fill="#fff" />
  </svg>
)

// SoundCloud brand mark, redrawn as a flat single-color inline SVG (the official
// cloud-and-waveform silhouette). Replaces the full-color PNG app-icon, which read
// as a "sticker" over avatars. Defaults to currentColor so it blends into each
// context; pass `color` to force a tone (badges over artists use a neutral white).
export const RealSoundCloudIcon = ({
  size = 18,
  className,
  color = 'currentColor'
}: {
  size?: number
  className?: string
  color?: string
}): JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={color}
    aria-hidden="true"
    className={className}
    style={{ display: 'block' }}
  >
    <path d="M23.999 14.165c-.052 1.796-1.612 3.169-3.4 3.169h-8.18a.68.68 0 0 1-.675-.683V7.862a.747.747 0 0 1 .452-.724s.75-.513 2.333-.513a5.364 5.364 0 0 1 2.763.755 5.433 5.433 0 0 1 2.57 3.54c.282-.08.574-.121.868-.12.884 0 1.73.358 2.347.992s.948 1.49.922 2.373ZM10.721 8.421c.247 2.98.427 5.697 0 8.672a.264.264 0 0 1-.53 0c-.395-2.946-.22-5.718 0-8.672a.264.264 0 0 1 .53 0ZM9.072 9.448c.285 2.659.37 4.986-.006 7.655a.277.277 0 0 1-.55 0c-.331-2.63-.256-5.02 0-7.655a.277.277 0 0 1 .556 0Zm-1.663-.257c.27 2.726.39 5.171 0 7.904a.266.266 0 0 1-.532 0c-.38-2.69-.257-5.21 0-7.904a.266.266 0 0 1 .532 0Zm-1.647.77a26.108 26.108 0 0 1-.008 7.147.272.272 0 0 1-.542 0 27.955 27.955 0 0 1 0-7.147.275.275 0 0 1 .55 0Zm-1.67 1.769c.421 1.865.228 3.5-.029 5.388a.257.257 0 0 1-.514 0c-.21-1.858-.398-3.549 0-5.389a.272.272 0 0 1 .543 0Zm-1.655-.273c.388 1.897.26 3.508-.01 5.412-.026.28-.514.283-.54 0-.244-1.878-.347-3.54-.01-5.412a.283.283 0 0 1 .56 0Zm-1.668.911c.4 1.268.257 2.292-.026 3.572a.257.257 0 0 1-.514 0c-.241-1.262-.354-2.312-.023-3.572a.283.283 0 0 1 .563 0Z" />
  </svg>
)

export const RealYandexMusicIcon = ({
  size = 18,
  bg = true,
  ...rest
}: IconProps & { bg?: boolean }): JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" {...rest}>
    {bg && <rect width="48" height="48" rx="10" fill="#000000" />}
    <polygon
      fill="#ffd000"
      points="24,4 25.7,17.7 34,6.7 28.6,19.4 41.3,14 30.3,22.3 44,24 30.3,25.7 41.3,34 28.6,28.6 34,41.3 25.7,30.3 24,44 22.3,30.3 14,41.3 19.4,28.6 6.7,34 17.7,25.7 4,24 17.7,22.3 6.7,14 19.4,19.4 14,6.7 22.3,17.7"
    />
  </svg>
)

export const SpotifyIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M7.5 9.5c3-1 6.5-.6 9 1" />
    <path d="M8 12.5c2.4-.8 5-.4 7 .8" />
    <path d="M8.5 15.3c1.8-.6 3.8-.3 5.3.6" />
  </Svg>
)

export const RealSpotifyIcon = ({
  size = 16,
  bg = true,
  className = ''
}: {
  size?: number
  bg?: boolean
  className?: string
}): JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="11" fill={bg ? '#1DB954' : '#1ED760'} />
    <path
      d="M6.8 9.2c3.5-1.1 8-.7 10.9 1.1"
      fill="none"
      stroke="#08120c"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
    <path
      d="M7.6 12.4c2.8-.9 6.3-.5 8.7 1"
      fill="none"
      stroke="#08120c"
      strokeWidth="1.7"
      strokeLinecap="round"
    />
    <path
      d="M8.4 15.4c2.1-.6 4.7-.4 6.5.7"
      fill="none"
      stroke="#08120c"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
)

export const YouTubeIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="3" y="6" width="18" height="12" rx="3" />
    <polygon points="11 9.5 15 12 11 14.5" fill="currentColor" stroke="none" />
  </Svg>
)

export const DownloadIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 3v12" />
    <path d="m7 11 5 5 5-5" />
    <path d="M5 21h14" />
  </Svg>
)

export const CheckIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="m20 6-11 11-5-5" />
  </Svg>
)

export const MoreIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
  </Svg>
)

export const QueueIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 6h16" />
    <path d="M4 12h10" />
    <path d="M4 18h10" />
    <polygon points="17 13 21 15.5 17 18" fill="currentColor" stroke="none" />
  </Svg>
)

export const DevicesIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="2" y="5" width="14" height="10" rx="2" />
    <rect x="16" y="9" width="6" height="10" rx="1.5" />
    <path d="M5 19h6" />
  </Svg>
)

export const ExpandIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 9V4h5" />
    <path d="M20 9V4h-5" />
    <path d="M4 15v5h5" />
    <path d="M20 15v5h-5" />
  </Svg>
)

export const ChevronDownIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
)

export const ChevronLeftIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="m15 18-6-6 6-6" />
  </Svg>
)

export const ChevronRightIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="m9 18 6-6-6-6" />
  </Svg>
)

export const SettingsIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </Svg>
)

export const LyricsIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M4 5h11" />
    <path d="M4 10h9" />
    <path d="M4 15h7" />
    <path d="M17 14a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z" />
    <path d="M19.5 16V8l2.5 1.2" />
  </Svg>
)

export const EqualizerIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M6 4v16" />
    <path d="M12 4v16" />
    <path d="M18 4v16" />
    <circle cx="6" cy="9" r="2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="15" r="2" fill="currentColor" stroke="none" />
    <circle cx="18" cy="8" r="2" fill="currentColor" stroke="none" />
  </Svg>
)

export const AutopilotIcon = (p: IconProps): JSX.Element => (
  // Infinity — "keep playing, endlessly" reads cleaner than the old crosshair.
  <Svg {...p}>
    <path d="M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8z" />
  </Svg>
)

export const CommentIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.6-.8L3 21l1.8-5.9A8.5 8.5 0 0 1 12.5 3a8.38 8.38 0 0 1 8.5 8.5Z" />
  </Svg>
)

export const ImageIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <path d="m21 15-5-5L5 21" />
  </Svg>
)

export const EditIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </Svg>
)

export const FilmIcon = (p: IconProps): JSX.Element => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M7 3v18M17 3v18M3 8h4M17 8h4M3 16h4M17 16h4" />
  </Svg>
)
