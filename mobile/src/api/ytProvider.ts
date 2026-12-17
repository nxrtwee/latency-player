import type { Track } from '@shared/types'
import type { PlaybackCallbacks, PlaybackHandle, PlaybackProvider } from '@renderer/providers/types'
import { registerProvider } from '@renderer/providers/registry'
import { createElementSpeedController, normalizeSpeed } from '@renderer/providers/speedControl'
import { makeTrackAudio } from './graphAudio'
import { createNativeAudio, onNativeGlobal, postNativeMessage } from './nativeAudio'

const ytProvider: PlaybackProvider = {
  id: 'youtube',
  name: 'YouTube Music',

  createPlayback(track: Track, cb: PlaybackCallbacks): PlaybackHandle {
    const native = createNativeAudio()
    if (native) return createNativeYt(track, cb, native)
    return createWebYt(track, cb)
  }
}

function createNativeYt(
  track: Track,
  cb: PlaybackCallbacks,
  native: NonNullable<ReturnType<typeof createNativeAudio>>
): PlaybackHandle {
  let destroyed = false
  let wantPlay = false
  let vol = 1
  let fadeVal = 1
  let speedVal = 1
  let pendingSeek: number | null = null
  let delegate: PlaybackHandle | null = null
  const unsubs: (() => void)[] = []
  const hasMetaDuration = typeof track.durationSec === 'number' && track.durationSec > 0

  unsubs.push(
    native.on('timeUpdate', (d) => {
      if (destroyed || delegate) return
      const pos = d?.position as number | undefined
      if (typeof pos === 'number' && pos >= 0) cb.onTime(pos)
      if (hasMetaDuration) return
      const dur = d?.duration as number | undefined
      if (typeof dur === 'number' && dur > 0) cb.onDuration(dur)
    })
  )
  unsubs.push(native.on('ended', () => { if (!destroyed && !delegate) cb.onEnded() }))
  unsubs.push(native.on('playingChange', (d) => { if (!destroyed && !delegate) cb.onPlayingChange(d?.playing === true) }))
  unsubs.push(native.on('nativeError', (d) => { if (!destroyed && !delegate) cb.onError(`iOS audio: ${d?.message ?? 'playback failed'}`) }))

  if (typeof track.durationSec === 'number' && track.durationSec > 0) cb.onDuration(track.durationSec)

  const switchToNativeYtmWeb = (reason: unknown): void => {
    if (destroyed || delegate) return
    for (const u of unsubs) u()
    unsubs.length = 0
    native.destroy()
    const bare = track.uri.replace(/^yt:/, '')
    const fallbackId = native.id
    const preErr = `YouTube Music: ${reason instanceof Error ? reason.message : String(reason)}`
    const webUnsubs: (() => void)[] = []
    let webDestroyed = false
    let promoted: ReturnType<typeof createNativeAudio> | null = null
    const promoUnsubs: (() => void)[] = []

    const applyWebVol = (): void => {
      if (webDestroyed) return
      if (promoted) {
        promoted.setVolume(vol)
        promoted.setFade(fadeVal)
        return
      }
      postNativeMessage({ action: 'ytmWebVolume', id: fallbackId, volume: Math.max(0, Math.min(1, vol * fadeVal)) })
    }

    webUnsubs.push(
      onNativeGlobal('ytmWebStreamFound', (d) => {
        if (webDestroyed || promoted || d?._id !== fallbackId || typeof d.url !== 'string') return
        const p = createNativeAudio()
        if (!p) return
        promoted = p
        for (const u of webUnsubs) u()
        webUnsubs.length = 0
        postNativeMessage({ action: 'ytmWebDestroy', id: fallbackId })
        promoUnsubs.push(
          p.on('timeUpdate', (td) => {
            if (webDestroyed) return
            const pos = td?.position as number | undefined
            if (typeof pos === 'number' && pos >= 0) cb.onTime(pos)
            if (!hasMetaDuration) {
              const dur = td?.duration as number | undefined
              if (typeof dur === 'number' && dur > 0) cb.onDuration(dur)
            }
          }),
          p.on('ended', () => { if (!webDestroyed) cb.onEnded() }),
          p.on('playingChange', (pd) => { if (!webDestroyed) cb.onPlayingChange(pd?.playing === true) }),
          p.on('nativeError', (ed) => { if (!webDestroyed) cb.onError(`iOS audio: ${ed?.message ?? 'playback failed'}`) })
        )
        p.setVolume(vol)
        p.setFade(fadeVal)
        p.setSpeed(normalizeSpeed(speedVal))
        void p.load(d.url).then(() => {
          if (webDestroyed) return
          if (pendingSeek != null && pendingSeek > 0) p.seek(pendingSeek)
          if (wantPlay) p.play()
        })
      }),
      onNativeGlobal('ytmWebTime', (d) => {
        if (webDestroyed || promoted || d?._id !== fallbackId) return
        if (typeof d.position === 'number' && d.position >= 0) cb.onTime(d.position)
        if (!hasMetaDuration && typeof d.duration === 'number' && d.duration > 0) cb.onDuration(d.duration)
      }),
      onNativeGlobal('ytmWebPlaying', (d) => {
        if (webDestroyed || promoted || d?._id !== fallbackId) return
        cb.onPlayingChange(d.playing === true)
      }),
      onNativeGlobal('ytmWebEnded', (d) => {
        if (webDestroyed || promoted || d?._id !== fallbackId) return
        cb.onEnded()
      }),
      onNativeGlobal('ytmWebError', (d) => {
        if (webDestroyed || promoted || d?._id !== fallbackId) return
        cb.onError((d.message as string) || preErr)
      })
    )

    delegate = {
      canOverlap: false,
      play: () => {
        wantPlay = true
        if (promoted) promoted.play()
        else postNativeMessage({ action: 'ytmWebPlay', id: fallbackId })
      },
      pause: () => {
        wantPlay = false
        if (promoted) promoted.pause()
        else postNativeMessage({ action: 'ytmWebPause', id: fallbackId })
      },
      seek: (sec: number) => {
        pendingSeek = sec
        if (promoted) promoted.seek(sec)
        else postNativeMessage({ action: 'ytmWebSeek', id: fallbackId, time: sec })
      },
      setVolume: (v: number) => {
        vol = v
        applyWebVol()
      },
      setNormalization: () => {},
      setFade: (val: number) => {
        fadeVal = val
        applyWebVol()
      },
      setSpeed: (speed: number) => {
        speedVal = normalizeSpeed(speed)
        if (promoted) promoted.setSpeed(speedVal)
        else postNativeMessage({ action: 'ytmWebSpeed', id: fallbackId, speed: speedVal })
      },
      destroy: () => {
        webDestroyed = true
        for (const u of webUnsubs) u()
        for (const u of promoUnsubs) u()
        if (promoted) {
          promoted.destroy()
          promoted = null
        }
        postNativeMessage({ action: 'ytmWebDestroy', id: fallbackId })
      }
    }

    postNativeMessage({
      action: 'ytmWebLoad',
      id: fallbackId,
      videoId: bare,
      autoplay: wantPlay,
      volume: Math.max(0, Math.min(1, vol * fadeVal)),
      speed: normalizeSpeed(speedVal),
      seek: pendingSeek ?? undefined
    })
  }

  window.api
    .ytmResolveStream(track.uri)
    .then(({ url }) => {
      if (destroyed || delegate) return
      void native.load(url).then(() => { if (wantPlay && !destroyed && !delegate) native.play() })
    })
    .catch((e) => {
      switchToNativeYtmWeb(e)
    })

  return {
    play: () => {
      wantPlay = true
      if (delegate) delegate.play()
      else native.play()
    },
    pause: () => {
      wantPlay = false
      if (delegate) delegate.pause()
      else native.pause()
    },
    seek: (sec) => {
      pendingSeek = sec
      if (delegate) delegate.seek(sec)
      else native.seek(sec)
    },
    setVolume: (v) => {
      vol = v
      if (delegate) delegate.setVolume(v)
      else native.setVolume(v)
    },
    setNormalization: (db) => {
      delegate?.setNormalization(db)
    },
    setFade: (val, rampSec) => {
      fadeVal = val
      if (delegate) delegate.setFade?.(val, rampSec)
      else native.setFade(val, rampSec)
    },
    setSpeed: (speed) => {
      speedVal = speed
      if (delegate) delegate.setSpeed?.(speed)
      else native.setSpeed(speed)
    },
    canOverlap: true,
    destroy: () => {
      destroyed = true
      if (delegate) {
        delegate.destroy()
        delegate = null
      }
      for (const u of unsubs) u()
      native.destroy()
    }
  }
}

/**
 * Web/Android playback (and iOS fallback if direct InnerTube clients hit bot checks):
 *   1) Try hidden YouTube IFrame Embed (`enablejsapi=1`) for full-length playback.
 *   2) If embed rejects (`101`/`150`) or stalls within 6s, seamlessly fall back
 *      to direct range-bounded M4A stream (`ytmResolveStream` -> `<audio>`) unless already failed.
 */
function createWebYt(
  track: Track,
  cb: PlaybackCallbacks,
  preFailedDirectError?: string
): PlaybackHandle {
  const bare = track.uri.replace(/^yt:/, '')
  let destroyed = false
  let wantPlay = false
  let vol = 1
  let fadeVal = 1
  let normDb = 0
  let speedVal = 1
  let pendingSeek: number | null = null
  let fallbackMode = false

  let iframe: HTMLIFrameElement | null = null
  let embedReady = false
  let embedPlaying = false
  let embedTimer: ReturnType<typeof setTimeout> | null = null
  let pingTimer: ReturnType<typeof setInterval> | null = null
  const frameId = `lp_yt_${Math.random().toString(36).slice(2, 10)}`

  let audio: HTMLAudioElement | null = null
  let ctl: ReturnType<typeof makeTrackAudio> | null = null
  let speedCtl: ReturnType<typeof createElementSpeedController> | null = null
  let audioReady = false

  const YT_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2]
  const applyEmbedSpeed = (): void => {
    if (!iframe?.contentWindow || !embedReady) return
    const closest = YT_RATES.reduce((best, r) =>
      Math.abs(r - speedVal) < Math.abs(best - speedVal) ? r : best
    , 1)
    sendCmd('setPlaybackRate', [closest])
  }

  const applyEmbedVol = (): void => {
    if (!iframe?.contentWindow || !embedReady) return
    const pct = Math.max(0, Math.min(100, Math.round(vol * fadeVal * 100)))
    iframe.contentWindow.postMessage(
      JSON.stringify({ event: 'command', func: 'setVolume', args: [pct] }),
      '*'
    )
  }

  const sendCmd = (func: string, args: unknown[] = []): void => {
    if (!iframe?.contentWindow) return
    iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), '*')
  }

  const startFallbackAudio = (): void => {
    if (fallbackMode || destroyed) return
    fallbackMode = true
    window.removeEventListener('message', onMsg)
    if (embedTimer) { clearTimeout(embedTimer); embedTimer = null }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null }
    if (iframe) { iframe.remove(); iframe = null }
    if (preFailedDirectError) {
      cb.onError(preFailedDirectError)
      return
    }

    const el = new Audio()
    el.preload = 'auto'
    const c = makeTrackAudio(el)
    const sc = createElementSpeedController(el)
    audio = el
    ctl = c
    speedCtl = sc
    c.setVolume(vol)
    c.setNormalization(normDb)
    c.setFade(fadeVal)
    sc.setSpeed(speedVal, true)

    el.addEventListener('timeupdate', () => { if (!destroyed) cb.onTime(el.currentTime) })
    el.addEventListener('durationchange', () => {
      if (!destroyed && Number.isFinite(el.duration) && el.duration > 0) cb.onDuration(el.duration)
    })
    el.addEventListener('play', () => { if (!destroyed) cb.onPlayingChange(true) })
    el.addEventListener('pause', () => { if (!destroyed) cb.onPlayingChange(false) })
    el.addEventListener('ended', () => { if (!destroyed) cb.onEnded() })
    el.addEventListener('error', () => {
      if (destroyed) return
      // InnerTube IOS direct ranges are capped at ~1 MiB without a PO token; when
      // a truncated M4A reaches its end past 15s, finish the track cleanly instead
      // of flashing a decode error banner.
      if (el.error?.code === 3 && el.currentTime >= 15) {
        cb.onEnded()
        return
      }
      cb.onError(el.error ? `YouTube audio error (${el.error.code})` : 'YouTube stream error')
    })

    window.api
      .ytmResolveStream(bare)
      .then(({ url, loudnessLufs }) => {
        if (destroyed) return
        if (typeof loudnessLufs === 'number' && track.loudnessLufs == null) {
          c.setNormalization(normDb)
        }
        el.src = url
        c.useGraph()
        audioReady = true
        if (pendingSeek != null) {
          el.currentTime = pendingSeek
          pendingSeek = null
        }
        if (wantPlay) {
          sc.syncBeforePlay()
          el.play().catch((e) => cb.onError(String(e)))
        }
      })
      .catch((e) => {
        if (!destroyed) cb.onError(`YouTube Music: ${e instanceof Error ? e.message : String(e)}`)
      })
  }

  const onMsg = (ev: MessageEvent): void => {
    if (destroyed || fallbackMode || !iframe || ev.source !== iframe.contentWindow) return
    let data: Record<string, unknown>
    try {
      data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data
    } catch {
      return
    }
    if (!data || typeof data !== 'object') return
    if (data.event === 'onReady') {
      embedReady = true
      applyEmbedVol()
      applyEmbedSpeed()
      if (pendingSeek != null) {
        sendCmd('seekTo', [pendingSeek, true])
        pendingSeek = null
      }
      if (wantPlay) sendCmd('playVideo')
    } else if (data.event === 'onError') {
      startFallbackAudio()
    } else if (data.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
      const info = data.info as Record<string, unknown>
      if (typeof info.duration === 'number' && info.duration > 0) cb.onDuration(info.duration)
      if (typeof info.currentTime === 'number' && info.currentTime >= 0) {
        cb.onTime(info.currentTime)
        if (info.currentTime > 0.2 && embedTimer) {
          clearTimeout(embedTimer)
          embedTimer = null
        }
      }
      if (typeof info.playerState === 'number') {
        if (info.playerState === 1) {
          embedPlaying = true
          if (embedTimer) { clearTimeout(embedTimer); embedTimer = null }
          cb.onPlayingChange(true)
        } else if (info.playerState === 2) {
          embedPlaying = false
          cb.onPlayingChange(false)
        } else if (info.playerState === 0) {
          embedPlaying = false
          cb.onEnded()
        }
      }
    }
  }

  const mountEmbed = (): void => {
    if (iframe || destroyed || fallbackMode) return
    window.addEventListener('message', onMsg)
    const fr = document.createElement('iframe')
    fr.id = frameId
    fr.allow = 'autoplay; encrypted-media'
    fr.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0.01;pointer-events:none;border:0;'
    const safeOrigin =
      location.protocol === 'https:' && location.hostname !== 'localhost'
        ? `&origin=${encodeURIComponent(location.origin)}`
        : ''
    fr.src = `https://www.youtube.com/embed/${encodeURIComponent(bare)}?enablejsapi=1&playsinline=1&autoplay=${wantPlay ? '1' : '0'}&rel=0&controls=0${safeOrigin}`
    fr.addEventListener('load', () => {
      fr.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: frameId }), '*')
    })
    document.body.appendChild(fr)
    iframe = fr
    pingTimer = setInterval(() => {
      if (fr.contentWindow) {
        fr.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: frameId }), '*')
      }
    }, 500)
    embedTimer = setTimeout(() => {
      if (!embedPlaying && !destroyed && !fallbackMode) startFallbackAudio()
    }, 5500)
  }

  return {
    canOverlap: false,
    play() {
      wantPlay = true
      if (fallbackMode) {
        if (audioReady && audio) {
          speedCtl?.syncBeforePlay()
          audio.play().catch((e) => cb.onError(String(e)))
        }
      } else {
        if (!iframe) mountEmbed()
        else if (embedReady) sendCmd('playVideo')
      }
    },
    pause() {
      wantPlay = false
      if (fallbackMode) audio?.pause()
      else if (embedReady) sendCmd('pauseVideo')
    },
    seek(sec: number) {
      if (fallbackMode) {
        if (audioReady && audio) audio.currentTime = sec
        else pendingSeek = sec
      } else {
        if (embedReady) sendCmd('seekTo', [sec, true])
        else pendingSeek = sec
      }
    },
    setVolume(v: number) {
      vol = v
      if (fallbackMode) ctl?.setVolume(v)
      else applyEmbedVol()
    },
    setNormalization(db: number) {
      normDb = db
      ctl?.setNormalization(db)
    },
    setFade(value: number, rampSec?: number) {
      fadeVal = value
      if (fallbackMode) ctl?.setFade(value, rampSec)
      else applyEmbedVol()
    },
    setSpeed(speed: number) {
      speedVal = normalizeSpeed(speed)
      if (fallbackMode) speedCtl?.setSpeed(speedVal)
      else applyEmbedSpeed()
    },
    destroy() {
      destroyed = true
      window.removeEventListener('message', onMsg)
      if (embedTimer) clearTimeout(embedTimer)
      if (pingTimer) clearInterval(pingTimer)
      if (iframe) { iframe.remove(); iframe = null }
      if (speedCtl) { speedCtl.destroy(); speedCtl = null }
      if (ctl) { ctl.destroy(); ctl = null }
      if (audio) {
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
        audio = null
      }
    }
  }
}

registerProvider(ytProvider)
