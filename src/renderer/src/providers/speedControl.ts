export const MIN_SPEED = 0.5
export const MAX_SPEED = 2.0
export const SPEED_STEP = 0.05

/** Clamp and snap playback speed to 0.05 increments in [0.50, 2.00]. */
export function normalizeSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1
  const snapped = Math.round(speed * 20) / 20
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, Number(snapped.toFixed(2))))
}

function disablePitchStretch(el: HTMLMediaElement): void {
  const media = el as HTMLMediaElement & {
    webkitPreservesPitch?: boolean
    mozPreservesPitch?: boolean
  }
  try {
    media.preservesPitch = false
    if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = false
    if ('mozPreservesPitch' in media) media.mozPreservesPitch = false
  } catch {
    /* ignore unsupported browser properties */
  }
}

export interface ElementSpeedController {
  setSpeed: (speed: number, instant?: boolean) => void
  syncBeforePlay: () => void
  destroy: () => void
}

/**
 * Smooth tape/varispeed playback rate controller for HTMLMediaElement.
 * Disables WSOLA pitch-stretching (which adds metallic artifacts on Speed Up /
 * Slowed) and glides rate changes over 180 ms so transitions sound analog and smooth.
 */
export function createElementSpeedController(el: HTMLMediaElement): ElementSpeedController {
  let targetSpeed = 1
  let rafId = 0
  let destroyed = false

  disablePitchStretch(el)

  const stopRamp = (): void => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  const applyImmediate = (val: number): void => {
    disablePitchStretch(el)
    try {
      el.playbackRate = val
      el.defaultPlaybackRate = val
    } catch {
      /* ignore invalid rate */
    }
  }

  return {
    setSpeed(speed: number, instant = false) {
      if (destroyed) return
      targetSpeed = normalizeSpeed(speed)
      stopRamp()
      const current = Number.isFinite(el.playbackRate) ? el.playbackRate : 1
      if (instant || el.paused || Math.abs(current - targetSpeed) < 0.005) {
        applyImmediate(targetSpeed)
        return
      }
      const from = current
      const startedAt = performance.now()
      const durMs = 180
      const step = (now: number): void => {
        if (destroyed) return
        const p = Math.min(1, Math.max(0, (now - startedAt) / durMs))
        const eased = 1 - Math.pow(1 - p, 3)
        applyImmediate(from + (targetSpeed - from) * eased)
        if (p < 1) {
          rafId = requestAnimationFrame(step)
        } else {
          rafId = 0
          applyImmediate(targetSpeed)
        }
      }
      rafId = requestAnimationFrame(step)
    },
    syncBeforePlay() {
      if (destroyed) return
      stopRamp()
      applyImmediate(targetSpeed)
    },
    destroy() {
      destroyed = true
      stopRamp()
    }
  }
}
