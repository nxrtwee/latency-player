import type { Album, Artist, ProviderId, Track } from '@shared/types'
import { getTrackArtists } from './artists'

export interface CachedArtistPage {
  artist: Artist
  tracks: Track[]
  albums: Album[]
  similar: Artist[]
  ts: number
}

export interface CachedLyricsPayload {
  lyrics: {
    source: string
    synced: boolean
    manual?: boolean
    lines: { timeSec: number; text: string }[]
    plain: string | null
    trackName?: string
    artistName?: string
  } | null
  candidates: Array<{
    id: number
    source?: 'lrclib' | 'genius' | 'lyricsovh'
    url?: string
    trackName: string
    artistName: string
    albumName?: string
    duration?: number
    synced: boolean
    plain: boolean
    score: number
    syncedLyrics?: string | null
    plainLyrics?: string | null
  }>
  isFallbackTitleOnly: boolean
  ts: number
}

const ARTIST_CACHE_MAX = 48
const ARTIST_CACHE_TTL_MS = 10 * 60 * 1000
const LYRICS_CACHE_MAX = 48

const artistById = new Map<string, CachedArtistPage>()
const artistByName = new Map<string, CachedArtistPage>()
const artistInFlight = new Map<string, Promise<CachedArtistPage | null>>()
const artistNameInFlight = new Map<string, Promise<CachedArtistPage | null>>()

const lyricsMemCache = new Map<string, CachedLyricsPayload>()
const lyricsInFlight = new Map<string, Promise<CachedLyricsPayload | null>>()

const idKey = (provider: ProviderId, id: string): string => `${provider}:id:${id}`
const nameKey = (provider: ProviderId, name: string): string =>
  `${provider}:name:${name.trim().toLowerCase()}`

function setBounded<K, V>(map: Map<K, V>, key: K, val: V, max: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, val)
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
    else break
  }
}

export function getCachedArtistById(provider: ProviderId, id: string): CachedArtistPage | null {
  const hit = artistById.get(idKey(provider, id))
  if (!hit) return null
  if (Date.now() - hit.ts > ARTIST_CACHE_TTL_MS) {
    artistById.delete(idKey(provider, id))
    return null
  }
  return hit
}

export function getCachedArtistByName(provider: ProviderId, name: string): CachedArtistPage | null {
  const hit = artistByName.get(nameKey(provider, name))
  if (!hit) return null
  if (Date.now() - hit.ts > ARTIST_CACHE_TTL_MS) {
    artistByName.delete(nameKey(provider, name))
    return null
  }
  return hit
}

export function storeArtistPage(page: CachedArtistPage, aliasName?: string): void {
  setBounded(artistById, idKey(page.artist.provider, page.artist.id), page, ARTIST_CACHE_MAX)
  if (page.artist.name) {
    setBounded(
      artistByName,
      nameKey(page.artist.provider, page.artist.name),
      page,
      ARTIST_CACHE_MAX
    )
  }
  if (aliasName && aliasName.trim().toLowerCase() !== page.artist.name.trim().toLowerCase()) {
    setBounded(artistByName, nameKey(page.artist.provider, aliasName), page, ARTIST_CACHE_MAX)
  }
}

export async function fetchAndCacheArtist(
  artist: Artist,
  aliasName?: string
): Promise<CachedArtistPage | null> {
  if (artist.provider === 'local') return null
  const existing = getCachedArtistById(artist.provider, artist.id)
  if (existing) {
    if (aliasName) storeArtistPage(existing, aliasName)
    return existing
  }
  const key = idKey(artist.provider, artist.id)
  const pending = artistInFlight.get(key)
  if (pending) return pending

  const p = (async (): Promise<CachedArtistPage | null> => {
    try {
      if (artist.provider === 'soundcloud') {
        const needProfile = !artist.avatar || artist.followers == null
        const [tracks, profile, albums] = await Promise.all([
          window.api.scUserTracks(artist.id),
          needProfile ? window.api.scUser(artist.id).catch(() => null) : Promise.resolve(null),
          window.api.scUserAlbums(artist.id).catch(() => [])
        ])
        const fullArtist = profile || artist
        let similar: Artist[] = []
        const seed = tracks.find((t) => t.id.startsWith('sc:'))
        if (seed) {
          similar = await window.api
            .scRelatedArtists(seed.id.slice(3))
            .then((rel) => rel.filter((a) => a.id !== fullArtist.id).slice(0, 12))
            .catch(() => [])
        }
        const page: CachedArtistPage = {
          artist: fullArtist,
          tracks,
          albums,
          similar,
          ts: Date.now()
        }
        storeArtistPage(page, aliasName)
        return page
      }

      if (artist.provider === 'yandex') {
        const needProfile = !artist.avatar || artist.monthlyListeners == null
        const [tracks, profile, similar, albums] = await Promise.all([
          window.api.ymArtistTracks(artist.id),
          needProfile ? window.api.ymArtist(artist.id).catch(() => null) : Promise.resolve(null),
          window.api.ymSimilarArtists(artist.id).catch(() => []),
          window.api.ymArtistAlbums(artist.id).catch(() => [])
        ])
        const page: CachedArtistPage = {
          artist: profile || artist,
          tracks,
          albums,
          similar,
          ts: Date.now()
        }
        storeArtistPage(page, aliasName)
        return page
      }

      if (artist.provider === 'youtube') {
        const needProfile = !artist.avatar || (artist.followers == null && artist.monthlyListeners == null)
        const [tracks, profile, similar, albums] = await Promise.all([
          window.api.ytmArtistTracks(artist.id),
          needProfile ? window.api.ytmArtist(artist.id).catch(() => null) : Promise.resolve(null),
          window.api.ytmSimilarArtists(artist.id).catch(() => []),
          window.api.ytmArtistAlbums(artist.id).catch(() => [])
        ])
        const page: CachedArtistPage = {
          artist: profile || artist,
          tracks,
          albums,
          similar,
          ts: Date.now()
        }
        storeArtistPage(page, aliasName)
        return page
      }

      if (artist.provider === 'spotify') {
        const needProfile = !artist.avatar || (artist.followers == null && artist.monthlyListeners == null)
        const [tracks, profile, similar, albums] = await Promise.all([
          window.api.spArtistTracks(artist.id),
          needProfile ? window.api.spArtist(artist.id).catch(() => null) : Promise.resolve(null),
          window.api.spSimilarArtists(artist.id).catch(() => []),
          window.api.spArtistAlbums(artist.id).catch(() => [])
        ])
        const page: CachedArtistPage = {
          artist: profile || artist,
          tracks,
          albums,
          similar,
          ts: Date.now()
        }
        storeArtistPage(page, aliasName)
        return page
      }

      return null
    } catch {
      return null
    } finally {
      artistInFlight.delete(key)
    }
  })()

  artistInFlight.set(key, p)
  return p
}

export async function resolveAndCacheArtistByName(
  name: string,
  provider: ProviderId
): Promise<CachedArtistPage | null> {
  const clean = name.trim()
  if (!clean || provider === 'local') return null
  const existing = getCachedArtistByName(provider, clean)
  if (existing) return existing

  const key = nameKey(provider, clean)
  const pending = artistNameInFlight.get(key)
  if (pending) return pending

  const p = (async (): Promise<CachedArtistPage | null> => {
    try {
      let match: Artist | undefined
      if (provider === 'yandex') {
        const list = await window.api.ymSearchArtists(clean)
        match = list.find((a) => a.name.toLowerCase() === clean.toLowerCase()) || list[0]
      } else if (provider === 'youtube') {
        const list = await window.api.ytmSearchArtists(clean)
        match = list.find((a) => a.name.toLowerCase() === clean.toLowerCase()) || list[0]
      } else if (provider === 'spotify') {
        const list = await window.api.spSearchArtists(clean)
        match = list.find((a) => a.name.toLowerCase() === clean.toLowerCase()) || list[0]
      } else if (provider === 'soundcloud') {
        const list = await window.api.scSearchUsers(clean)
        match = list.find((a) => a.name.toLowerCase() === clean.toLowerCase()) || list[0]
      }
      if (!match) return null
      return await fetchAndCacheArtist(match, clean)
    } catch {
      return null
    } finally {
      artistNameInFlight.delete(key)
    }
  })()

  artistNameInFlight.set(key, p)
  return p
}

function lyricsKey(title: string, artist: string, durationSec?: number): string {
  const dur = durationSec ? Math.round(durationSec) : 0
  return `${title.trim().toLowerCase()}|${(artist || '').trim().toLowerCase()}|${dur}`
}

export function getCachedLyrics(
  title: string,
  artist: string,
  durationSec?: number
): CachedLyricsPayload | null {
  return lyricsMemCache.get(lyricsKey(title, artist, durationSec)) ?? null
}

export function setCachedLyricsResult(
  title: string,
  artist: string,
  durationSec: number | undefined,
  lyrics: CachedLyricsPayload['lyrics'],
  candidates?: CachedLyricsPayload['candidates'],
  isFallbackTitleOnly = false
): void {
  const k = lyricsKey(title, artist, durationSec)
  const prev = lyricsMemCache.get(k)
  setBounded(
    lyricsMemCache,
    k,
    {
      lyrics,
      candidates: candidates ?? prev?.candidates ?? [],
      isFallbackTitleOnly: candidates !== undefined ? isFallbackTitleOnly : prev?.isFallbackTitleOnly ?? false,
      ts: Date.now()
    },
    LYRICS_CACHE_MAX
  )
}

export function invalidateTrackLyricsCache(
  title: string,
  artist: string,
  durationSec?: number
): void {
  lyricsMemCache.delete(lyricsKey(title, artist, durationSec))
}

export function clearAllPreloadedLyricsCache(): void {
  lyricsMemCache.clear()
}

export async function preloadTrackLyrics(
  track: Track,
  useGenius: boolean
): Promise<CachedLyricsPayload | null> {
  const title = (track.title || '').trim()
  const artist = (track.artist || '').trim()
  if (!title) return null
  const k = lyricsKey(title, artist, track.durationSec)
  const cached = lyricsMemCache.get(k)
  if (cached?.lyrics?.synced) return cached
  const pending = lyricsInFlight.get(k)
  if (pending) return pending

  const p = (async (): Promise<CachedLyricsPayload | null> => {
    try {
      // Run disk/LRCLIB->Genius resolution AND candidate search in parallel so
      // both karaoke mode and "Варианты текста" open instantaneously.
      const [lyr, candRes] = await Promise.all([
        window.api
          .getLyrics(title, artist, track.durationSec, useGenius, false)
          .catch(() => null),
        window.api.searchLyricsCandidates
          ? window.api
              .searchLyricsCandidates(title, artist, track.durationSec)
              .catch(() => ({ candidates: [], isFallbackTitleOnly: false }))
          : Promise.resolve({ candidates: [], isFallbackTitleOnly: false })
      ])

      const payload: CachedLyricsPayload = {
        lyrics: lyr,
        candidates: candRes?.candidates || [],
        isFallbackTitleOnly: !!candRes?.isFallbackTitleOnly,
        ts: Date.now()
      }
      setBounded(lyricsMemCache, k, payload, LYRICS_CACHE_MAX)
      return payload
    } catch {
      return null
    } finally {
      lyricsInFlight.delete(k)
    }
  })()

  lyricsInFlight.set(k, p)
  return p
}

/**
 * Fire-and-forget parallel preloader invoked as soon as a track starts playing:
 * 1. Preloads & caches every comma-separated artist page on the track.
 * 2. Preloads & caches lyrics (LRCLIB priority -> Genius fallback) + variants.
 */
export function preloadTrackContext(track: Track, useGenius: boolean): void {
  void preloadTrackLyrics(track, useGenius)

  if (track.providerId === 'local') return
  const artists = getTrackArtists(track)
  for (const a of artists) {
    if (a.id) {
      void fetchAndCacheArtist({ id: a.id, name: a.name, provider: track.providerId })
    } else {
      void resolveAndCacheArtistByName(a.name, track.providerId)
    }
  }
}
