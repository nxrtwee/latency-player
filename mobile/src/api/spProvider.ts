import type { SpotifyStreamSource, Track } from '@shared/types'
import type { PlaybackCallbacks, PlaybackHandle, PlaybackProvider } from '@renderer/providers/types'
import { getProvider, registerProvider } from '@renderer/providers/registry'

function readMobileMode(): SpotifyStreamSource {
  try {
    const raw = localStorage.getItem('lp.spStreamSource') as SpotifyStreamSource | null
    if (raw === 'spotify' || raw === 'auto' || raw === 'yandex' || raw === 'soundcloud' || raw === 'youtube') {
      return raw
    }
  } catch {
    /* ignore */
  }
  return 'auto'
}

/**
 * Mobile Spotify playback provider:
 * Phone containers (iOS WKWebView / Android WebView) cannot run background
 * headless Chrome Widevine, so playback transparently routes exact matches
 * through Yandex / SoundCloud / YouTube Music via `spResolveCrossSource`.
 */
const spProvider: PlaybackProvider = {
  id: 'spotify',
  name: 'Spotify',

  createPlayback(track: Track, cb: PlaybackCallbacks): PlaybackHandle {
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

    const attach = (h: PlaybackHandle): void => {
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
      // On mobile there is no Widevine headless Chrome, so treat 'spotify' mode
      // as cross-source 'auto' lookup rather than silently failing.
      const configured = readMobileMode()
      const mode: SpotifyStreamSource = configured === 'spotify' ? 'auto' : configured

      void window.api
        .spResolveCrossSource(track, mode)
        .then((matched) => {
          if (destroyed) return
          const prov = matched ? getProvider(matched.providerId) : undefined
          if (!matched || !prov) {
            cb.onError('Трек доступен только в Spotify — выберите замену на другой площадке')
            return
          }
          attach(prov.createPlayback(matched, cb))
        })
        .catch((e) => {
          if (!destroyed) cb.onError(`Spotify: ${e instanceof Error ? e.message : String(e)}`)
        })
    }

    return {
      get canOverlap(): boolean {
        return inner ? inner.canOverlap !== false : false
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
      setVolume(v: number) {
        vol = v
        inner?.setVolume(v)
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

registerProvider(spProvider)
