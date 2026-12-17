import { memo, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { usePlayer } from '../store'
import { useCover } from '../cover'
import { extractDynamicAccentPalette } from '../palette'

// Shared epoch so orbit rotation is mathematically continuous across any React renders.
const GLOW_EPOCH = typeof performance !== 'undefined' ? performance.now() : 0

type RgbTuple = [number, number, number]

const DEFAULT_RGB = {
  primary: [123, 92, 255] as RgbTuple,
  secondary: [58, 160, 255] as RgbTuple,
  ambient: [42, 27, 84] as RgbTuple
}

function parseHexRgb(hex: string, fallback: RgbTuple): RgbTuple {
  const clean = hex.trim().replace(/^#/, '')
  if (clean.length === 6) {
    const n = parseInt(clean, 16)
    if (!Number.isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  return fallback
}

function rgbTupleToHex([r, g, b]: RgbTuple): string {
  const h = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/**
 * Syncs `--accent`, `--accent-2`, `--accent-soft`, `--dyn-c1..c3`, and the
 * store's `dynamicAccent` hex with the currently playing track's cover when
 * `theme === 'dynamic'`, smoothly morphing between track palettes.
 */
export function useDynamicThemeSync(): void {
  const theme = usePlayer((s) => s.theme)
  const queue = usePlayer((s) => s.queue)
  const currentIndex = usePlayer((s) => s.currentIndex)
  const track = currentIndex >= 0 ? queue[currentIndex] : undefined
  const cover = useCover(track)

  const currentPaletteRef = useRef({
    primary: [...DEFAULT_RGB.primary] as RgbTuple,
    secondary: [...DEFAULT_RGB.secondary] as RgbTuple,
    ambient: [...DEFAULT_RGB.ambient] as RgbTuple
  })
  const hasSeededRef = useRef(false)

  useEffect(() => {
    const root = document.documentElement
    if (theme !== 'dynamic') {
      root.style.removeProperty('--accent-2')
      root.style.removeProperty('--accent-soft')
      root.style.removeProperty('--dyn-c1')
      root.style.removeProperty('--dyn-c2')
      root.style.removeProperty('--dyn-c3')
      hasSeededRef.current = false
      return
    }

    let cancelled = false
    let rafId = 0

    const writeVars = (c1: RgbTuple, c2: RgbTuple, c3: RgbTuple): string => {
      const hex1 = rgbTupleToHex(c1)
      const hex2 = rgbTupleToHex(c2)
      const hex3 = rgbTupleToHex(c3)
      root.style.setProperty('--accent', hex1)
      root.style.setProperty('--accent-2', hex2)
      root.style.setProperty('--accent-soft', `color-mix(in srgb, ${hex1} 16%, transparent)`)
      root.style.setProperty('--dyn-c1', hex1)
      root.style.setProperty('--dyn-c2', hex2)
      root.style.setProperty('--dyn-c3', hex3)
      currentPaletteRef.current = {
        primary: [...c1],
        secondary: [...c2],
        ambient: [...c3]
      }
      return hex1
    }

    const animateTo = (p: { primary: string; secondary: string; ambient: string }): void => {
      if (cancelled) return
      const target1 = parseHexRgb(p.primary, DEFAULT_RGB.primary)
      const target2 = parseHexRgb(p.secondary, DEFAULT_RGB.secondary)
      const target3 = parseHexRgb(p.ambient, DEFAULT_RGB.ambient)

      if (!hasSeededRef.current) {
        hasSeededRef.current = true
        const hex1 = writeVars(target1, target2, target3)
        usePlayer.setState({ dynamicAccent: hex1 })
        return
      }

      const from1: RgbTuple = [...currentPaletteRef.current.primary]
      const from2: RgbTuple = [...currentPaletteRef.current.secondary]
      const from3: RgbTuple = [...currentPaletteRef.current.ambient]
      const start = performance.now()
      const duration = 1500
      let lastStoreSync = 0

      const tick = (now: number): void => {
        if (cancelled) return
        const rawT = Math.min(1, (now - start) / duration)
        // Smooth ease-in-out cubic so color shifts glide organically.
        const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2
        const c1 = mixRgb(from1, target1, t)
        const c2 = mixRgb(from2, target2, t)
        const c3 = mixRgb(from3, target3, t)
        const hex1 = writeVars(c1, c2, c3)
        if (rawT >= 1 || now - lastStoreSync >= 140) {
          lastStoreSync = now
          usePlayer.setState({ dynamicAccent: hex1 })
        }
        if (rawT < 1) {
          rafId = requestAnimationFrame(tick)
        }
      }
      rafId = requestAnimationFrame(tick)
    }

    void extractDynamicAccentPalette(cover || '').then(animateTo)
    return () => {
      cancelled = true
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [theme, cover])
}

/**
 * Full-screen atmospheric backdrop for `theme === 'dynamic'`:
 * keeps the viewport deep and legible while diffused, cover-tinted color
 * lobes orbit gently and flow smoothly between track changes.
 */
export const DynamicCoverGlow = memo(function DynamicCoverGlow(): JSX.Element | null {
  const theme = usePlayer((s) => s.theme)
  const graphics = usePlayer((s) => s.graphics)
  const fpsLimit = usePlayer((s) => s.fpsLimit)
  const orbitARef = useRef<HTMLDivElement>(null)
  const orbitBRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (theme !== 'dynamic') return
    if (graphics === 'optimized' || graphics === 'performance') {
      if (orbitARef.current) orbitARef.current.style.transform = 'rotate(24deg)'
      if (orbitBRef.current) orbitBRef.current.style.transform = 'rotate(210deg)'
      return
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return
    }

    let rafId = 0
    let lastDraw = 0
    const minInterval = fpsLimit > 0 && fpsLimit < 120 ? 1000 / fpsLimit : 0

    const step = (now: number): void => {
      if (!minInterval || now - lastDraw >= minInterval) {
        lastDraw = now
        const sec = (now - GLOW_EPOCH) / 1000
        const degA = (sec * (360 / 26)) % 360
        const degB = 360 - ((sec * (360 / 34)) % 360)
        const pulse = 1 + 0.05 * Math.sin((sec * Math.PI * 2) / 34)
        if (orbitARef.current) {
          orbitARef.current.style.transform = `rotate(${degA.toFixed(2)}deg)`
        }
        if (orbitBRef.current) {
          orbitBRef.current.style.transform = `rotate(${degB.toFixed(2)}deg) scale(${pulse.toFixed(4)})`
        }
      }
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [theme, graphics, fpsLimit])

  if (theme !== 'dynamic' || typeof document === 'undefined') return null
  return createPortal(
    <div className="dyn-glow-backdrop" aria-hidden="true">
      <div className="dyn-glow-base" />
      <div ref={orbitARef} className="dyn-glow-orbit">
        <div className="dyn-glow-lobe dyn-glow-source-a" />
        <div className="dyn-glow-lobe dyn-glow-source-c" />
      </div>
      <div ref={orbitBRef} className="dyn-glow-orbit dyn-glow-orbit-rev">
        <div className="dyn-glow-lobe dyn-glow-source-b" />
      </div>
    </div>,
    document.body
  )
})
