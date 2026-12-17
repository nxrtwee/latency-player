import { useState } from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTotal } from '../util'
import { PlayIcon, ShuffleIcon, ClockIcon, PlusIcon, CheckIcon } from './Icons'
import { TrackRow } from './TrackRow'
import { ProviderBadge } from './ProviderBadge'
import { ListMenu } from './ListMenu'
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
  const [savingPl, setSavingPl] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  if (!album) return <section className="tracklist" />

  function play(index: number): void {
    playQueue(tracks, index)
  }
  function shufflePlay(): void {
    if (!tracks.length) return
    if (!shuffle) toggleShuffle()
    play(Math.floor(Math.random() * tracks.length))
  }

  const totalSec = tracks.reduce((s, tr) => s + (tr.durationSec ?? 0), 0)
  // SoundCloud albums often lack their own cover — fall back to a track's art.
  const rawCover = album.cover || tracks.find((tr) => tr.artwork)?.artwork
  const cover = useCachedCoverUrl(rawCover)

  return (
    <section className="tracklist album">
      <div className="ph-aurora" />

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
              className={`btn-round ${justSaved || playlists.some((p) => p.originProvider === album.provider && p.name === album.title) ? 'done' : ''}`}
              title={justSaved ? t('libSavedToPlaylists') : t('libSavePlaylistToLib')}
              disabled={!tracks.length || savingPl}
              onClick={async () => {
                if (!tracks.length || savingPl) return
                setSavingPl(true)
                try {
                  await saveServicePlaylist(album.title, tracks, album.provider)
                  setJustSaved(true)
                  setTimeout(() => setJustSaved(false), 3000)
                } finally {
                  setSavingPl(false)
                }
              }}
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

      {loading ? (
        <div className="empty">{t('loadingTracks')}</div>
      ) : tracks.length === 0 ? (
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
            {tracks.map((track, i) => (
              <TrackRow key={`${track.id}-${i}`} track={track} index={i} onPlay={play} />
            ))}
          </div>
        </>
      )}
    </section>
  )
}
