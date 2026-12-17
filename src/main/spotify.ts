import { BrowserWindow, session } from 'electron'
import type { Album, Artist, Track } from '../shared/types'
import { foreignFetch as fetch } from './routing'

export const SP_PARTITION = 'persist:spauth'
const SP_LOGIN_URL = 'https://accounts.spotify.com/en/login?continue=https%3A%2F%2Fopen.spotify.com%2F'
const PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v2/query'

type AnyObj = Record<string, any>

// Live persisted-query hashes verified from open.spotify.com bundles, with auto-refresh
// from loaded spotifycdn JS chunks if Spotify rotates hashes in a future release.
const HASHES: Record<string, string> = {
  searchDesktop: 'dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc',
  queryArtistOverview: 'eafb1620d783ece118e72fbfede2b0064483e029d3c1aafafa1c2de0e25a89e7',
  getAlbum: '0b6ce3511e1b02e4a40fa95440f992acbe85080eb308af9194322d708fc1914f',
  fetchPlaylist: '9d10e82a075b6d371a5a8161fc8b1b802ca55971d52bb79d127a0251a432c57e',
  profileAttributes: '08ffb4730af3746e04a8301396f20875dbbce10c75243803091a9274eacc8ac0',
  fetchLibraryTracks: '087278b20b743578a6262c2b0b4bcd20d879c503cc359a2285baf083ef944240',
  libraryV3: '83c39c86ce0bd2f045ba068154ef1bf7a75483951fa1c7f1bf28a77b9540f38c',
  addToLibrary: '896ebcb47815681340860d121cb5d494e157e2a78d3950385cd54e0393c67148',
  removeFromLibrary: '896ebcb47815681340860d121cb5d494e157e2a78d3950385cd54e0393c67148',
  getTrack: '612585ae06ba435ad26369870deaae23b5c8800a256cd8a57e08eddc25a37294'
}

let hiddenWin: BrowserWindow | null = null
let hooksInstalled = false
let ctxPromise: Promise<void> | null = null

let authHeader = ''
let clientToken = ''
let appVersion = '1.2.50.0'
let tokenExpiresAt = 0
let tokenForAuthed = false
let cachedMe: Artist | null | undefined = undefined

function getCleanUa(ses = session.fromPartition(SP_PARTITION)): string {
  return ses.getUserAgent().replace(/\s*Electron\/[^\s]+/, '')
}

function bareId(idOrUri?: string): string {
  if (!idOrUri) return ''
  const parts = String(idOrUri).split(':')
  return parts[parts.length - 1] || ''
}

function pickBestImage(sources?: AnyObj[]): string | undefined {
  if (!Array.isArray(sources) || sources.length === 0) return undefined
  const sorted = [...sources]
    .filter((s) => typeof s?.url === 'string' && s.url.startsWith('http'))
    .sort((a, b) => (Number(b.width || b.height || 0) || 0) - (Number(a.width || a.height || 0) || 0))
  return sorted[0]?.url || sources.find((s) => typeof s?.url === 'string')?.url
}

function installWebRequestHooks(): void {
  if (hooksInstalled) return
  hooksInstalled = true
  const ses = session.fromPartition(SP_PARTITION)
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders || {}
    const auth = h.Authorization || h.authorization
    const ct = h['client-token'] || h['Client-Token']
    const ver = h['spotify-app-version'] || h['Spotify-App-Version']
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      authHeader = auth
      if (!tokenExpiresAt || Date.now() > tokenExpiresAt) {
        tokenExpiresAt = Date.now() + 45 * 60 * 1000
      }
    }
    if (typeof ct === 'string' && ct.length > 10) {
      clientToken = ct
    }
    if (typeof ver === 'string' && ver.length > 0) {
      appVersion = ver
    }
    if (details.url.includes('pathfinder/v2/query') && details.uploadData?.[0]?.bytes) {
      try {
        const body = JSON.parse(details.uploadData[0].bytes.toString('utf8'))
        const op = body?.operationName
        const hash = body?.extensions?.persistedQuery?.sha256Hash
        if (typeof op === 'string' && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) {
          HASHES[op] = hash
        }
      } catch {
        /* ignore non-JSON payloads */
      }
    }
    cb({})
  })
}

export async function isAuthed(): Promise<boolean> {
  try {
    const ses = session.fromPartition(SP_PARTITION)
    const cookies = await ses.cookies.get({ domain: '.spotify.com', name: 'sp_dc' })
    return cookies.some((c) => typeof c.value === 'string' && c.value.length > 10)
  } catch {
    return false
  }
}

async function getOrCreateHiddenWin(): Promise<BrowserWindow> {
  if (hiddenWin && !hiddenWin.isDestroyed()) return hiddenWin
  installWebRequestHooks()
  const ses = session.fromPartition(SP_PARTITION)
  const ua = getCleanUa(ses)
  await ses.setUserAgent(ua)
  hiddenWin = new BrowserWindow({
    width: 1024,
    height: 700,
    show: false,
    webPreferences: {
      partition: SP_PARTITION,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  hiddenWin.webContents.setUserAgent(ua)
  hiddenWin.webContents.setAudioMuted(true)
  hiddenWin.on('closed', () => {
    hiddenWin = null
  })
  return hiddenWin
}

async function refreshHashesFromBundle(): Promise<void> {
  try {
    const win = await getOrCreateHiddenWin()
    if (!win.webContents.getURL().includes('open.spotify.com')) {
      await win.loadURL('https://open.spotify.com/search/a')
      await new Promise((r) => setTimeout(r, 2500))
    }
    const scripts = (await win.webContents
      .executeJavaScript(
        `performance.getEntriesByType('resource').filter(r => r.name.includes('.js') && r.name.includes('spotifycdn')).map(r => r.name)`
      )
      .catch(() => [])) as string[]
    const ses = session.fromPartition(SP_PARTITION)
    const targets = Object.keys(HASHES)
    const remaining = new Set(targets)
    for (const url of scripts.slice(0, 30)) {
      if (remaining.size === 0) break
      try {
        const txt = await (await ses.fetch(url)).text()
        for (const op of [...remaining]) {
          const re = new RegExp(`["']${op}["'][^"']{0,40}["'](?:query|mutation)["']\\s*,\\s*["']([a-f0-9]{64})["']`)
          const m = txt.match(re)
          if (m) {
            HASHES[op] = m[1]
            remaining.delete(op)
          } else {
            const re2 = new RegExp(`operationName\\s*[:=]\\s*["']${op}["'][\\s\\S]{0,160}sha256Hash\\s*[:=]\\s*["']([a-f0-9]{64})["']`)
            const m2 = txt.match(re2)
            if (m2) {
              HASHES[op] = m2[1]
              remaining.delete(op)
            }
          }
        }
      } catch {
        /* ignore individual chunk failure */
      }
    }
  } catch {
    /* ignore */
  }
}

async function ensureSessionContext(forceRefresh = false): Promise<void> {
  const authed = await isAuthed()
  const valid =
    !forceRefresh &&
    authHeader.length > 20 &&
    clientToken.length > 10 &&
    Date.now() < tokenExpiresAt - 60000 &&
    tokenForAuthed === authed
  if (valid) return

  if (!ctxPromise || forceRefresh) {
    ctxPromise = (async () => {
      try {
        if (forceRefresh) {
          authHeader = ''
          tokenExpiresAt = 0
        }
        const win = await getOrCreateHiddenWin()
        // Loading /search/ triggers Spotify's web-player token + client-token + pathfinder requests
        await win.loadURL('https://open.spotify.com/search/a')
        const deadline = Date.now() + 12000
        while (Date.now() < deadline && !win.isDestroyed()) {
          if (authHeader && clientToken) break
          await new Promise((r) => setTimeout(r, 250))
        }
        // Fallback: read embedded session script if header capture wasn't triggered yet
        if (!authHeader && !win.isDestroyed()) {
          const parsed = (await win.webContents
            .executeJavaScript(
              `(() => {
                try {
                  const el = document.getElementById('session');
                  if (!el) return null;
                  return JSON.parse(el.textContent || '{}');
                } catch { return null; }
              })()`
            )
            .catch(() => null)) as { accessToken?: string; accessTokenExpirationTimestampMs?: number } | null
          if (parsed?.accessToken) {
            authHeader = `Bearer ${parsed.accessToken}`
            if (parsed.accessTokenExpirationTimestampMs) {
              tokenExpiresAt = parsed.accessTokenExpirationTimestampMs
            }
          }
        }
        tokenForAuthed = await isAuthed()
      } finally {
        ctxPromise = null
      }
    })()
  }
  await ctxPromise
}

async function pathfinder(
  operationName: string,
  variables: Record<string, unknown>,
  attempt = 0
): Promise<AnyObj> {
  await ensureSessionContext(attempt > 0 && attempt === 1)
  if (!authHeader || !clientToken) {
    throw new Error('Spotify session unavailable')
  }
  const hash = HASHES[operationName]
  if (!hash) {
    throw new Error(`Spotify operation unknown: ${operationName}`)
  }

  const ses = session.fromPartition(SP_PARTITION)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 11000)
  try {
    const res = await ses.fetch(PATHFINDER_URL, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'client-token': clientToken,
        'Content-Type': 'application/json',
        'app-platform': 'WebPlayer',
        'spotify-app-version': appVersion,
        Origin: 'https://open.spotify.com',
        Referer: 'https://open.spotify.com/',
        'User-Agent': getCleanUa(ses)
      },
      body: JSON.stringify({
        variables,
        operationName,
        extensions: { persistedQuery: { version: 1, sha256Hash: hash } }
      }),
      signal: ctrl.signal
    })

    if (res.status === 401 && attempt < 2) {
      return pathfinder(operationName, variables, attempt + 1)
    }

    const json = (await res.json().catch(() => ({}))) as AnyObj
    const msg = String(json?.errors?.[0]?.message || '')
    if (msg.includes('PersistedQueryNotFound') && attempt < 2) {
      await refreshHashesFromBundle()
      return pathfinder(operationName, variables, 2)
    }
    if (!res.ok) {
      throw new Error(msg || `Spotify Pathfinder ${operationName} failed (${res.status})`)
    }
    return json
  } finally {
    clearTimeout(timer)
  }
}

function parseTrackNode(raw: AnyObj, fallbackAlbum?: { name?: string; cover?: string }): Track | null {
  const d = raw?.track || raw?.data || raw
  if (!d || typeof d !== 'object') return null
  const id = bareId(d.uri || d.id)
  if (!id || (d.uri && !String(d.uri).includes(':track:'))) return null
  const title = String(d.name || '').trim()
  if (!title) return null

  const artistItems: AnyObj[] = d.artists?.items || d.firstArtist?.items || []
  const artists = artistItems
    .map((a) => ({
      id: bareId(a?.uri || a?.id) ? `sp:${bareId(a?.uri || a?.id)}` : undefined,
      name: String(a?.profile?.name || a?.name || '').trim()
    }))
    .filter((a) => a.name.length > 0)

  const otherArtists: AnyObj[] = d.otherArtists?.items || []
  for (const oa of otherArtists) {
    const nm = String(oa?.profile?.name || oa?.name || '').trim()
    const aid = bareId(oa?.uri || oa?.id)
    if (nm && !artists.some((x) => x.name.toLowerCase() === nm.toLowerCase())) {
      artists.push({ id: aid ? `sp:${aid}` : undefined, name: nm })
    }
  }

  const artistStr = artists.map((a) => a.name).join(', ')
  const durMs = Number(d.duration?.totalMilliseconds ?? d.trackDuration?.totalMilliseconds ?? 0)
  const durationSec = durMs > 0 && Number.isFinite(durMs) ? Math.round(durMs / 1000) : undefined
  const cover =
    pickBestImage(d.albumOfTrack?.coverArt?.sources) ||
    pickBestImage(d.coverArt?.sources) ||
    fallbackAlbum?.cover
  const albumName = d.albumOfTrack?.name || fallbackAlbum?.name
  const pcRaw = d.playcount ?? d.playCount
  const playCount = pcRaw != null && Number.isFinite(Number(pcRaw)) ? Number(pcRaw) : undefined
  const pb = d.playability ?? raw?.playability ?? raw?.track?.playability
  const unavail =
    pb?.playable === false ||
    (typeof pb?.reason === 'string' && pb.reason !== 'PLAYABLE') ||
    String(d.uri || '').includes(':local:')
  const explicit =
    d.contentRating?.label === 'EXPLICIT' ||
    raw?.contentRating?.label === 'EXPLICIT' ||
    d.explicit === true ||
    raw?.explicit === true

  return {
    id: `sp:${id}`,
    providerId: 'spotify',
    uri: id,
    title,
    artist: artistStr || undefined,
    artistId: artists[0]?.id,
    artists: artists.length > 0 ? artists : undefined,
    album: albumName || undefined,
    durationSec,
    artwork: cover,
    playCount,
    ...(explicit ? { explicit: true } : {}),
    ...(unavail ? { unavailable: true } : {})
  }
}

export async function reachable(timeoutMs = 4500): Promise<boolean> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const ses = session.fromPartition(SP_PARTITION)
    const res = await ses.fetch('https://open.spotify.com/', {
      method: 'HEAD',
      headers: { 'User-Agent': getCleanUa(ses) },
      signal: ctrl.signal
    })
    return res.ok || res.status > 0
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

async function searchDesktopRaw(query: string, limit = 20): Promise<AnyObj> {
  const json = await pathfinder('searchDesktop', {
    searchTerm: query,
    offset: 0,
    limit,
    numberOfTopResults: 5,
    includeAudiobooks: false,
    includeArtistHasConcertsField: false,
    includePreReleases: true,
    includeAlbumPreReleases: false,
    includeAuthors: false,
    includeEpisodeContentRatingsV2: false,
    isPrefix: null,
    sectionFilters: ['GENERIC']
  })
  return json?.data?.searchV2 || {}
}

export async function search(query: string): Promise<Track[]> {
  const q = query.trim()
  if (!q) return []
  const sv2 = await searchDesktopRaw(q, 25)
  const items: AnyObj[] = sv2?.tracksV2?.items || []
  const out: Track[] = []
  const seen = new Set<string>()
  for (const row of items) {
    const tr = parseTrackNode(row?.item?.data || row?.item || row)
    if (tr && !seen.has(tr.id)) {
      seen.add(tr.id)
      out.push(tr)
    }
  }
  return out
}

export async function searchArtists(query: string): Promise<Artist[]> {
  const q = query.trim()
  if (!q) return []
  const sv2 = await searchDesktopRaw(q, 15)
  const items: AnyObj[] = sv2?.artists?.items || []
  const out: Artist[] = []
  const seen = new Set<string>()
  for (const row of items) {
    const d = row?.data || row
    const id = bareId(d?.uri || d?.id)
    const name = String(d?.profile?.name || '').trim()
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    out.push({
      id: `sp:${id}`,
      name,
      provider: 'spotify',
      avatar:
        pickBestImage(d?.visuals?.avatarImage?.sources) ||
        pickBestImage(d?.visualIdentity?.squareCoverImage?.extractedColorSet ? undefined : d?.visuals?.avatarImage?.sources)
    })
  }
  return out
}

function parseAlbumCard(d: AnyObj, kind: 'album' | 'playlist'): Album | null {
  if (!d || typeof d !== 'object') return null
  const id = bareId(d.uri || d.id)
  if (!id) return null
  const title = String(d.name || '').trim()
  if (!title) return null

  let artist: string | undefined
  if (kind === 'album') {
    const arr: AnyObj[] = d.artists?.items || []
    artist = arr.map((a) => a?.profile?.name || a?.name).filter(Boolean).join(', ') || undefined
  } else {
    artist = d.ownerV2?.data?.name || d.owner?.name || undefined
  }

  let cover: string | undefined
  if (kind === 'album') {
    cover = pickBestImage(d.coverArt?.sources)
  } else {
    cover = pickBestImage(d.images?.items?.[0]?.sources)
    if (!cover && Array.isArray(d.attributes)) {
      const imgAttr = d.attributes.find((a: AnyObj) => a?.key === 'image_url')
      if (typeof imgAttr?.value === 'string') cover = imgAttr.value
    }
  }

  const yrRaw = d.date?.year ?? (typeof d.date?.isoString === 'string' ? Number(d.date.isoString.slice(0, 4)) : undefined)
  const year = typeof yrRaw === 'number' && Number.isFinite(yrRaw) && yrRaw > 1900 ? yrRaw : undefined
  const trackCount = Number(d.tracks?.totalCount ?? d.tracksV2?.totalCount ?? d.content?.totalCount ?? 0) || undefined

  return {
    id,
    provider: 'spotify',
    title,
    artist,
    cover,
    year,
    trackCount,
    kind
  }
}

export async function searchAlbums(query: string): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  const sv2 = await searchDesktopRaw(q, 20)
  const items: AnyObj[] = sv2?.albumsV2?.items || []
  const out: Album[] = []
  const seen = new Set<string>()
  for (const row of items) {
    const al = parseAlbumCard(row?.data || row, 'album')
    if (al && !seen.has(al.id)) {
      seen.add(al.id)
      out.push(al)
    }
  }
  return out
}

export async function searchPlaylists(query: string): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  const sv2 = await searchDesktopRaw(q, 20)
  const items: AnyObj[] = sv2?.playlists?.items || []
  const out: Album[] = []
  const seen = new Set<string>()
  for (const row of items) {
    const pl = parseAlbumCard(row?.data || row, 'playlist')
    if (pl && !seen.has(pl.id)) {
      seen.add(pl.id)
      out.push(pl)
    }
  }
  return out
}

async function fetchArtistOverview(artistId: string): Promise<AnyObj | null> {
  const bare = bareId(artistId)
  if (!bare) return null
  const json = await pathfinder('queryArtistOverview', {
    uri: `spotify:artist:${bare}`,
    locale: '',
    preReleaseV2: false,
    includeMusicVideoPreviews: false
  })
  return json?.data?.artistUnion || null
}

export async function artist(artistId: string): Promise<Artist | null> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return null
  const bare = bareId(au.uri || au.id || artistId)
  const name = String(au.profile?.name || '').trim()
  if (!bare || !name) return null
  return {
    id: `sp:${bare}`,
    name,
    provider: 'spotify',
    avatar: pickBestImage(au.visuals?.avatarImage?.sources) || pickBestImage(au.headerImage?.sources),
    followers: typeof au.stats?.followers === 'number' ? au.stats.followers : undefined,
    monthlyListeners:
      typeof au.stats?.monthlyListeners === 'number' ? au.stats.monthlyListeners : undefined
  }
}

export async function artistAlbums(artistId: string): Promise<Album[]> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return []
  const out: Album[] = []
  const seen = new Set<string>()
  const groups = [
    ...(au.discography?.albums?.items || []),
    ...(au.discography?.singles?.items || []),
    ...(au.discography?.compilations?.items || [])
  ]
  for (const g of groups) {
    const rels: AnyObj[] = g?.releases?.items || [g]
    for (const rel of rels) {
      const al = parseAlbumCard(rel, 'album')
      if (al && !seen.has(al.id)) {
        seen.add(al.id)
        out.push(al)
      }
    }
  }
  return out
}

export async function similarArtists(artistId: string): Promise<Artist[]> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return []
  const items: AnyObj[] = au.relatedContent?.relatedArtists?.items || []
  const out: Artist[] = []
  const seen = new Set<string>()
  for (const row of items) {
    const bare = bareId(row?.uri || row?.id)
    const name = String(row?.profile?.name || '').trim()
    if (!bare || !name || seen.has(bare)) continue
    seen.add(bare)
    out.push({
      id: `sp:${bare}`,
      name,
      provider: 'spotify',
      avatar: pickBestImage(row?.visuals?.avatarImage?.sources)
    })
  }
  return out
}

export function parseSpotifyPlaylistId(input: string): string {
  const raw = input.trim()
  if (!raw) return ''
  const uriMatch = raw.match(/spotify:playlist:([a-zA-Z0-9]+)/i)
  if (uriMatch) return uriMatch[1]
  const urlMatch = raw.match(/open\.spotify\.com\/(?:intl-[^/]+\/)?playlist\/([a-zA-Z0-9]+)/i)
  if (urlMatch) return urlMatch[1]
  if (/^[a-zA-Z0-9]{16,32}$/.test(raw)) return raw
  return ''
}

export async function fetchPublicPlaylist(
  input: string
): Promise<{ id: string; title: string; cover?: string; tracks: Track[] } | null> {
  const bare = parseSpotifyPlaylistId(input)
  if (!bare) return null

  const out: Track[] = []
  const seen = new Set<string>()
  let title = ''
  let cover: string | undefined

  for (let offset = 0; offset < 20000; ) {
    const json = await pathfinder('fetchPlaylist', {
      uri: `spotify:playlist:${bare}`,
      offset,
      limit: 100,
      enableWatchFeedEntrypoint: false,
      includeEpisodeContentRatingsV2: false
    })
    const pv2 = json?.data?.playlistV2
    if (!pv2) break
    if (!title) {
      title = String(pv2.name || '').trim()
    }
    if (!cover) {
      const imgList: AnyObj[] = pv2.images?.items || []
      for (const img of imgList) {
        const picked = pickBestImage(img?.sources)
        if (picked) {
          cover = picked
          break
        }
      }
    }
    const items: AnyObj[] = pv2?.content?.items || []
    for (const row of items) {
      const d = row?.itemV2?.data || row?.item?.data || row
      const tr = parseTrackNode(d)
      if (tr && !seen.has(tr.id)) {
        seen.add(tr.id)
        out.push(tr)
      }
    }
    const total = Number(pv2?.content?.totalCount || 0)
    if (items.length === 0 || items.length < 100 || (total > 0 && offset + items.length >= total)) break
    offset += items.length
  }

  if (!title && out.length === 0) return null
  return {
    id: bare,
    title: title || 'Spotify Playlist',
    cover: cover || out[0]?.artwork,
    tracks: out
  }
}

export async function albumTracks(albumId: string, kind: 'album' | 'playlist' = 'album'): Promise<Track[]> {
  const bare = bareId(albumId)
  if (!bare) return []

  if (kind === 'playlist') {
    const out: Track[] = []
    const seen = new Set<string>()
    for (let offset = 0; offset < 20000; ) {
      const json = await pathfinder('fetchPlaylist', {
        uri: `spotify:playlist:${bare}`,
        offset,
        limit: 100,
        enableWatchFeedEntrypoint: false,
        includeEpisodeContentRatingsV2: false
      })
      const pv2 = json?.data?.playlistV2
      const items: AnyObj[] = pv2?.content?.items || []
      for (const row of items) {
        const d = row?.itemV2?.data || row?.item?.data || row
        const tr = parseTrackNode(d)
        if (tr && !seen.has(tr.id)) {
          seen.add(tr.id)
          out.push(tr)
        }
      }
      const total = Number(pv2?.content?.totalCount || 0)
      if (items.length === 0 || items.length < 100 || (total > 0 && offset + items.length >= total)) break
      offset += items.length
    }
    return out
  }

  const json = await pathfinder('getAlbum', {
    uri: `spotify:album:${bare}`,
    locale: '',
    offset: 0,
    limit: 100
  })
  const au = json?.data?.albumUnion
  if (!au) return []
  const fallbackAlbum = {
    name: String(au.name || '').trim() || undefined,
    cover: pickBestImage(au.coverArt?.sources)
  }
  const items: AnyObj[] = au.tracksV2?.items || au.tracks?.items || []
  const out: Track[] = []
  const seen = new Set<string>()
  for (const row of items) {
    const tr = parseTrackNode(row?.track || row, fallbackAlbum)
    if (tr && !seen.has(tr.id)) {
      seen.add(tr.id)
      out.push(tr)
    }
  }
  return out
}

export async function artistTracks(artistId: string): Promise<Track[]> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return []
  const out: Track[] = []
  const seen = new Set<string>()

  const topItems: AnyObj[] = au.discography?.topTracks?.items || []
  for (const row of topItems) {
    const tr = parseTrackNode(row?.track || row)
    if (tr && !seen.has(tr.id)) {
      seen.add(tr.id)
      out.push(tr)
    }
  }

  // Enrich with tracks from the artist's albums/releases so the page is full-featured
  const albumGroups = [
    ...(au.discography?.albums?.items || []),
    ...(au.discography?.popularReleasesAlbums?.items || []),
    ...(au.discography?.singles?.items || [])
  ]
  const candidateIds: string[] = []
  const seenAlb = new Set<string>()
  for (const g of albumGroups) {
    const rels: AnyObj[] = g?.releases?.items || [g]
    for (const r of rels) {
      const aid = bareId(r?.uri || r?.id)
      if (aid && !seenAlb.has(aid)) {
        seenAlb.add(aid)
        candidateIds.push(aid)
        if (candidateIds.length >= 4) break
      }
    }
    if (candidateIds.length >= 4) break
  }

  if (candidateIds.length > 0) {
    const extra = await Promise.all(candidateIds.map((aid) => albumTracks(aid, 'album').catch(() => [])))
    for (const list of extra) {
      for (const tr of list) {
        if (!seen.has(tr.id)) {
          seen.add(tr.id)
          out.push(tr)
        }
      }
    }
  }
  return out
}

export async function trackArtist(trackId: string): Promise<Artist | null> {
  const bare = bareId(trackId)
  if (!bare) return null
  try {
    const json = await pathfinder('getTrack', { uri: `spotify:track:${bare}` })
    const tu = json?.data?.trackUnion
    const firstArtist = tu?.firstArtist?.items?.[0] || tu?.artists?.items?.[0]
    const aid = bareId(firstArtist?.uri || firstArtist?.id)
    if (aid) return artist(aid)
  } catch {
    /* ignore and fallback cleanly */
  }
  return null
}

export async function me(): Promise<Artist | null> {
  if (!(await isAuthed())) {
    cachedMe = null
    return null
  }
  if (cachedMe) return cachedMe

  try {
    const json = await pathfinder('profileAttributes', {})
    const p = json?.data?.me?.profile
    const name = String(p?.name || p?.username || '').trim()
    const id = bareId(p?.uri || p?.username) || 'me'
    if (name) {
      cachedMe = {
        id: `sp:${id}`,
        name,
        provider: 'spotify',
        avatar: pickBestImage(p?.avatar?.sources)
      }
      return cachedMe
    }
  } catch {
    /* fallback to web player API /v1/me or DOM session */
  }

  try {
    await ensureSessionContext()
    const ses = session.fromPartition(SP_PARTITION)
    const r = await ses.fetch('https://api.spotify.com/v1/me', {
      headers: { Authorization: authHeader, 'client-token': clientToken }
    })
    if (r.ok) {
      const d = (await r.json()) as AnyObj
      const name = String(d?.display_name || d?.id || '').trim()
      if (name) {
        cachedMe = {
          id: `sp:${d.id || 'me'}`,
          name,
          provider: 'spotify',
          avatar: pickBestImage(d?.images)
        }
        return cachedMe
      }
    }
  } catch {
    /* ignore */
  }

  return (await isAuthed())
    ? { id: 'sp:me', name: 'Spotify', provider: 'spotify' }
    : null
}

export async function login(): Promise<Artist | null> {
  installWebRequestHooks()
  const ses = session.fromPartition(SP_PARTITION)
  const ua = getCleanUa(ses)
  await ses.setUserAgent(ua)

  return new Promise((resolve) => {
    const authWin = new BrowserWindow({
      width: 500,
      height: 760,
      autoHideMenuBar: true,
      title: 'Spotify Sign In',
      webPreferences: {
        partition: SP_PARTITION,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    authWin.webContents.setUserAgent(ua)

    let done = false
    let timer: NodeJS.Timeout | null = null
    const finish = async (): Promise<void> => {
      if (done) return
      done = true
      if (timer) clearInterval(timer)
      authHeader = ''
      tokenExpiresAt = 0
      cachedMe = undefined
      if (!authWin.isDestroyed()) authWin.close()
      try {
        await ensureSessionContext(true)
        resolve(await me())
      } catch {
        resolve((await isAuthed()) ? { id: 'sp:me', name: 'Spotify', provider: 'spotify' } : null)
      }
    }

    timer = setInterval(async () => {
      if (done || authWin.isDestroyed()) return
      const url = authWin.webContents.getURL()
      if (url.startsWith('https://open.spotify.com') && (await isAuthed())) {
        // Brief pause so open.spotify.com finishes minting its logged-in Bearer token
        setTimeout(() => void finish(), 900)
      }
    }, 450)

    authWin.on('closed', () => {
      if (!done) {
        done = true
        if (timer) clearInterval(timer)
        cachedMe = undefined
        void me().then(resolve).catch(() => resolve(null))
      }
    })

    void authWin.loadURL(SP_LOGIN_URL, { userAgent: ua })
  })
}

export async function logout(): Promise<void> {
  cachedMe = null
  authHeader = ''
  clientToken = ''
  tokenExpiresAt = 0
  tokenForAuthed = false
  if (hiddenWin && !hiddenWin.isDestroyed()) {
    hiddenWin.destroy()
    hiddenWin = null
  }
  const ses = session.fromPartition(SP_PARTITION)
  await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers'] })
}

export async function myLikes(limit = 5000): Promise<Track[]> {
  if (!(await isAuthed())) return []
  const out: Track[] = []
  const seen = new Set<string>()

  try {
    for (let offset = 0; offset < limit; offset += 50) {
      const json = await pathfinder('fetchLibraryTracks', { offset, limit: 50 })
      const libTracks = json?.data?.me?.library?.tracks
      const items: AnyObj[] = libTracks?.items || []
      for (const row of items) {
        const rawD = row?.track?.data || row?.track?._data || row?.track || row?.item?.data || row
        const d =
          rawD && !rawD.uri && row?.track?._uri ? { ...rawD, uri: row.track._uri } : rawD
        const tr = parseTrackNode(d)
        if (tr && !seen.has(tr.id)) {
          seen.add(tr.id)
          out.push(tr)
        }
      }
      const total = Number(libTracks?.totalCount || 0)
      if (items.length < 50 || (total > 0 && offset + items.length >= total)) break
    }
    if (out.length > 0) return out
  } catch {
    /* fallback to Web API /v1/me/tracks below */
  }

  try {
    await ensureSessionContext()
    const ses = session.fromPartition(SP_PARTITION)
    for (let offset = 0; offset < limit; offset += 50) {
      const r = await ses.fetch(`https://api.spotify.com/v1/me/tracks?offset=${offset}&limit=50`, {
        headers: { Authorization: authHeader, 'client-token': clientToken }
      })
      if (!r.ok) break
      const d = (await r.json()) as AnyObj
      const items: AnyObj[] = d?.items || []
      for (const row of items) {
        const t = row?.track
        if (!t?.id || !t?.name) continue
        const artists = (t.artists || []).map((a: AnyObj) => ({
          id: a?.id ? `sp:${a.id}` : undefined,
          name: String(a?.name || '').trim()
        })).filter((a: AnyObj) => a.name)
        const unavail = t.is_playable === false || Boolean(t.restrictions?.reason) || Boolean(t.is_local)
        const tr: Track = {
          id: `sp:${t.id}`,
          providerId: 'spotify',
          uri: String(t.id),
          title: String(t.name),
          artist: artists.map((a: AnyObj) => a.name).join(', ') || undefined,
          artistId: artists[0]?.id,
          artists: artists.length ? artists : undefined,
          album: t.album?.name || undefined,
          durationSec: t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined,
          artwork: pickBestImage(t.album?.images),
          ...(t.explicit === true ? { explicit: true } : {}),
          ...(unavail ? { unavailable: true } : {})
        }
        if (!seen.has(tr.id)) {
          seen.add(tr.id)
          out.push(tr)
        }
      }
      if (!d?.next || items.length < 50) break
    }
  } catch {
    /* ignore */
  }

  return out
}

export async function myPlaylists(): Promise<Album[]> {
  if (!(await isAuthed())) return []
  const out: Album[] = []
  const seen = new Set<string>()
  try {
    const json = await pathfinder('libraryV3', {
      filters: ['Playlists'],
      order: null,
      textFilter: '',
      features: ['LIKED_SONGS', 'YOUR_EPISODES_V2'],
      limit: 50,
      offset: 0,
      flatten: true,
      expandedFolders: [],
      folderUri: null,
      includeFoldersWhenFlattening: true
    })
    const items: AnyObj[] = json?.data?.me?.libraryV3?.items || []
    for (const row of items) {
      const d = row?.item?.data || row?.item || row
      if (d?.__typename !== 'Playlist' && !String(d?.uri || '').includes(':playlist:')) continue
      const pl = parseAlbumCard(d, 'playlist')
      if (pl && !seen.has(pl.id)) {
        seen.add(pl.id)
        out.push(pl)
      }
    }
  } catch {
    /* ignore */
  }
  return out
}

export async function setLike(trackId: string, liked: boolean): Promise<boolean> {
  if (!(await isAuthed())) return false
  const bare = bareId(trackId)
  if (!bare) return false
  try {
    await pathfinder(liked ? 'addToLibrary' : 'removeFromLibrary', {
      uris: [`spotify:track:${bare}`]
    })
    return true
  } catch {
    return false
  }
}

export function dispose(): void {
  if (hiddenWin && !hiddenWin.isDestroyed()) {
    hiddenWin.destroy()
    hiddenWin = null
  }
}
