import type { Track } from '@shared/types'

export interface TrackArtistRef {
  id?: string
  name: string
}

/**
 * Split a joined artist display string (comma, `&`, `feat.`, `ft.`, `/`, etc.)
 * into individual artist names, preserving order and deduplicating.
 */
export function splitArtistNames(raw: string): string[] {
  if (!raw) return []
  const norm = raw
    .replace(/\s+(?:feat\.?|ft\.?|featuring|with|prod\.?\s*by)\s+:?\s*/gi, ',')
    .replace(/\s+[x×]\s+/gi, ',')
    .replace(/[,&/|;]+/g, ',')
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of norm.split(',')) {
    const name = part.trim()
    if (!name) continue
    const k = name.toLowerCase()
    if (!seen.has(k)) {
      seen.add(k)
      out.push(name)
    }
  }
  return out
}

/**
 * Extract all clickable/preloadable artists from a track. Handles both
 * structured `track.artists` arrays and comma-separated `track.artist` strings.
 */
export function getTrackArtists(track: Track): TrackArtistRef[] {
  if (track.artists && track.artists.length > 0) {
    const expanded: TrackArtistRef[] = []
    const seen = new Set<string>()
    for (const a of track.artists) {
      if (!a.id && /[,&/|;]|feat\.?|ft\.?/i.test(a.name)) {
        for (const sub of splitArtistNames(a.name)) {
          const k = sub.toLowerCase()
          if (!seen.has(k)) {
            seen.add(k)
            expanded.push({ name: sub })
          }
        }
      } else {
        const name = (a.name || '').trim()
        if (!name) continue
        const k = `${a.id || ''}:${name.toLowerCase()}`
        if (!seen.has(k)) {
          seen.add(k)
          expanded.push({ id: a.id, name })
        }
      }
    }
    if (expanded.length > 0) return expanded
  }

  const names = splitArtistNames(track.artist || '')
  if (names.length === 0) return []
  if (names.length === 1) {
    return [{ id: track.artistId, name: names[0] }]
  }
  return names.map((name) => ({ name }))
}
