import { type ReactNode } from 'react'
import { useT } from '../i18n'
import { handleCoverError, useCachedCoverUrl } from '../cover'
import { PlayIcon, SearchIcon } from './Icons'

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
        <div className="mcol-filter-slot">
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
