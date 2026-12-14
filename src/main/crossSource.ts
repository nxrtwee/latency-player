import * as soundcloud from './soundcloud'
import * as yandex from './yandex'
import * as ytmusic from './ytmusic'
import type { CoverFallbackRequest, SpotifyStreamSource, Track } from '../shared/types'

/** Normalize track titles and artist names for strict cross-source matching. */
export function normMatchText(s: string, stripParenMeta = false): string {
  let out = s
    .replace(/\b(?:feat\.?|ft\.?|with)\b[^)\]]*/gi, ' ')
    .replace(/\(\s*[-–—]?\s*\)/g, ' ')
    .replace(/\[\s*[-–—]?\s*\]/g, ' ')
  if (stripParenMeta) {
    out = out
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(
        /\s*[-–—]\s*(?:radio edit|single version|album version|remaster(?:ed)?(?:\s*\d{4})?|explicit|clean)\b.*$/gi,
        ' '
      )
  }
  return out
    .replace(/[ё]/g, 'е')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Split multi-artist display strings into normalized individual author tokens. */
export function splitAuthors(raw?: string): string[] {
  if (!raw) return []
  return raw
    .split(/\s*(?:,|&|feat\.?|ft\.?|×| x )\s*/i)
    .map((s) => normMatchText(s))
    .filter((s) => s.length >= 2)
}

export const VARIANT_FLAGS =
  /\b(remix|slowed|reverb|sped up|nightcore|cover|karaoke|instrumental|8d audio|live|acoustic|mashup)\b/i

/** Score a candidate track against `target` by exact title, author(s), and duration; returns -1 if rejected. */
export function scoreExactCandidate(target: Track, cand: Track): number {
  if (!cand.title || !target.title) return -1
  const tFull = normMatchText(target.title, false)
  const cFull = normMatchText(cand.title, false)
  const tBase = normMatchText(target.title, true)
  const cBase = normMatchText(cand.title, true)
  if (!tBase || !cBase) return -1

  // Reject remix/slowed/cover/live variants unless the target title itself asks for them
  const candMod = cand.title.match(VARIANT_FLAGS)
  if (candMod && !target.title.match(VARIANT_FLAGS)) return -1

  const exactFull = cFull === tFull
  const exactBase =
    cBase === tBase ||
    (cBase.startsWith(tBase + ' ') && cBase.length <= tBase.length + 14) ||
    (tBase.startsWith(cBase + ' ') && tBase.length <= cBase.length + 14)
  if (!exactFull && !exactBase) return -1

  if (target.durationSec && target.durationSec > 15 && cand.durationSec && cand.durationSec > 5) {
    const maxDiff = exactBase && !exactFull ? 4 : 7
    if (Math.abs(cand.durationSec - target.durationSec) > maxDiff) return -1
  }

  const targetAuthors = (
    target.artists?.map((a) => normMatchText(a.name)).filter((x) => x.length >= 2) || []
  ).length
    ? (target.artists?.map((a) => normMatchText(a.name)).filter((x) => x.length >= 2) ?? [])
    : splitAuthors(target.artist)
  if (targetAuthors.length === 0) return exactFull ? 100 : 80

  const candAuthorPool = [
    ...(cand.artists?.map((a) => normMatchText(a.name)) || []),
    ...splitAuthors(cand.artist)
  ].filter(Boolean)
  const candTitleAndAuthors = [...candAuthorPool, cFull]

  // Primary author MUST match strictly against candidate's credited artists
  const primary = targetAuthors[0]
  const primaryMatch = candAuthorPool.some(
    (ca) => ca === primary || ca.includes(primary) || primary.includes(ca)
  )
  if (!primaryMatch) return -1

  let score = exactFull ? 100 : 75
  for (let i = 1; i < targetAuthors.length; i++) {
    const a = targetAuthors[i]
    if (candTitleAndAuthors.some((ca) => ca.includes(a) || a.includes(ca))) score += 10
  }
  return score
}

const PROVIDER_TIE_PRIORITY: Record<string, number> = {
  yandex: 3,
  soundcloud: 2,
  youtube: 1
}

function cleanQueryOf(track: Track): { query: string; ytQuery: string } {
  const artistPart = track.artists?.[0]?.name || track.artist || ''
  const cleanTitle = track.title
    .replace(/\((?:feat\.?|ft\.?|with)\s[^)]*\)/gi, '')
    .replace(/\[(?:feat\.?|ft\.?|with)\s[^\]]*\]/gi, '')
    .trim()
  const titlePart = cleanTitle || track.title
  return {
    query: `${artistPart} ${titlePart}`.trim(),
    ytQuery: `${artistPart ? `${artistPart} - ` : ''}${titlePart}`.trim()
  }
}

/**
 * Search eligible non-Spotify sources and return exact-matching candidates
 * sorted by match score (then Yandex > SoundCloud > YouTube on ties).
 * Yandex is queried strictly ONLY when authenticated (otherwise it yields 30s previews).
 */
export async function rankSpotifyCrossSourceMatches(
  track: Track,
  mode: Exclude<SpotifyStreamSource, 'spotify'>
): Promise<Track[]> {
  const { query, ytQuery } = cleanQueryOf(track)
  if (!query) return []

  const ymSignedIn = yandex.isAuthed()
  const wantYm = (mode === 'auto' || mode === 'yandex') && ymSignedIn
  const wantSc = mode === 'auto' || mode === 'soundcloud'
  const wantYt = mode === 'auto' || mode === 'youtube'

  const [ymRes, scRes, ytRes] = await Promise.all([
    wantYm ? yandex.search(query, 15).catch(() => [] as Track[]) : Promise.resolve([] as Track[]),
    wantSc ? soundcloud.search(query, 15).catch(() => [] as Track[]) : Promise.resolve([] as Track[]),
    wantYt ? ytmusic.search(ytQuery, 15).catch(() => [] as Track[]) : Promise.resolve([] as Track[])
  ])

  return [...ymRes, ...scRes, ...ytRes]
    .map((c) => ({ cand: c, score: scoreExactCandidate(track, c) }))
    .filter((x) => x.score >= 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (PROVIDER_TIE_PRIORITY[b.cand.providerId] || 0) -
          (PROVIDER_TIE_PRIORITY[a.cand.providerId] || 0)
    )
    .map((x) => x.cand)
}

interface CacheEntry<T> {
  val: T
  ts: number
}

const STREAM_CACHE_TTL_MS = 15 * 60 * 1000
const streamResolveCache = new Map<string, CacheEntry<Track | null>>()
const streamInFlight = new Map<string, Promise<Track | null>>()

/**
 * Resolve an exact-match replacement track for live streaming when the user opts
 * to route Spotify tracks through Yandex / SoundCloud / YouTube (or auto).
 * Verifies Yandex non-preview availability (`fullOnly`) and SoundCloud streamability;
 * returns `null` if no verified match exists so playback falls back to Spotify.
 */
export async function resolveSpotifyCrossSourceStreamTrack(
  track: Track,
  mode: SpotifyStreamSource
): Promise<Track | null> {
  if (mode === 'spotify') return null
  const key = `${mode}:${track.id}`
  const hit = streamResolveCache.get(key)
  if (hit && Date.now() - hit.ts < STREAM_CACHE_TTL_MS) return hit.val

  const inflight = streamInFlight.get(key)
  if (inflight) return inflight

  const work = (async (): Promise<Track | null> => {
    try {
      const ranked = await rankSpotifyCrossSourceMatches(track, mode)
      for (const cand of ranked.slice(0, 6)) {
        try {
          if (cand.providerId === 'yandex') {
            await yandex.resolveStream(cand.uri, true)
            return cand
          }
          if (cand.providerId === 'soundcloud') {
            await soundcloud.resolveStream(cand.uri)
            return cand
          }
          if (cand.providerId === 'youtube') {
            return cand
          }
        } catch {
          /* try next exact match */
        }
      }
      return null
    } finally {
      streamInFlight.delete(key)
    }
  })()

  streamInFlight.set(key, work)
  const resolved = await work
  if (streamResolveCache.size > 400) streamResolveCache.clear()
  streamResolveCache.set(key, { val: resolved, ts: Date.now() })
  return resolved
}

const COVER_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const coverFallbackCache = new Map<string, CacheEntry<string | null>>()
const coverFallbackInFlight = new Map<string, Promise<string | null>>()

function bestAuthorTextScore(a: string, b?: string): number {
  if (!b) return 0
  const na = normMatchText(a)
  const nb = normMatchText(b)
  if (!na || !nb) return 0
  if (na === nb) return 100
  if (na.includes(nb) || nb.includes(na)) return 60
  return 0
}

/**
 * Fallback cover/avatar lookup via Yandex Music when Spotify's image CDN is
 * unreachable or blocked. Returns a Yandex CDN URL or `null` when unavailable.
 */
export async function resolveCoverFallbackUrl(req: CoverFallbackRequest): Promise<string | null> {
  const key =
    req.kind === 'artist'
      ? `artist:${normMatchText(req.name)}`
      : req.kind === 'album'
        ? `album:${normMatchText(req.artist || '')}:${normMatchText(req.title)}`
        : `track:${normMatchText(req.artist || '')}:${normMatchText(req.title)}`

  const hit = coverFallbackCache.get(key)
  if (hit && Date.now() - hit.ts < COVER_CACHE_TTL_MS) return hit.val

  const inflight = coverFallbackInFlight.get(key)
  if (inflight) return inflight

  const work = (async (): Promise<string | null> => {
    try {
      if (req.kind === 'artist') {
        const name = req.name.trim()
        if (!name) return null
        const artists = await yandex.searchArtists(name, 5).catch(() => [])
        const matched = artists
          .filter((a) => a.avatar)
          .map((a) => ({ avatar: a.avatar!, score: bestAuthorTextScore(a.name, name) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
        return matched[0]?.avatar || artists.find((a) => a.avatar)?.avatar || null
      }

      if (req.kind === 'album') {
        const q = `${req.artist ? req.artist + ' ' : ''}${req.title}`.trim()
        if (!q) return null
        const albums = await yandex.searchAlbums(q, 5).catch(() => [])
        const targetTitle = normMatchText(req.title, true)
        const bestAl = albums
          .filter((al) => al.cover)
          .map((al) => {
            const ct = normMatchText(al.title, true)
            const tScore = ct === targetTitle ? 100 : ct.includes(targetTitle) || targetTitle.includes(ct) ? 60 : 0
            const aScore = bestAuthorTextScore(al.artist || '', req.artist)
            return { cover: al.cover!, score: tScore + aScore }
          })
          .filter((x) => x.score >= 60)
          .sort((a, b) => b.score - a.score)
        if (bestAl[0]) return bestAl[0].cover

        const tracks = await yandex.search(q, 5).catch(() => [])
        return tracks.find((t) => t.artwork)?.artwork || null
      }

      const artistPart = req.artist
        ? req.artist.split(/\s*(?:,|&|feat\.?|ft\.?|×)\s*/i)[0]?.trim() || req.artist
        : ''
      const cleanTitle = req.title
        .replace(/\((?:feat\.?|ft\.?|with)\s[^)]*\)/gi, '')
        .replace(/\[(?:feat\.?|ft\.?|with)\s[^\]]*\]/gi, '')
        .trim()
      const q = `${artistPart} ${cleanTitle || req.title}`.trim()
      if (!q) return null
      const tracks = await yandex.search(q, 8).catch(() => [])
      const pseudo: Track = {
        id: 'fallback',
        providerId: 'spotify',
        uri: '',
        title: req.title,
        artist: req.artist
      }
      const exact = tracks
        .filter((t) => t.artwork)
        .map((c) => ({ artwork: c.artwork!, score: scoreExactCandidate(pseudo, c) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
      if (exact[0]) return exact[0].artwork
      const relaxed = tracks.find(
        (t) => t.artwork && normMatchText(t.title, true) === normMatchText(req.title, true)
      )
      return relaxed?.artwork || tracks.find((t) => t.artwork)?.artwork || null
    } finally {
      coverFallbackInFlight.delete(key)
    }
  })()

  coverFallbackInFlight.set(key, work)
  const url = await work
  if (coverFallbackCache.size > 800) coverFallbackCache.clear()
  coverFallbackCache.set(key, { val: url, ts: Date.now() })
  return url
}
