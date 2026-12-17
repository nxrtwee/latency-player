// Offline downloads. Saves a track's audio (progressive MP3 or SoundCloud HLS)
// and cover artwork to device storage so playback + lock-screen art work
// completely offline on iOS and Android.
import type { Track } from '@shared/types'
import { getProgressiveTranscodingUrl, resolveStream as scResolveStream } from './soundcloud'
import { resolveStream as ymResolveStream } from './yandex'
import { rankSpotifyCrossSourceMatches } from './crossSource'
import {
  base64ToBlob,
  bytesToBase64,
  convertSrc,
  DATA_DIR,
  fsPlugin,
  isNative,
  MAX_BRIDGE_BYTES,
  streamUrlFor,
  toFileUri,
  transferPlugin
} from './capfs'
import { isNativeAudioAvailable } from './nativeAudio'
import { netFetch, netFetchBytes } from './net'

async function resolveSoundCloudDownload(
  trackId: string,
  uri: string
): Promise<{ url: string; hls: boolean }> {
  if (isHlsUri(uri)) {
    const prog = await getProgressiveTranscodingUrl(trackId).catch(() => null)
    if (prog) {
      try {
        return { url: await scResolveStream(prog), hls: false }
      } catch {
        /* fall back to the HLS transcoding */
      }
    }
  }
  return { url: await scResolveStream(uri), hls: isHlsUri(uri) }
}

async function resolveDownloadUrl(
  track: Track
): Promise<{ url: string; hls: boolean }> {
  if (track.altSource) {
    if (track.altSource.providerId === 'yandex') {
      return { url: await ymResolveStream(track.altSource.uri), hls: false }
    }
    if (track.altSource.providerId === 'soundcloud') {
      return resolveSoundCloudDownload(track.altSource.id, track.altSource.uri)
    }
  }
  if (track.providerId === 'spotify') {
    const ranked = await rankSpotifyCrossSourceMatches(track, 'auto')
    for (const cand of ranked) {
      if (cand.providerId === 'yandex') {
        try {
          return { url: await ymResolveStream(cand.uri, true), hls: false }
        } catch {
          /* skip preview-only */
        }
      } else if (cand.providerId === 'soundcloud') {
        try {
          return await resolveSoundCloudDownload(cand.id, cand.uri)
        } catch {
          /* try next */
        }
      }
    }
    throw new Error('No downloadable exact match found for this Spotify track')
  }
  if (track.providerId === 'yandex') {
    return { url: await ymResolveStream(track.uri), hls: false }
  }
  return resolveSoundCloudDownload(track.id, track.uri)
}

const KEY = 'lp.m.offline'
const DIR = DATA_DIR // Capacitor Directory.Data
const FOLDER = 'offline'

export interface OfflineEntry {
  track: Track
  uriKey: string
  path: string
  hlsDir?: string
  size: number
  mimeType?: 'audio/mp4' | 'audio/mpeg' | 'application/vnd.apple.mpegurl'
  artPath?: string
  artLocal?: string
}

const fs = fsPlugin
const isHlsUri = (uri: string): boolean => (uri || '').includes('/stream/hls')
const safeFileKey = (id: string): string => id.replace(/[^a-zA-Z0-9._-]/g, '_')

function looksLikeHtmlOrJson(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 64)
  let text = ''
  for (let i = 0; i < n; i++) text += String.fromCharCode(bytes[i])
  const t = text.trimStart().toLowerCase()
  return t.startsWith('<!doctype') || t.startsWith('<html') || t.startsWith('{') || t.startsWith('<?xml')
}

function detectAudioFormat(bytes: Uint8Array, url: string): { ext: '.mp3' | '.m4a' | '.flac'; mime: 'audio/mpeg' | 'audio/mp4' } {
  if (bytes.length >= 8) {
    // MP4/M4A ftyp box at offset 4
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      return { ext: '.m4a', mime: 'audio/mp4' }
    }
    // FLAC header
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return { ext: '.flac', mime: 'audio/mp4' }
    }
  }
  if (/\.(m4a|mp4)(\?|$)/i.test(url)) return { ext: '.m4a', mime: 'audio/mp4' }
  return { ext: '.mp3', mime: 'audio/mpeg' }
}

function load(): OfflineEntry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]') as OfflineEntry[]
  } catch {
    return []
  }
}
function save(list: OfflineEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    /* quota — ignore */
  }
}
const uriKey = (uri: string): string => (uri || '').split('?')[0]

export function getDownloads(): OfflineEntry[] {
  return load()
}
export function downloadedTracks(): Track[] {
  return load().map((e) => e.track)
}
export function isDownloaded(id: string): boolean {
  return load().some((e) => e.track.id === id)
}
export function totalBytes(): number {
  return load().reduce((a, e) => a + (e.size || 0), 0)
}

function segExtensionFromUrl(segUrl: string, fallback: string): string {
  const clean = segUrl.split('?')[0].toLowerCase()
  if (clean.endsWith('.m4s')) return '.m4s'
  if (clean.endsWith('.mp4')) return '.mp4'
  if (clean.endsWith('.m4a')) return '.m4a'
  if (clean.endsWith('.ts')) return '.ts'
  if (clean.endsWith('.aac')) return '.aac'
  if (clean.endsWith('.mp3')) return '.mp3'
  return fallback
}

async function downloadHlsStream(
  m3u8Url: string,
  hlsFolder: string,
  plugin: NonNullable<ReturnType<typeof fsPlugin>>
): Promise<{ indexPath: string; size: number }> {
  const res = await netFetch(m3u8Url)
  if (!res.ok) throw new Error(`HLS playlist HTTP ${res.status}`)
  let playlistText = await res.text()
  let baseUrl = m3u8Url

  if (playlistText.includes('#EXT-X-STREAM-INF')) {
    const lines = playlistText.split(/\r?\n/)
    let bestBw = -1
    let bestUri: string | null = null
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim()
      if (!l.startsWith('#EXT-X-STREAM-INF')) continue
      const bwMatch = l.match(/BANDWIDTH=(\d+)/)
      const bw = bwMatch ? Number(bwMatch[1]) : 0
      const next = lines[i + 1]?.trim()
      if (next && !next.startsWith('#') && bw >= bestBw) {
        bestBw = bw
        bestUri = new URL(next, baseUrl).toString()
      }
    }
    if (!bestUri) throw new Error('HLS master playlist has no variant')
    const subRes = await netFetch(bestUri)
    if (!subRes.ok) throw new Error(`HLS variant HTTP ${subRes.status}`)
    playlistText = await subRes.text()
    baseUrl = bestUri
  }

  let initUri: string | null = null
  const segItems: { uri: string; inf: string }[] = []
  let targetDuration = 10
  let version = 3
  let pendingInf = '#EXTINF:5.0,'

  for (const raw of playlistText.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-VERSION:')) {
      const v = Number(line.slice('#EXT-X-VERSION:'.length))
      if (Number.isFinite(v) && v > 0) version = v
      continue
    }
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const d = Number(line.slice('#EXT-X-TARGETDURATION:'.length))
      if (Number.isFinite(d) && d > 0) targetDuration = d
      continue
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/)
      if (m?.[1]) initUri = new URL(m[1], baseUrl).toString()
      continue
    }
    if (line.startsWith('#EXTINF:')) {
      pendingInf = line
      continue
    }
    if (line.startsWith('#')) continue
    segItems.push({ uri: new URL(line, baseUrl).toString(), inf: pendingInf })
    pendingInf = '#EXTINF:5.0,'
  }
  if (segItems.length === 0) throw new Error('HLS playlist has no segments')

  try {
    await plugin.mkdir({ path: hlsFolder, directory: DIR, recursive: true })
  } catch {
    /* exists */
  }

  let totalLen = 0
  const m3u8Lines: string[] = [
    '#EXTM3U',
    `#EXT-X-VERSION:${initUri ? Math.max(version, 7) : version}`,
    `#EXT-X-TARGETDURATION:${Math.ceil(targetDuration)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD'
  ]

  if (initUri) {
    const initRes = await netFetchBytes(initUri)
    if (initRes.status >= 400 || initRes.bytes.length === 0) {
      throw new Error(`HLS init segment HTTP ${initRes.status}`)
    }
    const initName = 'init.mp4'
    await plugin.writeFile({
      path: `${hlsFolder}/${initName}`,
      directory: DIR,
      data: bytesToBase64(initRes.bytes),
      recursive: true
    })
    totalLen += initRes.bytes.length
    m3u8Lines.push(`#EXT-X-MAP:URI="${initName}"`)
  }

  const segNames = new Array<string>(segItems.length)
  let nextIdx = 0
  const workers = Math.min(4, segItems.length)
  const defaultExt = initUri ? '.m4s' : '.mp3'

  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (true) {
        const i = nextIdx++
        if (i >= segItems.length) break
        const seg = await netFetchBytes(segItems[i].uri)
        if (seg.status >= 400 || seg.bytes.length === 0) {
          throw new Error(`HLS segment ${seg.status}`)
        }
        const firstByte = seg.bytes[0]
        const fallbackExt = firstByte === 0x47 ? '.ts' : defaultExt
        const ext = segExtensionFromUrl(segItems[i].uri, fallbackExt)
        const segName = `seg_${String(i).padStart(4, '0')}${ext}`
        await plugin.writeFile({
          path: `${hlsFolder}/${segName}`,
          directory: DIR,
          data: bytesToBase64(seg.bytes),
          recursive: true
        })
        segNames[i] = segName
        totalLen += seg.bytes.length
      }
    })
  )

  for (let i = 0; i < segItems.length; i++) {
    m3u8Lines.push(segItems[i].inf)
    m3u8Lines.push(segNames[i])
  }
  m3u8Lines.push('#EXT-X-ENDLIST')

  const indexPath = `${hlsFolder}/index.m3u8`
  const manifestBytes = new TextEncoder().encode(m3u8Lines.join('\n') + '\n')
  await plugin.writeFile({
    path: indexPath,
    directory: DIR,
    data: bytesToBase64(manifestBytes),
    recursive: true
  })
  totalLen += manifestBytes.length
  return { indexPath, size: totalLen }
}

export async function downloadTrack(track: Track): Promise<void> {
  if (!track?.id || isDownloaded(track.id)) return
  const safeId = safeFileKey(track.id)
  const entry: OfflineEntry = {
    track,
    uriKey: uriKey(track.uri),
    path: `${FOLDER}/${safeId}.mp3`,
    size: 0,
    mimeType: 'audio/mpeg'
  }
  const plugin = fs()
  const transfer = transferPlugin()
  if (isNative() && plugin) {
    const { url, hls } = await resolveDownloadUrl(track)
    try {
      await plugin.mkdir({ path: FOLDER, directory: DIR, recursive: true })
    } catch {
      /* already exists */
    }

    if (hls || url.includes('.m3u8')) {
      const hlsFolder = `${FOLDER}/hls_${safeId}`
      const saved = await downloadHlsStream(url, hlsFolder, plugin)
      entry.hlsDir = hlsFolder
      entry.path = saved.indexPath
      entry.mimeType = 'application/vnd.apple.mpegurl'
      entry.size = saved.size
    } else {
      // Download bytes cleanly so HTTP errors/HTML redirects never get silently saved as fake MP3s
      // and we can assign the exact extension (.mp3 / .m4a / .flac) AVURLAsset expects.
      let usedTransfer = false
      if (transfer) {
        try {
          const { uri: dest } = await plugin.getUri({ path: entry.path, directory: DIR })
          await transfer.downloadFile({ url, path: dest })
          const st = await plugin.stat({ path: entry.path, directory: DIR })
          if ((st.size || 0) >= 24_576) {
            entry.size = st.size || 0
            usedTransfer = true
          }
        } catch {
          /* fall back to netFetchBytes */
        }
      }
      if (!usedTransfer) {
        const res = await netFetchBytes(url)
        if (res.status >= 400 || res.bytes.length === 0 || looksLikeHtmlOrJson(res.bytes)) {
          throw new Error(`HTTP ${res.status} audio download failed`)
        }
        const fmt = detectAudioFormat(res.bytes, url)
        entry.path = `${FOLDER}/${safeId}${fmt.ext}`
        entry.mimeType = fmt.mime
        await plugin.writeFile({
          path: entry.path,
          directory: DIR,
          data: bytesToBase64(res.bytes),
          recursive: true
        })
        entry.size = res.bytes.length
      }
    }
    if (!entry.size) throw new Error('offline download produced an empty file')

    // Cache cover locally for offline in-app + lock-screen display.
    const conv = convertSrc()
    if (track.artwork) {
      const artPath = `${FOLDER}/${safeId}.jpg`
      let savedArt = false
      if (track.artwork.startsWith('data:')) {
        const comma = track.artwork.indexOf(',')
        if (comma >= 0) {
          try {
            await plugin.writeFile({
              path: artPath,
              directory: DIR,
              data: track.artwork.slice(comma + 1),
              recursive: true
            })
            savedArt = true
          } catch {
            /* ignore */
          }
        }
      } else {
        if (transfer) {
          try {
            const { uri: artDest } = await plugin.getUri({ path: artPath, directory: DIR })
            await transfer.downloadFile({ url: track.artwork, path: artDest })
            const artStat = await plugin.stat({ path: artPath, directory: DIR }).catch(() => null)
            if (artStat?.size && artStat.size > 0) savedArt = true
          } catch {
            /* fall back to netFetchBytes */
          }
        }
        if (!savedArt) {
          try {
            const img = await netFetchBytes(track.artwork)
            if (img.status < 400 && img.bytes.length > 0) {
              await plugin.writeFile({
                path: artPath,
                directory: DIR,
                data: bytesToBase64(img.bytes),
                recursive: true
              })
              savedArt = true
            }
          } catch {
            /* cover is optional */
          }
        }
      }
      if (savedArt && conv) {
        try {
          const { uri: artDest } = await plugin.getUri({ path: artPath, directory: DIR })
          entry.artPath = artPath
          entry.artLocal = conv(artDest)
          entry.track = { ...track, artwork: entry.artLocal }
        } catch {
          /* ignore */
        }
      }
    }
  }
  save([...load().filter((e) => e.track.id !== track.id), entry])
}

export async function removeDownload(id: string): Promise<void> {
  const entry = load().find((e) => e.track.id === id)
  const plugin = fs()
  if (entry) forgetBlob(entry.uriKey)
  if (entry && isNative() && plugin) {
    if (entry.hlsDir && plugin.rmdir) {
      try {
        await plugin.rmdir({ path: entry.hlsDir, directory: DIR, recursive: true })
      } catch {
        /* ignore */
      }
    }
    try {
      await plugin.deleteFile({ path: entry.path, directory: DIR })
    } catch {
      /* already gone */
    }
    for (const artCandidate of [entry.artPath, `${FOLDER}/${safeFileKey(id)}.jpg`, `${FOLDER}/${id}.jpg`]) {
      if (!artCandidate) continue
      try {
        await plugin.deleteFile({ path: artCandidate, directory: DIR })
      } catch {
        /* ignore */
      }
    }
  }
  save(load().filter((e) => e.track.id !== id))
}

export async function removeAll(): Promise<void> {
  for (const e of load()) await removeDownload(e.track.id)
}

function sameYmBareId(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  const ba = a.replace(/^ym:/, '')
  const bb = b.replace(/^ym:/, '')
  return /^\d+$/.test(ba) && ba === bb
}

function entryMatchesIdentifier(e: OfflineEntry, idOrUri: string): boolean {
  const key = uriKey(idOrUri)
  return (
    e.uriKey === key ||
    e.track.id === idOrUri ||
    e.track.altSource?.id === idOrUri ||
    (e.track.altSource?.uri ? uriKey(e.track.altSource.uri) === key : false) ||
    sameYmBareId(e.track.id, idOrUri) ||
    sameYmBareId(e.uriKey, key)
  )
}

function findEntryForTrack(trackOrUri: Track | string): OfflineEntry | undefined {
  const list = load()
  if (typeof trackOrUri === 'string') {
    return list.find((e) => entryMatchesIdentifier(e, trackOrUri) || e.artLocal === trackOrUri)
  }
  const key = uriKey(trackOrUri.uri)
  return list.find(
    (e) =>
      e.track.id === trackOrUri.id ||
      (key && e.uriKey === key) ||
      (trackOrUri.altSource ? entryMatchesIdentifier(e, trackOrUri.altSource.id) : false)
  )
}

export function offlineArtForUri(uri: string): string | null {
  return findEntryForTrack(uri)?.artLocal || null
}

export function offlineArtFileForUri(uri: string): string | null {
  const entry = findEntryForTrack(uri)
  if (!entry) return null
  if (isNativeAudioAvailable() && entry.artPath) return `offline://${entry.artPath}`
  return entry.artLocal ? toFileUri(entry.artLocal) : null
}

export function offlineArtForTrack(track: Track): string | null {
  const entry = findEntryForTrack(track)
  if (entry?.artLocal) return entry.artLocal
  if (track.artwork?.includes('/_capacitor_file_/')) return track.artwork
  return null
}

export function offlineArtFileForTrack(track: Track): string | null {
  const entry = findEntryForTrack(track)
  if (isNativeAudioAvailable() && entry?.artPath) return `offline://${entry.artPath}`
  const art = entry?.artLocal || (track.artwork?.includes('/_capacitor_file_/') ? track.artwork : null)
  return art ? toFileUri(art) : null
}

const blobUrls = new Map<string, string>()
const MAX_BLOBS = 3

function rememberBlob(key: string, url: string): string {
  blobUrls.set(key, url)
  while (blobUrls.size > MAX_BLOBS) {
    const oldest = blobUrls.keys().next().value
    if (oldest === undefined) break
    const stale = blobUrls.get(oldest)
    blobUrls.delete(oldest)
    if (stale) {
      try {
        URL.revokeObjectURL(stale)
      } catch {
        /* ignore */
      }
    }
  }
  return url
}

function forgetBlob(key: string): void {
  const url = blobUrls.get(key)
  blobUrls.delete(key)
  if (url) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
  }
}

async function offlineUrlForEntry(entry: OfflineEntry): Promise<string | null> {
  const plugin = fs()
  if (!isNative() || !plugin) return null

  const st = await plugin.stat({ path: entry.path, directory: DIR }).catch(() => null)
  if (!st || !st.size) return null

  if (isNativeAudioAvailable()) {
    // Native iOS AVPlayer handles `offline://<relPath>` directly on disk (for MP3/M4A)
    // and via LocalOfflineServer HTTP (for HLS .m3u8) without crossing the JS bridge.
    return `offline://${entry.path}`
  }

  const streamed = await streamUrlFor(entry.path)
  if (streamed) return streamed

  const cached = blobUrls.get(entry.uriKey)
  if (cached) return cached
  if (entry.path.endsWith('.m3u8') || entry.size > MAX_BRIDGE_BYTES) return null
  try {
    const { data } = await plugin.readFile({ path: entry.path, directory: DIR })
    const mime =
      entry.mimeType === 'audio/mp4' || entry.path.endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg'
    if (data) return rememberBlob(entry.uriKey, URL.createObjectURL(base64ToBlob(data, mime)))
  } catch {
    /* unreadable — fall through */
  }
  return null
}

export async function offlineSrcForUri(uri: string): Promise<string | null> {
  const entry = load().find((e) => entryMatchesIdentifier(e, uri))
  if (!entry) return null
  return offlineUrlForEntry(entry)
}

export async function offlineSrcForTrackId(trackId: string): Promise<string | null> {
  const entry = load().find((e) => entryMatchesIdentifier(e, trackId))
  if (!entry) return null
  return offlineUrlForEntry(entry)
}

export async function offlineSrcForTrack(track: Track): Promise<string | null> {
  const entry = findEntryForTrack(track)
  if (!entry) return null
  return offlineUrlForEntry(entry)
}
