// Lock-screen / OS media controls.
//
//   • iOS: the NativeAudioBridge (WKScriptMessageHandler in AppDelegate.swift)
//     owns the MPRemoteCommandCenter. When the lock screen shows prev/next-track
//     buttons and the user taps them, the bridge fires nextTrack/previousTrack
//     events via window.__nativeAudioEvent → store.prev()/next(). We also push
//     metadata (title/artist/artwork) to the bridge for lock-screen display.
//     Actual audio playback stays with <audio> (AVPlayer can't handle blob: URLs).
//   • Android: the embedded System WebView does NOT publish navigator.mediaSession
//     to the system. We bridge to a native MediaSession via the
//     @jofr/capacitor-media-session plugin.
//   • Browser (dev): the W3C Media Session API (navigator.mediaSession) works
//     in Chrome for OS media overlay.
import { usePlayer } from '@renderer/store'
import {
  getCachedTrackCoverFallback,
  isSpotifyCdnDegraded,
  isSpotifyCdnUrl,
  lookupTrackCoverFallback,
  markSpotifyCdnDegraded,
  probeSpotifyCdn
} from '@renderer/cover'
import { toFileUri } from './capfs'
import { offlineArtFileForTrack } from './offline'

// ---- native Android plugin bridge types --------------------------------------
interface MediaImage { src: string; sizes?: string; type?: string }
interface NativeMediaSession {
  setMetadata(o: { title?: string; artist?: string; album?: string; artwork?: MediaImage[] }): Promise<void>
  setPlaybackState(o: { playbackState: 'none' | 'paused' | 'playing' }): Promise<void>
  setPositionState(o: { duration?: number; position?: number; playbackRate?: number }): Promise<void>
  setActionHandler(o: { action: string }, handler: ((details: { action: string; seekTime?: number | null }) => void) | null): Promise<void>
}
interface CapGlobal {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: { MediaSession?: NativeMediaSession }
}

export function installMediaSession(): void {
  const cap = (window as unknown as { Capacitor?: CapGlobal }).Capacitor
  const native = cap?.Plugins?.MediaSession
  if (cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android' && native) {
    installAndroid(native)
    return
  }
  // On iOS, NEVER use navigator.mediaSession — WKWebView forces ±10s skip
  // buttons when it owns the media session. We use the native bridge instead.
  // Even if the bridge isn't installed yet (it installs in applicationDidBecomeActive),
  // we set up the JS side now and the bridge will pick up events when ready.
  if (cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios') {
    installNativeIOS()
    return
  }
  installWeb()
}

// ---- iOS: NativeAudioBridge → store + metadata push -------------------------
function installNativeIOS(): void {
  const get = usePlayer.getState

  // Set up the global event listener for the native bridge.
  // The bridge (installed in AppDelegate's applicationDidBecomeActive) will call
  // window.__nativeAudioEvent({ _event: 'nextTrack' }) etc. when the user taps
  // prev/next on the lock screen.
  const prev = (window as unknown as { __nativeAudioEvent?: (evt: Record<string, unknown>) => void }).__nativeAudioEvent
  ;(window as unknown as { __nativeAudioEvent: (evt: Record<string, unknown>) => void }).__nativeAudioEvent = (evt) => {
    // Chain to any previously-set handler
    if (prev) prev(evt)
    const name = evt._event as string | undefined
    if (name === 'nextTrack') get().next()
    else if (name === 'previousTrack') get().prev()
    else if (name === 'remoteLike') {
      const current = get().queue[get().currentIndex]
      if (current) {
        const curLiked = get().likedIds.has(current.id)
        if (typeof evt.liked !== 'boolean' || curLiked !== evt.liked) {
          void get().toggleLike(current)
        }
      }
    } else if (name === 'remoteSeek') {
      const pos = typeof evt.position === 'number' && Number.isFinite(evt.position) ? Math.max(0, evt.position) : null
      if (pos !== null) {
        if (evt.nativeHandled) {
          usePlayer.setState({ positionSec: pos })
        } else {
          get().seek(pos)
        }
      }
    }
  }

  // Push track metadata to the native bridge for lock-screen display.
  // Single authoritative writer on iOS so per-provider audio handles never overwrite
  // artwork, rate, or like status out of order.
  const sendToNative = (msg: Record<string, unknown>): void => {
    try {
      const handler = (window as unknown as { webkit?: { messageHandlers?: Record<string, { postMessage: (m: unknown) => void }> } })
        .webkit?.messageHandlers?.latencyAudio
      handler?.postMessage(msg)
    } catch { /* bridge not installed yet — will work on next track change */ }
  }

  // Listen for native artwork failures (e.g. Spotify CDN blocked/timed out) and
  // immediately replace with Yandex fallback artwork on the iOS lock screen.
  const pushYandexArtworkFallback = (track: ReturnType<typeof get>['queue'][number]): void => {
    if (typeof window.api?.resolveCoverFallback !== 'function') return
    const targetId = track.id
    void lookupTrackCoverFallback(track).then((ymUrl) => {
      if (!ymUrl) return
      const cur = get().queue[get().currentIndex]
      if (!cur || cur.id !== targetId) return
      sendToNative({ action: 'setArtwork', trackId: targetId, artwork: ymUrl })
    })
  }

  const prevChain = (window as unknown as { __nativeAudioEvent?: (evt: Record<string, unknown>) => void }).__nativeAudioEvent
  ;(window as unknown as { __nativeAudioEvent: (evt: Record<string, unknown>) => void }).__nativeAudioEvent = (evt) => {
    if (prevChain) prevChain(evt)
    if (evt._event === 'artworkFailed') {
      const url = typeof evt.url === 'string' ? evt.url : ''
      if (isSpotifyCdnUrl(url)) markSpotifyCdnDegraded()
      const current = get().queue[get().currentIndex]
      if (current && (current.providerId === 'spotify' || isSpotifyCdnUrl(url))) {
        pushYandexArtworkFallback(current)
      }
    }
  }

  let lastTrackId = ''
  let lastPlaying: boolean | null = null
  let lastPosWhole = -1
  let lastDuration = 0
  let lastLiked: boolean | null = null
  let lastRate = 1
  usePlayer.subscribe((s) => {
    const track = s.queue[s.currentIndex]
    if (!track) { lastTrackId = ''; lastPlaying = null; lastLiked = null; lastDuration = 0; lastRate = 1; return }
    const liked = s.likedIds.has(track.id)
    const rate = s.playbackSpeed || 1
    if (track.id !== lastTrackId) {
      lastTrackId = track.id
      lastLiked = liked
      const custom = s.customCovers[track.id]
      const offlineArt = offlineArtFileForTrack(track)
      const cachedYandex =
        !custom && !offlineArt && track.providerId === 'spotify' && isSpotifyCdnDegraded()
          ? getCachedTrackCoverFallback(track)
          : undefined
      const art = custom || offlineArt || cachedYandex || track.artwork
      sendToNative({
        action: 'setMetadata',
        trackId: track.id,
        title: track.title,
        artist: track.artist || 'Latency',
        artwork: art || undefined,
        duration: s.durationSec || track.durationSec || 0,
        liked,
        explicit: Boolean(track.explicit),
        playbackRate: rate
      })
      if (!custom && !offlineArt && !cachedYandex && track.providerId === 'spotify' && isSpotifyCdnUrl(art)) {
        if (isSpotifyCdnDegraded()) {
          pushYandexArtworkFallback(track)
        } else {
          void probeSpotifyCdn().then((ok) => {
            if (!ok) pushYandexArtworkFallback(track)
          })
        }
      }
      lastPlaying = null // force a playback-state push for the new track
      lastPosWhole = Math.floor(s.positionSec)
      lastDuration = s.durationSec || track.durationSec || 0
      lastRate = rate
    } else if (liked !== lastLiked) {
      lastLiked = liked
      sendToNative({ action: 'setLiked', liked })
    }
    const posWhole = Math.floor(s.positionSec)
    const dur = s.durationSec || track.durationSec || 0
    const seeked = Math.abs(posWhole - lastPosWhole) > 1
    const durChanged = dur > 0 && Math.abs(dur - lastDuration) > 0.5
    const rateChanged = Math.abs(rate - lastRate) > 0.005
    if (s.isPlaying !== lastPlaying || seeked || durChanged || rateChanged) {
      lastPlaying = s.isPlaying
      lastPosWhole = posWhole
      lastRate = rate
      if (dur > 0) lastDuration = dur
      sendToNative({
        action: 'setPlaybackState',
        position: s.positionSec,
        playing: s.isPlaying,
        duration: dur,
        playbackRate: rate
      })
    } else {
      lastPosWhole = posWhole
    }
  })
}

// ---- Android: native MediaSession + media notification ------------------------
function installAndroid(ms: NativeMediaSession): void {
  const get = usePlayer.getState

  void ms.setActionHandler({ action: 'play' }, () => {
    if (!get().isPlaying) get().togglePlay()
  })
  void ms.setActionHandler({ action: 'pause' }, () => {
    if (get().isPlaying) get().togglePlay()
  })
  void ms.setActionHandler({ action: 'previoustrack' }, () => get().prev())
  void ms.setActionHandler({ action: 'nexttrack' }, () => get().next())
  void ms.setActionHandler({ action: 'like' }, () => {
    const current = get().queue[get().currentIndex]
    if (current) void get().toggleLike(current)
  })
  void ms.setActionHandler({ action: 'seekto' }, (d) => {
    if (typeof d?.seekTime === 'number') get().seek(d.seekTime)
  })

  let lastTrackId = ''
  let lastLiked: boolean | null = null
  let lastSpeed = 1
  let lastPlaying = false
  usePlayer.subscribe((s) => {
    const track = s.queue[s.currentIndex]
    if (!track) {
      void ms.setPlaybackState({ playbackState: 'none' })
      lastTrackId = ''
      lastLiked = null
      lastSpeed = 1
      lastPlaying = false
      return
    }
    const liked = s.likedIds.has(track.id)
    if (track.id !== lastTrackId) {
      lastTrackId = track.id
      lastLiked = liked
      const custom = s.customCovers[track.id]
      const local = offlineArtFileForTrack(track)
      const cachedYandex =
        !custom && !local && track.providerId === 'spotify' && isSpotifyCdnDegraded()
          ? getCachedTrackCoverFallback(track)
          : undefined
      const art = custom || local || cachedYandex || (track.artwork ? toFileUri(track.artwork) : null)
      void ms.setMetadata({
        title: track.title,
        artist: track.artist || 'Latency',
        album: 'Latency',
        artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : []
      })
      if (!custom && !local && !cachedYandex && track.providerId === 'spotify' && isSpotifyCdnUrl(art || undefined)) {
        const targetId = track.id
        void probeSpotifyCdn().then(async (ok) => {
          if (ok) return
          const ymUrl = await lookupTrackCoverFallback(track)
          const cur = get().queue[get().currentIndex]
          if (!ymUrl || !cur || cur.id !== targetId) return
          void ms.setMetadata({
            title: cur.title,
            artist: cur.artist || 'Latency',
            album: 'Latency',
            artwork: [{ src: ymUrl, sizes: '1000x1000', type: 'image/jpeg' }]
          })
        })
      }
      void (ms as unknown as { setLiked?: (o: { liked: boolean }) => Promise<void> }).setLiked?.({ liked })
    } else if (liked !== lastLiked) {
      lastLiked = liked
      void (ms as unknown as { setLiked?: (o: { liked: boolean }) => Promise<void> }).setLiked?.({ liked })
    }
    const speed = s.playbackSpeed || 1
    if (s.isPlaying !== lastPlaying || speed !== lastSpeed || track.id === lastTrackId) {
      lastPlaying = s.isPlaying
      lastSpeed = speed
      void ms.setPlaybackState({ playbackState: s.isPlaying ? 'playing' : 'paused' })
      if (s.durationSec > 0) {
        void ms.setPositionState({
          duration: s.durationSec,
          position: Math.min(s.positionSec, s.durationSec),
          playbackRate: speed
        })
      }
    }
  })
}

// ---- Browser (dev): navigator.mediaSession -----------------------------------
function installWeb(): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
  const ms = navigator.mediaSession
  const get = usePlayer.getState

  ms.setActionHandler('play', () => {
    if (!get().isPlaying) get().togglePlay()
  })
  ms.setActionHandler('pause', () => {
    if (get().isPlaying) get().togglePlay()
  })
  ms.setActionHandler('previoustrack', () => get().prev())
  ms.setActionHandler('nexttrack', () => get().next())

  let lastTrackId = ''
  usePlayer.subscribe((s) => {
    const track = s.queue[s.currentIndex]
    if (!track) {
      ms.metadata = null
      ms.playbackState = 'none'
      lastTrackId = ''
      return
    }
    if (track.id !== lastTrackId) {
      lastTrackId = track.id
      ms.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || 'SoundCloud',
        album: 'Latency',
        artwork: track.artwork
          ? [
              { src: track.artwork, sizes: '512x512', type: 'image/jpeg' },
              { src: track.artwork, sizes: '256x256', type: 'image/jpeg' }
            ]
          : []
      })
    }
    ms.playbackState = s.isPlaying ? 'playing' : 'paused'
  })
}
