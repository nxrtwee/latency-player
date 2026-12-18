import { useMemo, useState } from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTotal } from '../util'
import { PlayIcon, ShuffleIcon, ClockIcon, PlusIcon, CheckIcon, QueueIcon, SearchIcon } from './Icons'
import { TrackRow } from './TrackRow'
import { ProviderBadge } from './ProviderBadge'
import { ListMenu } from './ListMenu'
import { MobileCollectionHero } from './MobileCollectionHero'
import { isMobileShell, useMobileChrome } from '../mobileChrome'
import { handleCoverError, useCachedCoverUrl } from '../cover'

export function AlbumPage(): JSX.Element {
  const t = useT()
  const album = usePlayer((s) => s.selectedAlbum)
  const tracks = usePlayer((s) => s.albumTracks)
  const loading = usePlayer((s) => s.albumLoading)
  const playQueue = usePlayer((s) => s.playQueue)
  const shuffle = usePlayer((s) => s.shuffle)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const saveServicePlaylist = usePlayer((s) => s.saveServicePlaylist)
  const playlists = usePlayer((s) => s.playlists)
  const downloadAll = usePlayer((s) => s.downloadAll)
  const downloading = usePlayer((s) => s.downloading)
  const offlineIds = usePlayer((s) => s.offlineIds)
  const [savingPl, setSavingPl] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [textQuery, setTextQuery] = useState('')

  const phone = isMobileShell()
  const skin = usePlayer((s) => s.skin)
  const rawCover = album ? album.cover || tracks.find((tr) => tr.artwork)?.artwork : undefined
  const cover = useCachedCoverUrl(rawCover)

  const filteredTracks = useMemo(() => {
    if (!phone && skin !== 'liquid') return tracks
    const q = textQuery.trim().toLowerCase()
    if (!q) return tracks
    return tracks.filter(
      (tr) =>
        tr.title.toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q)
    )
  }, [phone, skin, tracks, textQuery])

  const dlBusy = tracks.some((tr) => downloading.includes(tr.id))
  const dlPending = tracks.filter((tr) => tr.providerId !== 'local' && !offlineIds.includes(tr.id))
  const allSaved = tracks.length > 0 && dlPending.length === 0
  const isSaved = Boolean(
    album &&
      (justSaved ||
        playlists.some((p) => p.originProvider === album.provider && p.name === album.title))
  )

  function play(index: number): void {
    playQueue(filteredTracks, index)
  }
  function shufflePlay(): void {
    if (!filteredTracks.length) return
    if (!shuffle) toggleShuffle()
    play(Math.floor(Math.random() * filteredTracks.length))
  }
  async function saveAlbum(): Promise<void> {
    if (!album || !tracks.length || savingPl) return
    setSavingPl(true)
    try {
      await saveServicePlaylist(album.title, tracks, album.provider, album.cover)
      setJustSaved(true)
      setTimeout(() => setJustSaved(false), 3000)
    } finally {
      setSavingPl(false)
    }
  }

  useMobileChrome(phone && Boolean(album), {
    showBack: true,
    shuffleDisabled: !filteredTracks.length,
    onShuffle: shufflePlay,
    downloadMode: 'download',
    downloadState: dlBusy ? 'busy' : allSaved ? 'done' : 'idle',
    downloadDisabled: !tracks.length || dlBusy || allSaved,
    onDownload: () => downloadAll(tracks),
    playlistMode: 'save',
    playlistSaved: isSaved,
    playlistBusy: savingPl,
    playlistDisabled: !tracks.length,
    onPlaylist: () => void saveAlbum(),
    filterValue: textQuery,
    filterPlaceholder: t('filterTracks'),
    onFilterChange: setTextQuery
  })

  if (!album) return <section className="tracklist" />

  const totalSec = filteredTracks.reduce((s, tr) => s + (tr.durationSec ?? 0), 0)

  return (
    <section className={`tracklist album ${phone ? 'mcol-page' : ''}`}>
      {phone ? (
        <MobileCollectionHero
          cover={rawCover}
          eyebrow={
            <>
              <ProviderBadge provider={album.provider} size={14} />
              <span>{album.kind === 'playlist' ? t('playlist') : t('album')}</span>
            </>
          }
          title={album.title}
          subtitle={
            <>
              {album.artist && (
                <>
                  <span>{album.artist}</span>
                  <span className="dot">•</span>
                </>
              )}
              {album.year != null && (
                <>
                  <span>{album.year}</span>
                  <span className="dot">•</span>
                </>
              )}
              <span>
                {filteredTracks.length} {t('tracks')}
              </span>
              {totalSec > 0 && (
                <>
                  <span className="dot">•</span>
                  <span>{formatTotal(totalSec)}</span>
                </>
              )}
            </>
          }
          badgeIcon={<QueueIcon size={18} />}
          onPlay={() => play(0)}
          playDisabled={!filteredTracks.length}
          filter={
            tracks.length > 0
              ? {
                  value: textQuery,
                  placeholder: t('filterTracks'),
                  onChange: setTextQuery
                }
              : undefined
          }
        />
      ) : (
        <>
          <div className="ph-aurora" />
          {skin === 'liquid' && (
            <div className="liq-hero-backdrop" aria-hidden="true">
              {cover && <img key={cover} src={cover} alt="" />}
              <div className="liq-hero-scrim" />
            </div>
          )}

          <header className="ph">
            <div className="ph-cover">
              {cover ? (
                <img
                  key={cover}
                  src={cover}
                  alt=""
                  onError={(e) =>
                    handleCoverError(e, {
                      kind: 'album',
                      title: album.title,
                      artist: album.artist,
                      provider: album.provider
                    })
                  }
                />
              ) : (
                <span className="ph-cover-glyph">♪</span>
              )}
            </div>
            <div className="ph-info">
              <span className="ph-label">
                <ProviderBadge provider={album.provider} size={15} />
                <span>{album.kind === 'playlist' ? t('playlist') : t('album')}</span>
              </span>
              <h1 className="ph-title">{album.title}</h1>
              <div className="ph-meta">
                {album.artist && (
                  <>
                    <span>{album.artist}</span>
                    <span className="dot">•</span>
                  </>
                )}
                {album.year != null && (
                  <>
                    <span>{album.year}</span>
                    <span className="dot">•</span>
                  </>
                )}
                <span>
                  {tracks.length} {t('tracks')}
                </span>
                {totalSec > 0 && (
                  <>
                    <span className="dot">•</span>
                    <span>{formatTotal(totalSec)}</span>
                  </>
                )}
              </div>
              <div className="ph-actions">
                <button className="btn-play" onClick={() => play(0)} disabled={!tracks.length}>
                  <PlayIcon size={18} />
                  <span>{t('play')}</span>
                </button>
                <button
                  className="btn-round"
                  title="Shuffle"
                  onClick={shufflePlay}
                  disabled={!tracks.length}
                >
                  <ShuffleIcon size={18} />
                </button>
                <button
                  className={`btn-round ${isSaved ? 'done' : ''}`}
                  title={justSaved ? t('libSavedToPlaylists') : t('libSavePlaylistToLib')}
                  disabled={!tracks.length || savingPl}
                  onClick={() => void saveAlbum()}
                >
                  {savingPl ? (
                    <span className="btn-spin" />
                  ) : justSaved ? (
                    <CheckIcon size={18} />
                  ) : (
                    <PlusIcon size={18} />
                  )}
                </button>
                <ListMenu tracks={tracks} />
              </div>
            </div>
          </header>
          {skin === 'liquid' && tracks.length > 0 && (
            <div className="tl-toolbar">
              <div className="search-box">
                <SearchIcon size={16} />
                <input
                  className="search"
                  placeholder={t('filterTracks')}
                  value={textQuery}
                  onChange={(e) => setTextQuery(e.target.value)}
                />
              </div>
            </div>
          )}
        </>
      )}

      {loading ? (
        <div className="empty">{t('loadingTracks')}</div>
      ) : filteredTracks.length === 0 ? (
        <div className="empty">{t('noArtistTracks')}</div>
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
          <div className="rows">
            {filteredTracks.map((track, i) => (
              <TrackRow key={`${track.id}-${i}`} track={track} index={i} onPlay={play} />
            ))}
          </div>
        </>
      )}
    </section>
  )
}
