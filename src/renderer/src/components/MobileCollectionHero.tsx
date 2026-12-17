import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { useT } from '../i18n'
import { handleCoverError, useCachedCoverUrl } from '../cover'
import { PlayIcon, SearchIcon } from './Icons'
import {
  MobileSlotActiveContext,
  setMobileFilterElement
} from '../mobileChrome'

function isNativeIOSFilterOwned(): boolean {
  try {
    const w = window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string }
      webkit?: { messageHandlers?: { latencyAudio?: unknown } }
    }
    return Boolean(
      w.Capacitor?.isNativePlatform?.() &&
        w.Capacitor?.getPlatform?.() === 'ios' &&
        w.webkit?.messageHandlers?.latencyAudio
    )
  } catch {
    return false
  }
}

export interface MobileCollectionHeroProps {
  cover?: string
  accentColor?: string
  eyebrow?: ReactNode
  title: string
  subtitle?: ReactNode
  badgeIcon: ReactNode
  onBadgeClick?: () => void
  onPlay: () => void
  playDisabled?: boolean
  playLabel?: string
  extraActions?: ReactNode
  children?: ReactNode
  filter?: {
    value: string
    placeholder: string
    onChange: (next: string) => void
  }
}

/**
 * Unified mobile collection header (Playlists.png reference):
 * full-bleed zoomed & softly blurred cover fading into the page palette,
 * large title, icon badge pill + "Play" pill (not full width), and the
 * Liquid Glass track filter slot.
 */
export function MobileCollectionHero({
  cover,
  accentColor,
  eyebrow,
  title,
  subtitle,
  badgeIcon,
  onBadgeClick,
  onPlay,
  playDisabled,
  playLabel,
  extraActions,
  children,
  filter
}: MobileCollectionHeroProps): JSX.Element {
  const t = useT()
  const cachedCover = useCachedCoverUrl(cover)
  const slotActive = useContext(MobileSlotActiveContext)
  const filterSlotRef = useRef<HTMLDivElement>(null)
  const ownerRef = useRef<symbol | null>(null)
  if (!ownerRef.current) ownerRef.current = Symbol('mcolFilter')
  const nativeIOS = isNativeIOSFilterOwned()

  useEffect(() => {
    if (!slotActive || !filter) return
    const owner = ownerRef.current!
    setMobileFilterElement(filterSlotRef.current, owner)
    return () => setMobileFilterElement(null, owner)
  }, [slotActive, Boolean(filter)])

  const resolvedCover = cachedCover || cover

  return (
    <>
      <header className="mcol-hero">
        <div
          className="mcol-hero-bg"
          style={
            !resolvedCover && accentColor
              ? {
                  background: `radial-gradient(95% 85% at 62% 18%, ${accentColor}52, transparent 74%)`
                }
              : undefined
          }
        >
          {resolvedCover && (
            <img
              key={resolvedCover}
              src={resolvedCover}
              alt=""
              onError={(e) => handleCoverError(e)}
            />
          )}
          <div
            className="mcol-hero-tint"
            style={
              accentColor
                ? {
                    background: `radial-gradient(85% 75% at 72% 15%, ${accentColor}30, transparent 70%)`
                  }
                : undefined
            }
          />
          <div className="mcol-hero-fade" />
        </div>

        <div className="mcol-hero-inner">
          {eyebrow && <div className="mcol-eyebrow">{eyebrow}</div>}
          <h1 className="mcol-title">{title}</h1>
          {subtitle && <div className="mcol-sub">{subtitle}</div>}

          <div className="mcol-cta-row">
            {onBadgeClick ? (
              <button type="button" className="mcol-badge-pill interactive" onClick={onBadgeClick}>
                {badgeIcon}
              </button>
            ) : (
              <span className="mcol-badge-pill" aria-hidden="true">
                {badgeIcon}
              </span>
            )}
            <button
              type="button"
              className="mcol-play-btn"
              onClick={onPlay}
              disabled={playDisabled}
            >
              <PlayIcon size={17} />
              <span>{playLabel ?? t('play')}</span>
            </button>
            {extraActions}
          </div>
        </div>
      </header>

      {children}

      {filter && (
        <div
          ref={filterSlotRef}
          className={`mcol-filter-slot ${nativeIOS ? 'is-native-slot' : ''}`}
        >
          <div className="mcol-filter-glass">
            <SearchIcon size={16} />
            <input
              type="search"
              className="mcol-filter-input"
              placeholder={filter.placeholder}
              value={filter.value}
              onChange={(e) => filter.onChange(e.target.value)}
            />
            {filter.value && (
              <button
                type="button"
                className="mcol-filter-clear"
                onClick={() => filter.onChange('')}
                aria-label="Clear"
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}
    </>
  )
}
