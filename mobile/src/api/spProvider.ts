import type { SpotifyStreamSource, Track } from '@shared/types'
import type { PlaybackCallbacks, PlaybackHandle, PlaybackProvider } from '@renderer/providers/types'
import { getProvider, registerProvider } from '@renderer/providers/registry'
import { offlineSrcForTrack } from './offline'
import { createNativeAudio } from './nativeAudio'
import { createElementSpeedController } from '@renderer/providers/speedControl'
import { makeTrackAudio } from './graphAudio'
import Hls from 'hls.js'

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

    const createOfflinePlayback = (url: string): PlaybackHandle => {
      const native = createNativeAudio()
      if (native) {
        let localDestroyed = false
        const unsubs: (() => void)[] = []
        const hasMetaDuration = typeof track.durationSec === 'number' && track.durationSec > 0
        unsubs.push(
          native.on('timeUpdate', (d) => {
            if (localDestroyed) return
            const pos = d?.position as number | undefined
            if (typeof pos === 'number' && pos >= 0) cb.onTime(pos)
            if (hasMetaDuration) return
            const dur = d?.duration as number | undefined
            if (typeof dur === 'number' && dur > 0) cb.onDuration(dur)
          })
        )
        unsubs.push(native.on('ended', () => { if (!localDestroyed) cb.onEnded() }))
        unsubs.push(native.on('playingChange', (d) => { if (!localDestroyed) cb.onPlayingChange(d?.playing === true) }))
        unsubs.push(native.on('nativeError', (d) => { if (!localDestroyed) cb.onError(`iOS audio: ${d?.message ?? 'playback failed'}`) }))
        if (hasMetaDuration) cb.onDuration(track.durationSec!)
        let localWantPlay = wantPlay
        void native.load(url).then(() => { if (localWantPlay && !localDestroyed) native.play() })
        return {
          play: () => { localWantPlay = true; native.play() },
          pause: () => { localWantPlay = false; native.pause() },
          seek: (sec) => native.seek(sec),
          setVolume: (v) => native.setVolume(v),
          setNormalization: () => {},
          setFade: (v, r) => native.setFade(v, r),
          setSpeed: (s) => native.setSpeed(s),
          canOverlap: true,
          destroy: () => { localDestroyed = true; for (const u of unsubs) u(); native.destroy() }
        }
      }
      const audio = new Audio()
      audio.preload = 'auto'
      const ctl = makeTrackAudio(audio)
      const speedCtl = createElementSpeedController(audio)
      let hls: Hls | null = null
      let ready = false
      let localWantPlay = wantPlay
      let localDestroyed = false
      audio.addEventListener('timeupdate', () => cb.onTime(audio.currentTime))
      audio.addEventListener('durationchange', () => { if (Number.isFinite(audio.duration)) cb.onDuration(audio.duration) })
      audio.addEventListener('play', () => cb.onPlayingChange(true))
      audio.addEventListener('pause', () => cb.onPlayingChange(false))
      audio.addEventListener('ended', () => cb.onEnded())
      audio.addEventListener('error', () => cb.onError('offline playback error'))
      if (url.includes('.m3u8') && Hls.isSupported()) {
        hls = new Hls({ enableWorker: true })
        hls.loadSource(url)
        hls.attachMedia(audio)
        ctl.useGraph()
      } else {
        void ctl.useGraphIfAllowed(url)
        audio.src = url
      }
      ready = true
      if (localWantPlay) {
        speedCtl.syncBeforePlay()
        void audio.play().catch((e) => cb.onError(String(e)))
      }
      return {
        play: () => {
          localWantPlay = true
          if (ready) { speedCtl.syncBeforePlay(); void audio.play().catch((e) => cb.onError(String(e))) }
        },
        pause: () => { localWantPlay = false; audio.pause() },
        seek: (sec) => { if (ready) audio.currentTime = sec },
        setVolume: (v) => ctl.setVolume(v),
        setNormalization: (db) => ctl.setNormalization(db),
        setFade: (v, r) => ctl.setFade(v, r),
        setSpeed: (s) => speedCtl.setSpeed(s),
        canOverlap: true,
        destroy: () => {
          localDestroyed = true
          if (localDestroyed) {
            speedCtl.destroy(); ctl.destroy(); audio.pause()
            if (hls) { hls.destroy(); hls = null }
            audio.removeAttribute('src'); audio.load()
          }
        }
      }
    }

    const startResolve = (): void => {
      if (resolving || inner || destroyed) return
      resolving = true
      // On mobile there is no Widevine headless Chrome, so treat 'spotify' mode
      // as cross-source 'auto' lookup rather than silently failing.
      const configured = readMobileMode()
      const mode: SpotifyStreamSource = configured === 'spotify' ? 'auto' : configured

      void offlineSrcForTrack(track)
        .then((offlineUrl) => {
          if (destroyed) return
          if (offlineUrl) {
            attach(createOfflinePlayback(offlineUrl))
            return
          }
          return window.api.spResolveCrossSource(track, mode).then((matched) => {
            if (destroyed) return
            const prov = matched ? getProvider(matched.providerId) : undefined
            if (!matched || !prov) {
              cb.onError('Трек доступен только в Spotify — выберите замену на другой площадке')
              return
            }
            attach(prov.createPlayback(matched, cb))
          })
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
