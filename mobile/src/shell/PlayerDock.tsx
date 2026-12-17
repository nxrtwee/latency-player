import { useEffect, useRef, useState } from 'react'
import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import { upgradeCoverUrl, useCover } from '@renderer/cover'
import { PlayerBar } from '@renderer/components/PlayerBar'
import { offlineArtFileForTrack } from '../api/offline'
import {
  isNativeIOSMiniPlayerSupported,
  onNativeMiniPlayerAction,
  syncNativeMiniPlayer
} from '../api/nativeMiniPlayer'

const INTERACTIVE = 'button, a, input'

const THEME_HEX: Record<string, string> = {
  crimson: '#ff2e54',
  purple: '#8b5cff',
  blue: '#3aa0ff',
  pink: '#ff48d0'
}

const blobDataCache = new Map<string, string>()
function rememberBlobData(blobUrl: string, dataUrl: string): void {
  if (blobDataCache.has(blobUrl)) blobDataCache.delete(blobUrl)
  blobDataCache.set(blobUrl, dataUrl)
  while (blobDataCache.size > 8) {
    const oldest = blobDataCache.keys().next().value
    if (!oldest) break
    blobDataCache.delete(oldest)
  }
}

/**
 * Phone mini-player capsule docked above the bottom tab capsule.
 *
 * - On native iOS: delegates visual rendering to `NativeMiniPlayerCapsule` in
 *   `AppDelegate.swift` inside the same `UIGlassContainerEffect` as the tab bar
 *   (iOS 26+ Liquid Glass / iOS <26 translucent blur), while keeping a hidden
 *   slot so layout geometry and `uiScale` stay in sync.
 * - On Android & web preview: renders `PlayerBar` directly with DIY Liquid Glass
 *   capsule styling in `portrait.css`.
 */
export function PlayerDock({ chromeHidden = false }: { chromeHidden?: boolean }): JSX.Element {
  const t = useT()
  const toggleLyrics = usePlayer((s) => s.toggleLyrics)
  const queue = usePlayer((s) => s.queue)
  const currentIndex = usePlayer((s) => s.currentIndex)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const positionSec = usePlayer((s) => s.positionSec)
  const durationSec = usePlayer((s) => s.durationSec)
  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const customCovers = usePlayer((s) => s.customCovers)
  const theme = usePlayer((s) => s.theme)
  const customAccent = usePlayer((s) => s.customAccent)
  const dynamicAccent = usePlayer((s) => s.dynamicAccent)
  const uiScale = usePlayer((s) => s.uiScale)

  const nativeIOS = isNativeIOSMiniPlayerSupported()
  const dockRef = useRef<HTMLDivElement>(null)

  const track = currentIndex >= 0 ? queue[currentIndex] : undefined
  const cover = useCover(track)
  const [resolvedBlobArt, setResolvedBlobArt] = useState<string>('')
  const liked = track
    ? likes.some((x) => x.id === track.id) || scLikes.some((x) => x.id === track.id)
    : false
  const progress = durationSec > 0 ? Math.min(1, Math.max(0, positionSec / durationSec)) : 0
  const accentHex =
    theme === 'dynamic' ? dynamicAccent : theme === 'custom' ? customAccent : THEME_HEX[theme] || '#ff2e54'

  useEffect(() => {
    if (!nativeIOS || !cover || !cover.startsWith('blob:')) {
      setResolvedBlobArt('')
      return
    }
    const cached = blobDataCache.get(cover)
    if (cached) {
      setResolvedBlobArt(cached)
      return
    }
    let cancelled = false
    setResolvedBlobArt('')
    fetch(cover)
      .then((r) => r.blob())
      .then(
        (blob) =>
          new Promise<string>((res, rej) => {
            const fr = new FileReader()
            fr.onload = () => res(typeof fr.result === 'string' ? fr.result : '')
            fr.onerror = () => rej(new Error('FileReader failed'))
            fr.readAsDataURL(blob)
          })
      )
      .then((dataUrl) => {
        if (cancelled || !dataUrl) return
        rememberBlobData(cover, dataUrl)
        setResolvedBlobArt(dataUrl)
      })
      .catch(() => {
        /* fallback to remote URL */
      })
    return () => {
      cancelled = true
    }
  }, [nativeIOS, cover])

  useEffect(() => {
    if (!nativeIOS) return
    return onNativeMiniPlayerAction((act) => {
      const s = usePlayer.getState()
      if (act === 'expand') {
        if (s.currentIndex >= 0) s.toggleLyrics()
      } else if (act === 'togglePlay') {
        s.togglePlay()
      } else if (act === 'prev') {
        s.prev()
      } else if (act === 'next') {
        s.next()
      } else if (act === 'toggleLike') {
        const cur = s.queue[s.currentIndex]
        if (cur) void s.toggleLike(cur)
      }
    })
  }, [nativeIOS])

  useEffect(() => {
    if (!nativeIOS) return
    const send = (): void => {
      const scale = Math.min(130, Math.max(80, uiScale || 100)) / 100
      let frame: { left: number; right: number; bottom: number; height: number } | undefined
      const barEl = dockRef.current?.querySelector('.playerbar') as HTMLElement | null
      if (barEl) {
        const r = barEl.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) {
          const vw = window.innerWidth || r.right + r.left
          const vh = window.innerHeight || r.bottom
          frame = {
            left: Math.round(r.left * scale * 10) / 10,
            right: Math.round(Math.max(8, (vw - r.right) * scale) * 10) / 10,
            bottom: Math.round(Math.max(12, (vh - r.bottom) * scale) * 10) / 10,
            height: Math.round(r.height * scale * 10) / 10
          }
        }
      }
      const safeNativeCover =
        cover && cover.startsWith('blob:')
          ? resolvedBlobArt || blobDataCache.get(cover) || ''
          : cover || ''
      const fallbackRemoteArt = track?.artwork ? upgradeCoverUrl(track.artwork) || track.artwork : ''
      const nativeArt = track
        ? customCovers[track.id] ||
          offlineArtFileForTrack(track) ||
          safeNativeCover ||
          fallbackRemoteArt ||
          ''
        : ''
      syncNativeMiniPlayer({
        visible: !chromeHidden,
        hasTrack: Boolean(track),
        trackId: track?.id ?? '',
        title: track?.title ?? '',
        artist: track?.artist ?? '',
        artwork: nativeArt,
        liked,
        playing: isPlaying,
        progress,
        accentHex,
        emptyLabel: t('nothingPlaying'),
        frame
      })
    }
    const raf = requestAnimationFrame(send)
    return () => cancelAnimationFrame(raf)
  }, [
    nativeIOS,
    chromeHidden,
    track,
    cover,
    resolvedBlobArt,
    customCovers,
    liked,
    isPlaying,
    progress,
    accentHex,
    uiScale,
    t
  ])

  const onClick = (e: React.MouseEvent): void => {
    if (nativeIOS) return
    const el = e.target as HTMLElement
    if (el.closest(INTERACTIVE)) return
    if (usePlayer.getState().currentIndex < 0) return
    toggleLyrics()
  }

  return (
    <div ref={dockRef} className={`m-dock ${nativeIOS ? 'm-dock-slot' : ''}`} onClick={onClick}>
      <PlayerBar />
    </div>
  )
}
