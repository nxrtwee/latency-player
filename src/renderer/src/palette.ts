// Extract a couple of dominant colors from an image for the fullscreen backdrop.
// Pure canvas, downscaled — cheap and runs in the renderer.

export interface Palette {
  top: string
  bottom: string
}

const cache = new Map<string, Palette>()
const DEFAULT: Palette = { top: '#16241d', bottom: '#080b0a' }

export interface DynamicAccentPalette {
  primary: string
  secondary: string
  ambient: string
}

const dynCache = new Map<string, DynamicAccentPalette>()
const DEFAULT_DYN: DynamicAccentPalette = {
  primary: '#7b5cff',
  secondary: '#3aa0ff',
  ambient: '#2a1b54'
}

function clamp(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}
function rgb(r: number, g: number, b: number): string {
  return `rgb(${clamp(r)}, ${clamp(g)}, ${clamp(b)})`
}

export async function extractPalette(src: string): Promise<Palette> {
  if (!src) return DEFAULT
  const hit = cache.get(src)
  if (hit) return hit

  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      try {
        const w = 24
        const h = 24
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return resolve(DEFAULT)
        ctx.drawImage(img, 0, 0, w, h)
        const data = ctx.getImageData(0, 0, w, h).data

        // average color of the top half and bottom half, skipping near-black/white
        const acc = (y0: number, y1: number): [number, number, number] => {
          let r = 0
          let g = 0
          let b = 0
          let n = 0
          for (let y = y0; y < y1; y++) {
            for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4
              const cr = data[i]
              const cg = data[i + 1]
              const cb = data[i + 2]
              const max = Math.max(cr, cg, cb)
              const min = Math.min(cr, cg, cb)
              if (max < 18 || min > 240) continue // skip pure black/white
              r += cr
              g += cg
              b += cb
              n++
            }
          }
          if (n === 0) return [22, 36, 29]
          return [r / n, g / n, b / n]
        }

        const [tr, tg, tb] = acc(0, h / 2)
        const [br, bg, bb] = acc(h / 2, h)
        // darken a touch so foreground text stays readable
        const pal: Palette = {
          top: rgb(tr * 0.7, tg * 0.7, tb * 0.7),
          bottom: rgb(br * 0.32, bg * 0.32, bb * 0.32)
        }
        cache.set(src, pal)
        resolve(pal)
      } catch {
        resolve(DEFAULT)
      }
    }
    img.onerror = () => resolve(DEFAULT)
    img.src = src
  })
}

function toHex(r: number, g: number, b: number): string {
  const h = (n: number): string => clamp(n).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h * 60, s, l]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360
  if (s === 0) {
    const v = clamp(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (t: number): number => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return [clamp(hue2rgb(hn + 1 / 3) * 255), clamp(hue2rgb(hn) * 255), clamp(hue2rgb(hn - 1 / 3) * 255)]
}

function sampleDynamicFromImage(img: HTMLImageElement): DynamicAccentPalette | null {
  try {
    const w = 28
    const h = 28
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, w, h)
    const data = ctx.getImageData(0, 0, w, h).data

    const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }))
    let avgR = 0
    let avgG = 0
    let avgB = 0
    let avgN = 0

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const [hue, sat, lum] = rgbToHsl(r, g, b)
      if (lum < 0.08 || lum > 0.94) continue
      avgR += r
      avgG += g
      avgB += b
      avgN++
      if (sat < 0.14) continue
      const binIdx = Math.floor(hue / 30) % 12
      const vivid = (0.35 + sat) * (1 - Math.abs(lum - 0.52))
      bins[binIdx].w += vivid
      bins[binIdx].r += r * vivid
      bins[binIdx].g += g * vivid
      bins[binIdx].b += b * vivid
    }

    const sorted = bins
      .map((b, idx) => ({ idx, ...b }))
      .filter((b) => b.w > 0)
      .sort((a, b) => b.w - a.w)

    let pHue = 258
    let pSat = 0.72
    let pLum = 0.58
    if (sorted.length > 0) {
      const top = sorted[0]
      const [h0, s0, l0] = rgbToHsl(top.r / top.w, top.g / top.w, top.b / top.w)
      pHue = h0
      pSat = Math.max(0.55, Math.min(0.95, s0 * 1.15))
      pLum = Math.max(0.48, Math.min(0.66, l0))
    } else if (avgN > 0) {
      const [h0, s0] = rgbToHsl(avgR / avgN, avgG / avgN, avgB / avgN)
      pHue = h0
      pSat = Math.max(0.28, s0)
      pLum = 0.56
    }

    let sHue = (pHue + 36) % 360
    let sSat = Math.min(0.95, pSat * 1.05)
    let sLum = Math.min(0.72, pLum + 0.08)
    const distinct = sorted.find((b) => {
      const dist = Math.abs(b.idx - (sorted[0]?.idx ?? 0))
      const circ = Math.min(dist, 12 - dist)
      return circ >= 2 && b.w > (sorted[0]?.w ?? 0) * 0.2
    })
    if (distinct) {
      const [h1, s1, l1] = rgbToHsl(
        distinct.r / distinct.w,
        distinct.g / distinct.w,
        distinct.b / distinct.w
      )
      sHue = h1
      sSat = Math.max(0.52, Math.min(0.95, s1 * 1.12))
      sLum = Math.max(0.5, Math.min(0.7, l1))
    }

    const [pr, pg, pb] = hslToRgb(pHue, pSat, pLum)
    const [sr, sg, sb] = hslToRgb(sHue, sSat, sLum)
    const [ar, ag, ab] = hslToRgb(pHue, Math.min(0.85, pSat * 0.9), 0.34)
    return {
      primary: toHex(pr, pg, pb),
      secondary: toHex(sr, sg, sb),
      ambient: toHex(ar, ag, ab)
    }
  } catch {
    return null
  }
}

async function fetchCorsSafeBlobUrl(src: string): Promise<string | null> {
  try {
    if (!/^https?:/i.test(src)) return null
    const cap = (
      globalThis as {
        Capacitor?: {
          isNativePlatform?: () => boolean
          Plugins?: {
            CapacitorHttp?: {
              request: (o: {
                url: string
                method: string
                responseType?: string
              }) => Promise<{ data: unknown; status: number }>
            }
          }
        }
      }
    ).Capacitor
    if (cap?.isNativePlatform?.() && cap.Plugins?.CapacitorHttp) {
      const res = await cap.Plugins.CapacitorHttp.request({
        url: src,
        method: 'GET',
        responseType: 'arraybuffer'
      })
      if (res.status < 400 && typeof res.data === 'string' && res.data.length > 0) {
        const bin = atob(res.data)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
      }
    }
    const isDesktopElectron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent)
    const proxyUrl = isDesktopElectron
      ? `media://remote/${encodeURIComponent(src)}`
      : location.port === '5273'
        ? `/__scfetch?url=${encodeURIComponent(src)}`
        : null
    if (!proxyUrl) return null
    const r = await fetch(proxyUrl)
    if (!r.ok) return null
    const blob = await r.blob()
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

function loadImg(url: string, cors: boolean): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    if (cors) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

export async function extractDynamicAccentPalette(src: string): Promise<DynamicAccentPalette> {
  if (!src) return DEFAULT_DYN
  const hit = dynCache.get(src)
  if (hit) return hit

  const direct = await loadImg(src, true)
  if (direct) {
    const sampled = sampleDynamicFromImage(direct)
    if (sampled) {
      dynCache.set(src, sampled)
      return sampled
    }
  }

  const blobUrl = await fetchCorsSafeBlobUrl(src)
  if (blobUrl) {
    try {
      const proxied = await loadImg(blobUrl, false)
      if (proxied) {
        const sampled = sampleDynamicFromImage(proxied)
        if (sampled) {
          dynCache.set(src, sampled)
          return sampled
        }
      }
    } finally {
      URL.revokeObjectURL(blobUrl)
    }
  }

  return DEFAULT_DYN
}
