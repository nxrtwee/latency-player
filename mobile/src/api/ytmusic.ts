import type { Album, Artist, Track } from '@shared/types'
import { resolveYtmNativeStream } from './nativeAudio'
import { MOBILE_WEB_UA, netFetch, netFetchBytes } from './net'

const YTM_BASE = 'https://music.youtube.com/youtubei/v1'
const YT_PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'
const IOS_UA = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)'
const ANDROID_VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'

const WEB_REMIX_CLIENT = {
  clientName: 'WEB_REMIX',
  clientVersion: '1.20250908.01.00',
  hl: 'en',
  gl: 'US'
}

const ANDROID_VR_CLIENT = {
  clientName: 'ANDROID_VR',
  clientVersion: '1.60.19',
  deviceMake: 'Oculus',
  deviceModel: 'Quest 3',
  androidSdkVersion: 32,
  osName: 'Android',
  osVersion: '12L',
  hl: 'en',
  gl: 'US'
}

const IOS_CLIENT = {
  clientName: 'IOS',
  clientVersion: '20.10.4',
  deviceModel: 'iPhone16,2',
  osName: 'iPhone OS',
  osVersion: '18.1.0.22B83',
  hl: 'en',
  gl: 'US'
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>
interface YtmRun {
  text?: string
  navigationEndpoint?: {
    browseEndpoint?: {
      browseId?: string
      browseEndpointContextSupportedConfigs?: {
        browseEndpointContextMusicConfig?: { pageType?: string }
      }
    }
    watchEndpoint?: { videoId?: string; playlistId?: string }
  }
}

const SEARCH_PARAMS = {
  songs: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
  artists: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
  albums: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV',
  playlists: 'EgeKAQQoAEABagwQAxAEEAkQChAFEBU%3D'
}

const BAD_ARTIST_NAMES = new Set([
  'youtube music',
  'youtube',
  'song',
  'video',
  'single',
  'album',
  'ep',
  'playlist',
  'artist',
  'various artists',
  'песня',
  'видео',
  'сингл',
  'альбом',
  'плейлист',
  'исполнитель'
])

let cachedVisitorData: string | undefined

async function ytmPost(endpoint: string, body: Record<string, unknown>): Promise<AnyObj> {
  const res = await netFetch(`${YTM_BASE}/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'User-Agent': MOBILE_WEB_UA,
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '67',
      'X-YouTube-Client-Version': WEB_REMIX_CLIENT.clientVersion,
      Origin: 'https://music.youtube.com',
      Referer: 'https://music.youtube.com/'
    },
    body: JSON.stringify({ context: { client: WEB_REMIX_CLIENT }, ...body })
  })
  if (!res.ok) throw new Error(`YTM API error (${res.status})`)
  return (await res.json()) as AnyObj
}

function runsText(runs?: YtmRun[]): string {
  if (!Array.isArray(runs)) return ''
  return runs.map((r) => r?.text || '').join('').trim()
}

function cleanArtistName(raw: string): string {
  const s = (raw || '').trim()
  if (!s || BAD_ARTIST_NAMES.has(s.toLowerCase())) return ''
  return s
}

function parseDurationSec(raw: string): number | undefined {
  const m = (raw || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/)
  if (!m) return undefined
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

function parseCompactCount(raw: string): number | undefined {
  if (!raw) return undefined
  const m = raw.match(/(\d+(?:[.,]\d+)?)\s*([KMB]|тыс|млн|млрд)?/i)
  if (!m) return undefined
  let val = Number(m[1].replace(',', '.'))
  if (!Number.isFinite(val)) return undefined
  const unit = (m[2] || '').toLowerCase()
  if (unit === 'k' || unit === 'тыс') val *= 1e3
  else if (unit === 'm' || unit === 'млн') val *= 1e6
  else if (unit === 'b' || unit === 'млрд') val *= 1e9
  return Math.round(val)
}

function upgradeThumbUrl(url: string, target = 800): string {
  let u = url.startsWith('//') ? `https:${url}` : url
  if (u.includes('googleusercontent.com') || u.includes('ggpht.com')) {
    if (/=[whs]\d+/.test(u)) {
      u = u.replace(/=[whs]\d+[^&?\s]*/g, `=w${target}-h${target}-l90-rj`)
    }
    u = u.replace(/\/s\d+(?:-[^/]+)?\//g, `/s${target}/`)
  } else if (u.includes('ytimg.com/vi')) {
    u = u.replace(/\/(?:default|mqdefault|hqdefault)\.(?:jpg|webp)(?=$|\?)/i, '/sddefault.jpg')
  }
  return u
}

function bestThumb(thumbs?: { url?: string; width?: number; height?: number }[], target = 800): string | undefined {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return undefined
  const indexed = thumbs
    .map((t, idx) => ({ url: t?.url, score: (t?.width || 0) > 0 ? (t!.width as number) : idx + 1 }))
    .filter((x): x is { url: string; score: number } => Boolean(x.url))
  indexed.sort((a, b) => b.score - a.score)
  const u = indexed[0]?.url
  if (!u) return undefined
  return upgradeThumbUrl(u, target)
}

function isArtistBrowseId(id?: string, pageType?: string): boolean {
  if (pageType === 'MUSIC_PAGE_TYPE_ARTIST') return true
  if (!id) return false
  return id.startsWith('UC') || id.startsWith('MPLA')
}

function extractArtistsFromRuns(runs?: YtmRun[]): { id?: string; name: string }[] {
  if (!Array.isArray(runs) || runs.length === 0) return []
  const linked: { id?: string; name: string }[] = []
  const seen = new Set<string>()
  for (const r of runs) {
    const be = r.navigationEndpoint?.browseEndpoint
    const pt = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
    if (isArtistBrowseId(be?.browseId, pt)) {
      const name = cleanArtistName(r.text || '')
      if (name && !seen.has(`${be?.browseId}:${name.toLowerCase()}`)) {
        seen.add(`${be?.browseId}:${name.toLowerCase()}`)
        linked.push({ id: be?.browseId, name })
      }
    }
  }
  if (linked.length > 0) return linked
  const full = runsText(runs)
  for (const seg of full.split(/\s+•\s+/).map((s) => s.trim()).filter(Boolean)) {
    const lc = seg.toLowerCase()
    if (BAD_ARTIST_NAMES.has(lc) || /^\d{4}$/.test(lc) || /^(?:\d+:)?\d{1,2}:\d{2}$/.test(lc)) continue
    if (/\b(plays|views|monthly|audience|listeners|subscribers|просмот|прослуш|аудитор|подпис)\b/i.test(lc)) continue
    const parts = seg
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ',')
      .split(/[,&]/)
      .map((x) => cleanArtistName(x))
      .filter(Boolean)
    if (parts.length > 0) return parts.map((name) => ({ name }))
  }
  return []
}

function extractAlbumFromRuns(runs?: YtmRun[]): string | undefined {
  if (!Array.isArray(runs)) return undefined
  for (const r of runs) {
    const be = r.navigationEndpoint?.browseEndpoint
    const pt = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
    if (be?.browseId?.startsWith('MPREb_') || pt === 'MUSIC_PAGE_TYPE_ALBUM') {
      return (r.text || '').trim() || undefined
    }
  }
  return undefined
}

function extractDurationFromRuns(runs?: YtmRun[]): number | undefined {
  if (!Array.isArray(runs)) return undefined
  for (let i = runs.length - 1; i >= 0; i--) {
    const d = parseDurationSec(runs[i]?.text || '')
    if (d != null) return d
  }
  return undefined
}

function extractPlayCountFromRuns(runs?: YtmRun[]): number | undefined {
  const txt = runsText(runs)
  if (!/\b(plays|views|прослуш|просмот)/i.test(txt)) return undefined
  return parseCompactCount(txt)
}

function hasExplicitBadge(renderer: AnyObj): boolean {
  return (
    Array.isArray(renderer?.badges) &&
    renderer.badges.some(
      (b: AnyObj) => b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
    )
  )
}

function parseResponsiveTrack(
  renderer: AnyObj,
  fallbackArtists?: { id?: string; name: string }[],
  fallbackAlbum?: string,
  fallbackThumb?: string
): Track | null {
  if (!renderer) return null
  const videoId: string | undefined =
    renderer.playlistItemData?.videoId ||
    renderer.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    renderer.navigationEndpoint?.watchEndpoint?.videoId
  if (!videoId) return null

  const cols: AnyObj[] = renderer.flexColumns || []
  const colRuns = (i: number): YtmRun[] =>
    cols[i]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
  const title = runsText(colRuns(0))
  if (!title) return null

  let artists: { id?: string; name: string }[] = []
  let album = fallbackAlbum
  let durationSec: number | undefined
  let playCount: number | undefined
  for (let i = 1; i < cols.length; i++) {
    const r = colRuns(i)
    if (!r.length) continue
    if (artists.length === 0) artists = extractArtistsFromRuns(r)
    if (!album) album = extractAlbumFromRuns(r)
    if (durationSec == null) durationSec = extractDurationFromRuns(r)
    if (playCount == null) playCount = extractPlayCountFromRuns(r)
  }
  for (const fc of renderer.fixedColumns || []) {
    const r = fc?.musicResponsiveListItemFixedColumnRenderer?.text?.runs || []
    if (durationSec == null) durationSec = extractDurationFromRuns(r)
  }
  if (artists.length === 0 && fallbackArtists?.length) artists = fallbackArtists

  const thumbs =
    renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    renderer.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails
  const artwork = bestThumb(thumbs, 800) || (fallbackThumb ? upgradeThumbUrl(fallbackThumb, 800) : undefined) || `https://i.ytimg.com/vi/${videoId}/sddefault.jpg`

  return {
    id: `yt:${videoId}`,
    providerId: 'youtube',
    uri: videoId,
    title,
    artist: artists.map((a) => a.name).join(', ') || undefined,
    artistId: artists[0]?.id,
    artists: artists.length ? artists : undefined,
    album,
    durationSec,
    artwork,
    playCount,
    ...(hasExplicitBadge(renderer) ? { explicit: true } : {})
  }
}

function parsePanelTrack(renderer: AnyObj): Track | null {
  if (!renderer) return null
  const videoId: string | undefined =
    renderer.videoId || renderer.navigationEndpoint?.watchEndpoint?.videoId
  if (!videoId) return null
  const title = runsText(renderer.title?.runs)
  if (!title) return null
  const bylineRuns: YtmRun[] = renderer.longBylineText?.runs || renderer.shortBylineText?.runs || []
  const artists = extractArtistsFromRuns(bylineRuns)
  const album = extractAlbumFromRuns(bylineRuns)
  const durationSec = parseDurationSec(runsText(renderer.lengthText?.runs))
  const artwork = bestThumb(renderer.thumbnail?.thumbnails, 800) || `https://i.ytimg.com/vi/${videoId}/sddefault.jpg`

  return {
    id: `yt:${videoId}`,
    providerId: 'youtube',
    uri: videoId,
    title,
    artist: artists.map((a) => a.name).join(', ') || undefined,
    artistId: artists[0]?.id,
    artists: artists.length ? artists : undefined,
    album,
    durationSec,
    artwork,
    ...(hasExplicitBadge(renderer) ? { explicit: true } : {})
  }
}

function findSearchShelf(data: AnyObj): AnyObj[] {
  const tabs: AnyObj[] = data?.contents?.tabbedSearchResultsRenderer?.tabs || []
  const sections: AnyObj[] = tabs[0]?.tabRenderer?.content?.sectionListRenderer?.contents || []
  for (const s of sections) {
    const items = s.musicShelfRenderer?.contents
    if (Array.isArray(items) && items.length) return items
  }
  return []
}

export async function reachable(): Promise<boolean> {
  try {
    const res = await netFetch('https://music.youtube.com/', { headers: { 'User-Agent': MOBILE_WEB_UA } })
    return res.ok || res.status > 0
  } catch {
    return false
  }
}

export async function search(query: string, limit = 30): Promise<Track[]> {
  const q = query.trim()
  if (!q) return []
  const data = await ytmPost('search', { query: q, params: SEARCH_PARAMS.songs })
  return findSearchShelf(data)
    .map((it) => parseResponsiveTrack(it.musicResponsiveListItemRenderer))
    .filter((t): t is Track => t !== null)
    .slice(0, limit)
}

export async function searchArtists(query: string, limit = 10): Promise<Artist[]> {
  const q = query.trim()
  if (!q) return []
  const data = await ytmPost('search', { query: q, params: SEARCH_PARAMS.artists })
  const out: Artist[] = []
  for (const it of findSearchShelf(data)) {
    const r = it.musicResponsiveListItemRenderer
    const id: string | undefined = r?.navigationEndpoint?.browseEndpoint?.browseId
    if (!id) continue
    const cols: AnyObj[] = r.flexColumns || []
    const name = cleanArtistName(runsText(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs))
    if (!name) continue
    const sub = runsText(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs)
    out.push({
      id,
      name,
      provider: 'youtube',
      avatar: bestThumb(r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails, 400),
      monthlyListeners: /monthly|audience|слушат|аудитор/i.test(sub) ? parseCompactCount(sub) : undefined
    })
  }
  return out.slice(0, limit)
}

export async function searchAlbums(query: string, limit = 20): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  try {
    const data = await ytmPost('search', { query: q, params: SEARCH_PARAMS.albums })
    const out: Album[] = []
    for (const it of findSearchShelf(data)) {
      const r = it.musicResponsiveListItemRenderer
      const id: string | undefined = r?.navigationEndpoint?.browseEndpoint?.browseId
      if (!id) continue
      const cols: AnyObj[] = r.flexColumns || []
      const title = runsText(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs)
      if (!title) continue
      const subRuns: YtmRun[] = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
      const artists = extractArtistsFromRuns(subRuns)
      const ym = runsText(subRuns).match(/\b(19\d{2}|20\d{2})\b/)
      out.push({
        id,
        provider: 'youtube',
        kind: 'album',
        title,
        artist: artists.map((a) => a.name).join(', ') || undefined,
        cover: bestThumb(r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails, 544),
        year: ym ? Number(ym[1]) : undefined
      })
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

export async function searchPlaylists(query: string, limit = 20): Promise<Album[]> {
  const q = query.trim()
  if (!q) return []
  try {
    const data = await ytmPost('search', { query: q, params: SEARCH_PARAMS.playlists })
    const out: Album[] = []
    for (const it of findSearchShelf(data)) {
      const r = it.musicResponsiveListItemRenderer
      const id: string | undefined = r?.navigationEndpoint?.browseEndpoint?.browseId
      if (!id) continue
      const cols: AnyObj[] = r.flexColumns || []
      const title = runsText(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs)
      if (!title) continue
      const subRuns: YtmRun[] = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
      const artists = extractArtistsFromRuns(subRuns)
      out.push({
        id,
        provider: 'youtube',
        kind: 'playlist',
        title,
        artist: artists.map((a) => a.name).join(', ') || undefined,
        cover: bestThumb(r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails, 544)
      })
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

export async function getArtist(artistId: string): Promise<Artist | null> {
  try {
    const data = await ytmPost('browse', { browseId: artistId })
    const hdr = data?.header?.musicImmersiveHeaderRenderer || data?.header?.musicVisualHeaderRenderer
    const name = cleanArtistName(runsText(hdr?.title?.runs))
    if (!name) return null
    const avatar =
      bestThumb(hdr?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails, 544) ||
      bestThumb(hdr?.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails, 544)
    const subCount = parseCompactCount(runsText(hdr?.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText?.runs))
    const monthly = parseCompactCount(runsText(hdr?.monthlyListenerCount?.runs))
    return {
      id: artistId,
      name,
      provider: 'youtube',
      avatar,
      followers: subCount,
      monthlyListeners: monthly
    }
  } catch {
    return null
  }
}

export async function getTrackArtist(videoId: string): Promise<Artist | null> {
  const bare = videoId.replace(/^yt:/, '')
  if (!bare) return null
  try {
    const data = await ytmPost('next', { videoId: bare, isAudioOnly: true })
    const contents: AnyObj[] =
      data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
        ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer
        ?.content?.playlistPanelRenderer?.contents || []
    const panel = contents.find((c) => c.playlistPanelVideoRenderer)?.playlistPanelVideoRenderer
    const parsed = panel ? parsePanelTrack(panel) : null
    if (parsed?.artistId) return await getArtist(parsed.artistId)
    return parsed?.artist ? { id: '', name: parsed.artist, provider: 'youtube' } : null
  } catch {
    return null
  }
}

async function fetchArtistPlaylistShelf(
  browseId: string,
  params?: string,
  fallback?: { id?: string; name: string }[],
  limit = 150
): Promise<Track[]> {
  const pl = await ytmPost('browse', params ? { browseId, params } : { browseId })
  const out: Track[] = []
  const seen = new Set<string>()

  const collect = (items: AnyObj[]): void => {
    for (const it of items) {
      const t = parseResponsiveTrack(it.musicResponsiveListItemRenderer, fallback)
      if (t && !seen.has(t.id)) {
        seen.add(t.id)
        out.push(t)
      }
    }
  }

  const singleSec: AnyObj[] =
    pl?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || []
  const twoColSec: AnyObj[] =
    pl?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer
      ?.contents || []

  let shelf: AnyObj | undefined
  for (const ps of [...singleSec, ...twoColSec]) {
    if (ps.musicPlaylistShelfRenderer) {
      shelf = ps.musicPlaylistShelfRenderer
      break
    }
    if (ps.musicShelfRenderer) {
      shelf = ps.musicShelfRenderer
      break
    }
  }
  if (!shelf) return out
  collect(shelf.contents || [])

  let contToken: string | undefined =
    shelf.continuations?.[0]?.nextContinuationData?.continuation ||
    shelf.contents?.find((x: AnyObj) => x.continuationItemRenderer)?.continuationItemRenderer
      ?.continuationEndpoint?.continuationCommand?.token

  let pages = 0
  while (contToken && out.length < limit && pages < 4) {
    pages++
    try {
      const cdata = await ytmPost('browse', { continuation: contToken })
      const cShelf =
        cdata?.continuationContents?.musicPlaylistShelfContinuation ||
        cdata?.continuationContents?.musicShelfContinuation
      if (!cShelf?.contents?.length) break
      collect(cShelf.contents)
      contToken = cShelf.continuations?.[0]?.nextContinuationData?.continuation
    } catch {
      break
    }
  }
  return out.slice(0, limit)
}

async function enrichMissingDurations(tracks: Track[], artistId: string): Promise<Track[]> {
  if (!tracks.some((t) => !t.durationSec)) return tracks
  const durMap = new Map<string, number>()
  try {
    const albums = await getArtistAlbums(artistId, 4)
    const lists = await Promise.all(albums.slice(0, 3).map((al) => getAlbumTracks(al.id).catch(() => [])))
    for (const list of lists) {
      for (const t of list) {
        if (t.durationSec && t.durationSec > 0) durMap.set(t.uri, t.durationSec)
      }
    }
  } catch {
    /* ignore */
  }
  const missing = tracks.filter((t) => !t.durationSec && !durMap.has(t.uri)).slice(0, 5)
  if (missing.length > 0) {
    await Promise.all(
      missing.map(async (t) => {
        try {
          const d = await ytmPost('next', { videoId: t.uri, isAudioOnly: true })
          const contents: AnyObj[] =
            d?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
              ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer
              ?.content?.playlistPanelRenderer?.contents || []
          for (const item of contents) {
            const p = item.playlistPanelVideoRenderer
            if (p?.videoId === t.uri) {
              const sec = parseDurationSec(runsText(p.lengthText?.runs))
              if (sec && sec > 0) durMap.set(t.uri, sec)
            }
          }
        } catch {
          /* ignore */
        }
      })
    )
  }
  return tracks.map((t) => (!t.durationSec && durMap.has(t.uri) ? { ...t, durationSec: durMap.get(t.uri) } : t))
}

export async function getArtistTracks(artistId: string, limit = 150): Promise<Track[]> {
  try {
    const data = await ytmPost('browse', { browseId: artistId })
    const hdr = data?.header?.musicImmersiveHeaderRenderer || data?.header?.musicVisualHeaderRenderer
    const artistName = cleanArtistName(runsText(hdr?.title?.runs))
    const fallback = artistName ? [{ id: artistId, name: artistName }] : undefined
    const sections: AnyObj[] =
      data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
        ?.sectionListRenderer?.contents || []

    for (const s of sections) {
      const shelf = s.musicShelfRenderer
      const more =
        shelf?.bottomEndpoint?.browseEndpoint ||
        shelf?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint
      const browseAll = more?.browseId
      if (browseAll && (browseAll.startsWith('VL') || browseAll.startsWith('MPAD') || browseAll.startsWith('OLAK'))) {
        try {
          const full = await fetchArtistPlaylistShelf(browseAll, more?.params, fallback, limit)
          if (full.length > 0) return await enrichMissingDurations(full, artistId)
        } catch {
          /* fallback to inline shelf */
        }
      }
    }

    const out: Track[] = []
    for (const s of sections) {
      for (const it of s.musicShelfRenderer?.contents || []) {
        const t = parseResponsiveTrack(it.musicResponsiveListItemRenderer, fallback)
        if (t) out.push(t)
      }
    }
    return await enrichMissingDurations(out.slice(0, limit), artistId)
  } catch {
    return []
  }
}

export async function getSimilarArtists(artistId: string, limit = 12): Promise<Artist[]> {
  try {
    const data = await ytmPost('browse', { browseId: artistId })
    const sections: AnyObj[] =
      data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
        ?.sectionListRenderer?.contents || []
    const out: Artist[] = []
    for (const s of sections) {
      for (const it of s.musicCarouselShelfRenderer?.contents || []) {
        const r = it.musicTwoRowItemRenderer
        const be = r?.navigationEndpoint?.browseEndpoint
        const pt = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
        if (!isArtistBrowseId(be?.browseId, pt)) continue
        const name = cleanArtistName(runsText(r.title?.runs))
        if (!name || !be?.browseId) continue
        out.push({
          id: be.browseId,
          name,
          provider: 'youtube',
          avatar: bestThumb(r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails, 400)
        })
      }
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

export async function getArtistAlbums(artistId: string, limit = 30): Promise<Album[]> {
  try {
    const data = await ytmPost('browse', { browseId: artistId })
    const sections: AnyObj[] =
      data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
        ?.sectionListRenderer?.contents || []
    const out: Album[] = []
    const seen = new Set<string>()
    for (const s of sections) {
      for (const it of s.musicCarouselShelfRenderer?.contents || []) {
        const r = it.musicTwoRowItemRenderer
        const be = r?.navigationEndpoint?.browseEndpoint
        const bid = be?.browseId
        if (!bid || seen.has(bid)) continue
        const pt = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
        if (pt !== 'MUSIC_PAGE_TYPE_ALBUM' && !bid.startsWith('MPREb_')) continue
        seen.add(bid)
        const title = runsText(r.title?.runs)
        if (!title) continue
        const sub = runsText(r.subtitle?.runs)
        const ym = sub.match(/\b(19\d{2}|20\d{2})\b/)
        out.push({
          id: bid,
          provider: 'youtube',
          kind: 'album',
          title,
          artist: extractArtistsFromRuns(r.subtitle?.runs).map((a) => a.name).join(', ') || undefined,
          cover: bestThumb(r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails, 800),
          year: ym ? Number(ym[1]) : undefined
        })
      }
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

export async function getAlbumTracks(albumId: string): Promise<Track[]> {
  try {
    const browseId = albumId.startsWith('PL') && !albumId.startsWith('VL') ? `VL${albumId}` : albumId
    const data = await ytmPost('browse', { browseId })
    const hdr =
      data?.header?.musicDetailHeaderRenderer ||
      data?.header?.musicResponsiveHeaderRenderer
    const fallbackAlbum = runsText(hdr?.title?.runs) || undefined
    const fallbackThumb = bestThumb(
      hdr?.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
        hdr?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
      800
    )
    const fallbackArtists = extractArtistsFromRuns(hdr?.subtitle?.runs || hdr?.straplineTextOne?.runs)

    const out: Track[] = []
    const sections: AnyObj[] = [
      ...(data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents || []),
      ...(data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [])
    ]
    for (const s of sections) {
      for (const it of s.musicShelfRenderer?.contents || s.musicPlaylistShelfRenderer?.contents || []) {
        const t = parseResponsiveTrack(it.musicResponsiveListItemRenderer, fallbackArtists, fallbackAlbum, fallbackThumb)
        if (t) out.push(t)
      }
    }
    return out
  } catch {
    return []
  }
}

export async function relatedTracks(videoId: string, limit = 30): Promise<Track[]> {
  const bare = videoId.replace(/^yt:/, '')
  if (!bare) return []
  const data = await ytmPost('next', { videoId: bare, playlistId: `RDAMVM${bare}`, isAudioOnly: true })
  const contents: AnyObj[] =
    data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
      ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer
      ?.content?.playlistPanelRenderer?.contents || []
  const out: Track[] = []
  const seen = new Set<string>([`yt:${bare}`])
  for (const item of contents) {
    const t = parsePanelTrack(item.playlistPanelVideoRenderer)
    if (t && !seen.has(t.id)) {
      seen.add(t.id)
      out.push(t)
    }
  }
  return out.slice(0, limit)
}

export async function getArtistRadio(artistId: string, limit = 30): Promise<Track[]> {
  const tracks = await getArtistTracks(artistId, 10)
  const seed = tracks[0]
  if (!seed) return []
  const rel = await relatedTracks(seed.uri, limit)
  return [seed, ...rel.filter((t) => t.id !== seed.id)].slice(0, limit)
}

async function getVisitorData(): Promise<string | undefined> {
  if (cachedVisitorData) return cachedVisitorData
  try {
    const res = await netFetch('https://music.youtube.com/', { headers: { 'User-Agent': MOBILE_WEB_UA } })
    const html = await res.text()
    const m = html.match(/"VISITOR_DATA":"([^"]+)"/)
    if (m?.[1]) cachedVisitorData = m[1]
  } catch {
    /* ignore */
  }
  return cachedVisitorData
}

const STREAM_CHUNK_BYTES = 1048575 // YT IOS client permits bytes=0-1048575 cleanly without PO token
const VR_MAX_BYTES = 10 * 1024 * 1024 // Cap full-track fetch so base64 bridge stay fast

const DIRECT_CLIENTS = [
  {
    name: 'ANDROID_VR',
    client: ANDROID_VR_CLIENT,
    clientHeaderId: '28',
    ua: ANDROID_VR_UA,
    maxBytes: VR_MAX_BYTES
  },
  {
    name: 'IOS',
    client: IOS_CLIENT,
    clientHeaderId: '5',
    ua: IOS_UA,
    maxBytes: STREAM_CHUNK_BYTES
  }
] as const

/**
 * Resolve & fetch playable MP4 (`itag=140`) bytes via InnerTube direct clients
 * (`ANDROID_VR` first to avoid IOS bot checks, then `IOS`).
 */
export async function resolveIosAudioBytes(videoId: string): Promise<{
  bytes: Uint8Array
  mime: string
  loudnessLufs?: number
}> {
  const bare = videoId.replace(/^yt:/, '')
  let lastErr: Error = new Error('No playable YouTube audio format')

  for (const cfg of DIRECT_CLIENTS) {
    try {
      const res = await netFetch(YT_PLAYER_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': cfg.ua,
          'X-YouTube-Client-Name': cfg.clientHeaderId,
          'X-YouTube-Client-Version': cfg.client.clientVersion
        },
        body: JSON.stringify({
          context: { client: cfg.client },
          videoId: bare,
          contentCheckOk: true,
          racyCheckOk: true
        })
      })
      if (!res.ok) {
        lastErr = new Error(`YTM player failed (${cfg.name} ${res.status})`)
        continue
      }
      const data = (await res.json()) as AnyObj
      const formats: AnyObj[] = data?.streamingData?.adaptiveFormats || []
      const audio = formats.filter(
        (f) => typeof f.url === 'string' && String(f.mimeType || '').startsWith('audio/')
      )
      const chosen =
        audio.find((f) => f.itag === 140) ||
        audio.find((f) => String(f.mimeType).includes('audio/mp4')) ||
        audio[0]
      if (!chosen?.url) {
        lastErr = new Error(data?.playabilityStatus?.reason || 'No playable YouTube audio format')
        continue
      }

      const totalLen = Number(chosen.contentLength || 0) || STREAM_CHUNK_BYTES + 1
      const endByte = Math.min(totalLen - 1, cfg.maxBytes)
      const chunk = await netFetchBytes(chosen.url as string, {
        'User-Agent': cfg.ua,
        Range: `bytes=0-${endByte}`
      })
      if ((chunk.status !== 200 && chunk.status !== 206) || chunk.bytes.byteLength === 0) {
        lastErr = new Error(`YouTube stream blocked (${cfg.name} ${chunk.status})`)
        continue
      }
      const lufs = data?.playerConfig?.audioConfig?.trackAbsoluteLoudnessLkfs
      const loudnessLufs = typeof lufs === 'number' && Number.isFinite(lufs) ? lufs : undefined
      return {
        bytes: chunk.bytes,
        mime: String(chosen.mimeType || 'audio/mp4').split(';')[0] || 'audio/mp4',
        loudnessLufs
      }
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw lastErr
}

const blobCache = new Map<string, { url: string; loudnessLufs?: number }>()

export async function resolveStream(videoId: string): Promise<{ url: string; loudnessLufs?: number }> {
  const bare = videoId.replace(/^yt:/, '')
  const cached = blobCache.get(bare)
  if (cached) return cached

  // On iOS native, resolve via ephemeral cookie-free URLSession straight to a temp file.
  const nativeRes = await resolveYtmNativeStream(bare)
  if (nativeRes?.tempUrl) {
    return { url: nativeRes.tempUrl, loudnessLufs: nativeRes.loudnessLufs }
  }
  if (nativeRes?.error) {
    throw new Error(nativeRes.error)
  }

  const { bytes, mime, loudnessLufs } = await resolveIosAudioBytes(bare)
  const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: mime }))
  if (blobCache.size >= 8) {
    const oldest = blobCache.keys().next().value
    if (oldest) {
      const old = blobCache.get(oldest)
      if (old) URL.revokeObjectURL(old.url)
      blobCache.delete(oldest)
    }
  }
  const out = { url, loudnessLufs }
  blobCache.set(bare, out)
  return out
}
