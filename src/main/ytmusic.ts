import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, app, net, session } from 'electron'
import { Innertube, Platform, UniversalCache } from 'youtubei.js'
import { SabrStream } from 'googlevideo/sabr-stream'
import { EnabledTrackTypes, buildSabrFormat } from 'googlevideo/utils'
import type { FormatStream } from 'googlevideo/shared-types'
import type { Album, Artist, Track } from '../shared/types'
import { foreignFetch as fetch } from './routing'

// YouTube Music InnerTube backend — browse/search/radio via music.youtube.com
// plus optional Google/YTM session auth (`persist:ytmauth`) and 3-tier audio stream
// resolution (verified direct HTTP -> youtubei.js/SABR -> reusable hidden embed).

const YTM_PARTITION = 'persist:ytmauth'
const YTM_LOGIN_URL = 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com%2F'

const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.191 Safari/537.36'

function getCleanWebUa(ses = session.defaultSession): string {
  const ua = ses.getUserAgent()
  return ua ? ua.replace(/\s*Electron\/[^\s]+/, '') : WEB_UA
}
export const IOS_UA =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)'
export const ANDROID_VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'

const YTM_BASE = 'https://music.youtube.com/youtubei/v1'
const YT_PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'

const WEB_REMIX_CLIENT = {
  clientName: 'WEB_REMIX',
  clientVersion: '1.20250908.01.00',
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

let evalReady = false
function ensureEvalShim(): void {
  if (evalReady) return
  evalReady = true
  Platform.shim.eval = async (data, env) => {
    const properties: string[] = []
    if (env.n) properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`)
    if (env.sig) properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`)
    const code = `${data.output}\nreturn { ${properties.join(', ')} }`
    return new Function(code)()
  }
}

interface AuthSnapshot {
  cookieHeader: string
  sapisid?: string
}

async function getYtmAuthSnapshot(): Promise<AuthSnapshot> {
  try {
    const ses = session.fromPartition(YTM_PARTITION)
    const [ytCookies, ytmCookies] = await Promise.all([
      ses.cookies.get({ domain: 'youtube.com' }),
      ses.cookies.get({ domain: 'music.youtube.com' })
    ])
    const merged = new Map<string, string>()
    for (const c of [...ytCookies, ...ytmCookies]) {
      merged.set(c.name, c.value)
    }
    const cookieHeader = [...merged.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
    const sapisid =
      merged.get('__Secure-3PAPISID') || merged.get('SAPISID') || merged.get('__Secure-1PAPISID')
    return { cookieHeader, sapisid }
  } catch {
    return { cookieHeader: '' }
  }
}

function buildSapisidHash(sapisid: string, origin = 'https://music.youtube.com'): string {
  const ts = Math.floor(Date.now() / 1000)
  const digest = createHash('sha1').update(`${ts} ${sapisid} ${origin}`).digest('hex')
  return `SAPISIDHASH ${ts}_${digest}`
}

async function getAuthHeaders(origin = 'https://music.youtube.com'): Promise<Record<string, string>> {
  const { cookieHeader, sapisid } = await getYtmAuthSnapshot()
  const h: Record<string, string> = {}
  if (cookieHeader) h.Cookie = cookieHeader
  if (sapisid) {
    h.Authorization = buildSapisidHash(sapisid, origin)
    h['X-Origin'] = origin
    h['X-Goog-AuthUser'] = '0'
  }
  return h
}

export async function hasAccount(): Promise<boolean> {
  const snap = await getYtmAuthSnapshot()
  return Boolean(snap.sapisid)
}

export async function getUserInfo(): Promise<Artist | null> {
  if (!(await hasAccount())) return null
  try {
    const data = await ytmPost('account/account_menu', {})
    const sections = JSON.stringify(data)
    const hdr =
      data?.actions?.[0]?.openPopupAction?.popup?.multiPageMenuRenderer?.header
        ?.activeAccountHeaderRenderer
    const name = runsText(hdr?.accountName?.runs)
    const avatar = bestThumb(hdr?.accountPhoto?.thumbnails, 240)
    if (name) {
      return { id: 'ytm-me', name, provider: 'youtube', avatar }
    }
    if (sections.includes('activeAccountHeaderRenderer')) {
      return { id: 'ytm-me', name: 'YouTube Music', provider: 'youtube' }
    }
  } catch {
    /* fallback below */
  }
  return (await hasAccount()) ? { id: 'ytm-me', name: 'YouTube Music', provider: 'youtube' } : null
}

export async function login(): Promise<Artist | null> {
  const ses = session.fromPartition(YTM_PARTITION)
  return new Promise((resolve) => {
    const authWin = new BrowserWindow({
      width: 520,
      height: 740,
      title: 'Sign in to YouTube Music',
      autoHideMenuBar: true,
      webPreferences: {
        partition: YTM_PARTITION,
        nodeIntegration: false,
        contextIsolation: true
      }
    })
    let done = false
    let pollTimer: NodeJS.Timeout | null = null
    const finish = (artist: Artist | null): void => {
      if (done) return
      done = true
      if (pollTimer) clearInterval(pollTimer)
      cachedInnertube = null
      resolve(artist)
      if (!authWin.isDestroyed()) authWin.close()
    }

    const checkSignedIn = async (): Promise<void> => {
      if (done) return
      const url = authWin.isDestroyed() ? '' : authWin.webContents.getURL()
      if (!url.startsWith('https://music.youtube.com')) return
      if (await hasAccount()) {
        const me = await getUserInfo().catch(() => null)
        finish(me || { id: 'ytm-me', name: 'YouTube Music', provider: 'youtube' })
      }
    }

    authWin.webContents.on('did-navigate', () => void checkSignedIn())
    authWin.webContents.on('did-finish-load', () => void checkSignedIn())
    pollTimer = setInterval(() => void checkSignedIn(), 800)

    authWin.on('closed', () => {
      if (!done) {
        done = true
        if (pollTimer) clearInterval(pollTimer)
        resolve(null)
      }
    })
    const ua = getCleanWebUa(ses)
    void ses.setUserAgent(ua)
    void authWin.loadURL(YTM_LOGIN_URL, { userAgent: ua })
  })
}

export async function logout(): Promise<void> {
  cachedInnertube = null
  const ses = session.fromPartition(YTM_PARTITION)
  await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers'] })
  dispose()
}

const SEARCH_PARAMS = {
  songs: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
  videos: 'EgWKAQIQAWoMEAMQBBAJEAoQBRAV',
  artists: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
  albums: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV',
  playlists: 'EgWKAQIoAWoMEAMQBBAJEAoQBRAV'
} as const

// Guard against YouTube's fallback labels leaking into artist metadata.
const BAD_ARTIST_NAMES = new Set([
  'youtube music',
  'youtube',
  'youtube mix',
  'various artists',
  'song',
  'video',
  'album',
  'ep',
  'single',
  'playlist'
])

type AnyObj = Record<string, any>

interface YtmRun {
  text?: string
  navigationEndpoint?: {
    browseEndpoint?: {
      browseId?: string
      params?: string
      browseEndpointContextSupportedConfigs?: {
        browseEndpointContextMusicConfig?: { pageType?: string }
      }
    }
    watchEndpoint?: { videoId?: string; playlistId?: string }
  }
}

async function ytmPost(endpoint: string, body: Record<string, unknown>, ms = 9000): Promise<AnyObj> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const auth = await getAuthHeaders('https://music.youtube.com')
    const res = await fetch(`${YTM_BASE}/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEB_UA,
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
        ...auth
      },
      body: JSON.stringify({ context: { client: WEB_REMIX_CLIENT }, ...body }),
      signal: ctrl.signal
    })
    if (!res.ok) throw new Error(`YouTube Music ${endpoint} failed (${res.status})`)
    return (await res.json()) as AnyObj
  } finally {
    clearTimeout(timer)
  }
}

export async function reachable(timeoutMs = 4000): Promise<boolean> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch('https://music.youtube.com/', {
      method: 'HEAD',
      headers: { 'User-Agent': WEB_UA },
      signal: ctrl.signal
    })
    return res.ok || res.status > 0
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function upscaleThumb(url: string | undefined, size = 544): string | undefined {
  if (!url) return undefined
  let u = url.startsWith('//') ? `https:${url}` : url
  if (u.includes('googleusercontent.com') || u.includes('ggpht.com')) {
    u = u.replace(/=w\d+-h\d+/i, `=w${size}-h${size}`)
    u = u.replace(/=s\d+/i, `=s${size}`)
  }
  return u
}

function bestThumb(thumbs?: Array<{ url?: string; width?: number }>, size = 544): string | undefined {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return undefined
  const last = thumbs[thumbs.length - 1]?.url
  return upscaleThumb(last, size)
}

function extractRendererThumb(obj: AnyObj | undefined, size = 544): string | undefined {
  if (!obj) return undefined
  const thumbs =
    obj.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.thumbnail?.thumbnails
  return bestThumb(thumbs, size)
}

function runsText(runs?: YtmRun[]): string {
  if (!Array.isArray(runs)) return ''
  return runs.map((r) => r.text || '').join('').trim()
}

function parseDurationSec(text: string): number | undefined {
  const m = text.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/)
  if (!m) return undefined
  const h = m[1] ? Number(m[1]) : 0
  const min = Number(m[2])
  const sec = Number(m[3])
  return h * 3600 + min * 60 + sec
}

function parseCompactCount(text: string): number | undefined {
  const m = (text || '').replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i)
  if (!m) return undefined
  const n = Number(m[1])
  if (!Number.isFinite(n)) return undefined
  const unit = (m[2] || '').toUpperCase()
  if (unit === 'B') return Math.round(n * 1_000_000_000)
  if (unit === 'M') return Math.round(n * 1_000_000)
  if (unit === 'K') return Math.round(n * 1_000)
  return Math.round(n)
}

function cleanArtistName(raw: string): string {
  const s = (raw || '').replace(/\s+-\s*Topic$/i, '').trim()
  if (!s) return ''
  if (BAD_ARTIST_NAMES.has(s.toLowerCase())) return ''
  return s
}

function isArtistBrowseId(id?: string, pageType?: string): boolean {
  if (pageType === 'MUSIC_PAGE_TYPE_ARTIST') return true
  if (!id) return false
  return id.startsWith('UC') || id.startsWith('MPLA')
}

function isMetaToken(seg: string): boolean {
  const lc = seg.trim().toLowerCase()
  if (!lc) return true
  if (BAD_ARTIST_NAMES.has(lc)) return true
  if (/^\d{4}$/.test(lc)) return true
  if (/^(?:\d+:)?\d{1,2}:\d{2}$/.test(lc)) return true
  if (/\b(plays|views|monthly|audience|listeners|subscribers|просмот|прослуш|аудитор|подпис)\b/i.test(lc)) {
    return true
  }
  return false
}

/**
 * Extract structured `{ id?, name }[]` artists from InnerTube runs, filtering
 * out non-artist metadata tokens and never returning "YouTube Music".
 */
function extractArtistsFromRuns(runs?: YtmRun[]): { id?: string; name: string }[] {
  if (!Array.isArray(runs) || runs.length === 0) return []

  const linked: { id?: string; name: string }[] = []
  const seenLinked = new Set<string>()
  for (const r of runs) {
    const be = r.navigationEndpoint?.browseEndpoint
    const pageType = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
    if (isArtistBrowseId(be?.browseId, pageType)) {
      const name = cleanArtistName(r.text || '')
      if (name && !seenLinked.has(`${be?.browseId}:${name.toLowerCase()}`)) {
        seenLinked.add(`${be?.browseId}:${name.toLowerCase()}`)
        linked.push({ id: be?.browseId, name })
      }
    }
  }
  if (linked.length > 0) return linked

  // Fallback for unlinked rows: split joined text by bullet ` • `, discard
  // type/duration/album/plays segments, and split multi-artist delimiters.
  const full = runsText(runs)
  if (!full) return []
  const bullets = full.split(/\s+•\s+/).map((s) => s.trim()).filter(Boolean)
  for (const seg of bullets) {
    if (isMetaToken(seg)) continue
    const parts = seg
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ',')
      .split(/[,&]/)
      .map((x) => cleanArtistName(x))
      .filter(Boolean)
    if (parts.length > 0) {
      return parts.map((name) => ({ name }))
    }
  }
  return []
}

function extractAlbumFromRuns(runs?: YtmRun[]): string | undefined {
  if (!Array.isArray(runs)) return undefined
  for (const r of runs) {
    const be = r.navigationEndpoint?.browseEndpoint
    const pageType = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
    if (
      be?.browseId?.startsWith('MPREb_') ||
      pageType === 'MUSIC_PAGE_TYPE_ALBUM'
    ) {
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
    if (artists.length === 0) {
      artists = extractArtistsFromRuns(r)
    }
    if (!album) album = extractAlbumFromRuns(r)
    if (durationSec == null) durationSec = extractDurationFromRuns(r)
    if (playCount == null) playCount = extractPlayCountFromRuns(r)
  }

  // Fixed columns often hold duration on playlist/album rows
  for (const fc of renderer.fixedColumns || []) {
    const r = fc?.musicResponsiveListItemFixedColumnRenderer?.text?.runs || []
    if (durationSec == null) durationSec = extractDurationFromRuns(r)
  }

  if (artists.length === 0 && fallbackArtists?.length) {
    artists = fallbackArtists
  }

  const artwork =
    extractRendererThumb(renderer, 544) ||
    fallbackThumb ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`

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
  const artwork =
    bestThumb(renderer.thumbnail?.thumbnails, 544) ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`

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

function parseTwoRowAlbum(renderer: AnyObj, defaultKind: 'album' | 'playlist' = 'album'): Album | null {
  if (!renderer) return null
  const be = renderer.navigationEndpoint?.browseEndpoint
  const browseId: string | undefined = be?.browseId
  if (!browseId) return null
  const title = runsText(renderer.title?.runs)
  if (!title) return null
  const subRuns: YtmRun[] = renderer.subtitle?.runs || []
  const subText = runsText(subRuns)
  const yearMatch = subText.match(/\b(19\d{2}|20\d{2})\b/)
  const artists = extractArtistsFromRuns(subRuns)
  const pageType = be?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
  const kind: 'album' | 'playlist' =
    pageType === 'MUSIC_PAGE_TYPE_PLAYLIST' || browseId.startsWith('VL') || browseId.startsWith('PL')
      ? 'playlist'
      : defaultKind

  return {
    id: browseId,
    provider: 'youtube',
    kind,
    title,
    artist: artists.map((a) => a.name).join(', ') || undefined,
    cover: bestThumb(renderer.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails, 544),
    year: yearMatch ? Number(yearMatch[1]) : undefined
  }
}

function findSearchShelf(data: AnyObj): AnyObj[] {
  const tabs: AnyObj[] =
    data?.contents?.tabbedSearchResultsRenderer?.tabs || []
  const tab = tabs.find((t) => t.tabRenderer?.selected) || tabs[0]
  const sections: AnyObj[] =
    tab?.tabRenderer?.content?.sectionListRenderer?.contents || []
  for (const s of sections) {
    if (s.musicShelfRenderer?.contents) return s.musicShelfRenderer.contents
  }
  return []
}

export async function search(query: string, limit = 30): Promise<Track[]> {
  const q = query.trim()
  if (!q) return []
  const data = await ytmPost('search', { query: q, params: SEARCH_PARAMS.songs })
  const items = findSearchShelf(data)
  let tracks = items
    .map((it) => parseResponsiveTrack(it.musicResponsiveListItemRenderer))
    .filter((t): t is Track => t !== null)

  if (tracks.length < 6) {
    try {
      const vdata = await ytmPost('search', { query: q, params: SEARCH_PARAMS.videos })
      const vitems = findSearchShelf(vdata)
      const seen = new Set(tracks.map((t) => t.id))
      for (const it of vitems) {
        const t = parseResponsiveTrack(it.musicResponsiveListItemRenderer)
        if (t && !seen.has(t.id)) {
          seen.add(t.id)
          tracks.push(t)
        }
      }
    } catch {
      /* keep song results */
    }
  }
  return tracks.slice(0, limit)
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
      monthlyListeners: /monthly|audience|слушат|аудитор/i.test(sub)
        ? parseCompactCount(sub)
        : undefined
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

async function browseArtist(artistId: string): Promise<AnyObj> {
  return ytmPost('browse', { browseId: artistId })
}

export async function getArtist(artistId: string): Promise<Artist | null> {
  try {
    const data = await browseArtist(artistId)
    const hdr =
      data?.header?.musicImmersiveHeaderRenderer ||
      data?.header?.musicVisualHeaderRenderer ||
      data?.header?.musicDetailHeaderRenderer
    const name = cleanArtistName(runsText(hdr?.title?.runs))
    if (!name) return null
    const subText = runsText(
      hdr?.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText?.runs
    )
    const monthlyText = runsText(hdr?.monthlyListenerCount?.runs)
    return {
      id: artistId,
      name,
      provider: 'youtube',
      avatar: extractRendererThumb(hdr, 544),
      followers: parseCompactCount(subText),
      monthlyListeners: parseCompactCount(monthlyText)
    }
  } catch {
    return null
  }
}

async function fetchPlaylistShelfTracks(
  browseId: string,
  params?: string,
  max = 200,
  fallbackArtists?: { id?: string; name: string }[]
): Promise<Track[]> {
  const data = await ytmPost('browse', params ? { browseId, params } : { browseId })
  const out: Track[] = []
  const seen = new Set<string>()

  const collect = (items: AnyObj[]): void => {
    for (const it of items) {
      const t = parseResponsiveTrack(it.musicResponsiveListItemRenderer, fallbackArtists)
      if (t && !seen.has(t.id)) {
        seen.add(t.id)
        out.push(t)
      }
    }
  }

  const singleSections: AnyObj[] =
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || []
  const twoColSections: AnyObj[] =
    data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer
      ?.contents || []

  let shelf: AnyObj | undefined
  for (const s of [...singleSections, ...twoColSections]) {
    if (s.musicPlaylistShelfRenderer) {
      shelf = s.musicPlaylistShelfRenderer
      break
    }
    if (s.musicShelfRenderer) {
      shelf = s.musicShelfRenderer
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
  while (contToken && out.length < max && pages < 4) {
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
  return out.slice(0, max)
}

async function enrichMissingDurations(tracks: Track[], artistId: string): Promise<Track[]> {
  if (!tracks.some((t) => !t.durationSec)) return tracks
  const durMap = new Map<string, number>()
  try {
    const albums = await getArtistAlbums(artistId)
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

export async function getArtistTracks(artistId: string, max = 200): Promise<Track[]> {
  const data = await browseArtist(artistId)
  const sections: AnyObj[] =
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || []

  const songsShelf = sections.find((s) => s.musicShelfRenderer)?.musicShelfRenderer
  if (!songsShelf) return []

  const hdr =
    data?.header?.musicImmersiveHeaderRenderer || data?.header?.musicVisualHeaderRenderer
  const artistName = cleanArtistName(runsText(hdr?.title?.runs))
  const fallbackArtists = artistName ? [{ id: artistId, name: artistName }] : undefined

  const more =
    songsShelf.bottomEndpoint?.browseEndpoint ||
    songsShelf.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint
  if (more?.browseId) {
    try {
      const full = await fetchPlaylistShelfTracks(more.browseId, more.params, max, fallbackArtists)
      if (full.length > 0) return await enrichMissingDurations(full, artistId)
    } catch {
      /* fall back to top songs shelf */
    }
  }

  const inline = (songsShelf.contents || [])
    .map((it: AnyObj) => parseResponsiveTrack(it.musicResponsiveListItemRenderer, fallbackArtists))
    .filter((t: Track | null): t is Track => t !== null)
  return await enrichMissingDurations(inline, artistId)
}

export async function getArtistAlbums(artistId: string): Promise<Album[]> {
  try {
    const data = await browseArtist(artistId)
    const sections: AnyObj[] =
      data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
        ?.sectionListRenderer?.contents || []

    const albums: Album[] = []
    const seen = new Set<string>()
    const discogEndpoints: Array<{ browseId: string; params?: string }> = []

    for (const s of sections) {
      const mc = s.musicCarouselShelfRenderer
      if (!mc) continue
      const titleText = runsText(mc.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs).toLowerCase()
      if (
        !titleText.includes('album') &&
        !titleText.includes('single') &&
        !titleText.includes('ep') &&
        !titleText.includes('альбом') &&
        !titleText.includes('сингл')
      ) {
        continue
      }
      for (const it of mc.contents || []) {
        const al = parseTwoRowAlbum(it.musicTwoRowItemRenderer, 'album')
        if (al && al.kind === 'album' && !seen.has(al.id)) {
          seen.add(al.id)
          albums.push(al)
        }
      }
      const more =
        mc.header?.musicCarouselShelfBasicHeaderRenderer?.moreContentButton?.buttonRenderer
          ?.navigationEndpoint?.browseEndpoint
      if (more?.browseId && more.browseId.startsWith('MPAD')) {
        discogEndpoints.push({ browseId: more.browseId, params: more.params })
      }
    }

    // Load full discography grid if MPAD endpoint was provided
    for (const ep of discogEndpoints.slice(0, 2)) {
      try {
        const d = await ytmPost('browse', ep.params ? { browseId: ep.browseId, params: ep.params } : { browseId: ep.browseId })
        const gridSections: AnyObj[] =
          d?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
            ?.sectionListRenderer?.contents || []
        for (const gs of gridSections) {
          for (const gi of gs.gridRenderer?.items || []) {
            const al = parseTwoRowAlbum(gi.musicTwoRowItemRenderer, 'album')
            if (al && !seen.has(al.id)) {
              seen.add(al.id)
              albums.push(al)
            }
          }
        }
      } catch {
        /* ignore discography overflow error */
      }
    }

    return albums
  } catch {
    return []
  }
}

export async function getSimilarArtists(artistId: string, limit = 12): Promise<Artist[]> {
  try {
    const data = await browseArtist(artistId)
    const sections: AnyObj[] =
      data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
        ?.sectionListRenderer?.contents || []
    const out: Artist[] = []
    const seen = new Set<string>()

    for (const s of sections) {
      const mc = s.musicCarouselShelfRenderer
      if (!mc) continue
      const title = runsText(mc.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs).toLowerCase()
      if (!title.includes('like') && !title.includes('similar') && !title.includes('похож') && !title.includes('поклон')) {
        continue
      }
      for (const it of mc.contents || []) {
        const r = it.musicTwoRowItemRenderer
        const id: string | undefined = r?.navigationEndpoint?.browseEndpoint?.browseId
        if (!id || !id.startsWith('UC') || id === artistId || seen.has(id)) continue
        const name = cleanArtistName(runsText(r.title?.runs))
        if (!name) continue
        seen.add(id)
        const sub = runsText(r.subtitle?.runs)
        out.push({
          id,
          name,
          provider: 'youtube',
          avatar: bestThumb(r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails, 400),
          followers: parseCompactCount(sub)
        })
      }
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

export async function getAlbumTracks(albumId: string): Promise<Track[]> {
  const browseId = albumId.startsWith('OLAK') ? `VL${albumId}` : albumId
  const data = await ytmPost('browse', { browseId })
  const out: Track[] = []
  const seen = new Set<string>()

  const twoCol = data?.contents?.twoColumnBrowseResultsRenderer
  const headerRenderer =
    twoCol?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
      ?.musicResponsiveHeaderRenderer ||
    data?.header?.musicDetailHeaderRenderer ||
    data?.header?.musicResponsiveHeaderRenderer

  const albumTitle = runsText(headerRenderer?.title?.runs) || undefined
  const albumCover = bestThumb(
    headerRenderer?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    544
  )
  const strapRuns: YtmRun[] =
    headerRenderer?.straplineTextOne?.runs || headerRenderer?.subtitle?.runs || []
  const fallbackArtists = extractArtistsFromRuns(strapRuns)

  const sections: AnyObj[] =
    twoCol?.secondaryContents?.sectionListRenderer?.contents ||
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents ||
    []

  const shelf =
    sections.find((s) => s.musicShelfRenderer)?.musicShelfRenderer ||
    sections.find((s) => s.musicPlaylistShelfRenderer)?.musicPlaylistShelfRenderer

  if (!shelf) return out
  const collect = (items: AnyObj[]): void => {
    for (const it of items) {
      const t = parseResponsiveTrack(
        it.musicResponsiveListItemRenderer,
        fallbackArtists,
        albumTitle,
        albumCover
      )
      if (t && !seen.has(t.id)) {
        seen.add(t.id)
        out.push(t)
      }
    }
  }
  collect(shelf.contents || [])

  let contToken: string | undefined =
    shelf.continuations?.[0]?.nextContinuationData?.continuation ||
    shelf.contents?.find((x: AnyObj) => x.continuationItemRenderer)?.continuationItemRenderer
      ?.continuationEndpoint?.continuationCommand?.token

  let pages = 0
  while (contToken && out.length < 200 && pages < 4) {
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
  return out
}

export async function getTrackArtist(videoId: string): Promise<Artist | null> {
  const bare = videoId.replace(/^yt:/, '')
  try {
    const data = await ytmPost('next', { videoId: bare, isAudioOnly: true })
    const contents: AnyObj[] =
      data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
        ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer
        ?.content?.playlistPanelRenderer?.contents || []
    const panel = contents.find((c) => c.playlistPanelVideoRenderer)?.playlistPanelVideoRenderer
    const bylineRuns: YtmRun[] = panel?.longBylineText?.runs || panel?.shortBylineText?.runs || []
    const artists = extractArtistsFromRuns(bylineRuns)
    const first = artists[0]
    if (first?.id) {
      return (await getArtist(first.id)) || { id: first.id, name: first.name, provider: 'youtube' }
    }
    if (first?.name) {
      const found = await searchArtists(first.name, 3)
      return found.find((a) => a.name.toLowerCase() === first.name.toLowerCase()) || found[0] || null
    }
  } catch {
    /* fallback below */
  }
  return null
}

/** Radio / related tracks from a track (`RDAMVM<videoId>`), for autoplay & personal radio. */
export async function relatedTracks(videoId: string, limit = 30): Promise<Track[]> {
  const bare = videoId.replace(/^yt:/, '')
  if (!bare) return []
  const data = await ytmPost('next', {
    videoId: bare,
    playlistId: `RDAMVM${bare}`,
    isAudioOnly: true
  })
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

/** Radio tracks for an artist (`RDAMPL...` or artist's top track radio). */
export async function getArtistRadio(artistId: string, limit = 30): Promise<Track[]> {
  const tracks = await getArtistTracks(artistId, 10)
  const seed = tracks[0]
  if (!seed) return []
  const rel = await relatedTracks(seed.uri, limit)
  return [seed, ...rel.filter((t) => t.id !== seed.id)].slice(0, limit)
}

interface YtmBufferedStream {
  videoId: string
  mimeType: string
  ext: '.m4a' | '.webm' | '.mp4'
  expectedTotal?: number
  loudnessLufs?: number
  chunks: Buffer[]
  loadedBytes: number
  done: boolean
  error?: Error
  waiters: Set<() => void>
  finishedPromise: Promise<Buffer>
  abort: () => void
}

const STREAM_CACHE_MAX = 6
const ytmStreamCache = new Map<string, YtmBufferedStream>()
let cachedInnertube: Innertube | null = null
let cachedVisitorData: string | undefined
let embedWin: BrowserWindow | null = null
let embedCapturedUrl: string | null = null
let embedQueue: Promise<unknown> = Promise.resolve()

function notifyWaiters(entry: YtmBufferedStream): void {
  for (const w of entry.waiters) w()
  entry.waiters.clear()
}

function waitForStreamUpdate(entry: YtmBufferedStream, timeoutMs = 15000): Promise<void> {
  if (entry.done || entry.error) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      clearTimeout(t)
      entry.waiters.delete(done)
      resolve()
    }
    const t = setTimeout(done, timeoutMs)
    entry.waiters.add(done)
  })
}

function assembleSlice(chunks: Buffer[], totalLen: number, start: number, end: number): Buffer {
  const len = end - start + 1
  if (len <= 0 || start >= totalLen) return Buffer.alloc(0)
  const out = Buffer.allocUnsafe(len)
  let fileOffset = 0
  let outOffset = 0
  for (const c of chunks) {
    const chunkEnd = fileOffset + c.length
    if (chunkEnd > start && fileOffset <= end) {
      const sliceStart = Math.max(0, start - fileOffset)
      const sliceEnd = Math.min(c.length, end - fileOffset + 1)
      c.copy(out, outOffset, sliceStart, sliceEnd)
      outOffset += sliceEnd - sliceStart
    }
    fileOffset = chunkEnd
    if (fileOffset > end) break
  }
  return outOffset === len ? out : out.subarray(0, outOffset)
}

function putStreamEntry(videoId: string, entry: YtmBufferedStream): void {
  if (ytmStreamCache.has(videoId)) ytmStreamCache.delete(videoId)
  ytmStreamCache.set(videoId, entry)
  while (ytmStreamCache.size > STREAM_CACHE_MAX) {
    const oldest = ytmStreamCache.keys().next().value
    if (!oldest) break
    const old = ytmStreamCache.get(oldest)
    ytmStreamCache.delete(oldest)
    old?.abort()
  }
}

async function getVisitorData(): Promise<string | undefined> {
  if (cachedVisitorData) return cachedVisitorData
  try {
    const res = await fetch('https://music.youtube.com/', { headers: { 'User-Agent': WEB_UA } })
    const html = await res.text()
    const m = html.match(/"VISITOR_DATA":"([^"]+)"/)
    if (m?.[1]) cachedVisitorData = m[1]
  } catch {
    /* ignore */
  }
  return cachedVisitorData
}

async function getInnertube(playerId?: string): Promise<Innertube> {
  ensureEvalShim()
  if (cachedInnertube && !playerId) return cachedInnertube
  const auth = await getYtmAuthSnapshot()
  const yt = await Innertube.create({
    cache: new UniversalCache(false),
    generate_session_locally: true,
    player_id: playerId,
    cookie: auth.cookieHeader || undefined,
    fetch: fetch as unknown as typeof globalThis.fetch
  })
  if (!playerId) cachedInnertube = yt
  return yt
}

async function probeDirectStream(
  url: string,
  ua: string,
  expectedLength?: number
): Promise<boolean> {
  const probeRange = async (range: string): Promise<boolean> => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 5000)
    try {
      const res = await net.fetch(url, {
        headers: { Range: range, 'User-Agent': ua },
        signal: ctrl.signal
      })
      return res.status === 200 || res.status === 206
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
  if (!(await probeRange('bytes=0-1023'))) return false
  // Catch YouTube's IOS chunk-2 403 block upfront instead of cutting playback mid-song.
  if (!expectedLength || expectedLength > 1048576) {
    if (!(await probeRange('bytes=1048576-1049599'))) return false
  }
  return true
}

function pickBestDirectAudio(formats: AnyObj[]): AnyObj | undefined {
  const audio = formats.filter(
    (f) => typeof f.url === 'string' && String(f.mimeType || '').startsWith('audio/')
  )
  return (
    audio.find((f) => f.itag === 140) ||
    audio
      .filter((f) => String(f.mimeType).includes('audio/mp4'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0] ||
    audio.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0]
  )
}

async function resolveDirectClient(
  bare: string,
  client: Record<string, unknown>,
  clientNum: string,
  ua: string,
  authHeaders: Record<string, string>,
  visitorData?: string
): Promise<{
  url?: string
  loudnessLufs?: number
  status?: string
  reason?: string
}> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const res = await fetch(YT_PLAYER_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': ua,
        'X-YouTube-Client-Name': clientNum,
        'X-YouTube-Client-Version': String(client.clientVersion || ''),
        ...authHeaders
      },
      body: JSON.stringify({
        context: {
          client: visitorData ? { ...client, visitorData } : client
        },
        videoId: bare,
        contentCheckOk: true,
        racyCheckOk: true
      }),
      signal: ctrl.signal
    })
    if (!res.ok) return {}
    const data = (await res.json()) as AnyObj
    const status = data?.playabilityStatus?.status as string | undefined
    const reason = data?.playabilityStatus?.reason as string | undefined
    const lufs = data?.playerConfig?.audioConfig?.trackAbsoluteLoudnessLkfs
    const loudnessLufs = typeof lufs === 'number' && Number.isFinite(lufs) ? lufs : undefined
    if (status && status !== 'OK') return { status, reason, loudnessLufs }
    const chosen = pickBestDirectAudio(data?.streamingData?.adaptiveFormats || [])
    if (!chosen?.url) return { status, reason, loudnessLufs }
    const len = Number(chosen.contentLength || 0) || undefined
    if (await probeDirectStream(chosen.url as string, ua, len)) {
      return { url: chosen.url as string, loudnessLufs, status }
    }
    return { status, reason, loudnessLufs }
  } catch {
    return {}
  } finally {
    clearTimeout(timer)
  }
}

async function getEmbedSessionData(bare: string): Promise<{
  sabrUrl: string | null
  pr: AnyObj | null
  clientName: number
  clientVersion: string
}> {
  const ses = session.fromPartition(YTM_PARTITION)
  if (!embedWin || embedWin.isDestroyed()) {
    ses.webRequest.onBeforeRequest(
      { urls: ['https://*.googlevideo.com/videoplayback*'] },
      (details, cb) => {
        if (embedWin && !embedWin.isDestroyed() && details.webContentsId === embedWin.webContents.id) {
          if (!embedCapturedUrl) embedCapturedUrl = details.url
          cb({ cancel: true })
          return
        }
        cb({})
      }
    )
    embedWin = new BrowserWindow({
      show: false,
      width: 600,
      height: 400,
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true
      }
    })
    embedWin.webContents.setAudioMuted(true)
    embedWin.on('closed', () => {
      embedWin = null
    })
  }

  embedCapturedUrl = null
  const targetUrl = `https://www.youtube.com/embed/${encodeURIComponent(bare)}?autoplay=1&mute=1`
  await embedWin.loadURL(targetUrl, {
    httpReferrer: 'https://music.youtube.com/',
    userAgent: WEB_UA
  })
  for (let i = 0; i < 40 && !embedCapturedUrl; i++) {
    await new Promise((r) => setTimeout(r, 200))
  }
  const pageData = (await embedWin.webContents.executeJavaScript(`
    (() => {
      const mp = document.getElementById('movie_player');
      try { mp?.pauseVideo?.(); } catch {}
      const pr = mp?.getPlayerResponse?.() || null;
      const cfg = window.ytcfg?.data_ || {};
      return {
        pr,
        clientName: Number(cfg.INNERTUBE_CONTEXT_CLIENT_NAME) || 56,
        clientVersion: String(cfg.INNERTUBE_CLIENT_VERSION || '2.20261211.00.00')
      };
    })()
  `)) as { pr: AnyObj | null; clientName: number; clientVersion: string }

  return {
    sabrUrl: embedCapturedUrl,
    pr: pageData.pr,
    clientName: pageData.clientName,
    clientVersion: pageData.clientVersion
  }
}

function startSabrBuffer(
  bare: string,
  sabrUrl: string,
  ustreamerConfig: string,
  adaptiveFormats: AnyObj[],
  clientName: number,
  clientVersion: string,
  loudnessLufs?: number
): YtmBufferedStream {
  const cleanUrl = new URL(sabrUrl)
  cleanUrl.searchParams.delete('rn')
  const formats = adaptiveFormats.map((f) => buildSabrFormat(f as unknown as FormatStream))
  const audioFormats = formats.filter((f) => String(f.mimeType || '').startsWith('audio/'))
  const preferred =
    audioFormats.find((f) => f.itag === 140) ||
    audioFormats
      .filter((f) => String(f.mimeType || '').includes('audio/mp4'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0] ||
    audioFormats.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0]

  if (!preferred) {
    throw new Error('YouTube returned no audio format for SABR')
  }

  const mimeType = String(preferred.mimeType || 'audio/mp4').split(';')[0].trim()
  const ext: YtmBufferedStream['ext'] = mimeType.includes('webm') ? '.webm' : '.m4a'
  const expectedTotal =
    typeof preferred.contentLength === 'number' && preferred.contentLength > 0
      ? preferred.contentLength
      : undefined

  let sabr: SabrStream
  const entry: YtmBufferedStream = {
    videoId: bare,
    mimeType,
    ext,
    expectedTotal,
    loudnessLufs,
    chunks: [],
    loadedBytes: 0,
    done: false,
    waiters: new Set(),
    finishedPromise: Promise.resolve(Buffer.alloc(0)),
    abort: () => {
      void sabr?.abort().catch(() => {})
    }
  }

  sabr = new SabrStream({
    videoId: bare,
    fetchFunction: async (input, init) => {
      const auth = await getAuthHeaders('https://www.youtube.com')
      const hdrs = new Headers(init?.headers)
      if (!hdrs.has('User-Agent')) hdrs.set('User-Agent', WEB_UA)
      hdrs.set('Origin', 'https://www.youtube.com')
      hdrs.set('Referer', 'https://www.youtube.com/')
      for (const [k, v] of Object.entries(auth)) {
        if (!hdrs.has(k)) hdrs.set(k, v)
      }
      const body =
        init?.body instanceof Uint8Array
          ? Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength)
          : init?.body
      return net.fetch(String(input), {
        method: init?.method,
        headers: hdrs,
        body: body as Parameters<typeof net.fetch>[1] extends infer O ? (O extends { body?: infer B } ? B : never) : never,
        signal: init?.signal
      }) as unknown as Promise<globalThis.Response>
    },
    serverAbrStreamingUrl: cleanUrl.toString(),
    videoPlaybackUstreamerConfig: ustreamerConfig,
    clientInfo: { clientName, clientVersion },
    formats
  })

  sabr.on('error', (err) => {
    if (!entry.error) entry.error = err
    entry.done = true
    notifyWaiters(entry)
  })

  entry.finishedPromise = (async () => {
    const { audioStream } = sabr.start({
      audioFormat: preferred.itag,
      enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
      isPostLiveDvr: false
    })
    const reader = audioStream.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength > 0) {
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          entry.chunks.push(buf)
          entry.loadedBytes += buf.length
          notifyWaiters(entry)
        }
      }
      entry.done = true
      entry.expectedTotal = entry.loadedBytes
      notifyWaiters(entry)
      return Buffer.concat(entry.chunks)
    } catch (err) {
      entry.error = err instanceof Error ? err : new Error(String(err))
      entry.done = true
      notifyWaiters(entry)
      throw entry.error
    }
  })()

  putStreamEntry(bare, entry)
  return entry
}

/** Serves `media://ytm/<videoId>` with CORS + 206 Partial Content byte ranges. */
export async function serveYtmMediaRequest(
  videoId: string,
  rangeHeader: string | null
): Promise<Response> {
  const bare = videoId.replace(/^yt:/, '')
  let entry = ytmStreamCache.get(bare)
  if (!entry) {
    await resolveStream(bare)
    entry = ytmStreamCache.get(bare)
  }
  if (!entry) {
    return new Response('YouTube stream not available', { status: 404 })
  }

  // Ensure initial bytes (or exact total if expectedTotal wasn't reported) are buffered.
  while (!entry.done && !entry.error && entry.loadedBytes < (entry.expectedTotal ? 65536 : Infinity)) {
    await waitForStreamUpdate(entry, 15000)
  }
  if (entry.error && entry.loadedBytes === 0) {
    return new Response(entry.error.message, { status: 502 })
  }

  const totalKnown = entry.done ? entry.loadedBytes : entry.expectedTotal
  const baseHeaders: Record<string, string> = {
    'Content-Type': entry.mimeType,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': '*'
  }

  if (rangeHeader) {
    const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i)
    if (m) {
      const start = Number(m[1])
      const reqEnd = m[2] ? Number(m[2]) : undefined
      // Wait for at least some data past `start` if streaming is still in progress.
      const minTarget = Math.min(start + 65536, totalKnown ?? start + 65536)
      while (!entry.done && !entry.error && entry.loadedBytes < minTarget) {
        await waitForStreamUpdate(entry, 15000)
      }
      const availMax = entry.loadedBytes - 1
      if (start > availMax && entry.done) {
        return new Response(null, {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${entry.loadedBytes}` }
        })
      }
      const end =
        reqEnd !== undefined
          ? Math.min(reqEnd, availMax)
          : Math.min(availMax, start + 1024 * 1024 - 1)
      const slice = assembleSlice(entry.chunks, entry.loadedBytes, start, end)
      const totalLabel = totalKnown !== undefined ? String(totalKnown) : '*'
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${start + slice.length - 1}/${totalLabel}`
        }
      })
    }
  }

  while (!entry.done && !entry.error) {
    await waitForStreamUpdate(entry, 15000)
  }
  const full = Buffer.concat(entry.chunks)
  return new Response(new Uint8Array(full), {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(full.length)
    }
  })
}

export async function resolveStream(
  videoId: string
): Promise<{ url: string; loudnessLufs?: number }> {
  const bare = videoId.replace(/^yt:/, '')
  const cached = ytmStreamCache.get(bare)
  if (cached && !cached.error) {
    return { url: `media://ytm/${bare}`, loudnessLufs: cached.loudnessLufs }
  }

  let sawBotCheck = false
  let lastReason: string | undefined

  const authHeaders = await getAuthHeaders('https://www.youtube.com')
  const visitorData = await getVisitorData()

  // Tier 1: Direct InnerTube clients (fastest when unthrottled) with chunk-2 probe.
  for (const [client, num, ua] of [
    [ANDROID_VR_CLIENT, '28', ANDROID_VR_UA],
    [IOS_CLIENT, '5', IOS_UA]
  ] as const) {
    const r = await resolveDirectClient(bare, client, num, ua, authHeaders, visitorData)
    if (r.url) return { url: r.url, loudnessLufs: r.loudnessLufs }
    if (r.status === 'LOGIN_REQUIRED') sawBotCheck = true
    if (r.reason) lastReason = r.reason
  }

  // Tier 2A: youtubei.js WEB_REMIX / TV (works cleanly with cookies or decipherable URLs).
  try {
    const yt = await getInnertube()
    for (const clientName of ['YTMUSIC', 'TV'] as const) {
      try {
        const info = await yt.getBasicInfo(bare, { client: clientName })
        const status = info.playability_status?.status
        const reason = info.playability_status?.reason
        if (status === 'LOGIN_REQUIRED') sawBotCheck = true
        if (reason) lastReason = reason
        const sd = info.streaming_data
        if (status === 'OK' && sd) {
          const audioFmts = (sd.adaptive_formats || []).filter((f) =>
            f.mime_type?.startsWith('audio/')
          )
          const preferred =
            audioFmts.find((f) => f.itag === 140) ||
            audioFmts
              .filter((f) => f.mime_type?.includes('audio/mp4'))
              .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0] ||
            audioFmts[0]
          if (preferred && (preferred.url || preferred.signature_cipher || preferred.cipher)) {
            const dec = await preferred.decipher(yt.session.player)
            if (dec && (await probeDirectStream(dec, WEB_UA, preferred.content_length))) {
              return { url: dec }
            }
          }
          const rawAbr = sd.server_abr_streaming_url
          const ucfg = (info as AnyObj).player_config?.media_common_config
            ?.media_ustreamer_request_config?.video_playback_ustreamer_config
          if (rawAbr && ucfg && yt.session.player) {
            const decAbr = await yt.session.player.decipher(rawAbr, undefined, undefined)
            const rawFormats = ((info as AnyObj).streaming_data?.adaptive_formats || []) as AnyObj[]
            const entry = startSabrBuffer(
              bare,
              decAbr,
              String(ucfg),
              rawFormats,
              clientName === 'YTMUSIC' ? 67 : 7,
              clientName === 'YTMUSIC' ? WEB_REMIX_CLIENT.clientVersion : '7.20250908.19.00'
            )
            return { url: `media://ytm/${bare}`, loudnessLufs: entry.loudnessLufs }
          }
        }
      } catch {
        /* try next client */
      }
    }
  } catch {
    /* fall through to embed window */
  }

  // Tier 2B: Hidden muted embed BrowserWindow + SABR pure audio (serialized cleanly).
  const embedTask = embedQueue.then(async () => {
    const emb = await getEmbedSessionData(bare)
    const status = emb.pr?.playabilityStatus?.status as string | undefined
    const reason = emb.pr?.playabilityStatus?.reason as string | undefined
    if (status === 'LOGIN_REQUIRED') sawBotCheck = true
    if (reason) lastReason = reason
    const lufs = emb.pr?.playerConfig?.audioConfig?.trackAbsoluteLoudnessLkfs
    const loudnessLufs = typeof lufs === 'number' && Number.isFinite(lufs) ? lufs : undefined
    const ucfg =
      emb.pr?.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
        ?.videoPlaybackUstreamerConfig
    const adaptive = (emb.pr?.streamingData?.adaptiveFormats || []) as AnyObj[]
    if (emb.sabrUrl && ucfg && adaptive.length > 0) {
      const entry = startSabrBuffer(
        bare,
        emb.sabrUrl,
        String(ucfg),
        adaptive,
        emb.clientName,
        emb.clientVersion,
        loudnessLufs
      )
      return { url: `media://ytm/${bare}`, loudnessLufs: entry.loudnessLufs }
    }
    return null
  })
  embedQueue = embedTask.catch(() => {})
  const embedRes = await embedTask
  if (embedRes) return embedRes

  if (sawBotCheck && !(await hasAccount())) {
    throw new Error(
      'YouTube требует вход в аккаунт (защита от ботов). Войдите в YouTube Music в Настройках.'
    )
  }
  throw new Error(lastReason || 'YouTube Music не вернул аудиопоток')
}

let capturePreloadPath: string | null = null
async function ensureCapturePreload(): Promise<string> {
  if (capturePreloadPath) return capturePreloadPath
  const file = join(app.getPath('userData'), 'ytm-capture-preload.js')
  const code = `const { webFrame } = require('electron');
webFrame.executeJavaScript(\`(() => {
  if (window.__lpMsHooked) return;
  window.__lpMsHooked = true;
  window.__lpAudioMime = '';
  window.__lpAudioChunks = [];
  const origAdd = MediaSource.prototype.addSourceBuffer;
  MediaSource.prototype.addSourceBuffer = function(mime) {
    const sb = origAdd.call(this, mime);
    if (typeof mime === 'string' && mime.startsWith('audio/')) {
      window.__lpAudioMime = mime;
      const origAppend = sb.appendBuffer;
      sb.appendBuffer = function(buf) {
        try {
          const u8 = buf instanceof ArrayBuffer
            ? new Uint8Array(buf.slice(0))
            : new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
          window.__lpAudioChunks.push(u8);
        } catch {}
        return origAppend.call(this, buf);
      };
    }
    return sb;
  };
})();\`).catch(() => {});
`
  await fsp.writeFile(file, code, 'utf-8')
  capturePreloadPath = file
  return file
}

function readEbmlVint(buf: Buffer, off: number): { val: number; len: number } | null {
  const b = buf[off]
  if (b === undefined) return null
  let len = 1
  let mask = 0x80
  while (len <= 8 && (b & mask) === 0) {
    mask >>= 1
    len++
  }
  if (len > 8 || off + len > buf.length) return null
  let val = b & (mask - 1)
  for (let i = 1; i < len; i++) val = val * 256 + buf[off + i]
  return { val, len }
}

function parseWebmClusters(buf: Buffer): {
  header: Buffer
  clusters: { tc: number; slice: Buffer }[]
} | null {
  const firstIdx = buf.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]))
  if (firstIdx <= 0) return null
  const header = buf.subarray(0, firstIdx)
  const clusters: { tc: number; slice: Buffer }[] = []
  let pos = firstIdx
  while (
    pos + 8 <= buf.length &&
    buf[pos] === 0x1f &&
    buf[pos + 1] === 0x43 &&
    buf[pos + 2] === 0xb6 &&
    buf[pos + 3] === 0x75
  ) {
    const sz = readEbmlVint(buf, pos + 4)
    if (!sz || sz.val <= 0) break
    const bodyStart = pos + 4 + sz.len
    const end = Math.min(buf.length, bodyStart + sz.val)
    let tc = clusters.length > 0 ? clusters[clusters.length - 1].tc + 1 : 0
    if (buf[bodyStart] === 0xe7) {
      const tlen = readEbmlVint(buf, bodyStart + 1)
      if (tlen && bodyStart + 1 + tlen.len + tlen.val <= end) {
        let v = 0
        for (let k = 0; k < tlen.val; k++) v = v * 256 + buf[bodyStart + 1 + tlen.len + k]
        tc = v
      }
    }
    clusters.push({ tc, slice: buf.subarray(pos, end) })
    if (end <= pos) break
    pos = end
  }
  return clusters.length > 0 ? { header, clusters } : null
}

function mergeWebmSegments(segments: Buffer[]): Buffer | null {
  if (segments.length === 0) return null
  if (segments.length === 1) return segments[0]
  const parsed = segments.map((s) => parseWebmClusters(s))
  const first = parsed[0]
  if (!first) return null
  const parts: Buffer[] = [first.header]
  let maxTc = -1
  for (const p of parsed) {
    if (!p) continue
    for (const c of p.clusters) {
      if (c.tc > maxTc) {
        parts.push(c.slice)
        maxTc = c.tc
      }
    }
  }
  return Buffer.concat(parts)
}

async function extractCapturedChunks(dlWin: BrowserWindow): Promise<Buffer | null> {
  const b64 = (await dlWin.webContents
    .executeJavaScript(
      `(() => {
        const chunks = window.__lpAudioChunks || [];
        if (chunks.length === 0) return '';
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        const out = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.byteLength; }
        let bin = '';
        for (let i = 0; i < out.length; i += 8192) {
          bin += String.fromCharCode(...out.subarray(i, i + 8192));
        }
        return btoa(bin);
      })()`
    )
    .catch(() => '')) as string
  if (!b64) return null
  const buf = Buffer.from(b64, 'base64')
  return buf.length > 0 ? buf : null
}

async function captureViaMediaSource(
  bare: string
): Promise<{ buf: Buffer; ext: '.m4a' | '.webm' | '.mp3' } | null> {
  const preload = await ensureCapturePreload()
  const ses = session.fromPartition('persist:ytmplayer')
  const ua = getCleanWebUa(ses)
  await ses.setUserAgent(ua)
  const dlWin = new BrowserWindow({
    show: false,
    width: 720,
    height: 480,
    webPreferences: {
      partition: 'persist:ytmplayer',
      preload,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  dlWin.webContents.setUserAgent(ua)
  dlWin.webContents.setAudioMuted(true)
  try {
    const loadAt = async (tSec: number): Promise<void> => {
      const url =
        tSec > 0
          ? `https://music.youtube.com/watch?v=${encodeURIComponent(bare)}&t=${Math.floor(tSec)}`
          : `https://music.youtube.com/watch?v=${encodeURIComponent(bare)}`
      await dlWin.loadURL(url)
      await new Promise((r) => setTimeout(r, 900))
      if (dlWin.webContents.getURL().includes('consent.youtube.com')) {
        await dlWin.webContents
          .executeJavaScript(`document.querySelector('form button')?.click()`)
          .catch(() => {})
        await new Promise((r) => setTimeout(r, 2500))
        await dlWin.loadURL(url)
      }
    }

    await loadAt(0)

    const segments: Buffer[] = []
    let capturedMime = ''
    let bestContig = 0
    let lastProgressContig = -1
    let lastProgressAt = Date.now()
    let lastSeekAt = 0
    let reloads = 0
    let curMinStart = 0

    for (let i = 0; i < 160; i++) {
      if (dlWin.isDestroyed()) return null
      await new Promise((r) => setTimeout(r, 320))
      const st = (await dlWin.webContents
        .executeJavaScript(
          `(() => {
            const v = document.querySelector('video');
            const mp = document.getElementById('movie_player');
            const ad = Boolean(mp && mp.classList.contains('ad-showing'));
            if (ad) {
              document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button')?.click();
              return { ad: true };
            }
            if (!v || !v.duration || !Number.isFinite(v.duration)) return { wait: true };
            const dur = v.duration;
            let contigEnd = 0;
            for (let j = 0; j < v.buffered.length; j++) {
              const s = v.buffered.start(j);
              const e = v.buffered.end(j);
              if (s <= ${curMinStart} + 12 && e >= contigEnd) contigEnd = Math.max(contigEnd, e);
              else if (s <= contigEnd + 1.5 && contigEnd > 0) contigEnd = Math.max(contigEnd, e);
            }
            return {
              dur,
              contigEnd,
              mime: window.__lpAudioMime || '',
              chunks: (window.__lpAudioChunks || []).length
            };
          })()`
        )
        .catch(() => ({ wait: true }))) as {
        ad?: boolean
        wait?: boolean
        dur?: number
        contigEnd?: number
        mime?: string
        chunks?: number
      }

      if (st.ad || st.wait || !st.dur) continue
      if (st.mime) capturedMime = st.mime
      const contig = st.contigEnd || 0
      if (contig > bestContig + 0.5) {
        bestContig = contig
        lastProgressAt = Date.now()
      }

      if (bestContig >= st.dur - 1.5 && (st.chunks || 0) > 0) {
        const seg = await extractCapturedChunks(dlWin)
        if (seg) segments.push(seg)
        const isWebm = capturedMime.includes('webm')
        const finalBuf =
          segments.length > 1 && isWebm ? mergeWebmSegments(segments) : segments[0] || null
        if (!finalBuf || finalBuf.length === 0) return null
        return { buf: finalBuf, ext: isWebm ? '.webm' : '.m4a' }
      }

      // If current watch session hit the ~1 MiB / ~50-60s cap, reload at &t= to grab next chunk
      if (contig > 0 && Date.now() - lastProgressAt > 2800 && (st.chunks || 0) > 0 && reloads < 14) {
        const seg = await extractCapturedChunks(dlWin)
        if (seg) segments.push(seg)
        reloads++
        curMinStart = Math.max(0, Math.floor(bestContig) - 3)
        await loadAt(curMinStart)
        lastProgressContig = -1
        lastProgressAt = Date.now()
        lastSeekAt = Date.now()
        continue
      }

      if (contig > lastProgressContig + 1 || Date.now() - lastSeekAt > 1400) {
        lastProgressContig = contig
        lastSeekAt = Date.now()
        const target = Math.min(st.dur - 0.5, Math.max(curMinStart + 1, contig > 3 ? contig - 1.5 : 1))
        await dlWin.webContents
          .executeJavaScript(`document.getElementById('movie_player')?.seekTo?.(${target}, true)`)
          .catch(() => {})
      }
    }
    return null
  } finally {
    if (!dlWin.isDestroyed()) dlWin.destroy()
  }
}

export async function downloadAudio(
  videoId: string
): Promise<{ buf: Buffer; ext: '.m4a' | '.webm' | '.mp3' } | null> {
  const bare = videoId.replace(/^yt:/, '')
  const authHeaders = await getAuthHeaders('https://www.youtube.com')
  const visitorData = await getVisitorData()

  // Fast path: direct InnerTube audio URL only if chunks 0 and 1+ pass CDN check.
  for (const [client, num, ua] of [
    [ANDROID_VR_CLIENT, '28', ANDROID_VR_UA],
    [IOS_CLIENT, '5', IOS_UA]
  ] as const) {
    const r = await resolveDirectClient(bare, client, num, ua, authHeaders, visitorData)
    if (!r.url) continue
    const chunk = 1024 * 1024
    const parts: Buffer[] = []
    let offset = 0
    let total = Infinity
    let ct = ''
    let ok = true
    while (offset < total) {
      const end = Number.isFinite(total) ? Math.min(offset + chunk - 1, total - 1) : offset + chunk - 1
      const resp = await net.fetch(r.url, {
        headers: { Range: `bytes=${offset}-${end}`, 'User-Agent': ua }
      })
      if (!resp.ok) {
        ok = false
        break
      }
      if (!ct) ct = (resp.headers.get('content-type') || '').toLowerCase()
      const cr = resp.headers.get('content-range')
      const m = cr?.match(/bytes\s+\d+-(\d+)\/(\d+)/i)
      const b = Buffer.from(await resp.arrayBuffer())
      if (b.length === 0) break
      parts.push(b)
      if (m) {
        total = Number(m[2])
        offset = Number(m[1]) + 1
      } else {
        break
      }
    }
    if (ok && parts.length > 0) {
      const buf = Buffer.concat(parts)
      if (buf.length > 0) return { buf, ext: ct.includes('webm') ? '.webm' : '.m4a' }
    }
  }

  // Fallback: capture full contiguous audio stream directly via music.youtube.com MediaSource.
  return captureViaMediaSource(bare)
}

export function dispose(): void {
  for (const entry of ytmStreamCache.values()) entry.abort()
  ytmStreamCache.clear()
  if (embedWin && !embedWin.isDestroyed()) {
    embedWin.close()
    embedWin = null
  }
}
