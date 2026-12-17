import { useCallback, useMemo, useState } from 'react'
import type { Playlist, ProviderId, Track } from '@shared/types'
import { usePlayer, type LibraryFocus } from '../store'
import { useT } from '../i18n'
import { formatTotal } from '../util'
import { useVirtualRows } from '../useVirtualRows'
import { COARSE_POINTER, ROW_H_TOUCH, ROW_H_TOUCH_COMPACT } from '../touch'
import { TrackRow } from './TrackRow'
import { ListMenu } from './ListMenu'
import { ProviderBadge } from './ProviderBadge'
import { MobileCollectionHero } from './MobileCollectionHero'
import { isMobileShell, useMobileChrome } from '../mobileChrome'
import {
  PlayIcon,
  ShuffleIcon,
  DownloadIcon,
  CheckIcon,
  SearchIcon,
  PlusIcon,
  ClockIcon,
  CloseIcon,
  RefreshIcon
} from './Icons'
import {
  LibLikesArt,
  LibPlaylistsArt,
  LibOfflineArt,
  YandexServiceEmblem,
  YoutubeServiceEmblem,
  SoundCloudServiceEmblem,
  LocalServiceEmblem,
  SpotifyServiceEmblem,
  FolderHeartGlyph,
  FolderListGlyph,
  FolderOfflineGlyph,
  FolderImportGlyph,
  CrumbBackArrow
} from './LibraryIcons'

const ROW_H_NORMAL = 54
const ROW_H_COMPACT = 38

type ServiceKey = ProviderId
type ServiceCardId = ServiceKey | 'spotify'

function classifyPlaylist(pl: Playlist): ServiceKey | 'mixed' | null {
  if (pl.originProvider) return pl.originProvider
  if (pl.tracks.length === 0) return null
  const first = pl.tracks[0].providerId
  return pl.tracks.every((tr) => tr.providerId === first) ? first : 'mixed'
}

function playlistBelongsTo(pl: Playlist, provider: ServiceKey): boolean {
  const kind = classifyPlaylist(pl)
  if (kind === provider) return true
  if (kind === 'mixed') return pl.tracks.some((tr) => tr.providerId === provider)
  return false
}

function MosaicCover({
  cover,
  tracks,
  fallback
}: {
  cover?: string
  tracks: Track[]
  fallback: JSX.Element
}): JSX.Element {
  if (cover) {
    return <img className="lib-mosaic-single" src={cover} alt="" />
  }
  const arts: string[] = []
  const seen = new Set<string>()
  for (const tr of tracks) {
    if (tr.artwork && !seen.has(tr.artwork)) {
      seen.add(tr.artwork)
      arts.push(tr.artwork)
      if (arts.length >= 4) break
    }
  }
  if (arts.length === 0) return <div className="lib-mosaic-ph">{fallback}</div>
  if (arts.length < 4) {
    return <img className="lib-mosaic-single" src={arts[0]} alt="" />
  }
  return (
    <div className="lib-mosaic-grid">
      {arts.map((src, i) => (
        <img key={`${src}-${i}`} src={src} alt="" />
      ))}
    </div>
  )
}

function MiniCoverStrip({ tracks }: { tracks: Track[] }): JSX.Element | null {
  const arts: string[] = []
  const seen = new Set<string>()
  for (const tr of tracks) {
    if (tr.artwork && !seen.has(tr.artwork)) {
      seen.add(tr.artwork)
      arts.push(tr.artwork)
      if (arts.length >= 4) break
    }
  }
  if (arts.length === 0) return null
  if (arts.length < 4) {
    return (
      <div className="lib-svc-thumb-single" aria-hidden="true">
        <img src={arts[0]} alt="" />
      </div>
    )
  }
  return (
    <div className="lib-svc-thumbs" aria-hidden="true">
      {arts.map((src, i) => (
        <img key={`${src}-${i}`} src={src} alt="" />
      ))}
    </div>
  )
}

export function LibraryPage(): JSX.Element {
  const t = useT()
  const lang = usePlayer((s) => s.lang)

  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const playlists = usePlayer((s) => s.playlists)
  const offlineTracks = usePlayer((s) => s.offlineTracks)
  const offlineIds = usePlayer((s) => s.offlineIds)
  const localTracks = usePlayer((s) => s.tracks)
  const folders = usePlayer((s) => s.folders)
  const loading = usePlayer((s) => s.loading)
  const downloading = usePlayer((s) => s.downloading)
  const compact = usePlayer((s) => s.compact)
  const shuffle = usePlayer((s) => s.shuffle)

  const ymAuth = usePlayer((s) => s.ymAuth)
  const scAuth = usePlayer((s) => s.scAuth)
  const ytmAuth = usePlayer((s) => s.ytmAuth)
  const spAuth = usePlayer((s) => s.spAuth)

  const libraryFocus = usePlayer((s) => s.libraryFocus)
  const openLibrary = usePlayer((s) => s.openLibrary)
  const openPlaylist = usePlayer((s) => s.openPlaylist)
  const createPlaylist = usePlayer((s) => s.createPlaylist)
  const deletePlaylist = usePlayer((s) => s.deletePlaylist)
  const renamePlaylist = usePlayer((s) => s.renamePlaylist)
  const playQueue = usePlayer((s) => s.playQueue)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const downloadAll = usePlayer((s) => s.downloadAll)
  const importYandexLikes = usePlayer((s) => s.importYandexLikes)
  const importSoundcloudLikes = usePlayer((s) => s.importSoundcloudLikes)
  const importSpotifyLikes = usePlayer((s) => s.importSpotifyLikes)
  const importSpotifyPlaylistByUrl = usePlayer((s) => s.importSpotifyPlaylistByUrl)
  const addFolder = usePlayer((s) => s.addFolder)
  const rescan = usePlayer((s) => s.rescan)
  const setSettingsOpen = usePlayer((s) => s.setSettingsOpen)
  const setSearchSource = usePlayer((s) => s.setSearchSource)
  const setAutoSource = usePlayer((s) => s.setAutoSource)
  const setSource = usePlayer((s) => s.setSource)

  const [hubQuery, setHubQuery] = useState('')
  const [folderQuery, setFolderQuery] = useState('')
  const [creatingPlFor, setCreatingPlFor] = useState<ServiceKey | 'all' | null>(null)
  const [newPlName, setNewPlName] = useState('')
  const [spLinkOpen, setSpLinkOpen] = useState(false)
  const [spLinkUrl, setSpLinkUrl] = useState('')
  const [spLinkBusy, setSpLinkBusy] = useState(false)
  const [spLinkErr, setSpLinkErr] = useState(false)
  const [editingPlId, setEditingPlId] = useState<string | null>(null)
  const [editingPlName, setEditingPlName] = useState('')
  const [importState, setImportState] = useState<
    Partial<Record<'yandex' | 'soundcloud' | 'spotify', { busy?: boolean; msg?: string }>>
  >({})

  async function handleImportSpotifyLink(): Promise<void> {
    const u = spLinkUrl.trim()
    if (!u || spLinkBusy) return
    setSpLinkBusy(true)
    setSpLinkErr(false)
    try {
      const pl = await importSpotifyPlaylistByUrl(u)
      if (!pl) {
        setSpLinkErr(true)
        return
      }
      setSpLinkUrl('')
      setSpLinkOpen(false)
      openPlaylist(pl.id)
    } catch {
      setSpLinkErr(true)
    } finally {
      setSpLinkBusy(false)
    }
  }

  // Shared Likes + SoundCloud likes deduplicated (matching TrackList)
  const allLikes = useMemo(() => {
    const seen = new Set<string>()
    const merged: Track[] = []
    for (const tr of [...likes, ...scLikes]) {
      if (!seen.has(tr.id)) {
        seen.add(tr.id)
        merged.push(tr)
      }
    }
    return merged
  }, [likes, scLikes])

  const likesByProvider = useMemo<Record<ServiceKey, Track[]>>(
    () => ({
      yandex: allLikes.filter((tr) => tr.providerId === 'yandex'),
      youtube: allLikes.filter((tr) => tr.providerId === 'youtube'),
      soundcloud: allLikes.filter((tr) => tr.providerId === 'soundcloud'),
      spotify: allLikes.filter((tr) => tr.providerId === 'spotify'),
      local: allLikes.filter((tr) => tr.providerId === 'local')
    }),
    [allLikes]
  )

  const offlineByProvider = useMemo<Record<ServiceKey, Track[]>>(
    () => ({
      yandex: offlineTracks.filter((tr) => tr.providerId === 'yandex'),
      youtube: offlineTracks.filter((tr) => tr.providerId === 'youtube'),
      soundcloud: offlineTracks.filter((tr) => tr.providerId === 'soundcloud'),
      spotify: offlineTracks.filter((tr) => tr.providerId === 'spotify'),
      local: offlineTracks.filter((tr) => tr.providerId === 'local')
    }),
    [offlineTracks]
  )

  const playlistsByProvider = useMemo<Record<ServiceKey, Playlist[]>>(
    () => ({
      yandex: playlists.filter((p) => playlistBelongsTo(p, 'yandex')),
      youtube: playlists.filter((p) => playlistBelongsTo(p, 'youtube')),
      soundcloud: playlists.filter((p) => playlistBelongsTo(p, 'soundcloud')),
      spotify: playlists.filter((p) => playlistBelongsTo(p, 'spotify')),
      local: playlists.filter((p) => playlistBelongsTo(p, 'local'))
    }),
    [playlists]
  )

  const serviceMeta: Record<
    ServiceCardId,
    {
      name: string
      genitive: string
      color: string
      Emblem: typeof YandexServiceEmblem
    }
  > = {
    yandex: {
      name: t('yandexMusic'),
      genitive: t('libYandexGenitive'),
      color: '#ffcc00',
      Emblem: YandexServiceEmblem
    },
    youtube: {
      name: 'YouTube Music',
      genitive: t('libYoutubeGenitive'),
      color: '#ff2449',
      Emblem: YoutubeServiceEmblem
    },
    soundcloud: {
      name: 'SoundCloud',
      genitive: t('libSoundcloudGenitive'),
      color: '#ff5500',
      Emblem: SoundCloudServiceEmblem
    },
    local: {
      name: t('localFiles'),
      genitive: t('libLocalGenitive'),
      color: '#22e58a',
      Emblem: LocalServiceEmblem
    },
    spotify: {
      name: 'Spotify',
      genitive: t('libSpotifyGenitive'),
      color: '#1ed760',
      Emblem: SpotifyServiceEmblem
    }
  }

  async function runServiceImport(svc: 'yandex' | 'soundcloud' | 'spotify'): Promise<void> {
    setImportState((prev) => ({ ...prev, [svc]: { busy: true } }))
    try {
      const added =
        svc === 'yandex'
          ? await importYandexLikes()
          : svc === 'spotify'
            ? await importSpotifyLikes()
            : await importSoundcloudLikes()
      const msg =
        added > 0
          ? t('libImportedCount').replace('{n}', String(added))
          : t('libImportedUpToDate')
      setImportState((prev) => ({ ...prev, [svc]: { busy: false, msg } }))
      setTimeout(() => {
        setImportState((prev) => ({ ...prev, [svc]: { busy: false } }))
      }, 3200)
    } catch {
      setImportState((prev) => ({ ...prev, [svc]: { busy: false } }))
    }
  }

  async function handleCreatePlaylist(): Promise<void> {
    const clean = newPlName.trim()
    if (!clean) {
      setCreatingPlFor(null)
      return
    }
    const provider = creatingPlFor && creatingPlFor !== 'all' ? creatingPlFor : undefined
    await createPlaylist(clean, provider)
    setNewPlName('')
    setCreatingPlFor(null)
  }

  async function handleRenamePlaylist(id: string): Promise<void> {
    const clean = editingPlName.trim()
    if (clean) await renamePlaylist(id, clean)
    setEditingPlId(null)
  }

  // Global search across Library overview
  const hubMatches = useMemo(() => {
    const q = hubQuery.trim().toLowerCase()
    if (!q) return null
    const seen = new Set<string>()
    const matchedTracks: Track[] = []
    for (const tr of [...allLikes, ...offlineTracks, ...localTracks]) {
      if (seen.has(tr.id)) continue
      if (
        tr.title.toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q) ||
        (tr.album || '').toLowerCase().includes(q)
      ) {
        seen.add(tr.id)
        matchedTracks.push(tr)
      }
    }
    const matchedPlaylists = playlists.filter((p) => p.name.toLowerCase().includes(q))
    return { tracks: matchedTracks, playlists: matchedPlaylists }
  }, [hubQuery, allLikes, offlineTracks, localTracks, playlists])

  // Drill-down folder content
  const folderTracksBase = useMemo<Track[]>(() => {
    if (!libraryFocus) return []
    if (libraryFocus.kind === 'likes') {
      return libraryFocus.provider ? likesByProvider[libraryFocus.provider] : allLikes
    }
    if (libraryFocus.kind === 'offline') {
      return libraryFocus.provider ? offlineByProvider[libraryFocus.provider] : offlineTracks
    }
    if (libraryFocus.kind === 'local') return localTracks
    return []
  }, [libraryFocus, likesByProvider, allLikes, offlineByProvider, offlineTracks, localTracks])

  const folderTracks = useMemo(() => {
    const q = folderQuery.trim().toLowerCase()
    if (!q) return folderTracksBase
    return folderTracksBase.filter(
      (tr) =>
        tr.title.toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q) ||
        (tr.album || '').toLowerCase().includes(q)
    )
  }, [folderTracksBase, folderQuery])

  const folderPlaylists = useMemo<Playlist[]>(() => {
    if (!libraryFocus || libraryFocus.kind !== 'playlists') return []
    const base = libraryFocus.provider ? playlistsByProvider[libraryFocus.provider] : playlists
    const q = folderQuery.trim().toLowerCase()
    if (!q) return base
    return base.filter((p) => p.name.toLowerCase().includes(q))
  }, [libraryFocus, playlistsByProvider, playlists, folderQuery])

  const ROW_H = COARSE_POINTER
    ? compact
      ? ROW_H_TOUCH_COMPACT
      : ROW_H_TOUCH
    : compact
      ? ROW_H_COMPACT
      : ROW_H_NORMAL
  const { containerRef, win } = useVirtualRows(folderTracks.length, ROW_H, '.cscroll-view')

  const playFolderAt = useCallback(
    (index: number): void => {
      playQueue(folderTracks, index)
    },
    [playQueue, folderTracks]
  )

  function openFocus(focus: LibraryFocus): void {
    setFolderQuery('')
    setCreatingPlFor(null)
    openLibrary(focus)
  }

  const phone = isMobileShell()
  const focusKind = libraryFocus?.kind
  const activeProv = libraryFocus
    ? libraryFocus.kind === 'local'
      ? 'local'
      : libraryFocus.provider
    : undefined
  const dlBusy = libraryFocus ? folderTracks.some((tr) => downloading.includes(tr.id)) : false
  const dlPending = libraryFocus
    ? folderTracks.filter((tr) => tr.providerId !== 'local' && !offlineIds.includes(tr.id))
    : []
  const allSaved = Boolean(libraryFocus && folderTracks.length > 0 && dlPending.length === 0)
  const isPlaylistFolder = focusKind === 'playlists'

  const playFolderFirst = useCallback((): void => {
    if (focusKind === 'playlists') {
      const firstNonEmpty = folderPlaylists.find((p) => p.tracks.length > 0)
      if (firstNonEmpty) playQueue(firstNonEmpty.tracks, 0)
      return
    }
    playFolderAt(0)
  }, [focusKind, folderPlaylists, playQueue, playFolderAt])

  const shuffleFolder = useCallback((): void => {
    if (!folderTracks.length) return
    if (!shuffle) toggleShuffle()
    playFolderAt(Math.floor(Math.random() * folderTracks.length))
  }, [folderTracks.length, shuffle, toggleShuffle, playFolderAt])

  useMobileChrome(phone && Boolean(libraryFocus), {
    showBack: true,
    onShuffle: !isPlaylistFolder && folderTracks.length ? shuffleFolder : undefined,
    shuffleDisabled: !folderTracks.length,
    downloadMode: !isPlaylistFolder ? (focusKind === 'local' ? 'add' : 'download') : null,
    downloadState: dlBusy ? 'busy' : allSaved ? 'done' : 'idle',
    downloadDisabled:
      focusKind === 'local' ? loading : !folderTracks.length || dlBusy || allSaved,
    onDownload: !isPlaylistFolder
      ? focusKind === 'local'
        ? () => void addFolder()
        : () => downloadAll(folderTracks)
      : undefined,
    playlistMode: !isPlaylistFolder ? 'menu' : null,
    playlistDisabled: !folderTracks.length,
    listTracks: !isPlaylistFolder ? folderTracks : undefined,
    filterValue: folderQuery,
    filterPlaceholder: t('filterTracks'),
    onFilterChange: setFolderQuery
  })

  // ---- FOLDER DRILL-DOWN VIEW ------------------------------------------------
  if (libraryFocus) {
    const svcInfo = activeProv ? serviceMeta[activeProv] : null
    const folderTitle =
      libraryFocus.kind === 'likes'
        ? activeProv
          ? `${t('libLikesFrom')} ${serviceMeta[activeProv].genitive}`
          : t('yourLikes')
        : libraryFocus.kind === 'playlists'
          ? activeProv
            ? `${t('libPlaylistsFrom')} ${serviceMeta[activeProv].genitive}`
            : t('playlists')
          : libraryFocus.kind === 'offline'
            ? activeProv
              ? `${t('libOfflineFrom')} ${serviceMeta[activeProv].genitive}`
              : t('downloaded')
            : t('localFiles')

    const totalSec = folderTracks.reduce((sum, tr) => sum + (tr.durationSec ?? 0), 0)

    const heroIcon =
      libraryFocus.kind === 'likes' ? (
        <LibLikesArt size={72} />
      ) : libraryFocus.kind === 'playlists' ? (
        <LibPlaylistsArt size={72} />
      ) : (
        <LibOfflineArt size={72} />
      )

    const filterProviders: (ServiceKey | undefined)[] =
      libraryFocus.kind === 'offline'
        ? [undefined, 'yandex', 'youtube', 'soundcloud']
        : [undefined, 'yandex', 'youtube', 'soundcloud', 'spotify', 'local']

    const mobileHeroCover =
      libraryFocus.kind === 'playlists'
        ? folderPlaylists.flatMap((p) => p.tracks).find((tr) => tr.artwork)?.artwork ||
          folderPlaylists.find((p) => p.cover)?.cover
        : folderTracksBase.find((tr) => tr.artwork)?.artwork

    const mobileSubtitle =
      libraryFocus.kind === 'playlists'
        ? `${folderPlaylists.length} ${t('libPlaylistsCount')}`
        : [
            `${folderTracks.length} ${t('tracks')}`,
            totalSec > 0 ? formatTotal(totalSec) : null
          ]
            .filter(Boolean)
            .join(' • ')

    const mobileBadgeIcon = activeProv ? (
      <ProviderBadge provider={activeProv} size={20} />
    ) : libraryFocus.kind === 'likes' ? (
      <FolderHeartGlyph size={18} />
    ) : libraryFocus.kind === 'playlists' ? (
      <FolderListGlyph size={18} />
    ) : (
      <FolderOfflineGlyph size={18} />
    )

    const filterPillsNode =
      libraryFocus.kind !== 'local' ? (
        <div className="lib-filter-pills">
          {filterProviders.map((prov) => {
            const isActive = (activeProv ?? undefined) === prov
            const count =
              libraryFocus.kind === 'likes'
                ? prov
                  ? likesByProvider[prov].length
                  : allLikes.length
                : libraryFocus.kind === 'playlists'
                  ? prov
                    ? playlistsByProvider[prov].length
                    : playlists.length
                  : prov
                    ? offlineByProvider[prov].length
                    : offlineTracks.length
            return (
              <button
                key={prov ?? 'all'}
                className={`lib-filter-pill ${isActive ? 'active' : ''}`}
                style={
                  isActive && prov
                    ? {
                        borderColor: `${serviceMeta[prov].color}66`,
                        background: `${serviceMeta[prov].color}1c`,
                        color: serviceMeta[prov].color
                      }
                    : undefined
                }
                onClick={() => openFocus({ kind: libraryFocus.kind, provider: prov })}
              >
                {prov && <ProviderBadge provider={prov} size={13} />}
                <span>{prov ? serviceMeta[prov].name : t('libAllServices')}</span>
                <span className="lib-pill-count">{count}</span>
              </button>
            )
          })}
        </div>
      ) : null

    const folderExtraActions = (
      <>
        {libraryFocus.kind === 'playlists' && (
          <button
            className="lib-pill-btn"
            onClick={() => setCreatingPlFor(activeProv ?? 'all')}
          >
            <PlusIcon size={14} />
            <span>{t('newPlaylist')}</span>
          </button>
        )}
        {libraryFocus.kind === 'likes' && activeProv === 'yandex' && ymAuth && (
          <button
            className="lib-pill-btn"
            onClick={() => runServiceImport('yandex')}
            disabled={importState.yandex?.busy}
          >
            <FolderImportGlyph size={14} />
            <span>
              {importState.yandex?.busy
                ? t('libImporting')
                : importState.yandex?.msg || t('libImportLikes')}
            </span>
          </button>
        )}
        {libraryFocus.kind === 'likes' && activeProv === 'soundcloud' && scAuth && (
          <button
            className="lib-pill-btn"
            onClick={() => runServiceImport('soundcloud')}
            disabled={importState.soundcloud?.busy}
          >
            <FolderImportGlyph size={14} />
            <span>
              {importState.soundcloud?.busy
                ? t('libImporting')
                : importState.soundcloud?.msg || t('libImportLikes')}
            </span>
          </button>
        )}
        {libraryFocus.kind === 'likes' && activeProv === 'spotify' && spAuth && (
          <button
            className="lib-pill-btn"
            onClick={() => runServiceImport('spotify')}
            disabled={importState.spotify?.busy}
          >
            <FolderImportGlyph size={14} />
            <span>
              {importState.spotify?.busy
                ? t('libImporting')
                : importState.spotify?.msg || t('libImportLikes')}
            </span>
          </button>
        )}
        {libraryFocus.kind === 'local' && (
          <>
            <button className="lib-pill-btn" disabled={loading} onClick={() => addFolder()}>
              <PlusIcon size={14} />
              <span>{t('addMusicFolder')}</span>
            </button>
            <button
              className="btn-round"
              title="Rescan"
              disabled={loading}
              onClick={() => rescan()}
            >
              <RefreshIcon size={16} />
            </button>
          </>
        )}
      </>
    )

    return (
      <section className={`tracklist lib-page${phone ? ' mcol-page' : ''}`}>
        {phone ? (
          <MobileCollectionHero
            cover={mobileHeroCover}
            accentColor={svcInfo?.color}
            eyebrow={
              svcInfo ? (
                <>
                  {activeProv && <ProviderBadge provider={activeProv} size={14} />}
                  <span>{svcInfo.name}</span>
                </>
              ) : undefined
            }
            title={folderTitle}
            subtitle={mobileSubtitle}
            badgeIcon={mobileBadgeIcon}
            onPlay={playFolderFirst}
            playDisabled={
              libraryFocus.kind === 'playlists'
                ? !folderPlaylists.some((p) => p.tracks.length > 0)
                : !folderTracks.length
            }
            playLabel={t('play')}
            extraActions={folderExtraActions}
            filter={{
              value: folderQuery,
              onChange: setFolderQuery,
              placeholder: t('filterTracks')
            }}
          >
            {filterPillsNode}
          </MobileCollectionHero>
        ) : (
          <>
            <div
              className="ph-aurora"
              style={
                svcInfo
                  ? {
                      background: `radial-gradient(80% 70% at 72% -20%, ${svcInfo.color}2b, transparent 62%)`
                    }
                  : undefined
              }
            />

            <div className="lib-breadcrumbs">
              <button className="lib-crumb-back" onClick={() => openLibrary(null)}>
                <CrumbBackArrow size={15} />
                <span>{t('libBackToAll')}</span>
              </button>
              {svcInfo && (
                <>
                  <span className="lib-crumb-sep">/</span>
                  <span className="lib-crumb-svc" style={{ color: svcInfo.color }}>
                    {svcInfo.name}
                  </span>
                </>
              )}
              <span className="lib-crumb-sep">/</span>
              <span className="lib-crumb-cur">{folderTitle}</span>
            </div>

            <header className="ph lib-folder-ph">
              <div className="ph-cover lib-folder-cover">
                {libraryFocus.kind === 'playlists' ? (
                  <MosaicCover
                    tracks={folderPlaylists.flatMap((p) => p.tracks)}
                    fallback={svcInfo ? <svcInfo.Emblem size={68} /> : heroIcon}
                  />
                ) : (
                  <MosaicCover
                    tracks={folderTracksBase}
                    fallback={svcInfo ? <svcInfo.Emblem size={68} /> : heroIcon}
                  />
                )}
              </div>

              <div className="ph-info">
                <span className="ph-label" style={svcInfo ? { color: svcInfo.color } : undefined}>
                  {activeProv && <ProviderBadge provider={activeProv} size={15} />}
                  <span>{svcInfo ? svcInfo.name : t('library')}</span>
                </span>
                <h1 className="ph-title lib-folder-title">{folderTitle}</h1>
                <div className="ph-meta">
                  {libraryFocus.kind === 'playlists' ? (
                    <span>
                      {folderPlaylists.length} {t('libPlaylistsCount')}
                    </span>
                  ) : (
                    <>
                      <span>
                        {folderTracks.length} {t('tracks')}
                      </span>
                      {totalSec > 0 && (
                        <>
                          <span className="dot">•</span>
                          <span>{formatTotal(totalSec)}</span>
                        </>
                      )}
                    </>
                  )}
                </div>

                <div className="ph-actions">
                  {libraryFocus.kind === 'playlists' ? (
                    <>
                      <button
                        className="btn-play"
                        onClick={() => {
                          const firstNonEmpty = folderPlaylists.find((p) => p.tracks.length > 0)
                          if (firstNonEmpty) playQueue(firstNonEmpty.tracks, 0)
                        }}
                        disabled={!folderPlaylists.some((p) => p.tracks.length > 0)}
                      >
                        <PlayIcon size={18} />
                        <span>{t('play')}</span>
                      </button>
                      <button
                        className="btn-round"
                        title={t('newPlaylist')}
                        onClick={() => setCreatingPlFor(activeProv ?? 'all')}
                      >
                        <PlusIcon size={18} />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="btn-play"
                        onClick={() => playFolderAt(0)}
                        disabled={!folderTracks.length}
                      >
                        <PlayIcon size={18} />
                        <span>{t('play')}</span>
                      </button>
                      <button
                        className="btn-round"
                        title="Shuffle"
                        onClick={shuffleFolder}
                        disabled={!folderTracks.length}
                      >
                        <ShuffleIcon size={18} />
                      </button>
                      {libraryFocus.kind !== 'local' && (
                        <button
                          className={`btn-round ${allSaved ? 'done' : ''}`}
                          title={
                            dlBusy
                              ? t('downloadingAll')
                              : allSaved
                                ? t('downloaded')
                                : t('downloadAll')
                          }
                          onClick={() => downloadAll(folderTracks)}
                          disabled={!folderTracks.length || dlBusy || allSaved}
                        >
                          {dlBusy ? (
                            <span className="btn-spin" />
                          ) : allSaved ? (
                            <CheckIcon size={18} />
                          ) : (
                            <DownloadIcon size={18} />
                          )}
                        </button>
                      )}
                      <ListMenu tracks={folderTracks} />
                      {folderExtraActions}
                    </>
                  )}
                </div>
              </div>
            </header>

            {filterPillsNode}

            <div className="tl-toolbar">
              <div className="search-box">
                <SearchIcon size={16} />
                <input
                  className="search"
                  placeholder={t('filterTracks')}
                  value={folderQuery}
                  onChange={(e) => setFolderQuery(e.target.value)}
                />
              </div>
            </div>
          </>
        )}

        {creatingPlFor && (
          <div className="lib-inline-create">
            <input
              autoFocus
              className="lib-inline-input"
              placeholder={
                lang === 'ru' ? 'Название нового плейлиста…' : 'New playlist name…'
              }
              value={newPlName}
              onChange={(e) => setNewPlName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreatePlaylist()
                if (e.key === 'Escape') setCreatingPlFor(null)
              }}
            />
            <button className="lib-pill-btn primary" onClick={() => void handleCreatePlaylist()}>
              <PlusIcon size={14} />
              <span>{t('newPlaylist')}</span>
            </button>
            <button className="btn-round" onClick={() => setCreatingPlFor(null)}>
              <CloseIcon size={15} />
            </button>
          </div>
        )}

        {libraryFocus.kind === 'playlists' ? (
          folderPlaylists.length === 0 ? (
            <div className="empty">{t('libNoMatchingPlaylists')}</div>
          ) : (
            <div className="lib-pl-grid">
              {folderPlaylists.map((pl) => {
                const origin = classifyPlaylist(pl)
                const plDur = pl.tracks.reduce((sum, x) => sum + (x.durationSec ?? 0), 0)
                return (
                  <div
                    key={pl.id}
                    className="lib-pl-card"
                    onClick={() => openPlaylist(pl.id)}
                  >
                    <div className="lib-pl-art">
                      <MosaicCover
                        cover={pl.cover}
                        tracks={pl.tracks}
                        fallback={<LibPlaylistsArt size={44} />}
                      />
                      <button
                        className="lib-pl-play"
                        title={t('play')}
                        disabled={!pl.tracks.length}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (pl.tracks.length) playQueue(pl.tracks, 0)
                        }}
                      >
                        <PlayIcon size={16} />
                      </button>
                    </div>
                    <div className="lib-pl-body">
                      {editingPlId === pl.id ? (
                        <input
                          className="lib-inline-input compact"
                          autoFocus
                          value={editingPlName}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingPlName(e.target.value)}
                          onBlur={() => void handleRenamePlaylist(pl.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRenamePlaylist(pl.id)
                            if (e.key === 'Escape') setEditingPlId(null)
                          }}
                        />
                      ) : (
                        <div
                          className="lib-pl-name"
                          onDoubleClick={(e) => {
                            e.stopPropagation()
                            setEditingPlId(pl.id)
                            setEditingPlName(pl.name)
                          }}
                        >
                          {pl.name}
                        </div>
                      )}
                      <div className="lib-pl-meta">
                        {origin && origin !== 'mixed' && (
                          <span className="lib-pl-svc">
                            <ProviderBadge provider={origin} size={12} />
                            <span>{serviceMeta[origin].name}</span>
                          </span>
                        )}
                        {origin === 'mixed' && <span className="lib-pl-mixed">{t('libMixed')}</span>}
                        <span>
                          {pl.tracks.length} {t('tracks')}
                        </span>
                        {plDur > 0 && <span>· {formatTotal(plDur)}</span>}
                      </div>
                    </div>
                    <button
                      className="lib-pl-del"
                      title="Delete"
                      onClick={(e) => {
                        e.stopPropagation()
                        void deletePlaylist(pl.id)
                      }}
                    >
                      <CloseIcon size={13} />
                    </button>
                  </div>
                )
              })}
            </div>
          )
        ) : (
          <>
            <div className="tl-head">
              <span className="c-index">#</span>
              <span className="c-title">{t('title')}</span>
              <span className="c-artist">{t('artist')}</span>
              <span className="c-like" />
              <span className="c-time">
                <ClockIcon size={15} />
              </span>
              <span className="c-more" />
            </div>

            {folderTracks.length === 0 ? (
              <div className="empty">{t('libNoMatchingTracks')}</div>
            ) : (
              <div className="rows" ref={containerRef}>
                {win.start > 0 && <div style={{ height: win.start * ROW_H, flexShrink: 0 }} />}
                {folderTracks.slice(win.start, win.end).map((track, i) => {
                  const idx = win.start + i
                  return (
                    <TrackRow
                      key={`${track.id}-${idx}`}
                      track={track}
                      index={idx}
                      onPlay={playFolderAt}
                    />
                  )
                })}
                {win.end < folderTracks.length && (
                  <div style={{ height: (folderTracks.length - win.end) * ROW_H, flexShrink: 0 }} />
                )}
              </div>
            )}
          </>
        )}
      </section>
    )
  }

  // ---- OVERVIEW HUB VIEW -----------------------------------------------------
  const totalLikes = allLikes.length || 1
  const likeSegments: { key: ServiceKey; color: string; count: number }[] = [
    { key: 'yandex', color: '#ffcc00', count: likesByProvider.yandex.length },
    { key: 'youtube', color: '#ff2449', count: likesByProvider.youtube.length },
    { key: 'soundcloud', color: '#ff5500', count: likesByProvider.soundcloud.length },
    { key: 'spotify', color: '#1ed760', count: likesByProvider.spotify.length },
    { key: 'local', color: '#22e58a', count: likesByProvider.local.length }
  ]

  const serviceCards: {
    id: ServiceCardId
    statusText: string
    connected: boolean
    comingSoon?: boolean
    likesCount: number
    playlistsCount: number
    secondaryLabel: string
    secondaryCount: number
    secondaryFocus: LibraryFocus
    previewTracks: Track[]
  }[] = [
    {
      id: 'yandex',
      statusText: ymAuth ? `${t('libConnected')} · ${ymAuth.name}` : t('libNotConnected'),
      connected: Boolean(ymAuth),
      likesCount: likesByProvider.yandex.length,
      playlistsCount: playlistsByProvider.yandex.length,
      secondaryLabel: `${t('libOfflineFrom')} ${serviceMeta.yandex.genitive}`,
      secondaryCount: offlineByProvider.yandex.length,
      secondaryFocus: { kind: 'offline', provider: 'yandex' },
      previewTracks: [...likesByProvider.yandex, ...offlineByProvider.yandex]
    },
    {
      id: 'youtube',
      statusText: ytmAuth ? `${t('libConnected')} · ${ytmAuth.name}` : t('libReadyNoLogin'),
      connected: true,
      likesCount: likesByProvider.youtube.length,
      playlistsCount: playlistsByProvider.youtube.length,
      secondaryLabel: `${t('libOfflineFrom')} ${serviceMeta.youtube.genitive}`,
      secondaryCount: offlineByProvider.youtube.length,
      secondaryFocus: { kind: 'offline', provider: 'youtube' },
      previewTracks: [...likesByProvider.youtube, ...offlineByProvider.youtube]
    },
    {
      id: 'soundcloud',
      statusText: scAuth ? `${t('libConnected')} · @${scAuth.name}` : t('libNotConnected'),
      connected: Boolean(scAuth),
      likesCount: likesByProvider.soundcloud.length,
      playlistsCount: playlistsByProvider.soundcloud.length,
      secondaryLabel: `${t('libOfflineFrom')} ${serviceMeta.soundcloud.genitive}`,
      secondaryCount: offlineByProvider.soundcloud.length,
      secondaryFocus: { kind: 'offline', provider: 'soundcloud' },
      previewTracks: [...likesByProvider.soundcloud, ...offlineByProvider.soundcloud]
    },
    {
      id: 'local',
      statusText:
        folders.length > 0
          ? `${folders.length} ${t('folders').toLowerCase()} · ${localTracks.length} ${t('tracks')}`
          : t('libLocalFolderDesc'),
      connected: localTracks.length > 0 || folders.length > 0,
      likesCount: likesByProvider.local.length,
      playlistsCount: playlistsByProvider.local.length,
      secondaryLabel: t('localFiles'),
      secondaryCount: localTracks.length,
      secondaryFocus: { kind: 'local' },
      previewTracks: [...likesByProvider.local, ...localTracks]
    },
    {
      id: 'spotify',
      statusText: spAuth ? `${t('libConnected')} · ${spAuth.name}` : t('libNotConnected'),
      connected: Boolean(spAuth),
      likesCount: likesByProvider.spotify.length,
      playlistsCount: playlistsByProvider.spotify.length,
      secondaryLabel: `${t('libOfflineFrom')} ${serviceMeta.spotify.genitive}`,
      secondaryCount: offlineByProvider.spotify.length,
      secondaryFocus: { kind: 'offline', provider: 'spotify' },
      previewTracks: [...likesByProvider.spotify, ...offlineByProvider.spotify]
    }
  ]

  return (
    <section className="tracklist lib-page">
      <div className="ph-aurora" />

      <header className="lib-hero">
        <div className="lib-hero-left">
          <span className="lib-eyebrow">{t('libEyebrow')}</span>
          <h1 className="lib-title">{t('library')}</h1>
          <p className="lib-sub">{t('libSubtitle')}</p>
        </div>

        <div className="lib-hero-right">
          <div className="lib-search-box">
            <SearchIcon size={16} />
            <input
              className="lib-search-input"
              placeholder={t('libSearchPlaceholder')}
              value={hubQuery}
              onChange={(e) => setHubQuery(e.target.value)}
            />
            {hubQuery && (
              <button className="lib-search-clear" onClick={() => setHubQuery('')}>
                <CloseIcon size={13} />
              </button>
            )}
          </div>
          <div className="lib-stats-strip">
            <span>
              <strong>{allLikes.length}</strong> {t('yourLikes').toLowerCase()}
            </span>
            <span className="dot">•</span>
            <span>
              <strong>{playlists.length}</strong> {t('libPlaylistsCount')}
            </span>
            <span className="dot">•</span>
            <span>
              <strong>{offlineTracks.length}</strong> {t('downloaded').toLowerCase()}
            </span>
          </div>
        </div>
      </header>

      {hubMatches ? (
        <div className="lib-search-results">
          {hubMatches.playlists.length > 0 && (
            <div className="lib-search-block">
              <div className="lib-section-head">
                <h2>{t('playlists')}</h2>
                <span className="lib-section-count">{hubMatches.playlists.length}</span>
              </div>
              <div className="lib-pl-grid">
                {hubMatches.playlists.map((pl) => (
                  <div
                    key={pl.id}
                    className="lib-pl-card"
                    onClick={() => openPlaylist(pl.id)}
                  >
                    <div className="lib-pl-art">
                      <MosaicCover
                        cover={pl.cover}
                        tracks={pl.tracks}
                        fallback={<LibPlaylistsArt size={44} />}
                      />
                    </div>
                    <div className="lib-pl-body">
                      <div className="lib-pl-name">{pl.name}</div>
                      <div className="lib-pl-meta">
                        <span>
                          {pl.tracks.length} {t('tracks')}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="lib-search-block">
            <div className="lib-section-head">
              <h2>{t('tracks')}</h2>
              <span className="lib-section-count">{hubMatches.tracks.length}</span>
            </div>
            {hubMatches.tracks.length === 0 ? (
              <div className="empty">{t('libNoMatchingTracks')}</div>
            ) : (
              <div className="rows">
                {hubMatches.tracks.slice(0, 60).map((tr, i) => (
                  <TrackRow
                    key={tr.id}
                    track={tr}
                    index={i}
                    onPlay={(idx) => playQueue(hubMatches.tracks, idx)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Top 3 Core Collection Cards */}
          <div className="lib-core-grid">
            <div
              className="lib-core-card likes"
              role="button"
              tabIndex={0}
              onClick={() => openFocus({ kind: 'likes' })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') openFocus({ kind: 'likes' })
              }}
            >
              <div className="lib-core-top">
                <div className="lib-core-art">
                  <LibLikesArt size={56} />
                </div>
                <button
                  className="lib-core-play"
                  title={t('play')}
                  disabled={!allLikes.length}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (allLikes.length) playQueue(allLikes, 0)
                  }}
                >
                  <PlayIcon size={16} />
                </button>
              </div>
              <div className="lib-core-label">{t('yourLikes')}</div>
              <div className="lib-core-num">
                {allLikes.length} <span>{t('tracks')}</span>
              </div>
              <div className="lib-core-legend">
                {likeSegments
                  .filter((s) => s.count > 0)
                  .map((s) => (
                    <span key={s.key} className="lib-legend-item">
                      <i style={{ background: s.color }} />
                      {serviceMeta[s.key].name}: {s.count}
                    </span>
                  ))}
              </div>
              <div className="lib-core-bar" aria-hidden="true">
                {allLikes.length > 0 ? (
                  likeSegments.map((seg) =>
                    seg.count > 0 ? (
                      <span
                        key={seg.key}
                        style={{
                          width: `${Math.max(6, (seg.count / totalLikes) * 100)}%`,
                          background: seg.color
                        }}
                      />
                    ) : null
                  )
                ) : (
                  <span style={{ width: '100%', background: 'rgba(255,255,255,0.08)' }} />
                )}
              </div>
            </div>

            <div
              className="lib-core-card playlists"
              role="button"
              tabIndex={0}
              onClick={() => openFocus({ kind: 'playlists' })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') openFocus({ kind: 'playlists' })
              }}
            >
              <div className="lib-core-top">
                <div className="lib-core-art">
                  <LibPlaylistsArt size={56} />
                </div>
                <button
                  className="lib-core-play"
                  title={t('newPlaylist')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setCreatingPlFor('all')
                  }}
                >
                  <PlusIcon size={16} />
                </button>
              </div>
              <div className="lib-core-label">{t('playlists')}</div>
              <div className="lib-core-num">
                {playlists.length} <span>{t('libPlaylistsCount')}</span>
              </div>
              <div className="lib-core-foot">
                {playlists.slice(0, 3).map((p) => (
                  <span key={p.id} className="lib-core-chip">
                    {p.name}
                  </span>
                ))}
                {playlists.length === 0 && <span className="muted">{t('noPlaylists')}</span>}
              </div>
            </div>

            <div
              className="lib-core-card offline"
              role="button"
              tabIndex={0}
              onClick={() => openFocus({ kind: 'offline' })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') openFocus({ kind: 'offline' })
              }}
            >
              <div className="lib-core-top">
                <div className="lib-core-art">
                  <LibOfflineArt size={56} />
                </div>
                <button
                  className="lib-core-play"
                  title={t('play')}
                  disabled={!offlineTracks.length}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (offlineTracks.length) playQueue(offlineTracks, 0)
                  }}
                >
                  <PlayIcon size={16} />
                </button>
              </div>
              <div className="lib-core-label">{t('downloaded')}</div>
              <div className="lib-core-num">
                {offlineTracks.length} <span>{t('tracks')}</span>
              </div>
              <div className="lib-core-foot">
                <span>{t('downloadedDesc')}</span>
              </div>
            </div>
          </div>

          {creatingPlFor && (
            <div className="lib-inline-create">
              <input
                autoFocus
                className="lib-inline-input"
                placeholder={
                  creatingPlFor === 'all'
                    ? lang === 'ru'
                      ? 'Название нового плейлиста…'
                      : 'New playlist name…'
                    : `${t('libPlaylistsFrom')} ${serviceMeta[creatingPlFor].genitive}…`
                }
                value={newPlName}
                onChange={(e) => setNewPlName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreatePlaylist()
                  if (e.key === 'Escape') setCreatingPlFor(null)
                }}
              />
              <button className="lib-pill-btn primary" onClick={() => void handleCreatePlaylist()}>
                <PlusIcon size={14} />
                <span>{t('newPlaylist')}</span>
              </button>
              <button className="btn-round" onClick={() => setCreatingPlFor(null)}>
                <CloseIcon size={15} />
              </button>
            </div>
          )}

          {/* Service-Separated Collections */}
          <div className="lib-section-head">
            <div>
              <h2>{t('libServicesTitle')}</h2>
              <p>{t('libServicesSub')}</p>
            </div>
          </div>

          <div className="lib-svc-grid">
            {serviceCards.map((card) => {
              const meta = serviceMeta[card.id]
              const { Emblem } = meta
              const svcKey = card.id as ServiceKey
              const svcLikes = likesByProvider[svcKey]
              const imp =
                card.id === 'yandex' || card.id === 'soundcloud' || card.id === 'spotify'
                  ? importState[card.id]
                  : undefined

              return (
                <article
                  key={card.id}
                  className={`lib-svc-card ${card.id === 'spotify' ? 'spotify-full' : ''}`}
                  style={{ '--svc-color': meta.color } as React.CSSProperties}
                >
                  <div className="lib-svc-head">
                    <div className="lib-svc-id">
                      <Emblem size={44} />
                      <div className="lib-svc-titles">
                        <h3>{meta.name}</h3>
                        <span className={`lib-svc-status ${card.connected ? 'on' : ''}`}>
                          <i />
                          {card.statusText}
                        </span>
                      </div>
                    </div>
                    <MiniCoverStrip tracks={card.previewTracks} />
                  </div>

                  <div className="lib-svc-folders">
                    <div
                      className="lib-folder-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => openFocus({ kind: 'likes', provider: svcKey })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          openFocus({ kind: 'likes', provider: svcKey })
                        }
                      }}
                    >
                      <span className="lib-folder-icon">
                        <FolderHeartGlyph size={16} />
                      </span>
                      <span className="lib-folder-name">
                        {t('libLikesFrom')} {meta.genitive}
                      </span>
                      <span className="lib-folder-count">{card.likesCount}</span>
                      {svcLikes.length > 0 && (
                        <button
                          className="lib-folder-play"
                          title={t('play')}
                          onClick={(e) => {
                            e.stopPropagation()
                            playQueue(svcLikes, 0)
                          }}
                        >
                          <PlayIcon size={12} />
                        </button>
                      )}
                    </div>

                    <div
                      className="lib-folder-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => openFocus({ kind: 'playlists', provider: svcKey })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          openFocus({ kind: 'playlists', provider: svcKey })
                        }
                      }}
                    >
                      <span className="lib-folder-icon">
                        <FolderListGlyph size={16} />
                      </span>
                      <span className="lib-folder-name">
                        {t('libPlaylistsFrom')} {meta.genitive}
                      </span>
                      <span className="lib-folder-count">{card.playlistsCount}</span>
                      <button
                        className="lib-folder-play"
                        title={t('newPlaylist')}
                        onClick={(e) => {
                          e.stopPropagation()
                          setCreatingPlFor(svcKey)
                        }}
                      >
                        <PlusIcon size={12} />
                      </button>
                    </div>

                    <div
                      className="lib-folder-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => openFocus(card.secondaryFocus)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') openFocus(card.secondaryFocus)
                      }}
                    >
                      <span className="lib-folder-icon">
                        <FolderOfflineGlyph size={16} />
                      </span>
                      <span className="lib-folder-name">{card.secondaryLabel}</span>
                      <span className="lib-folder-count">{card.secondaryCount}</span>
                    </div>
                  </div>

                  <div className="lib-svc-actions">
                    {card.id === 'yandex' &&
                      (ymAuth ? (
                        <>
                          <button
                            className="lib-svc-btn"
                            disabled={imp?.busy}
                            onClick={() => void runServiceImport('yandex')}
                          >
                            <FolderImportGlyph size={14} />
                            <span>
                              {imp?.busy ? t('libImporting') : imp?.msg || t('libImportLikes')}
                            </span>
                          </button>
                          <button
                            className="lib-svc-btn ghost"
                            onClick={() => {
                              setSearchSource('yandex')
                              setSource('explore')
                            }}
                          >
                            <span>{t('explore')}</span>
                          </button>
                        </>
                      ) : (
                        <button className="lib-svc-btn" onClick={() => setSettingsOpen(true)}>
                          <span>{t('libConnect')}</span>
                        </button>
                      ))}

                    {card.id === 'youtube' && (
                      <>
                        <button
                          className="lib-svc-btn"
                          onClick={() => {
                            setSearchSource('youtube')
                            setSource('explore')
                          }}
                        >
                          <SearchIcon size={14} />
                          <span>{t('explore')}</span>
                        </button>
                        {!ytmAuth && (
                          <button
                            className="lib-svc-btn ghost"
                            onClick={() => setSettingsOpen(true)}
                          >
                            <span>{t('libConnect')}</span>
                          </button>
                        )}
                      </>
                    )}

                    {card.id === 'soundcloud' &&
                      (scAuth ? (
                        <>
                          <button
                            className="lib-svc-btn"
                            disabled={imp?.busy}
                            onClick={() => void runServiceImport('soundcloud')}
                          >
                            <FolderImportGlyph size={14} />
                            <span>
                              {imp?.busy ? t('libImporting') : imp?.msg || t('libImportLikes')}
                            </span>
                          </button>
                          <button
                            className="lib-svc-btn ghost"
                            onClick={() => {
                              setSearchSource('soundcloud')
                              setSource('explore')
                            }}
                          >
                            <span>{t('explore')}</span>
                          </button>
                        </>
                      ) : (
                        <button className="lib-svc-btn" onClick={() => setSettingsOpen(true)}>
                          <span>{t('libConnect')}</span>
                        </button>
                      ))}

                    {card.id === 'local' && (
                      <>
                        <button
                          className="lib-svc-btn"
                          disabled={loading}
                          onClick={() => void addFolder()}
                        >
                          <PlusIcon size={14} />
                          <span>{t('addMusicFolder')}</span>
                        </button>
                        <button
                          className="lib-svc-btn ghost"
                          disabled={loading}
                          onClick={() => void rescan()}
                        >
                          <RefreshIcon size={14} />
                        </button>
                      </>
                    )}

                    {card.id === 'spotify' && (
                      <>
                        {spAuth ? (
                          <button
                            className="lib-svc-btn"
                            disabled={imp?.busy}
                            onClick={() => void runServiceImport('spotify')}
                          >
                            <FolderImportGlyph size={14} />
                            <span>
                              {imp?.busy ? t('libImporting') : imp?.msg || t('libImportLikes')}
                            </span>
                          </button>
                        ) : (
                          <button className="lib-svc-btn" onClick={() => setSettingsOpen(true)}>
                            <span>{t('libConnect')}</span>
                          </button>
                        )}
                        <button
                          className="lib-svc-btn ghost"
                          onClick={() => {
                            setAutoSource(false)
                            setSearchSource('spotify')
                            setSource('explore')
                          }}
                        >
                          <span>{t('explore')}</span>
                        </button>
                        {typeof window.api?.spImportPlaylist === 'function' && (
                          <button
                            className="lib-svc-btn ghost"
                            onClick={() => {
                              setSpLinkOpen((v) => !v)
                              setSpLinkErr(false)
                            }}
                          >
                            <PlusIcon size={14} />
                            <span>{t('spImportLinkBtn')}</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  {card.id === 'spotify' && spLinkOpen && (
                    <div className="lib-inline-create" style={{ marginTop: 10 }}>
                      <input
                        autoFocus
                        className="lib-inline-input"
                        placeholder={t('spImportLinkPlaceholder')}
                        value={spLinkUrl}
                        onChange={(e) => {
                          setSpLinkUrl(e.target.value)
                          setSpLinkErr(false)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleImportSpotifyLink()
                          if (e.key === 'Escape') setSpLinkOpen(false)
                        }}
                      />
                      <button
                        className="lib-pill-btn primary"
                        disabled={spLinkBusy || !spLinkUrl.trim()}
                        onClick={() => void handleImportSpotifyLink()}
                      >
                        <span>{spLinkBusy ? t('importing') : t('spImportBtn')}</span>
                      </button>
                      {spLinkErr && (
                        <span className="set-row-sub" style={{ color: '#ff6b81' }}>
                          {t('spImportLinkErr')}
                        </span>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        </>
      )}
    </section>
  )
}
