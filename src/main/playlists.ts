import { promises as fs } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { Playlist, ProviderId, Track } from '../shared/types'

// User playlists, persisted as full Track objects (same rationale as likes:
// SoundCloud entries remain playable, local entries survive folder removal).

const file = (): string => join(app.getPath('userData'), 'playlists.json')

let playlists: Playlist[] = []

export async function init(): Promise<void> {
  try {
    const raw = await fs.readFile(file(), 'utf-8')
    const parsed = JSON.parse(raw) as Playlist[]
    playlists = Array.isArray(parsed) ? parsed : []
  } catch {
    playlists = []
  }
}

async function persist(): Promise<void> {
  await fs.writeFile(file(), JSON.stringify(playlists), 'utf-8')
}

export function getAll(): Playlist[] {
  return playlists
}

function newId(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export async function create(
  name: string,
  originProvider?: ProviderId,
  cover?: string
): Promise<Playlist[]> {
  const playlist: Playlist = {
    id: newId(),
    name: name.trim() || 'New Playlist',
    tracks: [],
    ...(originProvider ? { originProvider } : {}),
    ...(cover ? { cover } : {})
  }
  playlists = [...playlists, playlist]
  await persist()
  return playlists
}

export async function rename(id: string, name: string): Promise<Playlist[]> {
  playlists = playlists.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p))
  await persist()
  return playlists
}

export async function remove(id: string): Promise<Playlist[]> {
  playlists = playlists.filter((p) => p.id !== id)
  await persist()
  return playlists
}

export async function addTrack(id: string, track: Track): Promise<Playlist[]> {
  playlists = playlists.map((p) =>
    p.id === id && !p.tracks.some((t) => t.id === track.id)
      ? { ...p, tracks: [...p.tracks, track] }
      : p
  )
  await persist()
  return playlists
}

export async function addTracks(id: string, tracks: Track[]): Promise<Playlist[]> {
  playlists = playlists.map((p) => {
    if (p.id !== id) return p
    const have = new Set(p.tracks.map((t) => t.id))
    const additions = tracks.filter((t) => !have.has(t.id))
    return additions.length ? { ...p, tracks: [...p.tracks, ...additions] } : p
  })
  await persist()
  return playlists
}

export async function removeTrack(id: string, trackId: string): Promise<Playlist[]> {
  playlists = playlists.map((p) =>
    p.id === id ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId) } : p
  )
  await persist()
  return playlists
}

export async function updateTrack(track: Track): Promise<Playlist[]> {
  let changed = false
  playlists = playlists.map((p) => {
    if (!p.tracks.some((t) => t.id === track.id)) return p
    changed = true
    return {
      ...p,
      tracks: p.tracks.map((t) => {
        if (t.id !== track.id) return t
        const next: Track = { ...t }
        if (track.unavailable) next.unavailable = true
        else delete next.unavailable
        if (track.altSource) next.altSource = track.altSource
        else delete next.altSource
        return next
      })
    }
  })
  if (changed) await persist()
  return playlists
}

export async function clearAltSources(
  scope: { kind: 'all' } | { kind: 'playlist'; playlistId: string } | { kind: 'trackIds'; ids: Set<string> }
): Promise<Playlist[]> {
  let changed = false
  playlists = playlists.map((p) => {
    if (scope.kind === 'playlist' && p.id !== scope.playlistId) return p
    let plChanged = false
    const nextTracks = p.tracks.map((t) => {
      if (!t.altSource) return t
      if (scope.kind === 'trackIds' && !scope.ids.has(t.id)) return t
      plChanged = true
      changed = true
      const copy = { ...t }
      delete copy.altSource
      return copy
    })
    return plChanged ? { ...p, tracks: nextTracks } : p
  })
  if (changed) await persist()
  return playlists
}
