/**
 * Personal radio — an endless queue built from what the user actually likes, with no
 * one service behind it.
 *
 * Why this exists next to the per-track "station": that one seeds from ONE track and
 * SoundCloud's related endpoint is deterministic, so it handed back the same tracks in
 * the same order on every start. Here the seeds are a slice of the likes, several of
 * them are expanded per batch, and what has been served recently is remembered — so
 * two runs are different without the result reading as a shuffle.
 *
 * The functions that decide WHAT plays live here rather than in the store because they
 * are the interesting part, and they are testable on their own: given seeds and a
 * config they are ordinary data in, data out.
 */

import type { Track } from '@shared/types'

export type RadioScope = 'all' | 'soundcloud' | 'yandex' | 'youtube'
/** Which slice of the likes to build from — or a hand-picked set. */
export type RadioSeedMode = 'last10' | 'last50' | 'all' | 'manual'

export interface RadioConfig {
  seedMode: RadioSeedMode
  /** Track ids chosen by hand; only used when seedMode is 'manual'. */
  seedTrackIds: string[]
  scope: RadioScope
}

export const DEFAULT_RADIO_CONFIG: RadioConfig = {
  seedMode: 'last50',
  seedTrackIds: [],
  scope: 'all'
}

/** How many seeds one batch expands. More = more variety per batch, more requests. */
const FANOUT = 4
/** Recent history window for radio cooldown so tracks can return later without repeating constantly. */
const SEEN_CAP = 140
/** Immediate cooldown: the last ~16 served tracks are held back from repeating back-to-back. */
const RECENT_COOLDOWN = 16
const SEEN_KEY = 'lp.radioSeen'

export function parseRadioConfig(raw: string | null): RadioConfig | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<RadioConfig>
    const seedMode: RadioSeedMode =
      v.seedMode === 'last10' || v.seedMode === 'all' || v.seedMode === 'manual'
        ? v.seedMode
        : 'last50'
    const scope: RadioScope =
      v.scope === 'soundcloud' || v.scope === 'yandex' || v.scope === 'youtube' ? v.scope : 'all'
    return {
      seedMode,
      scope,
      seedTrackIds: Array.isArray(v.seedTrackIds) ? v.seedTrackIds.filter((s) => typeof s === 'string') : []
    }
  } catch {
    return null
  }
}

export function readSeenList(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY)
    const arr = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function readSeen(): Set<string> {
  return new Set(readSeenList())
}

export function resetSeen(keepIds: string[] = []): void {
  try {
    if (keepIds.length === 0) {
      localStorage.removeItem(SEEN_KEY)
    } else {
      localStorage.setItem(SEEN_KEY, JSON.stringify(keepIds.slice(-RECENT_COOLDOWN)))
    }
  } catch {
    /* non-fatal */
  }
}

export function rememberSeen(ids: string[]): void {
  try {
    const idSet = new Set(ids)
    const existing = readSeenList().filter((id) => !idSet.has(id))
    const merged = [...existing, ...ids]
    // Keep the tail in chronological order: oldest at front, most recently played at back.
    localStorage.setItem(SEEN_KEY, JSON.stringify(merged.slice(-SEEN_CAP)))
  } catch {
    /* non-fatal */
  }
}

/**
 * Filter/order candidates using soft cooldown instead of a permanent ban:
 * - Unseen tracks go first (`fresh`) so waves always start with new music.
 * - Older previously played tracks (`revisit`, outside the last 16) can trickle
 *   back in (~20% mix, or more when fresh candidates are scarce).
 * - Only if nothing else exists do we fall back to tracks in immediate cooldown.
 */
export function selectRadioTracks(
  candidates: Track[],
  excludeIds?: Set<string>,
  preferFreshOver?: Set<string>
): Track[] {
  const seenList = readSeenList()
  const cutoff = Math.max(0, seenList.length - RECENT_COOLDOWN)
  const hotCooldown = new Set(seenList.slice(cutoff))
  const olderSeen = new Set(seenList.slice(0, cutoff))

  const fresh: Track[] = []
  const revisit: Track[] = []
  const cooling: Track[] = []
  const dedup = new Set<string>()

  for (const t of candidates) {
    if (!t?.id || dedup.has(t.id) || excludeIds?.has(t.id)) continue
    dedup.add(t.id)
    if (hotCooldown.has(t.id)) {
      cooling.push(t)
    } else if (olderSeen.has(t.id) || preferFreshOver?.has(t.id)) {
      revisit.push(t)
    } else {
      fresh.push(t)
    }
  }

  const shFresh = shuffled(fresh)
  const shRevisit = shuffled(revisit)
  const revisitQuota =
    shFresh.length >= 10
      ? Math.min(shRevisit.length, Math.max(2, Math.floor(shFresh.length * 0.22)))
      : shRevisit.length

  const picked = [...shFresh, ...shRevisit.slice(0, revisitQuota)]
  if (picked.length > 0) return picked
  return cooling.slice(0, Math.max(1, cooling.length))
}

/** The liked tracks a config points at. `likes` arrives newest-first. */
export function resolveSeeds(cfg: RadioConfig, likes: Track[]): Track[] {
  if (cfg.seedMode === 'manual') {
    const want = new Set(cfg.seedTrackIds)
    return likes.filter((t) => want.has(t.id))
  }
  const n = cfg.seedMode === 'last10' ? 10 : cfg.seedMode === 'last50' ? 50 : likes.length
  return likes.slice(0, Math.max(1, n))
}

/** Does this track's service match the chosen scope? Local files never do. */
export function inScope(track: Track, scope: RadioScope): boolean {
  if (track.providerId === 'local') return false
  if (scope === 'all') {
    return (
      track.providerId === 'soundcloud' ||
      track.providerId === 'yandex' ||
      track.providerId === 'youtube'
    )
  }
  return track.providerId === scope
}

function shuffled<T>(arr: T[]): T[] {
  const out = [...arr]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * Turn a candidate pool into a running order.
 *
 * Not a plain shuffle: a shuffle of a related-tracks pool puts four tracks by the same
 * uploader in a row often enough to notice, which is what makes a "radio" feel like a
 * folder on random. Each pick is random among the candidates whose artist is not one of
 * the last two played, and only falls back to any track when nothing else is left.
 */
export function arrangeRadio(pool: Track[], first?: Track): Track[] {
  const rest = shuffled(pool.filter((t) => !first || t.id !== first.id))
  const out: Track[] = first ? [first] : []
  const recentArtists: string[] = first ? [(first.artist || '').toLowerCase()] : []
  while (rest.length) {
    let idx = rest.findIndex((t) => !recentArtists.includes((t.artist || '').toLowerCase()))
    if (idx < 0) idx = 0
    const [pick] = rest.splice(idx, 1)
    out.push(pick)
    recentArtists.push((pick.artist || '').toLowerCase())
    if (recentArtists.length > 2) recentArtists.shift()
  }
  return out
}

/** The api surface the gatherer needs — the shim implements the same names on mobile. */
interface RadioApi {
  scRelated: (trackId: string) => Promise<Track[]>
  scTrackArtist?: (trackId: string) => Promise<{ id: string } | null>
  scUserTracks?: (userId: string) => Promise<Track[]>
  ymTrackWave?: (trackId: string) => Promise<{ tracks: Track[] }>
  ymArtistWave?: (artistId: string) => Promise<{ tracks: Track[] }>
  ytmRelated?: (videoId: string) => Promise<Track[]>
  ytmArtistRadio?: (artistId: string) => Promise<Track[]>
}

/**
 * One batch of candidates around `seeds`.
 *
 * Each expansion is per-seed and per-service: SoundCloud has related-tracks (plus, half
 * the time, more of that uploader's own catalogue), Yandex has its rotor, which is
 * already a personalized neighbourhood. Picking the seeds at random is what makes two
 * batches differ; asking for the artist as well as the track is what keeps the result
 * from being only the exact tracks that were chosen.
 */
export interface GatherOptions {
  /** Soft-avoid ids (e.g. previous wave queue / just-played tracks) so new runs start fresh. */
  preferFreshOver?: Set<string>
  /** Ids already present in the active queue that must not be duplicated right now. */
  excludeIds?: Set<string>
}

export async function gatherCandidates(
  seeds: Track[],
  cfg: RadioConfig,
  api: RadioApi,
  ymAvailable: boolean,
  options?: GatherOptions
): Promise<Track[]> {
  const usable = seeds.filter((t) => inScope(t, cfg.scope) && (t.providerId !== 'yandex' || ymAvailable))
  if (!usable.length) return []

  const chosen = shuffled(usable).slice(0, FANOUT)
  const batches = await Promise.all(
    chosen.map(async (seed) => {
      try {
        if (seed.providerId === 'soundcloud' && seed.id.startsWith('sc:')) {
          const bare = seed.id.slice(3)
          const related = await api.scRelated(bare)
          // Sometimes follow the uploader instead of only the track's neighbours.
          if (Math.random() < 0.5 && api.scTrackArtist && api.scUserTracks) {
            const artist = seed.artistId
              ? { id: seed.artistId }
              : await api.scTrackArtist(bare).catch(() => null)
            if (artist?.id) {
              const own = await api.scUserTracks(artist.id).catch(() => [])
              return [...related, ...shuffled(own).slice(0, 10)]
            }
          }
          return related
        }
        if (seed.providerId === 'yandex') {
          const bare = String(seed.uri || seed.id).replace(/^ym:/, '')
          if (Math.random() < 0.4 && seed.artistId && api.ymArtistWave) {
            const wave = await api.ymArtistWave(seed.artistId)
            if (wave?.tracks?.length) return wave.tracks
          }
          if (api.ymTrackWave) {
            const wave = await api.ymTrackWave(bare)
            return wave?.tracks ?? []
          }
        }
        if (seed.providerId === 'youtube') {
          const bare = String(seed.uri || seed.id).replace(/^yt:/, '')
          if (Math.random() < 0.4 && seed.artistId && api.ytmArtistRadio) {
            const tracks = await api.ytmArtistRadio(seed.artistId)
            if (tracks.length) return tracks
          }
          if (api.ytmRelated) {
            return await api.ytmRelated(bare)
          }
        }
      } catch {
        /* one seed failing must not empty the batch */
      }
      return [] as Track[]
    })
  )

  const inScopeTracks = batches.flat().filter((t) => t?.id && inScope(t, cfg.scope))
  return selectRadioTracks(inScopeTracks, options?.excludeIds, options?.preferFreshOver)
}
