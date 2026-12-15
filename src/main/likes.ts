import { promises as fs } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { Track } from '../shared/types'

// Liked tracks are stored as full Track objects (not just ids) so that liked
// SoundCloud tracks remain playable without re-searching, and local tracks
// survive even if a folder is later removed.

const likesFile = (): string => join(app.getPath('userData'), 'likes.json')

let likes: Track[] = []

export async function init(): Promise<void> {
  try {
    const raw = await fs.readFile(likesFile(), 'utf-8')
    const parsed = JSON.parse(raw) as Track[]
    likes = Array.isArray(parsed) ? parsed : []
  } catch {
    likes = []
  }
}

async function persist(): Promise<void> {
  await fs.writeFile(likesFile(), JSON.stringify(likes), 'utf-8')
}

export function getLikes(): Track[] {
  return likes
}

/** Toggle a track's liked state; returns the updated list (newest first). */
export async function toggle(track: Track): Promise<Track[]> {
  const exists = likes.some((t) => t.id === track.id)
  likes = exists ? likes.filter((t) => t.id !== track.id) : [track, ...likes]
  await persist()
  return likes
}

/** Bulk-add tracks not already liked (used to import likes from a service). */
export async function addMany(tracks: Track[]): Promise<Track[]> {
  const have = new Set(likes.map((t) => t.id))
  const fresh = tracks.filter((t) => t.id && !have.has(t.id))
  if (fresh.length) {
    likes = [...fresh, ...likes]
    await persist()
  }
  return likes
}

/** Drop all liked tracks from a given provider (undo an import). */
export async function removeByProvider(providerId: Track['providerId']): Promise<Track[]> {
  const next = likes.filter((t) => t.providerId !== providerId)
  if (next.length !== likes.length) {
    likes = next
    await persist()
  }
  return likes
}

/**
 * Replace the whole list, order included. `addMany` can only prepend, which is
 * useless for the cross-platform sync (shared/sync.ts): importing a bundle has to
 * be able to say "this is the order the other device had". The caller owns the
 * merge; this just writes what it decided.
 */
export async function setAll(tracks: Track[]): Promise<Track[]> {
  const seen = new Set<string>()
  likes = tracks.filter((t) => {
    if (!t?.id || seen.has(t.id)) return false
    seen.add(t.id)
    return true
  })
  await persist()
  return likes
}

/** Update metadata / linked replacement source on an existing liked track. */
export async function updateTrack(track: Track): Promise<Track[]> {
  let changed = false
  likes = likes.map((t) => {
    if (t.id !== track.id) return t
    changed = true
    const next: Track = { ...t }
    if (track.unavailable) next.unavailable = true
    else delete next.unavailable
    if (track.altSource) next.altSource = track.altSource
    else delete next.altSource
    return next
  })
  if (changed) await persist()
  return likes
}

/** Refresh `unavailable` flags on existing likes using freshly imported tracks. */
export async function refreshAvailability(fresh: Track[]): Promise<Track[]> {
  const byId = new Map(fresh.map((t) => [t.id, t]))
  let changed = false
  likes = likes.map((t) => {
    const f = byId.get(t.id)
    if (!f) return t
    const nextUnavail = f.unavailable ? true : undefined
    if (t.unavailable !== nextUnavail) {
      changed = true
      const copy = { ...t }
      if (nextUnavail) copy.unavailable = true
      else delete copy.unavailable
      return copy
    }
    return t
  })
  if (changed) await persist()
  return likes
}

export async function clearAltSources(ids?: Set<string>): Promise<Track[]> {
  let changed = false
  likes = likes.map((t) => {
    if (!t.altSource) return t
    if (ids && !ids.has(t.id)) return t
    changed = true
    const copy = { ...t }
    delete copy.altSource
    return copy
  })
  if (changed) await persist()
  return likes
}
