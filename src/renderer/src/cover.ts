import { useEffect, useState, type SyntheticEvent } from 'react'
import { usePlayer } from './store'
import type { CoverFallbackRequest, ProviderId, Track } from '@shared/types'
import {
  evictCachedCoverByBlobUrl,
  getCachedCoverSync,
  isCacheableUrl,
  resolveOrCacheCover,
  shouldCacheCover,
  subscribeCoverCache
} from './coverCache'

export type CoverFallbackHint =
  | Track
  | { kind: 'artist'; name: string; provider?: ProviderId }
  | { kind: 'album'; title: string; artist?: string; provider?: ProviderId }
  | null
  | undefined

/**
 * Upgrade provider artwork URLs to high-resolution variants for crisp rendering
 * on Retina and high-DPI phone displays (Yandex: 1000x1000, SoundCloud: t500x500).
 */
export function upgradeCoverUrl(url?: string): string | undefined {
  if (!url) return undefined
  // Yandex: upgrade low-res 200x200, 300x300, 400x400 to 1000x1000
  if (
    url.includes('avatars.yandex.net') ||
    url.includes('storage.yandex.net') ||
    url.includes('.yandex.net/get-')
  ) {
    return url.replace(/\/\d+x\d+([?$]|$)/, '/1000x1000$1')
  }
  // SoundCloud: upgrade low-res -large, -badge, -small to -t500x500
  if (url.includes('sndcdn.com')) {
    return url.replace(/-(large|badge|small|tiny|mini)\./, '-t500x500.')
  }
  // YouTube Music: upgrade low-res Google CDN thumbnails and default/mq/hq ytimg thumbs
  if (url.includes('googleusercontent.com') || url.includes('ggpht.com')) {
    let u = url.startsWith('//') ? `https:${url}` : url
    if (/=[whs]\d+/.test(u)) {
      u = u.replace(/=[whs]\d+[^&?\s]*/g, '=w800-h800-l90-rj')
    }
    return u.replace(/\/s\d+(?:-[^/]+)?\//g, '/s800/')
  }
  if (url.includes('ytimg.com/vi')) {
    return url.replace(/\/(?:default|mqdefault|hqdefault)\.(?:jpg|webp)(?=$|\?)/i, '/sddefault.jpg')
  }
  return url
}

export function isSpotifyCdnUrl(url?: string): boolean {
  if (!url) return false
  return (
    url.includes('scdn.co') ||
    url.includes('spotifycdn.com') ||
    url.includes(encodeURIComponent('scdn.co')) ||
    url.includes(encodeURIComponent('spotifycdn.com'))
  )
}

function isSpotifyImageSource(src: string, hint: CoverFallbackHint): boolean {
  if (isSpotifyCdnUrl(src)) return true
  if (!hint) return false
  if ('providerId' in hint) return hint.providerId === 'spotify'
  return hint.provider === 'spotify'
}

function buildFallbackRequest(hint: CoverFallbackHint): CoverFallbackRequest | null {
  if (!hint) return null
  if ('kind' in hint) {
    if (hint.kind === 'artist' && hint.name.trim()) {
      return { kind: 'artist', name: hint.name }
    }
    if (hint.kind === 'album' && hint.title.trim()) {
      return { kind: 'album', title: hint.title, artist: hint.artist }
    }
    return null
  }
  if ('title' in hint && hint.title.trim()) {
    return { kind: 'track', title: hint.title, artist: hint.artist, album: hint.album }
  }
  return null
}

const fallbackCache = new Map<string, Promise<string | null>>()
const resolvedFallbackUrls = new Map<string, string | null>()
const loadedSpotifyUrls = new Set<string>()
const failedSpotifyUrls = new Set<string>()
const coverListeners = new Set<() => void>()

let scdnDegradedUntil = 0
let scdnProbePromise: Promise<boolean> | null = null
let scdnProbeTs = 0
let lastSpSuccessAt = 0
let spErrorStreak = 0
let loadCaptureInstalled = false

function recordSpotifyImageSuccess(url: string): void {
  if (!url) return
  if (loadedSpotifyUrls.size > 2000) loadedSpotifyUrls.clear()
  loadedSpotifyUrls.add(url)
  failedSpotifyUrls.delete(url)
  lastSpSuccessAt = Date.now()
  spErrorStreak = 0
  if (scdnDegradedUntil > 0) {
    scdnDegradedUntil = 0
    notifyCoverListeners()
  }
}

function ensureSpotifyLoadCapture(): void {
  if (loadCaptureInstalled || typeof document === 'undefined') return
  loadCaptureInstalled = true
  document.addEventListener(
    'load',
    (ev) => {
      const target = ev.target
      if (!(target instanceof HTMLImageElement)) return
      const src = target.getAttribute('src') || target.currentSrc || ''
      if (!src) return
      if (target.dataset.fbStep !== 'ym' && isSpotifyCdnUrl(src)) {
        target.dataset.spLoaded = '1'
        recordSpotifyImageSuccess(src)
      }
      // Opportunistically persist successfully loaded remote artwork according to cache scope.
      if (isCacheableUrl(src) && shouldCacheCover(src)) {
        void resolveOrCacheCover(src)
      }
    },
    true
  )
}

/**
 * Resolve any remote image URL (artist avatar, album/playlist cover, mix art)
 * against the persistent IndexedDB cover cache. When cached, returns a fast
 * in-memory `blob:` URL; otherwise triggers background caching if permitted
 * by `coverCacheScope` (`'all'` vs `'library'`).
 */
export function useCachedCoverUrl(url?: string, inLibraryHint?: boolean): string | undefined {
  ensureSpotifyLoadCapture()
  const clean = upgradeCoverUrl(url) || url
  const [, setTick] = useState(0)
  const syncHit = clean && isCacheableUrl(clean) ? getCachedCoverSync(clean) : undefined

  useEffect(() => {
    if (!clean || !isCacheableUrl(clean)) return
    const bump = (): void => setTick((n) => (n + 1) % 1_000_000)
    const unsub = subscribeCoverCache(bump)
    if (!getCachedCoverSync(clean)) {
      void resolveOrCacheCover(clean, inLibraryHint)
    }
    return () => {
      unsub()
    }
  }, [clean, inLibraryHint])

  return syncHit || clean
}

function notifyCoverListeners(): void {
  for (const fn of coverListeners) {
    try {
      fn()
    } catch {
      /* ignore */
    }
  }
}

export function isSpotifyCdnDegraded(): boolean {
  return Date.now() < scdnDegradedUntil
}

export function markSpotifyCdnDegraded(): void {
  if (Date.now() - lastSpSuccessAt < 10_000) return
  const was = isSpotifyCdnDegraded()
  scdnDegradedUntil = Date.now() + 90_000
  if (!was) notifyCoverListeners()
}

/**
 * Fast reachability probe for Spotify's image CDN (`i.scdn.co`) so clients without
 * VPN don't hang 20-30s per image waiting for TCP/TLS timeout before switching to
 * Yandex fallback covers. Cached for 90s; immediately yields true if a Spotify
 * image recently loaded successfully.
 */
export function probeSpotifyCdn(): Promise<boolean> {
  if (Date.now() - lastSpSuccessAt < 30_000) {
    scdnDegradedUntil = 0
    return Promise.resolve(true)
  }
  if (isSpotifyCdnDegraded()) return Promise.resolve(false)
  if (Date.now() - scdnProbeTs < 90_000 && scdnProbePromise) return scdnProbePromise
  scdnProbeTs = Date.now()
  scdnProbePromise = new Promise<boolean>((resolve) => {
    let settled = false
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      ctrl?.abort()
      if (Date.now() - lastSpSuccessAt < 10_000) {
        resolve(true)
        return
      }
      markSpotifyCdnDegraded()
      resolve(false)
    }, 4500)
    fetch('https://i.scdn.co/favicon.ico', {
      method: 'HEAD',
      mode: 'no-cors',
      signal: ctrl?.signal
    })
      .then(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        scdnDegradedUntil = 0
        spErrorStreak = 0
        resolve(true)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (Date.now() - lastSpSuccessAt < 10_000) {
          resolve(true)
          return
        }
        markSpotifyCdnDegraded()
        resolve(false)
      })
  })
  return scdnProbePromise
}

function lookupYandexFallback(key: string, req: CoverFallbackRequest): Promise<string | null> {
  const existing = fallbackCache.get(key)
  if (existing) return existing
  const p = window.api
    .resolveCoverFallback(req)
    .then((u) => {
      const resolved = u ? upgradeCoverUrl(u) || u : null
      if (resolvedFallbackUrls.size > 600) resolvedFallbackUrls.clear()
      resolvedFallbackUrls.set(key, resolved)
      notifyCoverListeners()
      return resolved
    })
    .catch(() => {
      resolvedFallbackUrls.set(key, null)
      return null
    })
  if (fallbackCache.size > 600) fallbackCache.clear()
  fallbackCache.set(key, p)
  return p
}

export function getCachedTrackCoverFallback(track?: Track | null): string | undefined {
  const req = buildFallbackRequest(track)
  if (!req) return undefined
  const hit = resolvedFallbackUrls.get(JSON.stringify(req))
  return hit || undefined
}

export async function lookupTrackCoverFallback(track?: Track | null): Promise<string | null> {
  const req = buildFallbackRequest(track)
  if (!req || typeof window === 'undefined' || typeof window.api?.resolveCoverFallback !== 'function') {
    return null
  }
  return lookupYandexFallback(JSON.stringify(req), req)
}

/**
 * Resilient image error handler: retries once via desktop Electron `media://remote/`
 * proxy (skipped on Capacitor and for degraded Spotify CDNs), then falls back to
 * YouTube `hqdefault.jpg` or Yandex Music covers/avatars for unreachable Spotify CDNs.
 */
export function handleCoverError(
  e: SyntheticEvent<HTMLImageElement>,
  hint?: CoverFallbackHint
): void {
  const img = e.currentTarget
  const step = img.dataset.fbStep || '0'
  const src = img.getAttribute('src') || ''
  if (step === 'ym') {
    img.style.display = 'none'
    return
  }

  if (src.startsWith('blob:')) {
    const orig = evictCachedCoverByBlobUrl(src)
    if (orig) {
      img.dataset.fbStep = '0'
      img.src = orig
      return
    }
  }

  const isSpImg = isSpotifyImageSource(src, hint)
  if (isSpImg) {
    if (src) {
      if (failedSpotifyUrls.size > 1000) failedSpotifyUrls.clear()
      failedSpotifyUrls.add(src)
      loadedSpotifyUrls.delete(src)
    }
    spErrorStreak++
    // Only mark the entire CDN degraded after consecutive failures with no recent successes
    if (spErrorStreak >= 3 && Date.now() - lastSpSuccessAt > 10_000) {
      markSpotifyCdnDegraded()
    }
  }

  const hasMedia =
    typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent)
  if (step === '0' && /^https?:\/\//.test(src) && hasMedia && !isSpImg) {
    img.dataset.fbStep = '1'
    img.src = `media://remote/${encodeURIComponent(src)}`
    return
  }

  const trackHint = hint && 'providerId' in hint ? hint : undefined
  if ((step === '0' || step === '1') && trackHint?.providerId === 'youtube' && trackHint.uri) {
    const bare = trackHint.uri.replace(/^yt:/, '')
    const ytFallback = `https://i.ytimg.com/vi/${bare}/hqdefault.jpg`
    const proxiedFallback = hasMedia
      ? `media://remote/${encodeURIComponent(ytFallback)}`
      : ytFallback
    if (!src.includes(ytFallback) && !src.includes(encodeURIComponent(ytFallback))) {
      img.dataset.fbStep = '2'
      img.src = proxiedFallback
      return
    }
  }

  // Yandex fallback: if /1000x1000 isn't available on an older release, retry /400x400
  if (
    (step === '0' || step === '1') &&
    (src.includes('yandex.net/get-') || src.includes('avatars.yandex.net')) &&
    src.includes('/1000x1000')
  ) {
    img.dataset.fbStep = '2'
    img.src = src.replace('/1000x1000', '/400x400')
    return
  }

  if (
    isSpImg &&
    typeof window !== 'undefined' &&
    typeof window.api?.resolveCoverFallback === 'function'
  ) {
    const req = buildFallbackRequest(hint)
    if (req) {
      const reqKey = JSON.stringify(req)
      const cachedUrl = resolvedFallbackUrls.get(reqKey)
      if (cachedUrl) {
        img.dataset.fbStep = 'ym'
        img.dataset.fbTarget = reqKey
        img.style.display = ''
        img.src = cachedUrl
        return
      }
      img.dataset.fbStep = 'ym'
      img.dataset.fbTarget = reqKey
      img.style.display = 'none'
      void lookupYandexFallback(reqKey, req).then((ymUrl) => {
        if (!ymUrl || !img.isConnected || img.dataset.fbTarget !== reqKey) return
        img.style.display = ''
        img.src = ymUrl
      })
      return
    }
  }

  img.style.display = 'none'
}

/**
 * Resolve a track's display cover: a user-set custom cover wins over the
 * provider artwork. When Spotify's image CDN is unreachable, switches rapidly
 * to cached/resolved Yandex covers without waiting for slow per-image timeouts.
 */
export function useCover(track?: Track | null): string | undefined {
  ensureSpotifyLoadCapture()
  const custom = usePlayer((s) => (track ? s.customCovers[track.id] : undefined))
  const [, setTick] = useState(0)

  const primary = track ? upgradeCoverUrl(track.artwork) : undefined
  const cachedPrimary = useCachedCoverUrl(!custom ? primary : undefined)
  const primaryInDiskCache = Boolean(primary && cachedPrimary && cachedPrimary.startsWith('blob:'))
  const alreadyLoaded = Boolean(primary && loadedSpotifyUrls.has(primary))
  const explicitFailed = Boolean(primary && failedSpotifyUrls.has(primary))

  const needsSpotifyFallback =
    !custom &&
    !primaryInDiskCache &&
    !alreadyLoaded &&
    track?.providerId === 'spotify' &&
    isSpotifyCdnUrl(track.artwork) &&
    typeof window !== 'undefined' &&
    typeof window.api?.resolveCoverFallback === 'function'

  const req = needsSpotifyFallback ? buildFallbackRequest(track) : null
  const reqKey = req ? JSON.stringify(req) : ''
  const cachedFallback = reqKey ? resolvedFallbackUrls.get(reqKey) : undefined
  const cachedFallbackBlob = useCachedCoverUrl(
    cachedFallback && (explicitFailed || isSpotifyCdnDegraded()) ? cachedFallback : undefined
  )

  useEffect(() => {
    if (!needsSpotifyFallback || !req || !reqKey) return
    const bump = (): void => setTick((n) => (n + 1) % 1_000_000)
    coverListeners.add(bump)
    if (resolvedFallbackUrls.get(reqKey) === undefined) {
      if (explicitFailed || (isSpotifyCdnDegraded() && Date.now() - lastSpSuccessAt > 10_000)) {
        void lookupYandexFallback(reqKey, req)
      } else if (Date.now() - lastSpSuccessAt > 10_000) {
        void probeSpotifyCdn().then((ok) => {
          if (!ok && (!primary || (!loadedSpotifyUrls.has(primary) && !getCachedCoverSync(primary)))) {
            void lookupYandexFallback(reqKey, req)
          }
        })
      }
    }
    return () => {
      coverListeners.delete(bump)
    }
  }, [needsSpotifyFallback, reqKey, explicitFailed, primary])

  if (!track) return undefined
  if (custom) return custom
  if (primaryInDiskCache) return cachedPrimary
  if (alreadyLoaded) return cachedPrimary || primary
  if (cachedFallback && (explicitFailed || isSpotifyCdnDegraded())) {
    return cachedFallbackBlob || cachedFallback
  }
  return cachedPrimary || primary
}

/** Non-reactive resolver for places that already have customCovers in hand. */
export function coverOf(track: Track, customCovers: Record<string, string>): string | undefined {
  ensureSpotifyLoadCapture()
  const custom = customCovers[track.id]
  if (custom) return custom
  const primary = upgradeCoverUrl(track.artwork)
  if (primary) {
    const diskHit = getCachedCoverSync(primary)
    if (diskHit) return diskHit
  }
  if (primary && loadedSpotifyUrls.has(primary)) return primary
  if (
    track.providerId === 'spotify' &&
    isSpotifyCdnUrl(track.artwork) &&
    ((primary && failedSpotifyUrls.has(primary)) || isSpotifyCdnDegraded())
  ) {
    const fb = getCachedCoverSync(getCachedTrackCoverFallback(track)) || getCachedTrackCoverFallback(track)
    if (fb) return fb
  }
  return primary
}
