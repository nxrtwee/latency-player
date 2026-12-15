import type { PlaybackCallbacks, PlaybackHandle } from './types'

export interface WebPlayerEvent {
  sessionId: number
  type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
  timeSec?: number
  durationSec?: number
  playing?: boolean
  error?: string
  unavailable?: boolean
}

export interface WebPlayerBridge {
  playTrack?: (id: string, sessionId: number, initialVolume?: number) => Promise<void>
  play?: (sessionId: number) => Promise<void>
  pause?: (sessionId: number) => Promise<void>
  seek?: (sessionId: number, sec: number) => Promise<void>
  setVolume?: (sessionId: number, vol: number) => Promise<void>
  setSpeed?: (speed: number) => Promise<void>
  stop?: (sessionId?: number) => Promise<void>
  onEvent?: (cb: (ev: WebPlayerEvent) => void) => () => void
}

let nextSessionId = 1

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
}

/**
 * Shared PlaybackHandle adapter for main-process background browser players
 * (YouTube Music & Spotify) that render audio in an isolated session.
 */
export function createWebBridgePlayback(
  label: string,
  trackUri: string,
  bridge: WebPlayerBridge,
  cb: PlaybackCallbacks
): PlaybackHandle {
  const sessionId = nextSessionId++
  let destroyed = false
  let launched = false
  let wantPlay = false
  let ready = false
  let pendingSeek: number | null = null

  let baseVolume = 1
  let normDb = 0
  let fadeValue = 1
  let speedValue = 1
  let fadeTimer: ReturnType<typeof setInterval> | null = null

  const effectiveVol = (): number => {
    const normGain = Math.pow(10, normDb / 20)
    return clamp01(baseVolume * fadeValue * normGain)
  }

  const pushVolume = (): void => {
    if (destroyed || !launched) return
    void bridge.setVolume?.(sessionId, effectiveVol())
  }

  const unsub =
    bridge.onEvent?.((ev) => {
      if (destroyed || ev.sessionId !== sessionId) return
      if (ev.type === 'ready') {
        ready = true
        if (typeof ev.durationSec === 'number' && Number.isFinite(ev.durationSec)) {
          cb.onDuration(ev.durationSec)
        }
        pushVolume()
        if (speedValue !== 1) void bridge.setSpeed?.(speedValue)
        if (pendingSeek != null) {
          const target = pendingSeek
          pendingSeek = null
          void bridge.seek?.(sessionId, target)
        }
        if (!wantPlay) {
          void bridge.pause?.(sessionId)
        } else {
          void bridge.play?.(sessionId)
        }
      } else if (ev.type === 'duration') {
        if (typeof ev.durationSec === 'number' && Number.isFinite(ev.durationSec)) {
          cb.onDuration(ev.durationSec)
        }
      } else if (ev.type === 'time') {
        if (typeof ev.timeSec === 'number' && Number.isFinite(ev.timeSec)) {
          cb.onTime(ev.timeSec)
        }
      } else if (ev.type === 'playing') {
        cb.onPlayingChange(Boolean(ev.playing))
      } else if (ev.type === 'ended') {
        cb.onEnded()
      } else if (ev.type === 'error') {
        cb.onError(
          ev.error?.startsWith(label) ? ev.error : `${label}: ${ev.error || 'playback error'}`,
          ev.unavailable
        )
      }
    }) ?? (() => {})

  const startTrack = (): void => {
    if (launched || destroyed) return
    launched = true
    if (typeof bridge.playTrack !== 'function') {
      cb.onError(`${label} background player is unavailable on this platform`)
      return
    }
    void bridge.playTrack(trackUri, sessionId, effectiveVol()).catch((e) => {
      if (!destroyed) {
        cb.onError(`${label}: ${e instanceof Error ? e.message : String(e)}`)
      }
    })
  }

  return {
    canOverlap: false,
    play: () => {
      wantPlay = true
      if (!launched) {
        startTrack()
      } else if (ready) {
        pushVolume()
        void bridge.play?.(sessionId)
      }
    },
    pause: () => {
      wantPlay = false
      if (launched) void bridge.pause?.(sessionId)
    },
    seek: (sec) => {
      if (!launched || !ready) {
        pendingSeek = sec
        return
      }
      void bridge.seek?.(sessionId, sec)
    },
    setVolume: (v) => {
      baseVolume = clamp01(v)
      pushVolume()
    },
    setNormalization: (db) => {
      normDb = Number.isFinite(db) ? db : 0
      pushVolume()
    },
    setFade: (value, rampSec = 0) => {
      if (fadeTimer) {
        clearInterval(fadeTimer)
        fadeTimer = null
      }
      const target = clamp01(value)
      if (!rampSec || rampSec <= 0.02) {
        fadeValue = target
        pushVolume()
        return
      }
      const from = fadeValue
      const startedAt = Date.now()
      const durMs = rampSec * 1000
      fadeTimer = setInterval(() => {
        if (destroyed) {
          if (fadeTimer) clearInterval(fadeTimer)
          fadeTimer = null
          return
        }
        const t = Math.min(1, (Date.now() - startedAt) / durMs)
        fadeValue = from + (target - from) * t
        pushVolume()
        if (t >= 1 && fadeTimer) {
          clearInterval(fadeTimer)
          fadeTimer = null
        }
      }, 30)
    },
    setSpeed: (speed) => {
      speedValue = speed
      if (!destroyed) void bridge.setSpeed?.(speed)
    },
    destroy: () => {
      destroyed = true
      if (fadeTimer) {
        clearInterval(fadeTimer)
        fadeTimer = null
      }
      unsub()
      if (launched) void bridge.stop?.(sessionId)
    }
  }
}
