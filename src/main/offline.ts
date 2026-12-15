import { promises as fs } from 'fs'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { createHash } from 'crypto'
import { app, net } from 'electron'
import type { Track } from '../shared/types'
import * as soundcloud from './soundcloud'
import * as yandex from './yandex'
import * as ytmusic from './ytmusic'
import { rankSpotifyCrossSourceMatches } from './crossSource'

// Offline cache for SoundCloud and Yandex Music tracks. We download the resolved
// progressive MP3 to userData/offline and remember it in an index keyed by track
// id. On desktop this is mostly a convenience/parity feature (mobile builds have it).
//
// SoundCloud HLS streams aren't cached (would require muxing segments) — the
// renderer falls back to streaming for those. Yandex always resolves to a single
// signed MP3, so it caches cleanly.

const dir = (): string => join(app.getPath('userData'), 'offline')
const indexFile = (): string => join(dir(), 'index.json')

interface OfflineEntry {
  track: Track
  file: string // absolute path to the downloaded audio
  cover?: string // absolute path to the downloaded cover art, when the track had one
  size: number
  savedAt: number
}

let index: Record<string, OfflineEntry> = {}
let ready = false

async function ensureDir(): Promise<void> {
  if (ready) return
  await fs.mkdir(dir(), { recursive: true })
  ready = true
}

/** media:// URL that serves a cached local file (audio or cover). */
function mediaLocal(absPath: string): string {
  return 'media://local/' + pathToFileURL(absPath).pathname.replace(/^\//, '')
}

export async function init(): Promise<void> {
  try {
    const raw = await fs.readFile(indexFile(), 'utf-8')
    const parsed = JSON.parse(raw) as Record<string, OfflineEntry>
    index = parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    index = {}
  }
  // Drop entries whose files vanished or truncated legacy 1 MB YT caches (37-64s cutoff bug).
  let changed = false
  for (const [id, entry] of Object.entries(index)) {
    const isBrokenLegacyYt =
      entry.track?.providerId === 'youtube' &&
      (entry.track.durationSec || 0) > 72 &&
      entry.size === 1049600
    if (isBrokenLegacyYt) {
      try {
        await fs.unlink(entry.file)
      } catch {
        /* ignore */
      }
      if (entry.cover) {
        try {
          await fs.unlink(entry.cover)
        } catch {
          /* ignore */
        }
      }
      delete index[id]
      changed = true
      continue
    }
    try {
      await fs.access(entry.file)
    } catch {
      delete index[id]
      changed = true
    }
  }
  if (changed) await persist()
}

async function persist(): Promise<void> {
  try {
    await ensureDir()
    await fs.writeFile(indexFile(), JSON.stringify(index), 'utf-8')
  } catch {
    /* best-effort */
  }
}

/** Track ids that are available offline. */
export function listIds(): string[] {
  return Object.keys(index)
}

/** Full offline track list (for an Offline view, if added later). */
export function listTracks(): Track[] {
  return Object.values(index)
    .sort((a, b) => b.savedAt - a.savedAt)
    .map((e) => e.track)
}

export function isCached(trackId: string): boolean {
  return !!index[trackId]
}

/** Local media:// URL for a cached track, or null when not downloaded. */
export function localUrl(trackId: string): string | null {
  const entry = index[trackId]
  if (!entry) return null
  return mediaLocal(entry.file)
}

/**
 * Download an HLS (.m3u8) stream by resolving optional variant playlists,
 * fetching the init map (`#EXT-X-MAP`) + all media segments, and concatenating
 * them into a single playable buffer (.m4a for fMP4/AAC or .mp3 for MPEG).
 */
async function downloadHlsStream(
  m3u8Url: string
): Promise<{ buf: Buffer; ext: '.m4a' | '.mp3' } | null> {
  const res = await net.fetch(m3u8Url)
  if (!res.ok) return null
  let playlistText = await res.text()
  let baseUrl = m3u8Url

  // Master playlist -> follow highest-bandwidth variant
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
    if (!bestUri) return null
    const subRes = await net.fetch(bestUri)
    if (!subRes.ok) return null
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
  if (segUris.length === 0) return null

  const allUrls = initUri ? [initUri, ...segUris] : segUris
  const parts = new Array<Buffer>(allUrls.length)
  let nextIdx = 0
  const workers = Math.min(4, allUrls.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (true) {
        const i = nextIdx++
        if (i >= allUrls.length) break
        const segRes = await net.fetch(allUrls[i])
        if (!segRes.ok) throw new Error(`HLS segment ${segRes.status}`)
        parts[i] = Buffer.from(await segRes.arrayBuffer())
      }
    })
  )

  const buf = Buffer.concat(parts)
  if (buf.length === 0) return null
  const isMp4 =
    !!initUri ||
    segUris.some((u) => /\.(m4s|mp4|m4a)(\?|$)/i.test(u))
  return { buf, ext: isMp4 ? '.m4a' : '.mp3' }
}

async function verifyAudioDuration(
  buf: Buffer,
  ext: '.mp3' | '.m4a' | '.webm',
  expectedSec?: number,
  rejectPreview = false
): Promise<boolean> {
  if (!expectedSec && !rejectPreview) return true
  try {
    const mm = await import('music-metadata')
    const mime =
      ext === '.webm' ? 'audio/webm' : ext === '.m4a' ? 'audio/mp4' : 'audio/mpeg'
    const meta = await mm.parseBuffer(buf, mime)
    const dur = meta.format.duration || 0
    if (!dur) return true
    if (rejectPreview && (!expectedSec || expectedSec > 45) && dur <= 35) return false
    if (expectedSec && expectedSec > 10 && dur < expectedSec * 0.7) return false
    return true
  } catch {
    return true
  }
}

async function resolveDirectBytes(
  track: Track,
  ymFullOnly = false
): Promise<{ buf: Buffer; ext: '.mp3' | '.m4a' | '.webm' } | null> {
  if (track.providerId === 'soundcloud') {
    if (track.uri.includes('/stream/hls')) {
      const progUrl = await soundcloud.getProgressiveTranscodingUrl(track.id)
      if (progUrl) {
        const streamUrl = await soundcloud.resolveStream(progUrl)
        const res = await net.fetch(streamUrl)
        if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()), ext: '.mp3' }
      } else {
        const m3u8Url = await soundcloud.resolveStream(track.uri)
        const hls = await downloadHlsStream(m3u8Url)
        if (hls) return hls
      }
    } else {
      const streamUrl = await soundcloud.resolveStream(track.uri)
      const res = await net.fetch(streamUrl)
      if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()), ext: '.mp3' }
    }
    return null
  }

  if (track.providerId === 'yandex') {
    const streamUrl = await yandex.resolveStream(track.uri, ymFullOnly)
    const res = await net.fetch(streamUrl)
    if (!res.ok) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0) return null
    return { buf, ext: '.mp3' }
  }

  if (track.providerId === 'youtube') {
    const dl = await ytmusic.downloadAudio(track.uri)
    if (!dl) return null
    const ok = await verifyAudioDuration(dl.buf, dl.ext, track.durationSec, false)
    return ok ? dl : null
  }

  return null
}

async function resolveSpotifyCrossSourceBytes(
  track: Track
): Promise<{ buf: Buffer; ext: '.mp3' | '.m4a' | '.webm' } | null> {
  const ranked = await rankSpotifyCrossSourceMatches(track, 'auto')
  for (const cand of ranked) {
    try {
      const dl = await resolveDirectBytes(cand, cand.providerId === 'yandex')
      if (!dl || dl.buf.length === 0) continue
      const ok = await verifyAudioDuration(
        dl.buf,
        dl.ext,
        track.durationSec,
        cand.providerId === 'yandex'
      )
      if (ok) return dl
    } catch {
      /* try next exact match */
    }
  }
  return null
}

/**
 * Download a track for offline use (direct SoundCloud/Yandex/YouTube, linked
 * `altSource`, or exact-match cross-source resolution for Spotify). Also caches cover art.
 */
export async function download(track: Track): Promise<Track | null> {
  if (index[track.id]) return index[track.id].track
  try {
    await ensureDir()
    let dl: { buf: Buffer; ext: '.mp3' | '.m4a' | '.webm' } | null = null

    if (track.altSource) {
      const ymFullOnly = track.altSource.providerId === 'yandex'
      dl = await resolveDirectBytes(track.altSource, ymFullOnly)
      if (dl && ymFullOnly) {
        const ok = await verifyAudioDuration(dl.buf, dl.ext, track.durationSec, true)
        if (!ok) dl = null
      }
    } else if (track.providerId === 'spotify') {
      dl = await resolveSpotifyCrossSourceBytes(track)
    } else {
      dl = await resolveDirectBytes(track)
    }

    if (!dl || dl.buf.length === 0) return null
    const { buf, ext } = dl
    const base = createHash('sha1').update(track.id).digest('hex')
    const file = join(dir(), base + ext)
    await fs.writeFile(file, buf)

    // Best-effort cover download, so the track keeps its art offline.
    let cover: string | undefined
    const stored: Track = { ...track }
    if (track.artwork && /^https?:\/\//.test(track.artwork)) {
      try {
        const coverRes = await net.fetch(track.artwork)
        if (coverRes.ok) {
          const coverBuf = Buffer.from(await coverRes.arrayBuffer())
          if (coverBuf.length > 0) {
            const ext = /\.png(\?|$)/i.test(track.artwork) ? '.png' : '.jpg'
            cover = join(dir(), base + ext)
            await fs.writeFile(cover, coverBuf)
            stored.artwork = mediaLocal(cover)
          }
        }
      } catch {
        /* cover is optional — keep the remote artwork URL */
      }
    }

    index[track.id] = { track: stored, file, cover, size: buf.length, savedAt: Date.now() }
    await persist()
    return stored
  } catch {
    return null
  }
}

/** Remove a cached track (deletes the audio + cover files + index entry). */
export async function remove(trackId: string): Promise<void> {
  const entry = index[trackId]
  if (!entry) return
  try {
    await fs.unlink(entry.file)
  } catch {
    /* already gone */
  }
  if (entry.cover) {
    try {
      await fs.unlink(entry.cover)
    } catch {
      /* already gone */
    }
  }
  delete index[trackId]
  await persist()
}

/** Delete every cached track. */
export async function clear(): Promise<void> {
  await Promise.all(Object.keys(index).map((id) => remove(id)))
}

/** Total bytes used by the offline cache. */
export function totalSize(): number {
  return Object.values(index).reduce((sum, e) => sum + (e.size || 0), 0)
}
