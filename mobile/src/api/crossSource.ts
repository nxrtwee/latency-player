import type { CoverFallbackRequest, SpotifyStreamSource, Track } from '@shared/types'
import * as sc from './soundcloud'
import * as ym from './yandex'
import * as ytm from './ytmusic'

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

export function splitAuthors(raw?: string): string[] {
  if (!raw) return []
  return raw
    .split(/\s*(?:,|&|feat\.?|ft\.?|×| x )\s*/i)
    .map((s) => normMatchText(s))
    .filter((s) => s.length >= 2)
}

const VARIANT_FLAGS =
  /\b(remix|slowed|reverb|sped up|nightcore|cover|karaoke|instrumental|8d audio|live|acoustic|mashup)\b/i

export function scoreExactCandidate(target: Track, cand: Track): number {
  if (!cand.title || !target.title) return -1
  const tFull = normMatchText(target.title, false)
  const cFull = normMatchText(cand.title, false)
  const tBase = normMatchText(target.title, true)
  const cBase = normMatchText(cand.title, true)
  if (!tBase || !cBase) return -1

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

export async function rankSpotifyCrossSourceMatches(
  track: Track,
  mode: Exclude<SpotifyStreamSource, 'spotify'>
): Promise<Track[]> {
  const { query, ytQuery } = cleanQueryOf(track)
  if (!query) return []

  const ymSignedIn = ym.isAuthed()
  const wantYm = (mode === 'auto' || mode === 'yandex') && ymSignedIn
  const wantSc = mode === 'auto' || mode === 'soundcloud'
  const wantYt = mode === 'auto' || mode === 'youtube'

  const [ymRes, scRes, ytRes] = await Promise.all([
    wantYm ? ym.search(query, 15).catch(() => [] as Track[]) : Promise.resolve([] as Track[]),
    wantSc ? sc.search(query).catch(() => [] as Track[]) : Promise.resolve([] as Track[]),
    wantYt ? ytm.search(ytQuery, 15).catch(() => [] as Track[]) : Promise.resolve([] as Track[])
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

const STREAM_CACHE_TTL_MS = 15 * 60 * 1000
const streamCache = new Map<string, { val: Track | null; ts: number }>()
const streamInFlight = new Map<string, Promise<Track | null>>()

export async function resolveSpotifyCrossSourceStreamTrack(
  track: Track,
  mode: SpotifyStreamSource
): Promise<Track | null> {
  if (mode === 'spotify') return null
  const key = `${mode}:${track.id}`
  const hit = streamCache.get(key)
  if (hit && Date.now() - hit.ts < STREAM_CACHE_TTL_MS) return hit.val

  const inflight = streamInFlight.get(key)
  if (inflight) return inflight

  const work = (async (): Promise<Track | null> => {
    try {
      const ranked = await rankSpotifyCrossSourceMatches(track, mode)
      for (const cand of ranked.slice(0, 6)) {
        try {
          if (cand.providerId === 'yandex') {
            await ym.resolveStream(cand.uri, true)
            return cand
          }
          if (cand.providerId === 'soundcloud') {
            await sc.resolveStream(cand.uri)
            return cand
          }
          if (cand.providerId === 'youtube') {
            return cand
          }
        } catch {
          /* try next */
        }
      }
      return null
    } finally {
      streamInFlight.delete(key)
    }
  })()

  streamInFlight.set(key, work)
  const res = await work
  if (streamCache.size > 300) streamCache.clear()
  streamCache.set(key, { val: res, ts: Date.now() })
  return res
}

const COVER_TTL_MS = 6 * 60 * 60 * 1000
const coverCache = new Map<string, { val: string | null; ts: number }>()
const coverInFlight = new Map<string, Promise<string | null>>()

function bestAuthorScore(a: string, b?: string): number {
  if (!b) return 0
  const na = normMatchText(a)
  const nb = normMatchText(b)
  if (!na || !nb) return 0
  if (na === nb) return 100
  if (na.includes(nb) || nb.includes(na)) return 60
  return 0
}

export async function resolveCoverFallbackUrl(req: CoverFallbackRequest): Promise<string | null> {
  const key =
    req.kind === 'artist'
      ? `artist:${normMatchText(req.name)}`
      : req.kind === 'album'
        ? `album:${normMatchText(req.artist || '')}:${normMatchText(req.title)}`
        : `track:${normMatchText(req.artist || '')}:${normMatchText(req.title)}`

  const hit = coverCache.get(key)
  if (hit && Date.now() - hit.ts < COVER_TTL_MS) return hit.val
  const inflight = coverInFlight.get(key)
  if (inflight) return inflight

  const work = (async (): Promise<string | null> => {
    try {
      if (req.kind === 'artist') {
        const name = req.name.trim()
        if (!name) return null
        const artists = await ym.searchArtists(name, 5).catch(() => [])
        const matched = artists
          .filter((a) => a.avatar)
          .map((a) => ({ avatar: a.avatar!, score: bestAuthorScore(a.name, name) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
        return matched[0]?.avatar || artists.find((a) => a.avatar)?.avatar || null
      }

      if (req.kind === 'album') {
        const q = `${req.artist ? req.artist + ' ' : ''}${req.title}`.trim()
        if (!q) return null
        const albums = await ym.searchAlbums(q, 5).catch(() => [])
        const targetTitle = normMatchText(req.title, true)
        const bestAl = albums
          .filter((al) => al.cover)
          .map((al) => {
            const ct = normMatchText(al.title, true)
            const tScore = ct === targetTitle ? 100 : ct.includes(targetTitle) || targetTitle.includes(ct) ? 60 : 0
            return { cover: al.cover!, score: tScore + bestAuthorScore(al.artist || '', req.artist) }
          })
          .filter((x) => x.score >= 60)
          .sort((a, b) => b.score - a.score)
        if (bestAl[0]) return bestAl[0].cover
        const tracks = await ym.search(q, 5).catch(() => [])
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
      const tracks = await ym.search(q, 8).catch(() => [])
      const pseudo: Track = { id: 'fb', providerId: 'spotify', uri: '', title: req.title, artist: req.artist }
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
      coverInFlight.delete(key)
    }
  })()

  coverInFlight.set(key, work)
  const url = await work
  if (coverCache.size > 500) coverCache.clear()
  coverCache.set(key, { val: url, ts: Date.now() })
  return url
}
