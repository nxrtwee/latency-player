import type { Album, Artist, Track } from '@shared/types'
import {
  hydrateAuthBackup,
  readCachedMe,
  readStoredToken,
  saveCachedMe,
  saveStoredToken
} from './authCache'
import { MOBILE_WEB_UA, netFetch } from './net'
import { hasNativeAuth, openNativeAuth } from './nativeAudio'
import { requestToken } from './tokenRequest'

const PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v2/query'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>

// Persisted-query hashes + TOTP fallback synced from open.spotify.com bundles.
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

let totpSecret = ',7/*F("rLJ2oxaKL^f+E1xvP@N'
let totpVersion = 61
let totpScraped = false

let spDcCookie: string = readStoredToken('sp') || ''

let authHeader = ''
let clientToken = ''
let appVersion = '1.2.50.0'
let tokenExpiresAt = 0
let tokenForAuthed = false
let ctxPromise: Promise<void> | null = null
let cachedMe: Artist | null | undefined = undefined
let lastAuthRejected = false

export async function ensureHydrated(): Promise<void> {
  await hydrateAuthBackup()
  if (!spDcCookie) spDcCookie = readStoredToken('sp') || ''
}

function setSpDc(raw: string): void {
  let clean = (raw || '').trim()
  const m = clean.match(/(?:^|;\s*)sp_dc=([^;\s]+)/)
  if (m) clean = m[1]
  spDcCookie = clean
  cachedMe = undefined
  authHeader = ''
  tokenExpiresAt = 0
  lastAuthRejected = false
  saveStoredToken('sp', clean || null)
}

export async function isAuthed(): Promise<boolean> {
  await ensureHydrated()
  return spDcCookie.length > 10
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

async function computeTotp(secretStr: string, timestampMs: number): Promise<string> {
  const digits = secretStr
    .split('')
    .map((c, i) => String(c.charCodeAt(0) ^ ((i % 33) + 9)))
    .join('')
  const keyBytes = new TextEncoder().encode(digits)
  const counter = BigInt(Math.floor(timestampMs / 30000))
  const buf = new ArrayBuffer(8)
  new DataView(buf).setBigUint64(0, counter, false)
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  )
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, buf))
  const off = sig[sig.length - 1] & 0x0f
  const bin =
    ((sig[off] & 0x7f) << 24) |
    (sig[off + 1] << 16) |
    (sig[off + 2] << 8) |
    sig[off + 3]
  return String(bin % 1000000).padStart(6, '0')
}

async function refreshBundleMeta(): Promise<void> {
  try {
    const res = await netFetch('https://open.spotify.com/', { headers: { 'User-Agent': MOBILE_WEB_UA } })
    if (!res.ok) return
    const html = await res.text()
    const jsUrls = [...html.matchAll(/https:\/\/open\.spotifycdn\.com\/cdn\/build\/web-player\/web-player\.[^"']+\.js/g)].map(
      (m) => m[0]
    )
    for (const u of jsUrls.slice(0, 2)) {
      const js = await (await netFetch(u, { headers: { 'User-Agent': MOBILE_WEB_UA } })).text()
      const tm = js.match(/\{secret:(['"])([^'"]+)\1\s*,\s*version:(\d+)\}/)
      if (tm?.[2] && tm?.[3]) {
        totpSecret = tm[2].replace(/\\\\/g, '\\')
        totpVersion = Number(tm[3])
      }
      for (const op of Object.keys(HASHES)) {
        const re = new RegExp(`["']${op}["'][^"']{0,40}["'](?:query|mutation)["']\\s*,\\s*["']([a-f0-9]{64})["']`)
        const hm = js.match(re)
        if (hm?.[1]) HASHES[op] = hm[1]
      }
    }
    totpScraped = true
  } catch {
    /* keep known defaults */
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
          if (!totpScraped) await refreshBundleMeta()
        }

        const headers: Record<string, string> = { 'User-Agent': MOBILE_WEB_UA }
        if (spDcCookie) headers.Cookie = `sp_dc=${spDcCookie}`

        let srvMs = Date.now()
        try {
          const sr = await netFetch('https://open.spotify.com/api/server-time', { headers })
          if (sr.ok) {
            const sj = (await sr.json()) as { serverTime?: number }
            if (sj?.serverTime) srvMs = Number(sj.serverTime) * 1000
          }
        } catch {
          /* local clock */
        }

        const mint = async (): Promise<{ accessToken?: string; clientId?: string; accessTokenExpirationTimestampMs?: number }> => {
          const [t1, t2] = await Promise.all([
            computeTotp(totpSecret, Date.now()),
            computeTotp(totpSecret, srvMs)
          ])
          const r = await netFetch(
            `https://open.spotify.com/api/token?reason=init&productType=web-player&totp=${t1}&totpServer=${t2}&totpVer=${totpVersion}`,
            { headers }
          )
          if (!r.ok) return {}
          return (await r.json()) as {
            accessToken?: string
            clientId?: string
            accessTokenExpirationTimestampMs?: number
          }
        }

        let tok = await mint()
        if (!tok.accessToken && !totpScraped) {
          await refreshBundleMeta()
          tok = await mint()
        }
        if (!tok.accessToken || !tok.clientId) return

        authHeader = `Bearer ${tok.accessToken}`
        tokenExpiresAt = tok.accessTokenExpirationTimestampMs || Date.now() + 45 * 60 * 1000

        const ctRes = await netFetch('https://clienttoken.spotify.com/v1/clienttoken', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            client_data: {
              client_version: appVersion,
              client_id: tok.clientId,
              js_sdk_data: {
                device_brand: 'unknown',
                device_model: 'unknown',
                os: 'windows',
                os_version: 'NT 10.0',
                device_id: '00000000000000000000000000000000',
                device_type: 'computer'
              }
            }
          })
        })
        if (ctRes.ok) {
          const ct = (await ctRes.json()) as { granted_token?: { token?: string } }
          if (ct?.granted_token?.token) clientToken = ct.granted_token.token
        }
        tokenForAuthed = authed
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
  await ensureSessionContext(attempt === 1)
  if (!authHeader || !clientToken) throw new Error('Spotify session unavailable')
  const hash = HASHES[operationName]
  if (!hash) throw new Error(`Unknown Spotify op: ${operationName}`)

  const res = await netFetch(PATHFINDER_URL, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'client-token': clientToken,
      'Content-Type': 'application/json',
      'app-platform': 'WebPlayer',
      'spotify-app-version': appVersion,
      Origin: 'https://open.spotify.com',
      Referer: 'https://open.spotify.com/',
      'User-Agent': MOBILE_WEB_UA
    },
    body: JSON.stringify({
      variables,
      operationName,
      extensions: { persistedQuery: { version: 1, sha256Hash: hash } }
    })
  })

  if (res.status === 401 && attempt < 2) {
    authHeader = ''
    tokenExpiresAt = 0
    return pathfinder(operationName, variables, attempt + 1)
  }
  if (!res.ok) throw new Error(`Spotify Pathfinder failed (${res.status})`)
  const json = (await res.json()) as AnyObj
  if (json?.errors?.length && attempt === 0) {
    const msg = String(json.errors[0]?.message || '')
    if (/PersistedQueryNotFound|hash/i.test(msg)) {
      await refreshBundleMeta()
      return pathfinder(operationName, variables, attempt + 1)
    }
  }
  return json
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

  for (const oa of d.otherArtists?.items || []) {
    const nm = String(oa?.profile?.name || oa?.name || '').trim()
    const aid = bareId(oa?.uri || oa?.id)
    if (nm && !artists.some((x) => x.name.toLowerCase() === nm.toLowerCase())) {
      artists.push({ id: aid ? `sp:${aid}` : undefined, name: nm })
    }
  }

  const durMs = Number(d.duration?.totalMilliseconds ?? d.trackDuration?.totalMilliseconds ?? 0)
  const durationSec = durMs > 0 && Number.isFinite(durMs) ? Math.round(durMs / 1000) : undefined
  const cover =
    pickBestImage(d.albumOfTrack?.coverArt?.sources) ||
    pickBestImage(d.coverArt?.sources) ||
    fallbackAlbum?.cover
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
  const pcRaw = d.playcount ?? d.playCount
  const playCount = pcRaw != null && Number.isFinite(Number(pcRaw)) ? Number(pcRaw) : undefined

  return {
    id: `sp:${id}`,
    providerId: 'spotify',
    uri: id,
    title,
    artist: artists.map((a) => a.name).join(', ') || undefined,
    artistId: artists[0]?.id,
    artists: artists.length ? artists : undefined,
    album: d.albumOfTrack?.name || fallbackAlbum?.name || undefined,
    durationSec,
    artwork: cover,
    playCount,
    ...(explicit ? { explicit: true } : {}),
    ...(unavail ? { unavailable: true } : {})
  }
}

export async function reachable(): Promise<boolean> {
  try {
    const r = await netFetch('https://open.spotify.com/', { headers: { 'User-Agent': MOBILE_WEB_UA } })
    return r.ok || r.status > 0
  } catch {
    return false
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
  const out: Track[] = []
  const seen = new Set<string>()
  for (const row of sv2?.tracksV2?.items || []) {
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
  const out: Artist[] = []
  const seen = new Set<string>()
  for (const row of sv2?.artists?.items || []) {
    const d = row?.data || row
    const id = bareId(d?.uri || d?.id)
    const name = String(d?.profile?.name || '').trim()
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    out.push({
      id: `sp:${id}`,
      name,
      provider: 'spotify',
      avatar: pickBestImage(d?.visuals?.avatarImage?.sources)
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
  const artists = (d.artists?.items || [])
    .map((a: AnyObj) => String(a?.profile?.name || a?.name || '').trim())
    .filter(Boolean)
  return {
    id: `sp:${id}`,
    provider: 'spotify',
    kind,
    title,
    artist: artists.join(', ') || String(d.ownerV2?.data?.name || '').trim() || undefined,
    cover: pickBestImage(d.coverArt?.sources || d.images?.items?.[0]?.sources),
    year: Number(d.date?.year) || undefined
  }
}

export async function searchAlbums(query: string): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  const sv2 = await searchDesktopRaw(q, 18)
  return (sv2?.albumsV2?.items || [])
    .map((r: AnyObj) => parseAlbumCard(r?.data || r, 'album'))
    .filter((x: Album | null): x is Album => x !== null)
}

export async function searchPlaylists(query: string): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  const sv2 = await searchDesktopRaw(q, 18)
  return (sv2?.playlists?.items || [])
    .map((r: AnyObj) => parseAlbumCard(r?.data || r, 'playlist'))
    .filter((x: Album | null): x is Album => x !== null)
}

async function fetchArtistOverview(artistId: string): Promise<AnyObj | null> {
  const bare = bareId(artistId)
  if (!bare) return null
  const json = await pathfinder('queryArtistOverview', {
    uri: `spotify:artist:${bare}`,
    locale: '',
    includePrerelease: true
  })
  return json?.data?.artistUnion || null
}

export async function artist(artistId: string): Promise<Artist | null> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return null
  const id = bareId(au.uri) || bareId(artistId)
  return {
    id: `sp:${id}`,
    name: String(au.profile?.name || 'Spotify Artist').trim(),
    provider: 'spotify',
    avatar:
      pickBestImage(au.visuals?.avatarImage?.sources) ||
      pickBestImage(au.visualIdentity?.wideFullBleedImage?.sources),
    followers: typeof au.stats?.followers === 'number' ? au.stats.followers : undefined,
    monthlyListeners: typeof au.stats?.monthlyListeners === 'number' ? au.stats.monthlyListeners : undefined
  }
}

export async function trackArtist(trackId: string): Promise<Artist | null> {
  const bare = bareId(trackId)
  if (!bare) return null
  try {
    const json = await pathfinder('getTrack', { uri: `spotify:track:${bare}` })
    const tu = json?.data?.trackUnion
    const first = tu?.firstArtist?.items?.[0] || tu?.artists?.items?.[0]
    const aid = bareId(first?.uri)
    if (aid) return await artist(aid)
  } catch {
    /* ignore */
  }
  return null
}

export async function artistTracks(artistId: string): Promise<Track[]> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return []
  const out: Track[] = []
  const seen = new Set<string>()
  for (const row of au.discography?.topTracks?.items || []) {
    const tr = parseTrackNode(row?.track || row)
    if (tr && !seen.has(tr.id)) {
      seen.add(tr.id)
      out.push(tr)
    }
  }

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

export async function similarArtists(artistId: string): Promise<Artist[]> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return []
  const out: Artist[] = []
  for (const row of au.relatedContent?.relatedArtists?.items || []) {
    const id = bareId(row?.uri || row?.id)
    const name = String(row?.profile?.name || '').trim()
    if (!id || !name) continue
    out.push({
      id: `sp:${id}`,
      name,
      provider: 'spotify',
      avatar: pickBestImage(row?.visuals?.avatarImage?.sources)
    })
  }
  return out
}

export async function artistAlbums(artistId: string): Promise<Album[]> {
  const au = await fetchArtistOverview(artistId)
  if (!au) return []
  const artistName = String(au.profile?.name || '').trim() || undefined
  const items: AnyObj[] = [
    ...(au.discography?.albums?.items || []),
    ...(au.discography?.singles?.items || []),
    ...(au.discography?.popularReleasesAlbums?.items || [])
  ]
  const out: Album[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const rel = item?.releases?.items?.[0] || item
    const al = parseAlbumCard({ ...rel, artists: rel.artists || { items: [{ profile: { name: artistName } }] } }, 'album')
    if (al && !seen.has(al.id)) {
      seen.add(al.id)
      out.push(al)
    }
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
    if (!title) title = String(pv2.name || '').trim()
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
  const fallbackAlbum = { name: String(au.name || '').trim() || undefined, cover: pickBestImage(au.coverArt?.sources) }
  const out: Track[] = []
  const seen = new Set<string>()
  for (const row of au.tracksV2?.items || au.tracks?.items || []) {
    const tr = parseTrackNode(row?.track || row, fallbackAlbum)
    if (tr && !seen.has(tr.id)) {
      seen.add(tr.id)
      out.push(tr)
    }
  }
  return out
}

export async function me(liveOnly = false): Promise<Artist | null> {
  if (!(await isAuthed())) return null
  if (!liveOnly && cachedMe) return cachedMe
  lastAuthRejected = false
  const fallback = (): Artist | null =>
    liveOnly
      ? readCachedMe('sp')
      : readCachedMe('sp') || { id: 'sp:me', name: 'Spotify', provider: 'spotify' }
  try {
    const json = await pathfinder('profileAttributes', {})
    const p = json?.data?.me?.profile
    if (p?.username || p?.name) {
      cachedMe = {
        id: `sp:${p.username || 'me'}`,
        name: String(p.name || p.username || 'Spotify user'),
        provider: 'spotify',
        avatar: pickBestImage(p.avatar?.sources)
      }
      saveCachedMe('sp', cachedMe)
      return cachedMe
    }
    if (json?.data && json.data.me === null) {
      lastAuthRejected = true
      setSpDc('')
      return null
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/\b401\b|\b403\b/.test(msg)) {
      lastAuthRejected = true
      setSpDc('')
      return null
    }
  }
  return fallback()
}

export async function login(): Promise<Artist | null> {
  if (await isAuthed()) {
    const known = await me(true)
    if (known) return known
    if (!lastAuthRejected) return readCachedMe('sp')
    setSpDc('')
  }
  if (hasNativeAuth()) {
    let verified: Artist | null = null
    await openNativeAuth('spotify', async (token) => {
      setSpDc(token)
      const user = await me(true)
      if (user) {
        verified = user
        return true
      }
      setSpDc('')
      return false
    })
    return verified
  }
  let verified: Artist | null = null
  await requestToken('sp', async (raw) => {
    setSpDc(raw)
    const user = await me(true)
    if (user) {
      verified = user
      return true
    }
    setSpDc('')
    return false
  })
  return verified
}

export async function logout(): Promise<void> {
  setSpDc('')
}

export async function myLikes(limit = 5000): Promise<Track[]> {
  if (!(await isAuthed())) return []
  const out: Track[] = []
  const seen = new Set<string>()
  for (let offset = 0; offset < limit; offset += 50) {
    const json = await pathfinder('fetchLibraryTracks', { offset, limit: 50 })
    const libTracks = json?.data?.me?.library?.tracks
    const items: AnyObj[] = libTracks?.items || []
    for (const row of items) {
      const rawD = row?.track?.data || row?.track?._data || row?.track || row?.item?.data || row
      const d = rawD && !rawD.uri && row?.track?._uri ? { ...rawD, uri: row.track._uri } : rawD
      const tr = parseTrackNode(d)
      if (tr && !seen.has(tr.id)) {
        seen.add(tr.id)
        out.push(tr)
      }
    }
    const total = Number(libTracks?.totalCount || 0)
    if (items.length < 50 || (total > 0 && offset + items.length >= total)) break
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
      libraryItemUris: [`spotify:track:${bare}`]
    })
    return true
  } catch {
    return false
  }
}
