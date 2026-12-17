// Mobile SoundCloud client. Mirrors the desktop main/soundcloud.ts logic, but
// the network goes through `scFetch` instead of Node's fetch:
//   - browser dev: the Vite `/__scfetch` middleware (server-side fetch, no CORS)
//   - on device (later): CapacitorHttp (native HTTP, no CORS)
// Public, unauthenticated endpoints only for now (search / user / related /
// stream-resolve). The OAuth-session features (login, personal mixes, my likes)
// need a native WKWebView token capture and land in a later step.

import type { Album, Artist, Track } from '@shared/types'
import {
  hydrateAuthBackup,
  readCachedMe,
  readStoredToken,
  saveCachedMe,
  saveStoredToken
} from './authCache'

const API = 'https://api-v2.soundcloud.com'
const CID_KEY = 'lp.m.sc.clientId'

// SoundCloud serves a stripped-down page (without the script bundles that carry
// the public client_id) to non-browser User-Agents. The desktop build
// (main/soundcloud.ts) and the dev proxy (vite.config.ts) both present a desktop
// browser UA on every request; the on-device path must do the same, otherwise
// CapacitorHttp uses the platform HTTP client's default UA and client_id
// discovery fails with "Could not discover a SoundCloud client_id".
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'

let clientId: string | null = (() => {
  try {
    return localStorage.getItem(CID_KEY)
  } catch {
    return null
  }
})()

/**
 * Fetch a URL without tripping browser CORS.
 *   - On device (Capacitor native): CapacitorHttp makes a real native request,
 *     no CORS, headers (incl. User-Agent) applied natively.
 *   - In browser dev: tunnel through the Vite `/__scfetch` middleware.
 * The native branch is dead code in the browser, so this stays buildable without
 * @capacitor/core installed (the global is only present on device).
 */
async function scFetch(
  url: string,
  headers?: Record<string, string>,
  method = 'GET'
): Promise<Response> {
  // Always present a desktop browser UA (caller headers win on conflict).
  const merged: Record<string, string> = { 'User-Agent': UA, ...(headers || {}) }
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> } })
    .Capacitor
  if (cap?.isNativePlatform?.() && cap.Plugins?.CapacitorHttp) {
    const http = cap.Plugins.CapacitorHttp as {
      request: (o: { url: string; method: string; headers?: Record<string, string> }) => Promise<{
        data: unknown
        status: number
      }>
    }
    const res = await http.request({ url, method, headers: merged })
    const body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    return new Response(body, { status: res.status })
  }
  // Browser dev: the proxy fetches server-side and already defaults the UA, but
  // forward the merged headers so any auth header (and the UA) are applied.
  // Non-GET verbs (likes write) ride out-of-band via x-sc-method, like ymFetch.
  const proxied = '/__scfetch?url=' + encodeURIComponent(url)
  const init: RequestInit = {
    method: method === 'GET' ? 'GET' : 'POST',
    headers: {
      'x-sc-headers': JSON.stringify(merged),
      ...(method === 'GET' ? {} : { 'x-sc-method': method })
    }
  }
  return fetch(proxied, init)
}

// ---- client_id discovery ------------------------------------------------------
async function discoverClientId(): Promise<string> {
  const home = await scFetch('https://soundcloud.com/')
  const html = await home.text()
  const scriptUrls = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((u) => u.startsWith('https'))
    .reverse() // the bundle with client_id is usually near the end

  for (const url of scriptUrls) {
    try {
      const js = await (await scFetch(url)).text()
      const m = js.match(/client_id\s*[:=]\s*"([a-zA-Z0-9]{20,})"/)
      if (m) return m[1]
    } catch {
      /* try next script */
    }
  }
  throw new Error('Could not discover a SoundCloud client_id')
}

async function getClientId(forceRefresh = false): Promise<string> {
  if (clientId && !forceRefresh) return clientId
  clientId = await discoverClientId()
  try {
    localStorage.setItem(CID_KEY, clientId)
  } catch {
    /* non-fatal */
  }
  return clientId
}

/** Fetch with client_id appended; refresh the id once on a 401 and retry. */
async function authedFetch(buildUrl: (id: string) => string): Promise<Response> {
  let id = await getClientId()
  let res = await scFetch(buildUrl(id))
  if (res.status === 401) {
    id = await getClientId(true)
    res = await scFetch(buildUrl(id))
  }
  return res
}

// ---- shape mapping ------------------------------------------------------------
interface ScTranscoding {
  url: string
  format?: { protocol?: string; mime_type?: string }
}
interface ScTrack {
  id: number
  title: string
  duration: number
  artwork_url: string | null
  playback_count?: number
  publisher_metadata?: { explicit?: boolean }
  user?: { id?: number; username?: string; avatar_url?: string | null }
  media?: { transcodings?: ScTranscoding[] }
  // SoundCloud now gates stream resolution behind a per-track authorization
  // token returned alongside the track. Without it the resolve 404s.
  track_authorization?: string
  // Observed: AD_SUPPORTED tracks (re-uploads with ad monetization) 404 on
  // stream resolve with a public client_id; BLACKBOX ones resolve fine. We drop
  // the unplayable bucket at search time so the user never taps a dead track.
  monetization_model?: string
}
interface ScUser {
  id: number
  username: string
  avatar_url: string | null
  followers_count?: number
  track_count?: number
}

function pickPlayableTranscoding(transcodings: ScTranscoding[]): ScTranscoding | undefined {
  return (
    transcodings.find((t) => t.format?.protocol === 'progressive') ||
    transcodings.find((t) => t.format?.protocol === 'hls' && t.format?.mime_type === 'audio/mpeg') ||
    transcodings.find((t) => t.format?.protocol === 'hls' && t.format?.mime_type?.includes('mp4')) ||
    transcodings.find(
      (t) =>
        t.format?.protocol === 'hls' &&
        !t.format?.mime_type?.includes('opus') &&
        !t.format?.mime_type?.includes('mpegurl')
    ) ||
    transcodings.find((t) => t.format?.protocol === 'hls')
  )
}

function toTrack(sc: ScTrack): Track | null {
  // Unplayable with a public client_id — skip so it never reaches the queue.
  if (sc.monetization_model === 'AD_SUPPORTED') return null
  const transcodings = sc.media?.transcodings || []
  const chosen = pickPlayableTranscoding(transcodings)
  if (!chosen) return null
  // Carry the per-track authorization on the transcoding URL so resolveStream
  // can present it later (keeps the shared Track type unchanged).
  const ta = sc.track_authorization ? `?track_authorization=${sc.track_authorization}` : ''
  return {
    id: `sc:${sc.id}`,
    providerId: 'soundcloud',
    uri: chosen.url + ta, // resolved to a real CDN stream URL at play time
    title: sc.title,
    artist: sc.user?.username,
    artistId: sc.user?.id != null ? String(sc.user.id) : undefined,
    durationSec: sc.duration ? sc.duration / 1000 : undefined,
    artwork: (sc.artwork_url || sc.user?.avatar_url)
      ? (sc.artwork_url || sc.user?.avatar_url)!
          .replace(/-(large|badge|small|tiny|mini)\./, '-t500x500.')
          .replace('-large', '-t500x500')
      : undefined,
    playCount: sc.playback_count,
    ...(sc.publisher_metadata?.explicit ? { explicit: true } : {})
  }
}

function toArtist(u: ScUser): Artist {
  return {
    id: String(u.id),
    name: u.username,
    provider: 'soundcloud',
    avatar: u.avatar_url ? u.avatar_url.replace('-large', '-t200x200') : undefined,
    followers: u.followers_count,
    trackCount: u.track_count
  }
}

// ---- public API ---------------------------------------------------------------
export async function search(query: string, limit = 30): Promise<Track[]> {
  const q = query.trim()
  if (!q) return []
  const res = await authedFetch(
    (id) => `${API}/search/tracks?q=${encodeURIComponent(q)}&limit=${limit}&client_id=${id}`
  )
  if (!res.ok) throw new Error(`SoundCloud search failed (${res.status})`)
  const data = (await res.json()) as { collection?: ScTrack[] }
  return (data.collection || []).map(toTrack).filter((t): t is Track => t !== null)
}

export async function searchUsers(query: string, limit = 8): Promise<Artist[]> {
  const q = query.trim()
  if (!q) return []
  const res = await authedFetch(
    (id) => `${API}/search/users?q=${encodeURIComponent(q)}&limit=${limit}&client_id=${id}`
  )
  if (!res.ok) throw new Error(`SoundCloud user search failed (${res.status})`)
  const data = (await res.json()) as { collection?: ScUser[] }
  return (data.collection || []).map(toArtist)
}

export async function getUser(userId: string): Promise<Artist | null> {
  const res = await authedFetch((id) => `${API}/users/${encodeURIComponent(userId)}?client_id=${id}`)
  if (!res.ok) return null
  return toArtist((await res.json()) as ScUser)
}

export async function getUserTracks(userId: string, max = 500): Promise<Track[]> {
  // The artist's WHOLE list, not the first page. SoundCloud v2 caps a page at 50
  // however large a `limit` you ask for (the old `limit=60` here is what made every
  // artist page stop at 50), and pages with a cursor: `linked_partitioning=1` comes
  // back with a `next_href` — already carrying the client_id — which we follow until
  // it runs out or we reach `max`. Mirrors src/main/soundcloud.ts.
  const first = await authedFetch(
    (id) =>
      `${API}/users/${encodeURIComponent(userId)}/tracks?limit=50&linked_partitioning=1&client_id=${id}`
  )
  if (!first.ok) throw new Error(`SoundCloud artist tracks failed (${first.status})`)
  let data = (await first.json()) as { collection?: ScTrack[]; next_href?: string | null }
  const raw: ScTrack[] = [...(data.collection || [])]
  let next = data.next_href || null
  while (next && raw.length < max) {
    try {
      const url = next.includes('client_id=')
        ? next
        : `${next}${next.includes('?') ? '&' : '?'}client_id=${await getClientId()}`
      const res = await scFetch(url)
      if (!res.ok) break
      data = (await res.json()) as { collection?: ScTrack[]; next_href?: string | null }
      raw.push(...(data.collection || []))
      next = data.next_href || null
    } catch {
      break
    }
  }
  return raw.map(toTrack).filter((t): t is Track => t !== null)
}

export async function relatedTracks(trackId: string, limit = 25): Promise<Track[]> {
  const res = await authedFetch(
    (id) => `${API}/tracks/${encodeURIComponent(trackId)}/related?limit=${limit}&client_id=${id}`
  )
  if (!res.ok) throw new Error(`SoundCloud related failed (${res.status})`)
  const data = (await res.json()) as { collection?: ScTrack[] }
  return (data.collection || []).map(toTrack).filter((t): t is Track => t !== null)
}

/** The uploader behind a track id (numeric or `sc:`-prefixed), resolved straight
 *  from the track object — immune to the fragile username search that breaks on
 *  profiles with non-ASCII symbols (e.g. `✶`). Mirrors the desktop main handler;
 *  this is the fix that was already on desktop (1.3.0) but missing on mobile. */
export async function getTrackArtist(trackId: string): Promise<Artist | null> {
  const bare = trackId.replace(/^sc:/, '')
  const res = await authedFetch((id) => `${API}/tracks/${encodeURIComponent(bare)}?client_id=${id}`)
  if (!res.ok) return null
  const t = (await res.json()) as ScTrack
  const u = t.user
  if (u?.id == null || !u.username) return null
  return {
    id: String(u.id),
    name: u.username,
    provider: 'soundcloud',
    avatar: u.avatar_url ? u.avatar_url.replace('-large', '-t200x200') : undefined
  }
}

/** Distinct uploaders behind a track's related tracks — our "fans also like"
 *  (SoundCloud has no related-artists API). Mirrors the desktop handler; without
 *  it the shared store's openArtist call to scRelatedArtists throws on mobile. */
export async function relatedArtists(trackId: string, limit = 12): Promise<Artist[]> {
  try {
    const res = await authedFetch(
      (id) => `${API}/tracks/${encodeURIComponent(trackId)}/related?limit=25&client_id=${id}`
    )
    if (!res.ok) return []
    const data = (await res.json()) as { collection?: ScTrack[] }
    const seen = new Set<string>()
    const out: Artist[] = []
    for (const t of data.collection || []) {
      const u = t.user
      if (u?.id != null && u.username && !seen.has(String(u.id))) {
        seen.add(String(u.id))
        out.push({
          id: String(u.id),
          name: u.username,
          provider: 'soundcloud',
          avatar: u.avatar_url ? u.avatar_url.replace('-large', '-t200x200') : undefined
        })
      }
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

// ---- timed comments -----------------------------------------------------------
export interface ScComment {
  timeSec: number
  body: string
  user: string
  avatar?: string
}
interface ScRawComment {
  timestamp?: number | null // ms into the track (null = general comment)
  body?: string
  user?: { username?: string; avatar_url?: string | null }
}

/** Timed comments on a track, sorted by position. */
export async function getComments(trackId: string, limit = 100): Promise<ScComment[]> {
  const bare = trackId.replace(/^sc:/, '')
  const res = await authedFetch(
    (id) =>
      `${API}/tracks/${encodeURIComponent(bare)}/comments?threaded=0&filter_replies=1&limit=${limit}&client_id=${id}`
  )
  if (!res.ok) return []
  const data = (await res.json()) as { collection?: ScRawComment[] }
  return (data.collection || [])
    .filter((c) => typeof c.timestamp === 'number' && c.timestamp! >= 0 && c.body)
    .map((c) => ({
      timeSec: (c.timestamp as number) / 1000,
      body: (c.body as string).trim(),
      user: c.user?.username || 'someone',
      avatar: c.user?.avatar_url ? c.user.avatar_url.replace('-large', '-t50x50') : undefined
    }))
    .sort((a, b) => a.timeSec - b.timeSec)
}

// ---- albums / sets ------------------------------------------------------------
interface ScPlaylist {
  id: number
  title: string
  artwork_url?: string | null
  calculated_artwork_url?: string | null
  track_count?: number
  release_date?: string | null
  created_at?: string
  user?: { username?: string }
  tracks?: Array<{ id?: number } | number | ScTrack>
}

function toAlbum(p: ScPlaylist, kind: 'album' | 'playlist' = 'album'): Album {
  const date = p.release_date || p.created_at
  const year = date ? Number(date.slice(0, 4)) : NaN
  const trackArt = (p.tracks || [])
    .map((t) => (t && typeof t === 'object' ? (t as ScTrack).artwork_url : null))
    .find((a): a is string => !!a)
  const raw = p.artwork_url || p.calculated_artwork_url || trackArt || undefined
  return {
    id: String(p.id),
    provider: 'soundcloud',
    kind,
    title: p.title,
    artist: p.user?.username,
    cover: raw ? raw.replace('-large', '-t500x500') : undefined,
    year: Number.isFinite(year) ? year : undefined,
    trackCount: p.track_count
  }
}

export async function searchAlbums(query: string, limit = 20): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  try {
    const res = await authedFetch(
      (id) => `${API}/search/albums?q=${encodeURIComponent(q)}&limit=${limit}&client_id=${id}`
    )
    if (!res.ok) return []
    const data = (await res.json()) as { collection?: ScPlaylist[] }
    return (data.collection || []).filter((p) => p && p.title).map((p) => toAlbum(p, 'album'))
  } catch {
    return []
  }
}

export async function searchPlaylists(query: string, limit = 20): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  try {
    const res = await authedFetch(
      (id) =>
        `${API}/search/playlists_without_albums?q=${encodeURIComponent(q)}&limit=${limit}&client_id=${id}`
    )
    if (!res.ok) return []
    const data = (await res.json()) as { collection?: ScPlaylist[] }
    return (data.collection || []).filter((p) => p && p.title).map((p) => toAlbum(p, 'playlist'))
  } catch {
    return []
  }
}

export async function getUserAlbums(userId: string, max = 200): Promise<Album[]> {
  // Cursor pagination, like getUserTracks: a page is capped at 50 whatever `limit`
  // asks for. Mirrors src/main/soundcloud.ts.
  try {
    const first = await authedFetch(
      (id) =>
        `${API}/users/${encodeURIComponent(userId)}/albums?limit=50&linked_partitioning=1&client_id=${id}`
    )
    if (!first.ok) return []
    let data = (await first.json()) as { collection?: ScPlaylist[]; next_href?: string | null }
    const raw: ScPlaylist[] = [...(data.collection || [])]
    let next = data.next_href || null
    while (next && raw.length < max) {
      const url = next.includes('client_id=')
        ? next
        : `${next}${next.includes('?') ? '&' : '?'}client_id=${await getClientId()}`
      const res = await scFetch(url)
      if (!res.ok) break
      data = (await res.json()) as { collection?: ScPlaylist[]; next_href?: string | null }
      raw.push(...(data.collection || []))
      next = data.next_href || null
    }
    return raw.filter((p) => p && p.title).map((p) => toAlbum(p, 'album'))
  } catch {
    return []
  }
}

/** Full track list of an album/set (hydrates partial entries the API returns). */
export async function getAlbumTracks(albumId: string): Promise<Track[]> {
  const bare = albumId.replace(/^sc:/, '')
  const res = await authedFetch((id) => `${API}/playlists/${encodeURIComponent(bare)}?client_id=${id}`)
  if (!res.ok) throw new Error(`SoundCloud album failed (${res.status})`)
  const data = (await res.json()) as ScPlaylist
  const ids: number[] = []
  const fulls: ScTrack[] = []
  for (const t of data.tracks || []) {
    if (typeof t === 'number') ids.push(t)
    else if (t && typeof t === 'object') {
      const o = t as ScTrack
      if (o.media?.transcodings?.length) fulls.push(o)
      else if (typeof o.id === 'number') ids.push(o.id)
    }
  }
  let tracks = fulls.map(toTrack).filter((t): t is Track => t !== null)
  if (ids.length) tracks = [...tracks, ...(await hydrateTrackIds(ids))]
  return tracks
}

/** Resolve a transcoding URL into a real, playable CDN stream URL. */
export async function resolveStream(transcodingUrl: string): Promise<string> {
  // The uri may already carry ?track_authorization=… — append client_id with
  // the correct separator.
  const sep = transcodingUrl.includes('?') ? '&' : '?'
  const res = await authedFetch((id) => `${transcodingUrl}${sep}client_id=${id}`)
  if (!res.ok) throw new Error(`SoundCloud stream resolve failed (${res.status})`)
  const data = (await res.json()) as { url?: string }
  if (!data.url) throw new Error('SoundCloud returned no stream URL')
  return data.url
}

/** Prefer a progressive MP3 transcoding for offline downloads so iOS/Android save a single file when offered. */
export async function getProgressiveTranscodingUrl(trackId: string): Promise<string | null> {
  const bare = trackId.replace(/^sc:/, '')
  if (!bare) return null
  const res = await authedFetch((id) => `${API}/tracks/${encodeURIComponent(bare)}?client_id=${id}`)
  if (!res.ok) return null
  const sc = (await res.json()) as ScTrack
  const transcodings = sc.media?.transcodings || []
  const prog = transcodings.find((t) => t.format?.protocol === 'progressive')
  if (!prog?.url) return null
  const ta = sc.track_authorization ? `?track_authorization=${sc.track_authorization}` : ''
  return prog.url + ta
}

// ---- authenticated (user OAuth token) ----------------------------------------
// New API registration is closed, so personal content needs the user's own
// web-session OAuth token. Desktop sniffs it from an Electron login window; on
// mobile the user pastes it (auto-capture needs a native WKWebView — ios-notes).
// Same gray-area stance; the token is stored only locally.

let oauthToken: string | null = readStoredToken('sc')
let myUserId: number | null = null
let lastAuthRejected = false

export async function ensureHydrated(): Promise<void> {
  await hydrateAuthBackup()
  if (!oauthToken) oauthToken = readStoredToken('sc')
}

export function wasAuthRejected(): boolean {
  return lastAuthRejected
}

export function setToken(token: string): void {
  let cleaned = token ? token.replace(/^OAuth\s+/i, '').trim() : ''
  if (cleaned.startsWith('%22') && cleaned.endsWith('%22') && cleaned.length >= 6) {
    try {
      cleaned = decodeURIComponent(cleaned)
    } catch {
      /* ignore */
    }
  }
  if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  oauthToken = cleaned || null
  myUserId = null
  lastAuthRejected = false
  saveStoredToken('sc', oauthToken)
}
export function logout(): void {
  setToken('')
}
export function isAuthed(): boolean {
  return !!oauthToken
}
function authHeaders(): Record<string, string> {
  return oauthToken ? { Authorization: `OAuth ${oauthToken}` } : {}
}

export async function getMe(liveOnly = false): Promise<Artist | null> {
  await ensureHydrated()
  if (!oauthToken) return null
  lastAuthRejected = false
  const fallback = (): Artist | null =>
    liveOnly
      ? readCachedMe('sc')
      : readCachedMe('sc') || { id: 'sc:me', name: 'SoundCloud', provider: 'soundcloud' }
  try {
    let id = await getClientId()
    let res = await scFetch(`${API}/me?client_id=${id}`, authHeaders())
    if (res.status === 401) {
      try {
        id = await getClientId(true)
        res = await scFetch(`${API}/me?client_id=${id}`, authHeaders())
      } catch {
        return fallback()
      }
    }
    if (res.status === 401 || res.status === 403) {
      lastAuthRejected = true
      setToken('')
      return null
    }
    if (!res.ok) return fallback()
    const u = (await res.json()) as ScUser
    myUserId = u.id
    const artist = toArtist(u)
    saveCachedMe('sc', artist)
    return artist
  } catch {
    return fallback()
  }
}

export async function getMyLikes(limit = 50): Promise<Track[]> {
  if (!oauthToken) return []
  if (myUserId == null) await getMe()
  if (myUserId == null) return []
  const id = await getClientId()
  const candidates = [
    `${API}/users/${myUserId}/track_likes?limit=${limit}&client_id=${id}`,
    `${API}/users/${myUserId}/likes/tracks?limit=${limit}&client_id=${id}`
  ]
  for (const url of candidates) {
    try {
      const res = await scFetch(url, authHeaders())
      if (!res.ok) continue
      const data = (await res.json()) as { collection?: Array<ScTrack | { track?: ScTrack }> }
      const out: Track[] = []
      for (const item of data.collection || []) {
        const raw = (item as { track?: ScTrack }).track ?? (item as ScTrack)
        const mapped = toTrack(raw)
        if (mapped) out.push(mapped)
      }
      if (out.length) return out
    } catch {
      /* try next endpoint */
    }
  }
  return []
}

// Mirror a like/unlike back to the SoundCloud account. Same OAuth token used for
// reads authorizes writes. NOTE: SoundCloud fronts its write endpoints with
// DataDome bot-protection, which on mobile we cannot work around (desktop runs
// the write inside a hidden soundcloud.com BrowserWindow to inherit the browser
// fingerprint + clearance cookie — no such surface exists here). So this often
// 403s on device; kept "на свой риск" per the user's choice. Fire-and-forget at
// the call site, so a 403 is a silent no-op.
export async function setLike(id: string, liked: boolean): Promise<boolean> {
  if (!oauthToken) return false
  const trackId = id.replace(/^sc:/, '')
  if (!/^\d+$/.test(trackId)) return false
  if (myUserId == null) await getMe()
  if (myUserId == null) return false
  try {
    const cid = await getClientId()
    const url = `${API}/users/${myUserId}/track_likes/${trackId}?client_id=${cid}&app_locale=en`
    const res = await scFetch(
      url,
      { ...authHeaders(), Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' },
      liked ? 'PUT' : 'DELETE'
    )
    // 404 on unlike = already absent = success.
    return res.ok || (!liked && res.status === 404)
  } catch {
    return false
  }
}
async function hydrateTrackIds(ids: number[]): Promise<Track[]> {
  if (!ids.length) return []
  const out: Track[] = []
  const id = await getClientId()
  for (let i = 0; i < ids.length; i += 40) {
    const chunk = ids.slice(i, i + 40)
    try {
      const res = await scFetch(`${API}/tracks?ids=${chunk.join(',')}&client_id=${id}`, authHeaders())
      if (!res.ok) continue
      const arr = (await res.json()) as ScTrack[]
      const byId = new Map<number, ScTrack>()
      for (const t of arr) byId.set(t.id, t)
      for (const cid of chunk) {
        const sc = byId.get(cid)
        const mapped = sc ? toTrack(sc) : null
        if (mapped) out.push(mapped)
      }
    } catch {
      /* skip chunk */
    }
  }
  return out
}

export interface ScMix {
  title: string
  subtitle?: string
  cover?: string
  tracks: Track[]
}

// Only genuine personalized selections (not charts/trending). Display priority.
const MIX_SELECTIONS = [
  { match: 'your-moods', label: 'Your moods' },
  { match: 'artist-stations', label: 'Artist station' }
]

export async function getPersonalMixes(): Promise<ScMix[]> {
  if (!oauthToken) return []
  try {
    const id = await getClientId()
    const res = await scFetch(`${API}/mixed-selections?client_id=${id}`, authHeaders())
    if (!res.ok) return []
    const data = (await res.json()) as { collection?: unknown[] }
    const selections = (data.collection || []) as Array<Record<string, unknown>>

    const mixes: ScMix[] = []
    for (const pick of MIX_SELECTIONS) {
      const sel = selections.find((s) => String(s.urn || '').includes(pick.match))
      if (!sel) continue
      const isStation = pick.match === 'artist-stations'
      const items = (sel.items as { collection?: Array<Record<string, unknown>> })?.collection || []
      for (const pl of items) {
        const rawTracks = (pl.tracks as Array<{ id?: number } | number>) || []
        const ids: number[] = []
        const fulls: ScTrack[] = []
        for (const tr of rawTracks) {
          if (typeof tr === 'number') ids.push(tr)
          else if (tr && typeof tr === 'object') {
            const o = tr as ScTrack
            if (o.media?.transcodings?.length) fulls.push(o)
            else if (typeof o.id === 'number') ids.push(o.id)
          }
        }
        let tracks = fulls.map(toTrack).filter((t): t is Track => t !== null)
        if (tracks.length < 4 && ids.length) {
          tracks = [...tracks, ...(await hydrateTrackIds(ids.slice(0, 30)))]
        }
        if (tracks.length < 4) continue
        const art = (pl.artwork_url as string) || (pl.calculated_artwork_url as string) || ''
        const name = (pl.title as string) || pick.label
        mixes.push({
          title: isStation ? `${name} Station` : name,
          subtitle: pick.label,
          cover: art ? art.replace('-large', '-t500x500') : tracks.find((t) => t.artwork)?.artwork,
          tracks
        })
      }
    }
    return mixes.slice(0, 10)
  } catch {
    return []
  }
}
