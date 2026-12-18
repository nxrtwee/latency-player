import { useEffect, useState } from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import {
  HeartIcon,
  ClockIcon,
  FolderIcon,
  CompassIcon,
  RefreshIcon,
  SoundCloudIcon,
  YandexMusicIcon,
  YouTubeMusicIcon,
  DownloadIcon,
  PlayIcon,
  PauseIcon,
  RadioIcon,
  MoreIcon,
  ChevronRightIcon
} from './Icons'
import type { Track } from '@shared/types'
import type { Source } from '../store'
import { DEFAULT_RADIO_CONFIG, type RadioScope } from '../radio'
import { MixBadge } from './ProviderBadge'
import { HomeBento } from './HomeBento'
import { HorizontalStrip } from './HorizontalStrip'
import { handleCoverError } from '../cover'
import { isMobileShell } from '../mobileChrome'

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return 'Good night'
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}

function Card({ track, onClick }: { track: Track; onClick: () => void }): JSX.Element {
  return (
    <button className="home-card" onClick={onClick} title={`${track.title} — ${track.artist || ''}`}>
      <div className="home-card-art">
        {track.artwork ? <img key={track.artwork} src={track.artwork} alt="" onError={(e) => handleCoverError(e, track)} /> : <span>♫</span>}
      </div>
      <span className="home-card-title">{track.title}</span>
      <span className="home-card-sub">{track.artist || 'Unknown artist'}</span>
    </button>
  )
}

export function HomePage(): JSX.Element {
  const setSource = usePlayer((s) => s.setSource)
  const openPlaylist = usePlayer((s) => s.openPlaylist)
  const recentlyPlayed = usePlayer((s) => s.recentlyPlayed)
  const playlists = usePlayer((s) => s.playlists)
  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const tracks = usePlayer((s) => s.tracks)
  const playQueue = usePlayer((s) => s.playQueue)
  const mixes = usePlayer((s) => s.mixes)
  const mixesLoading = usePlayer((s) => s.mixesLoading)
  const mixesReal = usePlayer((s) => s.mixesReal)
  const openMix = usePlayer((s) => s.openMix)
  const generateMixes = usePlayer((s) => s.generateMixes)
  const scAuth = usePlayer((s) => s.scAuth)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const scConnecting = usePlayer((s) => s.scConnecting)
  const connectSoundCloud = usePlayer((s) => s.connectSoundCloud)
  const disconnectSoundCloud = usePlayer((s) => s.disconnectSoundCloud)
  const mixSource = usePlayer((s) => s.mixSource)
  const setMixSource = usePlayer((s) => s.setMixSource)
  const showHomeMixes = usePlayer((s) => s.showHomeMixes)
  const spAuth = usePlayer((s) => s.spAuth)
  const mixesVisible =
    showHomeMixes &&
    (mixes.length > 0 ||
      scAuth != null ||
      ymAuth != null ||
      spAuth != null ||
      likes.length > 0 ||
      recentlyPlayed.length > 0 ||
      mixesLoading)
  const myWave = usePlayer((s) => s.myWave)
  const playMyWave = usePlayer((s) => s.playMyWave)
  const offlineCount = usePlayer((s) => s.offlineIds.length)
  const skin = usePlayer((s) => s.skin)
  const visual = usePlayer((s) => s.visual)
  const lang = usePlayer((s) => s.lang)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const togglePlay = usePlayer((s) => s.togglePlay)
  const waveActive = usePlayer((s) => s.waveActive)
  const radioActive = usePlayer((s) => s.radioActive)
  const radioConfig = usePlayer((s) => s.radioConfig)
  const radioLoading = usePlayer((s) => s.radioLoading)
  const openRadioSetup = usePlayer((s) => s.openRadioSetup)
  const saveRadioConfig = usePlayer((s) => s.saveRadioConfig)
  const startPersonalRadio = usePlayer((s) => s.startPersonalRadio)
  const profileName = usePlayer((s) => s.profileName)
  const profileAvatar = usePlayer((s) => s.profileAvatar)
  const phone = isMobileShell()
  const t = useT()

  const [firstRun] = useState(() => !localStorage.getItem('lp.visited'))
  useEffect(() => {
    localStorage.setItem('lp.visited', '1')
  }, [])

  // `liquid` ignores the `visual` toggle and renders its own unified Liquid Glass showcase.
  if (skin === 'liquid' && !phone) {
    const likesCount = new Set([...likes, ...scLikes].map((x) => x.id)).size
    const mostPlayed = recentlyPlayed.slice(0, 16)
    const scope: RadioScope = radioConfig?.scope ?? 'all'
    const isNativeYandexWave = !radioConfig && Boolean(ymAuth && myWave)
    const isWavePlaying = isPlaying && (waveActive || radioActive)
    const sourceBadge =
      scope === 'youtube'
        ? { icon: <YouTubeMusicIcon size={13} />, name: 'YouTube Music' }
        : scope === 'soundcloud'
          ? { icon: <SoundCloudIcon size={13} />, name: 'SoundCloud' }
          : scope === 'yandex'
            ? { icon: <YandexMusicIcon size={13} />, name: t('yandexMusic') }
            : isNativeYandexWave
              ? { icon: <YandexMusicIcon size={13} />, name: t('yandexMusic') }
              : { icon: <RadioIcon size={13} />, name: t('allServices') }

    const waveSubtitle = isNativeYandexWave
      ? myWave?.tracks?.[0]
        ? `${myWave.tracks[0].title}${myWave.tracks[0].artist ? ` — ${myWave.tracks[0].artist}` : ''}`
        : t('myWaveBannerSub')
      : `${t('poweredByPrefix')} ${sourceBadge.name}`
    const userAvatar = profileAvatar || scAuth?.avatar
    const userName = profileName || scAuth?.name

    const pickWaveScope = (nextScope: RadioScope): void => {
      void saveRadioConfig(
        {
          seedMode: radioConfig?.seedMode ?? DEFAULT_RADIO_CONFIG.seedMode,
          seedTrackIds: radioConfig?.seedTrackIds ?? [],
          scope: nextScope
        },
        isWavePlaying
      )
    }

    const liquidQuick: { key: Source; label: string; sub: string; Icon: typeof HeartIcon }[] = [
      {
        key: 'recent',
        label: t('recentlyPlayed'),
        sub: `${recentlyPlayed.length} ${t('tracks')}`,
        Icon: ClockIcon
      },
      {
        key: 'offline',
        label: t('downloaded'),
        sub: `${offlineCount} ${t('tracks')}`,
        Icon: DownloadIcon
      },
      {
        key: 'local',
        label: t('localFiles'),
        sub: `${tracks.length} ${t('tracks')}`,
        Icon: FolderIcon
      },
      {
        key: 'explore',
        label: t('explore'),
        sub: lang === 'ru' ? 'Поиск музыки' : 'Discover music',
        Icon: CompassIcon
      }
    ]

    const onHeroWaveClick = (): void => {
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

    return (
      <section className="tracklist home lh-page">
        <header className="lh-top-head">
          <div>
            <span className="home-eyebrow">{firstRun ? t('welcome') : greeting()}</span>
            <h1 className="home-greet">
              {firstRun ? (
                <>
                  {t('thisIs')} <span className="accent">Latency</span>
                </>
              ) : (
                <>
                  {t('whatListen')} <span className="accent">{t('listen')}</span>?
                </>
              )}
            </h1>
          </div>
          {userName && (
            <button type="button" className="lh-user-pill" onClick={() => setSource('profile')}>
              <span className="lh-user-av">
                {userAvatar ? <img src={userAvatar} alt="" /> : <span>{userName[0]?.toUpperCase()}</span>}
              </span>
              <span>{userName}</span>
            </button>
          )}
        </header>

        <div className="lh-hero-grid">
          <div
            className="lh-wave-card"
            role="button"
            tabIndex={0}
            onClick={() => (!radioConfig && ymAuth && myWave ? setSource('wave') : openRadioSetup())}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                if (!radioConfig && ymAuth && myWave) setSource('wave')
                else openRadioSetup()
              }
            }}
          >
            <div className="lh-wave-glow" aria-hidden="true" />
            <div className="lh-wave-top">
              <span className="lh-wave-badge">
                {sourceBadge.icon}
                <span>
                  {t('personalWave')} · {sourceBadge.name}
                </span>
              </span>
              <button
                type="button"
                className="lh-wave-cfg"
                title={t('radioReconfigure')}
                aria-label={t('radioReconfigure')}
                onClick={(e) => {
                  e.stopPropagation()
                  openRadioSetup()
                }}
              >
                <MoreIcon size={16} />
              </button>
            </div>

            <div className="lh-wave-body">
              <h2 className="lh-wave-title">
                {lang === 'ru' ? 'Музыка, собранная' : 'Music tuned'}
                <br />
                <span>{lang === 'ru' ? 'под ваш ритм' : 'to your rhythm'}</span>
              </h2>
              <p className="lh-wave-sub">{waveSubtitle}</p>
            </div>

            <div className="lh-wave-sources" onClick={(e) => e.stopPropagation()}>
              {(
                [
                  { id: 'all', label: t('allServices') },
                  { id: 'soundcloud', label: 'SoundCloud' },
                  { id: 'yandex', label: lang === 'ru' ? 'Яндекс' : 'Yandex' },
                  { id: 'youtube', label: 'YouTube' }
                ] as { id: RadioScope; label: string }[]
              ).map((srcOpt) => {
                const isActive = radioConfig ? scope === srcOpt.id : isNativeYandexWave ? srcOpt.id === 'yandex' : srcOpt.id === 'all'
                return (
                  <button
                    key={srcOpt.id}
                    type="button"
                    className={`lh-wave-src-pill ${isActive ? 'active' : ''}`}
                    onClick={() => pickWaveScope(srcOpt.id)}
                  >
                    {srcOpt.label}
                  </button>
                )
              })}
            </div>

            <div className="lh-wave-foot">
              <button
                type="button"
                className={`lh-wave-play ${isWavePlaying ? 'active' : ''}`}
                disabled={radioLoading}
                onClick={(e) => {
                  e.stopPropagation()
                  onHeroWaveClick()
                }}
              >
                {isWavePlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
                <span>{isWavePlaying ? t('pause') : t('playWave')}</span>
              </button>
              {isNativeYandexWave && myWave?.tracks?.length ? (
                <div className="lh-wave-thumbs" aria-hidden="true">
                  {myWave.tracks.slice(0, 4).map((tr, idx) => (
                    <span key={`${tr.id}-${idx}`} className="lh-wave-thumb">
                      {tr.artwork ? <img src={tr.artwork} alt="" /> : <span>♪</span>}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="lh-side-col">
            <button type="button" className="lh-likes-pill" onClick={() => setSource('likes')}>
              <span className="lh-likes-glow" aria-hidden="true" />
              <span className="lh-likes-icon">
                <HeartIcon size={20} />
              </span>
              <span className="lh-likes-meta">
                <strong>{t('yourLikes')}</strong>
                <small>
                  {likesCount} {t('tracks')}
                </small>
              </span>
              <span className="lh-likes-arrow">
                <ChevronRightIcon size={16} />
              </span>
            </button>

            <div className="lh-quick-grid">
              {liquidQuick.map((q) => (
                <button key={q.key} type="button" className="lh-quick-tile" onClick={() => setSource(q.key)}>
                  <span className="lh-quick-ic">
                    <q.Icon size={17} />
                  </span>
                  <span className="lh-quick-meta">
                    <strong>{q.label}</strong>
                    <small>{q.sub}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {mostPlayed.length > 0 && (
          <HorizontalStrip
            title={t('mostPlayed')}
            className="home-grid"
            itemCount={mostPlayed.length}
            headerExtra={
              <button type="button" className="lh-see-all" onClick={() => setSource('recent')}>
                <span>{t('seeAll')}</span>
                <ChevronRightIcon size={14} />
              </button>
            }
          >
            {mostPlayed.map((tr, i) => (
              <Card key={`mp-${tr.id}-${i}`} track={tr} onClick={() => playQueue(recentlyPlayed, i)} />
            ))}
          </HorizontalStrip>
        )}

        {mixesVisible && (
          <HorizontalStrip
            title={t('yourMixes')}
            className="mix-grid"
            itemCount={mixes.length}
            headerExtra={
              <>
                <span className="home-h2-sub">
                  {scAuth ? (mixesReal ? t('realMixes') : t('fromScLikes')) : t('refreshedDaily')}
                </span>
                {scAuth ? (
                  <div className="sc-account">
                    <div className="mix-toggle">
                      <button
                        className={mixSource === 'sc' ? 'active' : ''}
                        onClick={() => setMixSource('sc')}
                      >
                        SoundCloud
                      </button>
                      <button
                        className={mixSource === 'generated' ? 'active' : ''}
                        onClick={() => setMixSource('generated')}
                      >
                        Generated
                      </button>
                    </div>
                    <span className="sc-chip" title={`Connected as ${scAuth.name}`}>
                      {scAuth.avatar && <img src={scAuth.avatar} alt="" />}
                      {scAuth.name}
                    </span>
                    <button
                      className={`mix-refresh ${mixesLoading ? 'spinning' : ''}`}
                      title="Refresh mixes"
                      disabled={mixesLoading}
                      onClick={() => generateMixes(true)}
                    >
                      <RefreshIcon size={15} />
                    </button>
                    <button className="sc-signout" onClick={() => disconnectSoundCloud()}>
                      {t('signOut')}
                    </button>
                  </div>
                ) : (
                  <button
                    className={`mix-refresh ${mixesLoading ? 'spinning' : ''}`}
                    title="Refresh mixes"
                    disabled={mixesLoading}
                    onClick={() => generateMixes(true)}
                  >
                    <RefreshIcon size={15} />
                  </button>
                )}
              </>
            }
          >
            {mixes.length === 0 && mixesLoading
              ? [0, 1, 2, 3, 4].map((i) => <div key={i} className="mix-card skeleton" />)
              : mixes.slice(0, 10).map((mix) => (
                  <button
                    key={mix.id}
                    className="mix-card"
                    onClick={() => openMix(mix)}
                    title={mix.title}
                  >
                    <div className="mix-art">
                      {mix.cover ? <img key={mix.cover} src={mix.cover} alt="" onError={(e) => handleCoverError(e)} /> : <span>♪</span>}
                      <MixBadge real={mixesReal} />
                    </div>
                    <span className="home-card-title">{mix.title}</span>
                    <span className="home-card-sub">{mix.subtitle}</span>
                  </button>
                ))}
          </HorizontalStrip>
        )}

        {playlists.length > 0 && (
          <section className="lh-section">
            <div className="lh-sec-head">
              <h2 className="home-h2">{t('yourPlaylists')}</h2>
              <button type="button" className="lh-see-all" onClick={() => setSource('library')}>
                <span>{t('library')}</span>
                <ChevronRightIcon size={14} />
              </button>
            </div>
            <div className="lh-cards-grid">
              {playlists.slice(0, 8).map((pl) => (
                <button
                  key={pl.id}
                  className="home-card"
                  onClick={() => openPlaylist(pl.id)}
                  title={pl.name}
                >
                  <div className="home-card-art pl">
                    {pl.cover || pl.tracks.find((t) => t.artwork)?.artwork ? (
                      <img src={pl.cover || pl.tracks.find((t) => t.artwork)?.artwork} alt="" />
                    ) : (
                      <span>♪</span>
                    )}
                  </div>
                  <span className="home-card-title">{pl.name}</span>
                  <span className="home-card-sub">
                    {pl.tracks.length} {t('tracks')}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      </section>
    )
  }

  // Universal visual swaps the whole home surface for a bento dashboard (own
  // markup). Orthogonal to skin — works under both oldgen and nextgen.
  if (visual === 'universal') return <HomeBento />

  const jumpBack = recentlyPlayed.slice(0, 10)

  const quick: { key: Source; label: string; sub: string; Icon: typeof HeartIcon }[] = [
    {
      key: 'likes',
      label: t('yourLikes'),
      sub: `${new Set([...likes, ...scLikes].map((x) => x.id)).size} ${t('tracks')}`,
      Icon: HeartIcon
    },
    {
      key: 'recent',
      label: t('recentlyPlayed'),
      sub: `${recentlyPlayed.length} ${t('tracks')}`,
      Icon: ClockIcon
    },
    // When signed in to Yandex, My Wave gets its own banner above the mixes, so
    // this slot becomes Downloaded (avoids duplicating the Wave tile).
    ymAuth
      ? { key: 'offline', label: t('downloaded'), sub: `${offlineCount} ${t('tracks')}`, Icon: DownloadIcon }
      : { key: 'local', label: t('localFiles'), sub: `${tracks.length} ${t('tracks')}`, Icon: FolderIcon },
    { key: 'explore', label: t('explore'), sub: 'SoundCloud', Icon: CompassIcon }
  ]

  return (
    <section className="tracklist home">
      <div className="ph-aurora" />

      <div className="home-hero">
        {firstRun ? (
          <>
            <span className="home-eyebrow">{t('welcome')}</span>
            <h1 className="home-greet">
              {t('thisIs')} <span className="accent">Latency</span>
            </h1>
            <p className="home-sub">{t('welcomeBlurb')}</p>
          </>
        ) : (
          <>
            <span className="home-eyebrow">{greeting()}</span>
            <h1 className="home-greet">
              {t('whatListen')} <span className="accent">{t('listen')}</span>?
            </h1>
          </>
        )}
      </div>

      <div className="home-quick">
        {quick.map((q) => (
          <button key={q.key} className="quick-tile" onClick={() => setSource(q.key)}>
            <div className="quick-icon">
              <q.Icon size={20} />
            </div>
            <div className="quick-text">
              <span className="quick-label">{q.label}</span>
              <span className="quick-sub">{q.sub}</span>
            </div>
          </button>
        ))}
      </div>

      {ymAuth && myWave && (
        <div
          className="home-wave"
          role="button"
          tabIndex={0}
          onClick={() => setSource('wave')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setSource('wave')
          }}
          title={t('myWave')}
        >
          {/* The disc IS the play button. It always was one visually — the Yandex
              mark is a circle around a play triangle (Icons.tsx) — so a second
              accent circle with a second play glyph at the far end of the banner
              read as two play buttons for one action. Tapping the disc starts the
              wave; the rest of the banner still opens the Wave page. */}
          <button
            type="button"
            className="home-wave-disc"
            title={t('playWave')}
            aria-label={t('playWave')}
            onClick={(e) => {
              e.stopPropagation()
              playMyWave(0)
            }}
          >
            <span className="wave-ring r1" />
            <span className="wave-ring r2" />
            <span className="home-wave-core">
              <YandexMusicIcon size={34} />
            </span>
          </button>
          <span className="home-wave-text">
            <span className="home-wave-label">{t('yandexMusic')}</span>
            <span className="home-wave-title">{t('myWave')}</span>
            <span className="home-wave-sub">{t('myWaveBannerSub')}</span>
          </span>
        </div>
      )}

      {mixesVisible && (
        <HorizontalStrip
          title={t('yourMixes')}
          className="mix-grid"
          itemCount={mixes.length}
          headerExtra={
            <>
              <span className="home-h2-sub">
                {scAuth ? (mixesReal ? t('realMixes') : t('fromScLikes')) : t('refreshedDaily')}
              </span>
              {scAuth ? (
                <div className="sc-account">
                  <div className="mix-toggle">
                    <button
                      className={mixSource === 'sc' ? 'active' : ''}
                      onClick={() => setMixSource('sc')}
                    >
                      SoundCloud
                    </button>
                    <button
                      className={mixSource === 'generated' ? 'active' : ''}
                      onClick={() => setMixSource('generated')}
                    >
                      Generated
                    </button>
                  </div>
                  <span className="sc-chip" title={`Connected as ${scAuth.name}`}>
                    {scAuth.avatar && <img src={scAuth.avatar} alt="" />}
                    {scAuth.name}
                  </span>
                  <button
                    className={`mix-refresh ${mixesLoading ? 'spinning' : ''}`}
                    title="Refresh mixes"
                    disabled={mixesLoading}
                    onClick={() => generateMixes(true)}
                  >
                    <RefreshIcon size={15} />
                  </button>
                  <button className="sc-signout" onClick={() => disconnectSoundCloud()}>
                    {t('signOut')}
                  </button>
                </div>
              ) : (
                <button
                  className={`mix-refresh ${mixesLoading ? 'spinning' : ''}`}
                  title="Refresh mixes"
                  disabled={mixesLoading}
                  onClick={() => generateMixes(true)}
                >
                  <RefreshIcon size={15} />
                </button>
              )}
            </>
          }
        >
          {mixes.length === 0 && mixesLoading
            ? [0, 1, 2, 3, 4].map((i) => <div key={i} className="mix-card skeleton" />)
            : mixes.slice(0, 10).map((mix) => (
                <button
                  key={mix.id}
                  className="mix-card"
                  onClick={() => openMix(mix)}
                  title={mix.title}
                >
                  <div className="mix-art">
                    {mix.cover ? <img key={mix.cover} src={mix.cover} alt="" onError={(e) => handleCoverError(e)} /> : <span>♪</span>}
                    <MixBadge real={mixesReal} />
                  </div>
                  <span className="home-card-title">{mix.title}</span>
                  <span className="home-card-sub">{mix.subtitle}</span>
                </button>
              ))}

          {!scAuth && !mixesLoading && (
            <div className="mix-promo">
              <div className="mix-promo-icon">
                <SoundCloudIcon size={26} />
              </div>
              <div className="mix-promo-text">
                <span className="mix-promo-title">{t('wantRealMixes')}</span>
                <span className="mix-promo-sub">{t('promoSub')}</span>
              </div>
              <button
                className="btn-play sc-signin"
                disabled={scConnecting}
                onClick={() => connectSoundCloud()}
              >
                <SoundCloudIcon size={18} />
                <span>{scConnecting ? t('connecting') : t('signInSc')}</span>
              </button>
            </div>
          )}
        </HorizontalStrip>
      )}

      {jumpBack.length > 0 && (
        <HorizontalStrip title={t('jumpBackIn')} className="home-grid" itemCount={jumpBack.length}>
          {jumpBack.map((tr, i) => (
            <Card key={`${tr.id}-${i}`} track={tr} onClick={() => playQueue(recentlyPlayed, i)} />
          ))}
        </HorizontalStrip>
      )}

      {playlists.length > 0 && (
        <div className="home-section">
          <h2 className="home-h2">{t('yourPlaylists')}</h2>
          <div className="home-grid">
            {playlists.map((pl) => (
              <button
                key={pl.id}
                className="home-card"
                onClick={() => openPlaylist(pl.id)}
                title={pl.name}
              >
                <div className="home-card-art pl">
                  {pl.tracks.find((t) => t.artwork)?.artwork ? (
                    <img src={pl.tracks.find((t) => t.artwork)?.artwork} alt="" />
                  ) : (
                    <span>♪</span>
                  )}
                </div>
                <span className="home-card-title">{pl.name}</span>
                <span className="home-card-sub">
                  {pl.tracks.length} {t('tracks')}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="home-foot">
        latency · local + streaming in one place
      </div>
    </section>
  )
}
