import { useId, useMemo } from 'react'
import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import { handleCoverError } from '@renderer/cover'
import { Logo } from '@renderer/components/Logo'
import {
  HeartIcon,
  PlayIcon,
  PauseIcon,
  MoreIcon,
  RadioIcon,
  SoundCloudIcon,
  YandexMusicIcon,
  YouTubeMusicIcon,
  RefreshIcon
} from '@renderer/components/Icons'

function UserAvatarFallbackIcon(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="6.6" r="3.3" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M3.6 17c0-3.3 2.9-5.2 6.4-5.2s6.4 1.9 6.4 5.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Bespoke harmonic wave pulse icon for the Personal Wave card header. */
function WavePulseMark({ size = 24 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M3 12.5h2.2l1.8-5 2.4 10 2.5-12 2.5 11.5 2-6.5 1.8 4H21"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChevronRightIcon({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M6 3.5L10.5 8 6 12.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * Dedicated mobile Home screen matching the reference hierarchy while keeping
 * the user's dynamic accent palette (`--accent`), existing icons and store flows.
 */
export function MobileHomePage(): JSX.Element {
  const t = useT()
  const waveUid = useId().replace(/:/g, '')

  const setSource = usePlayer((s) => s.setSource)
  const openLibrary = usePlayer((s) => s.openLibrary)
  const openMix = usePlayer((s) => s.openMix)
  const openRadioSetup = usePlayer((s) => s.openRadioSetup)
  const startPersonalRadio = usePlayer((s) => s.startPersonalRadio)
  const generateMixes = usePlayer((s) => s.generateMixes)
  const playQueue = usePlayer((s) => s.playQueue)
  const togglePlay = usePlayer((s) => s.togglePlay)

  const radioConfig = usePlayer((s) => s.radioConfig)
  const radioActive = usePlayer((s) => s.radioActive)
  const radioLoading = usePlayer((s) => s.radioLoading)
  const waveActive = usePlayer((s) => s.waveActive)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const myWave = usePlayer((s) => s.myWave)
  const playMyWave = usePlayer((s) => s.playMyWave)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const scAuth = usePlayer((s) => s.scAuth)
  const spAuth = usePlayer((s) => s.spAuth)
  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const mixSource = usePlayer((s) => s.mixSource)
  const setMixSource = usePlayer((s) => s.setMixSource)
  const connectSoundCloud = usePlayer((s) => s.connectSoundCloud)
  const scConnecting = usePlayer((s) => s.scConnecting)
  const profileAvatar = usePlayer((s) => s.profileAvatar)
  const avPosX = usePlayer((s) => s.avPosX)
  const avPosY = usePlayer((s) => s.avPosY)
  const avZoom = usePlayer((s) => s.avZoom)
  const homeAvatar = profileAvatar || scAuth?.avatar

  const mixes = usePlayer((s) => s.mixes)
  const mixesLoading = usePlayer((s) => s.mixesLoading)
  const recentlyPlayed = usePlayer((s) => s.recentlyPlayed)
  const hasAnySeedPool =
    likes.length > 0 || scLikes.length > 0 || recentlyPlayed.length > 0 || ymAuth != null || spAuth != null

  const isWavePlaying = (radioActive || waveActive) && isPlaying

  const scope = radioConfig?.scope ?? 'all'
  const sourceBadge =
    scope === 'youtube'
      ? { icon: <YouTubeMusicIcon size={12} />, name: 'YouTube Music' }
      : scope === 'soundcloud'
        ? { icon: <SoundCloudIcon size={12} />, name: 'SoundCloud' }
        : scope === 'yandex'
          ? { icon: <YandexMusicIcon size={12} />, name: t('yandexMusic') }
          : !radioConfig && ymAuth && myWave
            ? { icon: <YandexMusicIcon size={12} />, name: t('yandexMusic') }
            : { icon: <RadioIcon size={12} />, name: t('allServices') }

  const handleWavePlay = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (radioActive || waveActive) {
      togglePlay()
      return
    }
    if (!radioConfig && ymAuth && myWave?.tracks?.length) {
      playMyWave(0)
      return
    }
    void startPersonalRadio()
  }

  const handleWaveCardClick = (): void => {
    if (!radioConfig && ymAuth && myWave) {
      setSource('wave')
    } else {
      openRadioSetup()
    }
  }

  const mostPlayed = useMemo(() => {
    if (!recentlyPlayed.length) return []
    return [...recentlyPlayed]
      .sort(
        (a, b) =>
          (b.playCountLocal ?? 1) - (a.playCountLocal ?? 1) ||
          (b.playedAt ?? 0) - (a.playedAt ?? 0)
      )
      .slice(0, 4)
  }, [recentlyPlayed])

  const visibleMixes = mixes.slice(0, 4)
  const recentCovers = recentlyPlayed.slice(0, 12)
  const leadLines = t('waveFlowLead').split('\n')

  return (
    <section className="tracklist home mh-home">
      {/* Ambient top-screen flowing accent aura */}
      <div className="mh-ambient" aria-hidden />

      {/* Brand watermark + profile avatar header (replaces old top bar) */}
      <header className="mh-top-header">
        <div className="mh-brand">
          <Logo size={26} />
          <span className="mh-brand-name">Latency</span>
        </div>
        <button
          type="button"
          className="mh-avatar-btn"
          onClick={() => setSource('profile')}
          aria-label={t('profile')}
          title={t('profile')}
        >
          {homeAvatar ? (
            <img
              src={homeAvatar}
              alt=""
              style={{
                objectPosition: `${avPosX}% ${avPosY}%`,
                transformOrigin: `${avPosX}% ${avPosY}%`,
                transform: `scale(${avZoom})`
              }}
            />
          ) : (
            <UserAvatarFallbackIcon />
          )}
        </button>
      </header>

      {/* 1. Personal Wave Hero Card with motion-design layered ribbons & glowing sine wave */}
      <div
        className={`mh-wave-card ${isWavePlaying ? 'playing' : ''} ${radioLoading ? 'loading' : ''}`}
        role="button"
        tabIndex={0}
        onClick={handleWaveCardClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') handleWaveCardClick()
        }}
      >
        <div className="mh-wave-fx" aria-hidden>
          <div className="mh-ribbon mh-ribbon-a" />
          <div className="mh-ribbon mh-ribbon-b" />
          <svg
            className="mh-wave-svg"
            viewBox="0 0 400 220"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient
                id={`${waveUid}-stroke`}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1="180"
                x2="400"
                y2="90"
              >
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0" />
                <stop offset="16%" stopColor="var(--accent)" stopOpacity="0.18" />
                <stop offset="44%" stopColor="var(--accent-2)" stopOpacity="0.92" />
                <stop offset="72%" stopColor="#ffffff" stopOpacity="0.98" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.55" />
              </linearGradient>
              <linearGradient
                id={`${waveUid}-ghost`}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1="180"
                x2="400"
                y2="90"
              >
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0" />
                <stop offset="22%" stopColor="var(--accent)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="var(--accent-2)" stopOpacity="0.32" />
              </linearGradient>
              <linearGradient
                id={`${waveUid}-fill`}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1="90"
                x2="380"
                y2="220"
              >
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0" />
                <stop offset="24%" stopColor="var(--accent)" stopOpacity="0.24" />
                <stop offset="68%" stopColor="var(--accent-2)" stopOpacity="0.12" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
              </linearGradient>
              <filter id={`${waveUid}-glow`} x="-50%" y="-60%" width="200%" height="220%">
                <feGaussianBlur stdDeviation="6.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Translucent ribbon fold extending past both edges so no hard start appears */}
            <path
              className="mh-wave-area"
              d="M -60 202 C 30 204, 98 124, 152 130 C 194 136, 214 176, 260 156 C 308 134, 342 74, 440 108 L 440 235 L -60 235 Z"
              fill={`url(#${waveUid}-fill)`}
            />
            {/* Secondary ghost harmonic curve */}
            <path
              className="mh-wave-ghost"
              d="M -60 206 C 36 188, 118 108, 174 126 C 224 144, 246 184, 296 144 C 338 110, 370 88, 440 116"
              fill="none"
              stroke={`url(#${waveUid}-ghost)`}
              strokeWidth="2"
            />
            {/* Main glowing neon sine ribbon */}
            <path
              className="mh-wave-main"
              d="M -60 204 C 34 204, 108 124, 156 130 C 196 136, 218 176, 264 154 C 312 132, 342 74, 440 108"
              fill="none"
              stroke={`url(#${waveUid}-stroke)`}
              strokeWidth="3.2"
              strokeLinecap="round"
              filter={`url(#${waveUid}-glow)`}
            />
          </svg>
        </div>

        <div className="mh-wave-top">
          <div className="mh-wave-id">
            <span className="mh-wave-mark">
              <WavePulseMark size={24} />
            </span>
            <div className="mh-wave-meta">
              <span className="mh-wave-name">{t('personalWave')}</span>
              <span className="mh-wave-powered">
                {sourceBadge.icon}
                <span>
                  {t('poweredByPrefix')} {sourceBadge.name}
                </span>
              </span>
            </div>
          </div>
          <button
            type="button"
            className="mh-wave-more"
            aria-label={t('radioReconfigure')}
            onClick={(e) => {
              e.stopPropagation()
              openRadioSetup()
            }}
          >
            <MoreIcon size={18} />
          </button>
        </div>

        <h1 className="mh-wave-headline">
          {leadLines.map((line, i) => (
            <span key={i} className="mh-wave-line">
              {line}
              {i === leadLines.length - 1 && (
                <>
                  {' '}
                  <span className="mh-wave-accent">{t('waveFlowAccent')}</span>
                </>
              )}
            </span>
          ))}
        </h1>

        <div className="mh-wave-bottom">
          <button
            type="button"
            className={`mh-wave-play ${isWavePlaying ? 'active' : ''}`}
            aria-label={isWavePlaying ? t('pause') : t('playWave')}
            onClick={handleWavePlay}
            disabled={radioLoading}
          >
            {isWavePlaying ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
          </button>
        </div>
      </div>

      {/* 2. Your Likes Full-Width Accent Pill */}
      <button type="button" className="mh-likes-pill" onClick={() => setSource('likes')}>
        <span className="mh-likes-glow" aria-hidden />
        <span className="mh-likes-center">
          <HeartIcon size={20} />
          <span>{t('yourLikes')}</span>
        </span>
        <span className="mh-likes-arrow">
          <ChevronRightIcon size={16} />
        </span>
      </button>

      {/* 3. Most Played 2x2 Grid */}
      {mostPlayed.length > 0 && (
        <div className="mh-section">
          <div className="mh-sec-head">
            <h2 className="mh-sec-title">{t('mostPlayed')}</h2>
            <button type="button" className="mh-sec-all" onClick={() => setSource('recent')}>
              <span>{t('seeAll')}</span>
              <ChevronRightIcon size={14} />
            </button>
          </div>
          <div className="mh-mixes-grid">
            {mostPlayed.map((tr, i) => (
              <button
                key={tr.id}
                type="button"
                className="mh-mix-card"
                onClick={() => playQueue(mostPlayed, i)}
              >
                <div className="mh-mix-cover">
                  {tr.artwork ? (
                    <img
                      key={tr.artwork}
                      src={tr.artwork}
                      alt=""
                      onError={(e) => handleCoverError(e, tr)}
                    />
                  ) : (
                    <span>♫</span>
                  )}
                </div>
                <div className="mh-mix-meta">
                  <span className="mh-mix-title">{tr.title}</span>
                  <span className="mh-mix-sub">{tr.artist || '—'}</span>
                </div>
                <span className="mh-mix-more" aria-hidden>
                  <MoreIcon size={15} />
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 4. Your Mixes 2x2 Grid */}
      <div className="mh-section">
        <div className="mh-sec-head">
          <h2 className="mh-sec-title">{t('yourMixes')}</h2>
          <div className="mh-sec-actions">
            {scAuth && (
              <div className="mix-toggle mh-mix-toggle">
                <button
                  type="button"
                  className={mixSource === 'sc' ? 'active' : ''}
                  onClick={() => setMixSource('sc')}
                >
                  SC
                </button>
                <button
                  type="button"
                  className={mixSource === 'generated' ? 'active' : ''}
                  onClick={() => setMixSource('generated')}
                >
                  Gen
                </button>
              </div>
            )}
            <button
              type="button"
              className={`mh-sec-icon ${mixesLoading ? 'spinning' : ''}`}
              aria-label="Refresh mixes"
              disabled={mixesLoading}
              onClick={() => generateMixes(true)}
            >
              <RefreshIcon size={14} />
            </button>
            <button
              type="button"
              className="mh-sec-all"
              onClick={() => openLibrary({ kind: 'playlists' })}
            >
              <span>{t('seeAll')}</span>
              <ChevronRightIcon size={14} />
            </button>
          </div>
        </div>

        {visibleMixes.length > 0 ? (
          <div className="mh-mixes-grid">
            {visibleMixes.map((mix) => (
              <button
                key={mix.id}
                type="button"
                className="mh-mix-card"
                onClick={() => openMix(mix)}
              >
                <div className="mh-mix-cover">
                  {mix.cover ? (
                    <img
                      key={mix.cover}
                      src={mix.cover}
                      alt=""
                      onError={(e) => handleCoverError(e)}
                    />
                  ) : (
                    <span>♪</span>
                  )}
                </div>
                <div className="mh-mix-meta">
                  <span className="mh-mix-title">{mix.title}</span>
                  <span className="mh-mix-sub">{mix.subtitle}</span>
                </div>
                <span className="mh-mix-more" aria-hidden>
                  <MoreIcon size={15} />
                </span>
              </button>
            ))}
          </div>
        ) : mixesLoading ? (
          <div className="mh-mixes-grid">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="mh-mix-card skeleton" />
            ))}
          </div>
        ) : hasAnySeedPool ? (
          <button
            type="button"
            className="mh-mix-empty-cta"
            onClick={() => generateMixes(true)}
          >
            <RefreshIcon size={16} />
            <span>{t('yourMixes')}</span>
          </button>
        ) : !scAuth ? (
          <button
            type="button"
            className="mh-mix-empty-cta"
            disabled={scConnecting}
            onClick={() => connectSoundCloud()}
          >
            <SoundCloudIcon size={18} />
            <span>{scConnecting ? t('connecting') : t('signInSc')}</span>
          </button>
        ) : null}
      </div>

      {/* 5. Recently Played Horizontal Cover Strip with Title + Artist */}
      {recentCovers.length > 0 && (
        <div className="mh-section">
          <div className="mh-sec-head">
            <h2 className="mh-sec-title">{t('recentlyPlayed')}</h2>
            <button type="button" className="mh-sec-all" onClick={() => setSource('recent')}>
              <span>{t('seeAll')}</span>
              <ChevronRightIcon size={14} />
            </button>
          </div>
          <div className="mh-recent-strip">
            {recentCovers.map((tr, i) => (
              <button
                key={`${tr.id}-${i}`}
                type="button"
                className="mh-recent-card"
                onClick={() => playQueue(recentlyPlayed, i)}
                title={`${tr.title} — ${tr.artist || ''}`}
              >
                <div className="mh-recent-art">
                  {tr.artwork ? (
                    <img
                      key={tr.artwork}
                      src={tr.artwork}
                      alt=""
                      onError={(e) => handleCoverError(e, tr)}
                    />
                  ) : (
                    <span>♫</span>
                  )}
                </div>
                <span className="mh-recent-title">{tr.title}</span>
                <span className="mh-recent-artist">{tr.artist || '—'}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
