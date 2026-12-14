import type { Track } from '@shared/types'
import { getTrackArtists } from '../artists'
import { usePlayer } from '../store'

/**
 * Renders clickable artist links for a track, splitting comma-separated
 * featured artists so each one opens its own artist page.
 */
export function ArtistLinks({
  track,
  stopPropagation = false,
  onAfterOpen,
  fallbackText = 'Unknown artist'
}: {
  track: Track
  stopPropagation?: boolean
  onAfterOpen?: () => void
  fallbackText?: string
}): JSX.Element {
  const openArtist = usePlayer((s) => s.openArtist)
  const openArtistByName = usePlayer((s) => s.openArtistByName)
  const openArtistFromTrack = usePlayer((s) => s.openArtistFromTrack)

  const artists = getTrackArtists(track)
  if (artists.length === 0) return <>{track.artist || fallbackText}</>

  return (
    <>
      {artists.map((a, idx) => (
        <span key={`${a.id ?? a.name}-${idx}`}>
          {idx > 0 && <span className="artist-sep">, </span>}
          <button
            className="artist-link"
            onClick={(e) => {
              if (stopPropagation) e.stopPropagation()
              if (a.id) {
                void openArtist({ id: a.id, name: a.name, provider: track.providerId })
              } else if (artists.length === 1 && track.id) {
                void openArtistFromTrack(track)
              } else {
                void openArtistByName(a.name, track.providerId)
              }
              onAfterOpen?.()
            }}
          >
            {a.name}
          </button>
        </span>
      ))}
    </>
  )
}
