// Types shared between the main and renderer processes.

/** Identifier of a playback source. Each maps to a PlaybackProvider in the renderer. */
export type ProviderId = 'local' | 'soundcloud' | 'yandex' | 'youtube' | 'spotify'

/** Preferred playback routing mode for Spotify tracks. */
export type SpotifyStreamSource = 'spotify' | 'auto' | 'yandex' | 'soundcloud' | 'youtube'

/** Fallback lookup hint when a provider's CDN artwork/avatar fails to load. */
export type CoverFallbackRequest =
  | { kind: 'track'; title: string; artist?: string; album?: string }
  | { kind: 'artist'; name: string }
  | { kind: 'album'; title: string; artist?: string }

/**
 * A track is provider-agnostic metadata plus a `uri` the owning provider knows
 * how to play. For local files the uri is a `media://` URL; future providers
 * (SoundCloud, etc.) put their own locator there.
 */
export interface Track {
  id: string
  providerId: ProviderId
  uri: string
  title: string
  artist?: string
  /** provider artist/user id, when navigable (e.g. SoundCloud user id) */
  artistId?: string
  /**
   * All credited artists with navigable ids, when the source lists more than one
   * (e.g. Yandex tracks with features). `artist`/`artistId` stay as the joined
   * display string + first id for back-compat; this lets the UI open any of them.
   */
  artists?: { id?: string; name: string }[]
  album?: string
  durationSec?: number
  /** data URL of embedded cover art, if extracted */
  artwork?: string
  /** total play count, when the source exposes it (SoundCloud `playback_count`) */
  playCount?: number
  /**
   * Integrated loudness in LUFS, when the source provides it (Yandex `r128.i`,
   * local ReplayGain/R128 tags). Used to compute a per-track makeup gain so
   * tracks play at a perceptually even volume. Absent → no normalization.
   */
  loudnessLufs?: number
  /** True peak (linear, 1.0 = 0 dBFS) for headroom-limiting the makeup gain. */
  peak?: number
  /** True when the source marks the track as having explicit lyrics/content. */
  explicit?: boolean
  /** True when the source platform removed or restricted playback (e.g. greyed-out Spotify track). */
  unavailable?: boolean
  /** User-selected replacement track from another source when the original is unavailable. */
  altSource?: Track
}

/** A navigable artist/creator profile. */
export interface Artist {
  id: string
  name: string
  provider: ProviderId
  avatar?: string
  /** SoundCloud followers count */
  followers?: number
  /** Yandex Music monthly listeners (`stats.lastMonthListeners`) */
  monthlyListeners?: number
  trackCount?: number
}

/** A navigable album or playlist/set. `id` is the bare provider id (for Yandex
 *  playlists it's `ownerUid:kind`). */
export interface Album {
  id: string
  provider: ProviderId
  title: string
  artist?: string
  cover?: string
  year?: number
  trackCount?: number
  /** album (default) or a user/editorial playlist — changes the page label + fetch */
  kind?: 'album' | 'playlist'
}

/** Persisted library state owned by the main process. */
export interface LibraryState {
  folders: string[]
  tracks: Track[]
}

/** A user playlist. Stores full tracks so SoundCloud entries stay playable. */
export interface Playlist {
  id: string
  name: string
  tracks: Track[]
  /** Service this playlist was created/imported from, when service-scoped. */
  originProvider?: ProviderId
  /** Optional cover image URL (e.g. imported Spotify playlist artwork). */
  cover?: string
}
