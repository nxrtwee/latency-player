import type { ProviderId, SpotifyStreamSource, Track } from '@shared/types'
import type { PlaybackCallbacks, PlaybackHandle, PlaybackProvider } from './types'
import { createWebBridgePlayback } from './webBridge'
import { soundcloudProvider } from './soundcloud'
import { yandexProvider } from './yandex'
import { youtubeProvider } from './youtube'

const VALID_MODES = new Set<SpotifyStreamSource>([
  'spotify',
  'auto',
  'yandex',
  'soundcloud',
  'youtube'
])

function readStoredMode(): SpotifyStreamSource {
  try {
    const raw = localStorage.getItem('lp.spStreamSource') as SpotifyStreamSource | null
    if (raw && VALID_MODES.has(raw)) return raw
  } catch {
    /* ignore */
  }
  return 'spotify'
}

let currentStreamMode: SpotifyStreamSource = readStoredMode()

/** Sync Spotify playback routing mode (`spotify` vs `auto`/`yandex`/`soundcloud`/`youtube`). */
export function setSpotifyStreamMode(mode: SpotifyStreamSource): void {
  currentStreamMode = VALID_MODES.has(mode) ? mode : 'spotify'
}

function createNativeSpotifyHandle(track: Track, cb: PlaybackCallbacks): PlaybackHandle {
  const h = createWebBridgePlayback(
    'Spotify',
    track.uri,
    {
      playTrack: window.api.spWebPlayTrack,
      play: window.api.spWebPlay,
      pause: window.api.spWebPause,
      seek: window.api.spWebSeek,
      setVolume: window.api.spWebSetVolume,
      setSpeed: window.api.spWebSetSpeed,
      stop: window.api.spWebStop,
      onEvent: window.api.onSpPlayerEvent
    },
    cb
  )
  return { ...h, externalAudio: true }
}

const delegateProviders: Partial<Record<ProviderId, PlaybackProvider>> = {
  yandex: yandexProvider,
  soundcloud: soundcloudProvider,
  youtube: youtubeProvider
}

/**
 * Plays Spotify tracks either directly through background Widevine Chrome
 * (`spPlayer.ts`) or — when enabled in Settings — routes exact title+artist(s)
 * matches through Yandex / SoundCloud / YouTube Music with automatic fallback
 * to Spotify for tracks unique to Spotify.
 */
export const spotifyProvider: PlaybackProvider = {
  id: 'spotify',
  name: 'Spotify',

  createPlayback(track: Track, cb: PlaybackCallbacks): PlaybackHandle {
    const mode = currentStreamMode
    if (mode === 'spotify' || typeof window.api?.spResolveCrossSource !== 'function') {
      return createNativeSpotifyHandle(track, cb)
    }

    let inner: PlaybackHandle | null = null
    let destroyed = false
    let resolving = false
    let wantPlay = false
    let vol = 1
    let normDb = 0
    let fadeVal = 1
    let fadeRamp: number | undefined
    let speedVal = 1
    let pendingSeek: number | null = null

    const attachInner = (h: PlaybackHandle): void => {
      inner = h
      h.setVolume(vol)
      h.setNormalization(normDb)
      h.setFade(fadeVal, fadeRamp)
      if (speedVal !== 1) h.setSpeed?.(speedVal)
      if (pendingSeek != null) {
        const s = pendingSeek
        pendingSeek = null
        h.seek(s)
      }
      if (wantPlay) h.play()
    }

    const startResolve = (): void => {
      if (resolving || inner || destroyed) return
      resolving = true
      void window.api
        .spResolveCrossSource(track, mode)
        .then((matched) => {
          if (destroyed) return
          const altProv = matched ? delegateProviders[matched.providerId] : undefined
          if (!matched || !altProv) {
            attachInner(createNativeSpotifyHandle(track, cb))
            return
          }
          let progStarted = false
          let fellBack = false
          const wrappedCb: PlaybackCallbacks = {
            onTime: (sec) => {
              if (sec > 0.3) progStarted = true
              cb.onTime(sec)
            },
            onDuration: cb.onDuration,
            onPlayingChange: cb.onPlayingChange,
            onEnded: cb.onEnded,
            onError: (msg, unavailable) => {
              if (!progStarted && !fellBack && !destroyed) {
                fellBack = true
                inner?.destroy()
                attachInner(createNativeSpotifyHandle(track, cb))
                return
              }
              cb.onError(msg, unavailable)
            }
          }
          attachInner(altProv.createPlayback(matched, wrappedCb))
        })
        .catch(() => {
          if (destroyed) return
          attachInner(createNativeSpotifyHandle(track, cb))
        })
    }

    return {
      get canOverlap(): boolean {
        return inner ? inner.canOverlap !== false : false
      },
      get externalAudio(): boolean {
        return inner ? Boolean(inner.externalAudio) : true
      },
      play() {
        wantPlay = true
        if (inner) inner.play()
        else startResolve()
      },
      pause() {
        wantPlay = false
        inner?.pause()
      },
      seek(sec: number) {
        if (inner) inner.seek(sec)
        else {
          pendingSeek = sec
          startResolve()
        }
      },
      setVolume(volume: number) {
        vol = volume
        inner?.setVolume(volume)
      },
      setNormalization(db: number) {
        normDb = db
        inner?.setNormalization(db)
      },
      setFade(value: number, rampSec?: number) {
        fadeVal = value
        fadeRamp = rampSec
        inner?.setFade(value, rampSec)
      },
      setSpeed(speed: number) {
        speedVal = speed
        inner?.setSpeed?.(speed)
      },
      destroy() {
        destroyed = true
        inner?.destroy()
        inner = null
      }
    }
  }
}
