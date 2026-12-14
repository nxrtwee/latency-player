import type { SyntheticEvent } from 'react'
import { usePlayer } from './store'
import type { CoverFallbackRequest, ProviderId, Track } from '@shared/types'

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
  return url
}

function isSpotifyImageSource(src: string, hint: CoverFallbackHint): boolean {
  if (
    src.includes('scdn.co') ||
    src.includes('spotifycdn.com') ||
    src.includes(encodeURIComponent('scdn.co')) ||
    src.includes(encodeURIComponent('spotifycdn.com'))
  ) {
    return true
  }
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

function lookupYandexFallback(key: string, req: CoverFallbackRequest): Promise<string | null> {
  const existing = fallbackCache.get(key)
  if (existing) return existing
  const p = window.api
    .resolveCoverFallback(req)
    .then((u) => (u ? upgradeCoverUrl(u) || u : null))
    .catch(() => null)
  if (fallbackCache.size > 600) fallbackCache.clear()
  fallbackCache.set(key, p)
  return p
}

/**
 * Resilient image error handler: retries once via desktop `media://remote/` proxy
 * (bypasses CDN/TLS/referrer drops), then falls back to YouTube `hqdefault.jpg`
 * for YT tracks or Yandex Music covers/avatars for unreachable Spotify CDNs
 * before hiding the broken element cleanly.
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

  const hasMedia =
    typeof window !== 'undefined' &&
    location.protocol !== 'http:' &&
    location.protocol !== 'https:'
  if (step === '0' && /^https?:\/\//.test(src) && hasMedia) {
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

  if (
    isSpotifyImageSource(src, hint) &&
    typeof window !== 'undefined' &&
    typeof window.api?.resolveCoverFallback === 'function'
  ) {
    const req = buildFallbackRequest(hint)
    if (req) {
      const reqKey = JSON.stringify(req)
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
 * provider artwork. Subscribes to the customCovers map, so a change re-renders
 * exactly the surfaces showing this track.
 */
export function useCover(track?: Track | null): string | undefined {
  return usePlayer((s) => {
    if (!track) return undefined
    const custom = s.customCovers[track.id]
    return custom ? custom : upgradeCoverUrl(track.artwork)
  })
}

/** Non-reactive resolver for places that already have customCovers in hand. */
export function coverOf(track: Track, customCovers: Record<string, string>): string | undefined {
  return customCovers[track.id] ?? upgradeCoverUrl(track.artwork)
}
