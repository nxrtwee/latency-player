import { memo } from 'react'
import { usePlayer } from '../store'
import { formatTime } from '../util'
import { PlayIcon, HeartIcon, HeartFilledIcon, DownloadIcon, CheckIcon } from './Icons'
import { PlaylistMenu } from './PlaylistMenu'
import { ProviderBadge } from './ProviderBadge'
import { ArtistLinks } from './ArtistLinks'
import { handleCoverError, useCover } from '../cover'
import { COARSE_POINTER } from '../touch'
import type { Track } from '@shared/types'

function Thumb({ track }: { track: Track }): JSX.Element {
  const glyph =
    track.providerId === 'soundcloud'
      ? '☁'
      : track.providerId === 'yandex'
        ? 'Я'
        : track.providerId === 'youtube'
          ? '▶'
          : '♫'
  const cover = useCover(track)
  return (
    <div className="thumb-wrap">
      {cover ? (
        <img
          key={cover}
          className="thumb"
          src={cover}
          alt=""
          onError={(e) => handleCoverError(e, track)}
        />
      ) : (
        <div className="thumb placeholder">{glyph}</div>
      )}
      <ProviderBadge provider={track.providerId} size={10} className="on-thumb" />
    </div>
  )
}

interface TrackRowProps {
  track: Track
  index: number
  onPlay: (index: number) => void
  /** When set, show a play-count column (used on artist pages). */
  plays?: number
}

/** 1234 → 1.2K, 4_500_000 → 4.5M. */
function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function TrackRowImpl({ track, index, onPlay, plays }: TrackRowProps): JSX.Element {
  const currentTrackId = usePlayer((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.id : undefined
  )
  const liked = usePlayer((s) => s.likedIds.has(track.id))
  const toggleLike = usePlayer((s) => s.toggleLike)
  const cached = usePlayer((s) => s.offlineIds.includes(track.id))
  const downloading = usePlayer((s) => s.downloading.includes(track.id))
  const downloadTrack = usePlayer((s) => s.downloadTrack)
  const removeOffline = usePlayer((s) => s.removeOffline)
  const openAltSourcePicker = usePlayer((s) => s.openAltSourcePicker)
  const playing = track.id === currentTrackId
  const unplayable = Boolean(track.unavailable && !track.altSource && !cached)
  const hasAltSource = Boolean(track.altSource)
  const altProviderLabel =
    track.altSource?.providerId === 'soundcloud'
      ? 'SoundCloud'
      : track.altSource?.providerId === 'youtube'
        ? 'YouTube'
        : track.altSource?.providerId === 'yandex'
          ? 'Yandex'
          : track.altSource?.providerId === 'local'
            ? 'Local'
            : track.altSource?.providerId
  const canCache =
    !unplayable &&
    (track.providerId === 'soundcloud' ||
      track.providerId === 'yandex' ||
      track.providerId === 'youtube' ||
      track.providerId === 'spotify')

  const triggerPlayOrConfigure = (): void => {
    if (unplayable) {
      openAltSourcePicker(track)
      return
    }
    onPlay(index)
  }

  return (
    <div
      className={`trow ${playing ? 'active' : ''} ${unplayable ? 'unavailable' : ''} ${hasAltSource ? 'relinked' : ''} ${plays != null ? 'with-plays' : ''}`}
      onDoubleClick={triggerPlayOrConfigure}
      // Touch has no double click and no hover, so the hover-revealed .t-play
      // button is unreachable — the row itself becomes the play target. Inert on
      // desktop: COARSE_POINTER is false for a mouse (see ../touch.ts).
      onClick={COARSE_POINTER ? triggerPlayOrConfigure : undefined}
    >
      <div className="c-index">
        {playing ? (
          <span className="eq">
            <i />
            <i />
            <i />
          </span>
        ) : (
          <>
            <span className="t-num">{index + 1}</span>
            <button
              className="t-play"
              title={unplayable ? 'Выбрать источник' : 'Play'}
              onClick={triggerPlayOrConfigure}
            >
              <PlayIcon size={14} />
            </button>
          </>
        )}
      </div>
      <div className="c-title">
        <Thumb track={track} />
        <span className="t-title">{track.title}</span>
        {track.explicit && (
          <span className="t-explicit-badge" title="Explicit">
            E
          </span>
        )}
        {unplayable && (
          <button
            className="t-unavail-badge"
            title="Трек недоступен — нажмите, чтобы найти замену"
            onClick={(e) => {
              e.stopPropagation()
              openAltSourcePicker(track)
            }}
          >
            Недоступен
          </button>
        )}
        {hasAltSource && track.altSource && (
          <button
            className="t-alt-badge"
            title={`Заменён источником: ${altProviderLabel} (нажмите для настройки)`}
            onClick={(e) => {
              e.stopPropagation()
              openAltSourcePicker(track)
            }}
          >
            <ProviderBadge provider={track.altSource.providerId} size={10} />
            <span>{altProviderLabel}</span>
          </button>
        )}
      </div>
      <span className="c-artist">
        <ArtistLinks track={track} stopPropagation />
      </span>
      <button
        className={`c-like row-like ${liked ? 'liked' : ''}`}
        title={liked ? 'Remove from Your Likes' : 'Add to Your Likes'}
        onClick={(e) => {
          // Must not reach the row: with tap-to-play (touch) a bubbling click
          // would start the track as a side effect of liking it.
          e.stopPropagation()
          toggleLike(track)
        }}
      >
        {liked ? <HeartFilledIcon size={16} /> : <HeartIcon size={16} />}
      </button>
      {plays != null && <span className="c-plays">{formatCount(plays)}</span>}
      <span className="c-time">{formatTime(track.durationSec ?? 0)}</span>
      <div className="c-more">
        {canCache && (
          <button
            className={`row-dl ${cached ? 'cached' : ''} ${downloading ? 'spin' : ''}`}
            title={cached ? 'Downloaded — click to remove' : downloading ? 'Downloading…' : 'Download for offline'}
            onClick={(e) => {
              e.stopPropagation()
              if (downloading) return
              if (cached) removeOffline(track.id)
              else downloadTrack(track)
            }}
          >
            {cached ? <CheckIcon size={15} /> : <DownloadIcon size={15} />}
          </button>
        )}
        <PlaylistMenu track={track} />
      </div>
    </div>
  )
}

// Memoized: during windowed scrolling only newly-entering rows render; rows that
// stay in view keep the same (track, index, onPlay) props and skip re-rendering.
export const TrackRow = memo(TrackRowImpl)
