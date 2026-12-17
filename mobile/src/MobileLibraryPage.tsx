import { useMemo, useState } from 'react'
import type { Playlist, ProviderId, Track } from '@shared/types'
import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import { useCachedCoverUrl } from '@renderer/cover'
import { LibraryPage } from '@renderer/components/LibraryPage'
import { TrackRow } from '@renderer/components/TrackRow'
import {
  DownloadIcon,
  HeartIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon
} from '@renderer/components/Icons'

function MusicNoteIcon({ size = 17 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M8 14.5V4.8l8-1.8v9.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="5.8" cy="15" r="2.3" stroke="currentColor" strokeWidth="1.75" />
      <circle cx="13.8" cy="13" r="2.3" stroke="currentColor" strokeWidth="1.75" />
    </svg>
  )
}

function PlaylistIcon({ size = 17 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M3.5 5.5h13M3.5 10h13M3.5 14.5h9"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

type ServiceId = 'spotify' | 'yandex' | 'youtube' | 'soundcloud' | 'local'

function classifyPlaylist(pl: Playlist): ProviderId | 'mixed' | null {
  if (pl.originProvider) return pl.originProvider
  if (pl.tracks.length === 0) return null
  const first = pl.tracks[0].providerId
  return pl.tracks.every((tr) => tr.providerId === first) ? first : 'mixed'
}

function playlistBelongsTo(pl: Playlist, provider: ProviderId): boolean {
  const kind = classifyPlaylist(pl)
  if (kind === provider) return true
  if (kind === 'mixed') return pl.tracks.some((tr) => tr.providerId === provider)
  return false
}

function pluralRu(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b > 1 && b < 5) return few
  if (b === 1) return one
  return many
}

function ChevronRight({ rotated = false }: { rotated?: boolean }): JSX.Element {
  return (
    <svg
      className={`mlib-chevron ${rotated ? 'is-open' : ''}`}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M6 3.5L10.5 8L6 12.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SpotifyLogoSvg(): JSX.Element {
  return (
    <svg viewBox="0 0 46 46" className="mlib-svc-svg" aria-hidden="true">
      <defs>
        <linearGradient id="mlibSpGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#1ed760" />
          <stop offset="100%" stopColor="#0f9f75" />
        </linearGradient>
      </defs>
      <circle cx="23" cy="23" r="21" fill="url(#mlibSpGrad)" />
      <path
        d="M13.6 18.2c5.9-1.7 13.7-1.4 18.9 1.1M14.8 23.4c4.9-1.4 11.4-1.1 15.8 1.0M16.1 28.4c3.9-1.0 9.0-0.8 12.5 0.9"
        stroke="#0a1612"
        strokeWidth="2.8"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}

function YandexLogoSvg(): JSX.Element {
  return (
    <svg viewBox="0 0 46 46" className="mlib-svc-svg" aria-hidden="true">
      <defs>
        <linearGradient id="mlibYmBg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#262010" />
          <stop offset="100%" stopColor="#121016" />
        </linearGradient>
        <linearGradient id="mlibYmStar" x1="20%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor="#ffe14d" />
          <stop offset="100%" stopColor="#ffb700" />
        </linearGradient>
      </defs>
      <rect
        x="1.5"
        y="1.5"
        width="43"
        height="43"
        rx="12"
        fill="url(#mlibYmBg)"
        stroke="rgba(255, 200, 40, 0.36)"
        strokeWidth="1.2"
      />
      <path
        d="M24.2 8.5l2.5 10.6 9.8-3.8-7.4 7.7 8.4 7.9-10.7-2.2-3.1 9.8-2.4-10.5-10.2 2.4 7.9-7.1-7.1-8.5 9.6 4.2z"
        fill="url(#mlibYmStar)"
      />
    </svg>
  )
}

function YoutubeLogoSvg(): JSX.Element {
  return (
    <svg viewBox="0 0 46 46" className="mlib-svc-svg" aria-hidden="true">
      <defs>
        <radialGradient id="mlibYtGrad" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#ff2e3b" />
          <stop offset="100%" stopColor="#c80016" />
        </radialGradient>
      </defs>
      <circle cx="23" cy="23" r="21" fill="url(#mlibYtGrad)" />
      <circle cx="23" cy="23" r="11.2" fill="none" stroke="#ffffff" strokeWidth="1.8" opacity="0.92" />
      <path d="M19.8 18.2l8.5 4.8-8.5 4.8z" fill="#ffffff" />
    </svg>
  )
}

function SoundCloudLogoSvg(): JSX.Element {
  return (
    <svg viewBox="0 0 46 46" className="mlib-svc-svg" aria-hidden="true">
      <defs>
        <linearGradient id="mlibScGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ff7e1a" />
          <stop offset="100%" stopColor="#ff3b00" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="43" height="43" rx="12" fill="url(#mlibScGrad)" />
      <path
        d="M11.8 29.8h19.7a4.6 4.6 0 0 0 .5-9.15 6.9 6.9 0 0 0-13.2-1.8 4.4 4.4 0 0 0-5.4 3.6 3.8 3.8 0 0 0-1.6 7.35z"
        fill="#ffffff"
      />
      <rect x="10.2" y="24.2" width="1.5" height="5.2" rx="0.75" fill="#ffffff" opacity="0.88" />
      <rect x="13.0" y="22.4" width="1.5" height="7.0" rx="0.75" fill="#ffffff" opacity="0.94" />
    </svg>
  )
}

function LocalFilesLogoSvg(): JSX.Element {
  return (
    <svg viewBox="0 0 46 46" className="mlib-svc-svg" aria-hidden="true">
      <defs>
        <linearGradient id="mlibLocalGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#6c63ff" />
          <stop offset="100%" stopColor="#3586ff" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="43" height="43" rx="12" fill="url(#mlibLocalGrad)" />
      <path
        d="M12.5 16.5a2.2 2.2 0 0 1 2.2-2.2h5.2l2.1 2.2h9.3a2.2 2.2 0 0 1 2.2 2.2v11.1a2.2 2.2 0 0 1-2.2 2.2H14.7a2.2 2.2 0 0 1-2.2-2.2V16.5z"
        fill="rgba(255,255,255,0.22)"
        stroke="#ffffff"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M21.2 27.6V21l5.2-1.1v6.2"
        stroke="#ffffff"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <circle cx="19.6" cy="27.9" r="1.7" fill="#ffffff" />
      <circle cx="24.8" cy="26.4" r="1.7" fill="#ffffff" />
    </svg>
  )
}

function FanCoverThumb({ src, className }: { src: string; className: string }): JSX.Element {
  const cached = useCachedCoverUrl(src, true)
  return <img src={cached || src} alt="" className={className} />
}

function ServiceFanArt({ tracks }: { tracks: Track[] }): JSX.Element {
  const arts = useMemo(() => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const tr of tracks) {
      if (tr.artwork && !seen.has(tr.artwork)) {
        seen.add(tr.artwork)
        out.push(tr.artwork)
        if (out.length >= 3) break
      }
    }
    return out
  }, [tracks])

  if (arts.length === 0) {
    return (
      <div className="mlib-fan mlib-fan-empty" aria-hidden="true">
        <div className="mlib-fan-slot mlib-fan-1">
          <MusicNoteIcon size={15} />
        </div>
      </div>
    )
  }

  return (
    <div className="mlib-fan" aria-hidden="true">
      {arts[2] && <FanCoverThumb src={arts[2]} className="mlib-fan-img mlib-fan-3" />}
      {arts[1] && <FanCoverThumb src={arts[1]} className="mlib-fan-img mlib-fan-2" />}
      {arts[0] && <FanCoverThumb src={arts[0]} className="mlib-fan-img mlib-fan-1" />}
    </div>
  )
}

export function MobileLibraryPage(): JSX.Element {
  const t = useT()
  const lang = usePlayer((s) => s.lang)

  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const playlists = usePlayer((s) => s.playlists)
  const offlineTracks = usePlayer((s) => s.offlineTracks)
  const localTracks = usePlayer((s) => s.tracks)

  const ymAuth = usePlayer((s) => s.ymAuth)
  const scAuth = usePlayer((s) => s.scAuth)
  const spAuth = usePlayer((s) => s.spAuth)
  const ytmAuth = usePlayer((s) => s.ytmAuth)
  const ymConnecting = usePlayer((s) => s.ymConnecting)
  const scConnecting = usePlayer((s) => s.scConnecting)
  const spConnecting = usePlayer((s) => s.spConnecting)

  const libraryFocus = usePlayer((s) => s.libraryFocus)
  const openLibrary = usePlayer((s) => s.openLibrary)
  const setSource = usePlayer((s) => s.setSource)
  const setSearchSource = usePlayer((s) => s.setSearchSource)
  const openPlaylist = usePlayer((s) => s.openPlaylist)
  const createPlaylist = usePlayer((s) => s.createPlaylist)
  const playQueue = usePlayer((s) => s.playQueue)
  const connectYandex = usePlayer((s) => s.connectYandex)
  const disconnectYandex = usePlayer((s) => s.disconnectYandex)
  const connectSoundcloud = usePlayer((s) => s.connectSoundCloud)
  const disconnectSoundcloud = usePlayer((s) => s.disconnectSoundCloud)
  const connectSpotify = usePlayer((s) => s.connectSpotify)
  const disconnectSpotify = usePlayer((s) => s.disconnectSpotify)
  const importYandexLikes = usePlayer((s) => s.importYandexLikes)
  const importSoundcloudLikes = usePlayer((s) => s.importSoundcloudLikes)
  const importSpotifyLikes = usePlayer((s) => s.importSpotifyLikes)
  const importSpotifyPlaylistByUrl = usePlayer((s) => s.importSpotifyPlaylistByUrl)
  const addFolder = usePlayer((s) => s.addFolder)
  const rescan = usePlayer((s) => s.rescan)

  const [query, setQuery] = useState('')
  const [expandedService, setExpandedService] = useState<ServiceId | null>(null)
  const [importingSvc, setImportingSvc] = useState<ServiceId | null>(null)
  const [importFeedback, setImportFeedback] = useState<string>('')
  const [spUrlOpen, setSpUrlOpen] = useState(false)
  const [spUrl, setSpUrl] = useState('')
  const [spUrlBusy, setSpUrlBusy] = useState(false)

  // Combined de-duplicated likes and unique total track count for the 3 stat tiles
  const allLikes = useMemo(() => {
    const seen = new Set<string>()
    const out: Track[] = []
    for (const tr of [...likes, ...scLikes]) {
      if (tr?.id && !seen.has(tr.id)) {
        seen.add(tr.id)
        out.push(tr)
      }
    }
    return out
  }, [likes, scLikes])

  const totalUniqueTracks = useMemo(() => {
    const ids = new Set<string>()
    for (const tr of allLikes) ids.add(tr.id)
    for (const tr of offlineTracks) ids.add(tr.id)
    for (const tr of localTracks) ids.add(tr.id)
    for (const pl of playlists) {
      for (const tr of pl.tracks) ids.add(tr.id)
    }
    return ids.size
  }, [allLikes, offlineTracks, localTracks, playlists])

  const tracksByProvider = useMemo(() => {
    const map: Record<ServiceId, Track[]> = {
      spotify: [],
      yandex: [],
      youtube: [],
      soundcloud: [],
      local: [...localTracks]
    }
    const pushTrack = (svc: ServiceId, tr: Track): void => {
      if (!map[svc].some((x) => x.id === tr.id)) map[svc].push(tr)
    }
    for (const tr of allLikes) pushTrack(tr.providerId as ServiceId, tr)
    for (const tr of offlineTracks) pushTrack(tr.providerId as ServiceId, tr)
    for (const pl of playlists) {
      for (const tr of pl.tracks) pushTrack(tr.providerId as ServiceId, tr)
    }
    return map
  }, [allLikes, offlineTracks, localTracks, playlists])

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const pool = new Map<string, Track>()
    for (const tr of [...allLikes, ...offlineTracks, ...localTracks]) {
      if (!pool.has(tr.id)) pool.set(tr.id, tr)
    }
    for (const pl of playlists) {
      for (const tr of pl.tracks) {
        if (!pool.has(tr.id)) pool.set(tr.id, tr)
      }
    }
    const matchedTracks = [...pool.values()].filter(
      (tr) =>
        tr.title.toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q)
    )
    const matchedPlaylists = playlists.filter((pl) => pl.name.toLowerCase().includes(q))
    return { tracks: matchedTracks.slice(0, 40), playlists: matchedPlaylists }
  }, [query, allLikes, offlineTracks, localTracks, playlists])

  // Sub-views (e.g. "Likes from Spotify", "Playlists from Yandex", "Offline from SC", "Local")
  // delegate cleanly to the shared LibraryPage component with its back-to-root breadcrumb.
  if (libraryFocus !== null) {
    return <LibraryPage />
  }

  const ru = lang === 'ru'
  const trackLabel = ru ? pluralRu(totalUniqueTracks, 'трек', 'трека', 'треков') : 'tracks'
  const plLabel = ru ? pluralRu(playlists.length, 'плейлист', 'плейлиста', 'плейлистов') : 'playlists'
  const dlLabel = ru ? 'скачанное' : 'downloaded'

  const toggleService = (id: ServiceId): void => {
    setImportFeedback('')
    setExpandedService((cur) => (cur === id ? null : id))
  }

  const runImportLikes = async (svc: 'spotify' | 'yandex' | 'soundcloud'): Promise<void> => {
    if (importingSvc) return
    setImportingSvc(svc)
    setImportFeedback('')
    try {
      const added =
        svc === 'spotify'
          ? await importSpotifyLikes()
          : svc === 'yandex'
            ? await importYandexLikes()
            : await importSoundcloudLikes()
      setImportFeedback(
        ru ? `Импортировано: +${added}` : `Imported: +${added}`
      )
    } catch {
      setImportFeedback(ru ? 'Не удалось импортировать' : 'Import failed')
    } finally {
      setImportingSvc(null)
    }
  }

  const submitSpotifyPlaylistUrl = async (): Promise<void> => {
    const clean = spUrl.trim()
    if (!clean || spUrlBusy) return
    setSpUrlBusy(true)
    setImportFeedback('')
    try {
      const created = await importSpotifyPlaylistByUrl(clean)
      if (created) {
        setSpUrl('')
        setSpUrlOpen(false)
        setImportFeedback(ru ? `Плейлист «${created.name}» добавлен` : `Added "${created.name}"`)
      } else {
        setImportFeedback(ru ? 'Плейлист не найден' : 'Playlist not found')
      }
    } catch {
      setImportFeedback(ru ? 'Ошибка импорта' : 'Import failed')
    } finally {
      setSpUrlBusy(false)
    }
  }

  const services: {
    id: ServiceId
    name: string
    connected: boolean
    statusText: string
    icon: JSX.Element
    tracks: Track[]
    likesCount: number
    playlistsCount: number
    offlineCount: number
    connecting?: boolean
  }[] = [
    {
      id: 'spotify',
      name: 'Spotify',
      connected: Boolean(spAuth),
      statusText: spAuth ? (ru ? 'Подключен' : 'Connected') : ru ? 'Не подключен' : 'Not connected',
      icon: <SpotifyLogoSvg />,
      tracks: tracksByProvider.spotify,
      likesCount: allLikes.filter((tr) => tr.providerId === 'spotify').length,
      playlistsCount: playlists.filter((pl) => playlistBelongsTo(pl, 'spotify')).length,
      offlineCount: offlineTracks.filter((tr) => tr.providerId === 'spotify').length,
      connecting: spConnecting
    },
    {
      id: 'yandex',
      name: ru ? 'Яндекс Музыка' : 'Yandex Music',
      connected: Boolean(ymAuth),
      statusText: ymAuth ? (ru ? 'Подключен' : 'Connected') : ru ? 'Не подключен' : 'Not connected',
      icon: <YandexLogoSvg />,
      tracks: tracksByProvider.yandex,
      likesCount: allLikes.filter((tr) => tr.providerId === 'yandex').length,
      playlistsCount: playlists.filter((pl) => playlistBelongsTo(pl, 'yandex')).length,
      offlineCount: offlineTracks.filter((tr) => tr.providerId === 'yandex').length,
      connecting: ymConnecting
    },
    {
      id: 'youtube',
      name: 'YouTube Music',
      connected: true,
      statusText: ytmAuth
        ? ru ? 'Подключен' : 'Connected'
        : ru ? 'Доступен' : 'Available',
      icon: <YoutubeLogoSvg />,
      tracks: tracksByProvider.youtube,
      likesCount: allLikes.filter((tr) => tr.providerId === 'youtube').length,
      playlistsCount: playlists.filter((pl) => playlistBelongsTo(pl, 'youtube')).length,
      offlineCount: offlineTracks.filter((tr) => tr.providerId === 'youtube').length
    },
    {
      id: 'soundcloud',
      name: 'SoundCloud',
      connected: Boolean(scAuth),
      statusText: scAuth ? (ru ? 'Подключен' : 'Connected') : ru ? 'Не подключен' : 'Not connected',
      icon: <SoundCloudLogoSvg />,
      tracks: tracksByProvider.soundcloud,
      likesCount: allLikes.filter((tr) => tr.providerId === 'soundcloud').length,
      playlistsCount: playlists.filter((pl) => playlistBelongsTo(pl, 'soundcloud')).length,
      offlineCount: offlineTracks.filter((tr) => tr.providerId === 'soundcloud').length,
      connecting: scConnecting
    },
    {
      id: 'local',
      name: t('localFiles'),
      connected: localTracks.length > 0,
      statusText:
        localTracks.length > 0
          ? `${localTracks.length} ${ru ? pluralRu(localTracks.length, 'трек', 'трека', 'треков') : 'tracks'}`
          : ru ? 'На устройстве' : 'On device',
      icon: <LocalFilesLogoSvg />,
      tracks: tracksByProvider.local,
      likesCount: allLikes.filter((tr) => tr.providerId === 'local').length,
      playlistsCount: playlists.filter((pl) => playlistBelongsTo(pl, 'local')).length,
      offlineCount: offlineTracks.length
    }
  ]

  return (
    <section className="mlib-page">
      <header className="mlib-hero">
        <h1 className="mlib-title">{t('library')}</h1>
        <p className="mlib-sub">
          {ru ? 'Вся ваша музыка в одном месте' : 'All your music in one place'}
        </p>
      </header>

      <div className="mlib-search-wrap">
        <SearchIcon size={16} />
        <input
          type="search"
          className="mlib-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={ru ? 'Поиск по библиотеке...' : 'Search library...'}
          aria-label={ru ? 'Поиск по библиотеке' : 'Search library'}
        />
        {query && (
          <button
            type="button"
            className="mlib-search-clear"
            onClick={() => setQuery('')}
            aria-label={ru ? 'Очистить' : 'Clear'}
          >
            ×
          </button>
        )}
      </div>

      {searchResults ? (
        <div className="mlib-search-results">
          {searchResults.playlists.length > 0 && (
            <div className="mlib-search-group">
              <div className="mlib-sec-label">{t('playlists')}</div>
              <div className="mlib-pl-chips">
                {searchResults.playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    className="mlib-pl-chip"
                    onClick={() => openPlaylist(pl.id)}
                  >
                    <span>{pl.name}</span>
                    <small>{pl.tracks.length}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="mlib-sec-label">
            {ru ? `Найдено треков: ${searchResults.tracks.length}` : `Tracks found: ${searchResults.tracks.length}`}
          </div>
          {searchResults.tracks.length === 0 ? (
            <div className="mlib-empty-search">
              {ru ? 'Ничего не найдено' : 'Nothing found'}
            </div>
          ) : (
            <div className="mlib-track-list">
              {searchResults.tracks.map((tr, i) => (
                <TrackRow
                  key={tr.id}
                  track={tr}
                  index={i}
                  onPlay={() => playQueue(searchResults.tracks, i)}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="mlib-stats-row">
            <button
              type="button"
              className="mlib-stat-card"
              onClick={() => openLibrary({ kind: 'likes' })}
            >
              <span className="mlib-stat-ico mlib-ico-purple">
                <MusicNoteIcon size={17} />
              </span>
              <div className="mlib-stat-meta">
                <strong>{totalUniqueTracks}</strong>
                <span>{trackLabel}</span>
              </div>
            </button>

            <button
              type="button"
              className="mlib-stat-card"
              onClick={() => openLibrary({ kind: 'playlists' })}
            >
              <span className="mlib-stat-ico mlib-ico-indigo">
                <PlaylistIcon size={17} />
              </span>
              <div className="mlib-stat-meta">
                <strong>{playlists.length}</strong>
                <span>{plLabel}</span>
              </div>
            </button>

            <button
              type="button"
              className="mlib-stat-card"
              onClick={() => setSource('offline')}
            >
              <span className="mlib-stat-ico mlib-ico-violet">
                <DownloadIcon size={17} />
              </span>
              <div className="mlib-stat-meta">
                <strong>{offlineTracks.length}</strong>
                <span>{dlLabel}</span>
              </div>
            </button>
          </div>

          <div className="mlib-cat-row">
            <button
              type="button"
              className="mlib-cat-card mlib-cat-likes"
              onClick={() => setSource('likes')}
            >
              <span className="mlib-cat-badge mlib-badge-pink">
                <HeartIcon size={19} fill="currentColor" />
              </span>
              <div className="mlib-cat-foot">
                <span>{t('yourLikes')}</span>
                <ChevronRight />
              </div>
            </button>

            <button
              type="button"
              className="mlib-cat-card mlib-cat-playlists"
              onClick={() => openLibrary({ kind: 'playlists' })}
            >
              <span className="mlib-cat-badge mlib-badge-blue">
                <PlaylistIcon size={19} />
              </span>
              <div className="mlib-cat-foot">
                <span>{t('playlists')}</span>
                <ChevronRight />
              </div>
            </button>

            <button
              type="button"
              className="mlib-cat-card mlib-cat-offline"
              onClick={() => setSource('offline')}
            >
              <span className="mlib-cat-badge mlib-badge-purple">
                <DownloadIcon size={19} />
              </span>
              <div className="mlib-cat-foot">
                <span>{t('downloaded')}</span>
                <ChevronRight />
              </div>
            </button>
          </div>

          <div className="mlib-section-head">
            <h2 className="mlib-sec-title">
              {ru ? 'Ваши сервисы' : 'Your services'}
            </h2>
            <button
              type="button"
              className="mlib-sec-all"
              onClick={() => openLibrary({ kind: 'likes' })}
            >
              <span>{t('seeAll')}</span>
              <ChevronRight />
            </button>
          </div>

          <div className="mlib-svc-list">
            {services.map((svc) => {
              const isOpen = expandedService === svc.id
              return (
                <div
                  key={svc.id}
                  className={`mlib-svc-card ${isOpen ? 'is-open' : ''}`}
                >
                  <button
                    type="button"
                    className="mlib-svc-head"
                    onClick={() => toggleService(svc.id)}
                    aria-expanded={isOpen}
                  >
                    <div className="mlib-svc-icon">{svc.icon}</div>
                    <div className="mlib-svc-info">
                      <span className="mlib-svc-name">{svc.name}</span>
                      <span className="mlib-svc-status">
                        <i className={`mlib-dot ${svc.connected ? 'is-on' : ''}`} />
                        {svc.statusText}
                      </span>
                    </div>
                    <ServiceFanArt tracks={svc.tracks} />
                    <ChevronRight rotated={isOpen} />
                  </button>

                  <div className="mlib-svc-drawer">
                    <div className="mlib-svc-drawer-inner">
                      <div className="mlib-action-grid">
                        {svc.id !== 'local' ? (
                          <>
                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() =>
                                openLibrary({ kind: 'likes', provider: svc.id as ProviderId })
                              }
                            >
                              <HeartIcon size={15} fill="currentColor" />
                              <span>
                                {ru ? `Лайки из ${svc.name}` : `${svc.name} likes`}
                              </span>
                              <small>{svc.likesCount}</small>
                            </button>

                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() =>
                                openLibrary({ kind: 'playlists', provider: svc.id as ProviderId })
                              }
                            >
                              <PlaylistIcon size={15} />
                              <span>
                                {ru ? `Плейлисты из ${svc.name}` : `${svc.name} playlists`}
                              </span>
                              <small>{svc.playlistsCount}</small>
                            </button>

                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() =>
                                openLibrary({ kind: 'offline', provider: svc.id as ProviderId })
                              }
                            >
                              <DownloadIcon size={15} />
                              <span>
                                {ru ? `Скачанное из ${svc.name}` : `${svc.name} offline`}
                              </span>
                              <small>{svc.offlineCount}</small>
                            </button>

                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() => {
                                setSearchSource(svc.id as 'spotify' | 'yandex' | 'youtube' | 'soundcloud')
                                setSource('explore')
                              }}
                            >
                              <SearchIcon size={15} />
                              <span>{ru ? `Поиск в ${svc.name}` : `Search ${svc.name}`}</span>
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() => openLibrary({ kind: 'local' })}
                            >
                              <MusicNoteIcon size={15} />
                              <span>{ru ? 'Локальные треки' : 'Local tracks'}</span>
                              <small>{localTracks.length}</small>
                            </button>

                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() => setSource('offline')}
                            >
                              <DownloadIcon size={15} />
                              <span>{t('downloaded')}</span>
                              <small>{offlineTracks.length}</small>
                            </button>

                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() => void addFolder()}
                            >
                              <PlusIcon size={15} />
                              <span>{ru ? 'Добавить файлы' : 'Add audio files'}</span>
                            </button>

                            <button
                              type="button"
                              className="mlib-act-btn"
                              onClick={() => void rescan()}
                            >
                              <RefreshIcon size={15} />
                              <span>{ru ? 'Обновить медиатеку' : 'Rescan library'}</span>
                            </button>
                          </>
                        )}
                      </div>

                      {svc.id !== 'local' && svc.id !== 'youtube' && (
                        <div className="mlib-svc-tools">
                          {svc.connected && (
                            <button
                              type="button"
                              className="mlib-tool-pill"
                              disabled={importingSvc === svc.id}
                              onClick={() =>
                                void runImportLikes(svc.id as 'spotify' | 'yandex' | 'soundcloud')
                              }
                            >
                              <DownloadIcon size={14} />
                              <span>
                                {importingSvc === svc.id
                                  ? ru ? 'Импорт...' : 'Importing...'
                                  : ru ? 'Импорт лайков' : 'Import likes'}
                              </span>
                            </button>
                          )}

                          {svc.id === 'spotify' && (
                            <button
                              type="button"
                              className="mlib-tool-pill"
                              onClick={() => setSpUrlOpen((v) => !v)}
                            >
                              <PlusIcon size={14} />
                              <span>{ru ? 'Импорт плейлиста' : 'Import playlist'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            className={`mlib-tool-pill ${svc.connected ? 'is-muted' : 'is-accent'}`}
                            disabled={svc.connecting}
                            onClick={() => {
                              if (svc.id === 'spotify') {
                                void (svc.connected ? disconnectSpotify() : connectSpotify())
                              } else if (svc.id === 'yandex') {
                                void (svc.connected ? disconnectYandex() : connectYandex())
                              } else if (svc.id === 'soundcloud') {
                                void (svc.connected ? disconnectSoundcloud() : connectSoundcloud())
                              }
                            }}
                          >
                            <span>
                              {svc.connecting
                                ? ru ? 'Подключение...' : 'Connecting...'
                                : svc.connected
                                  ? ru ? 'Выйти из аккаунта' : 'Disconnect'
                                  : ru ? `Войти в ${svc.name}` : `Connect ${svc.name}`}
                            </span>
                          </button>
                        </div>
                      )}

                      {svc.id === 'spotify' && spUrlOpen && (
                        <div className="mlib-sp-import">
                          <input
                            type="url"
                            value={spUrl}
                            onChange={(e) => setSpUrl(e.target.value)}
                            placeholder="https://open.spotify.com/playlist/..."
                          />
                          <button
                            type="button"
                            disabled={spUrlBusy || !spUrl.trim()}
                            onClick={() => void submitSpotifyPlaylistUrl()}
                          >
                            {spUrlBusy ? '...' : ru ? 'Ок' : 'Go'}
                          </button>
                        </div>
                      )}

                      {importFeedback && isOpen && (
                        <div className="mlib-feedback">{importFeedback}</div>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="mlib-section-head mlib-pl-head">
            <h2 className="mlib-sec-title">{t('playlists')}</h2>
            <button
              type="button"
              className="mlib-sec-all"
              onClick={() =>
                void createPlaylist(
                  ru ? `Плейлист ${playlists.length + 1}` : `Playlist ${playlists.length + 1}`
                )
              }
            >
              <PlusIcon size={14} />
              <span>{ru ? 'Создать' : 'New'}</span>
            </button>
          </div>
          {playlists.length > 0 && (
            <div className="mlib-pl-chips">
              {playlists.slice(0, 12).map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  className="mlib-pl-chip"
                  onClick={() => openPlaylist(pl.id)}
                >
                  <span>{pl.name}</span>
                  <small>{pl.tracks.length}</small>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
