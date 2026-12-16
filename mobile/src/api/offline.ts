// Offline downloads. Saves a track's audio (progressive MP3 or SoundCloud HLS)
// and cover artwork to device storage so playback + lock-screen art work
// completely offline on iOS and Android.
import type { Track } from '@shared/types'
import { resolveStream as scResolveStream } from './soundcloud'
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

async function resolveDownloadUrl(
  track: Track
): Promise<{ url: string; hls: boolean }> {
  if (track.altSource) {
    if (track.altSource.providerId === 'yandex') {
      return { url: await ymResolveStream(track.altSource.uri), hls: false }
    }
    if (track.altSource.providerId === 'soundcloud') {
      return {
        url: await scResolveStream(track.altSource.uri),
        hls: isHlsUri(track.altSource.uri)
      }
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
          return {
            url: await scResolveStream(cand.uri),
            hls: isHlsUri(cand.uri)
          }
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
  return { url: await scResolveStream(track.uri), hls: isHlsUri(track.uri) }
}

const KEY = 'lp.m.offline'
const DIR = DATA_DIR // Capacitor Directory.Data
const FOLDER = 'offline'

export interface OfflineEntry {
  track: Track
  uriKey: string
  path: string
  size: number
  mimeType?: 'audio/mp4' | 'audio/mpeg'
  artPath?: string
  artLocal?: string
}

const fs = fsPlugin
const isHlsUri = (uri: string): boolean => (uri || '').includes('/stream/hls')
const safeFileKey = (id: string): string => id.replace(/[^a-zA-Z0-9._-]/g, '_')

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

async function downloadHlsStream(
  m3u8Url: string
): Promise<{ bytes: Uint8Array; ext: '.m4a' | '.mp3'; mimeType: 'audio/mp4' | 'audio/mpeg' }> {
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
  const segUris: string[] = []
  for (const raw of playlistText.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/)
      if (m?.[1]) initUri = new URL(m[1], baseUrl).toString()
      continue
    }
    if (line.startsWith('#')) continue
    segUris.push(new URL(line, baseUrl).toString())
  }
  if (segUris.length === 0) throw new Error('HLS playlist has no segments')

  const allUrls = initUri ? [initUri, ...segUris] : segUris
  const parts = new Array<Uint8Array>(allUrls.length)
  let nextIdx = 0
  let totalLen = 0
  const workers = Math.min(4, allUrls.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (true) {
        const i = nextIdx++
        if (i >= allUrls.length) break
        const seg = await netFetchBytes(allUrls[i])
        if (seg.status >= 400 || seg.bytes.length === 0) {
          throw new Error(`HLS segment ${seg.status}`)
        }
        parts[i] = seg.bytes
        totalLen += seg.bytes.length
      }
    })
  )

  const merged = new Uint8Array(totalLen)
  let offset = 0
  for (const p of parts) {
    merged.set(p, offset)
    offset += p.length
  }
  const isMp4 =
    Boolean(initUri) ||
    segUris.some((u) => /\.(m4s|mp4|m4a)(\?|$)/i.test(u))
  return {
    bytes: merged,
    ext: isMp4 ? '.m4a' : '.mp3',
    mimeType: isMp4 ? 'audio/mp4' : 'audio/mpeg'
  }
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
      const muxed = await downloadHlsStream(url)
      entry.path = `${FOLDER}/${safeId}${muxed.ext}`
      entry.mimeType = muxed.mimeType
      await plugin.writeFile({
        path: entry.path,
        directory: DIR,
        data: bytesToBase64(muxed.bytes),
        recursive: true
      })
      entry.size = muxed.bytes.length
    } else if (transfer) {
      const { uri: dest } = await plugin.getUri({ path: entry.path, directory: DIR })
      await transfer.downloadFile({ url, path: dest })
      const st = await plugin.stat({ path: entry.path, directory: DIR })
      entry.size = st.size || 0
    } else {
      const res = await netFetchBytes(url)
      if (res.status >= 400 || res.bytes.length === 0) throw new Error(`HTTP ${res.status}`)
      await plugin.writeFile({
        path: entry.path,
        directory: DIR,
        data: bytesToBase64(res.bytes),
        recursive: true
      })
      entry.size = res.bytes.length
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

function findEntryForTrack(trackOrUri: Track | string): OfflineEntry | undefined {
  const list = load()
  if (typeof trackOrUri === 'string') {
    const key = uriKey(trackOrUri)
    return list.find((e) => e.uriKey === key || e.artLocal === trackOrUri)
  }
  const key = uriKey(trackOrUri.uri)
  return list.find((e) => e.track.id === trackOrUri.id || (key && e.uriKey === key))
}

export function offlineArtForUri(uri: string): string | null {
  return findEntryForTrack(uri)?.artLocal || null
}

export function offlineArtFileForUri(uri: string): string | null {
  const art = offlineArtForUri(uri)
  return art ? toFileUri(art) : null
}

export function offlineArtForTrack(track: Track): string | null {
  const entry = findEntryForTrack(track)
  if (entry?.artLocal) return entry.artLocal
  if (track.artwork?.includes('/_capacitor_file_/')) return track.artwork
  return null
}

export function offlineArtFileForTrack(track: Track): string | null {
  const art = offlineArtForTrack(track)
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

export async function offlineSrcForUri(uri: string): Promise<string | null> {
  const plugin = fs()
  if (!isNative() || !plugin) return null
  const key = uriKey(uri)
  const entry = load().find((e) => e.uriKey === key)
  if (!entry) return null

  const needsBytes = isNativeAudioAvailable()
  if (!needsBytes) {
    const streamed = await streamUrlFor(entry.path)
    if (streamed) return streamed
  }

  const cached = blobUrls.get(key)
  if (cached) return cached
  if (!needsBytes && entry.size > MAX_BRIDGE_BYTES) return null
  try {
    const { data } = await plugin.readFile({ path: entry.path, directory: DIR })
    const mime =
      entry.mimeType || (entry.path.endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg')
    if (data) return rememberBlob(key, URL.createObjectURL(base64ToBlob(data, mime)))
  } catch {
    /* unreadable — fall through */
  }
  return null
}
