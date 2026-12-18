import { createContext, useContext, useEffect, useRef } from 'react'
import type { Track } from '@shared/types'

export const MobileSlotActiveContext = createContext(true)

export interface MobileChromeConfig {
  /** Whether the top-left floating Back button should be visible. */
  showBack?: boolean
  onBack?: () => void
  /** Top-right floating action buttons. */
  shuffleDisabled?: boolean
  onShuffle?: () => void
  /** Download action (or 'add' on Local Files). */
  downloadMode?: 'download' | 'add' | null
  downloadState?: 'idle' | 'busy' | 'done'
  downloadDisabled?: boolean
  onDownload?: () => void
  /** Playlist / overflow action (`≡+` on lists, `+` / `✓` on Album save). */
  playlistMode?: 'menu' | 'save' | null
  playlistSaved?: boolean
  playlistBusy?: boolean
  playlistDisabled?: boolean
  onPlaylist?: () => void
  /** Tracks passed to the mobile ListMenu action sheet when `playlistMode === 'menu'`. */
  listTracks?: Track[]
  /** Optional custom cover actions shown inside the mobile ListMenu sheet. */
  canCustomizeCover?: boolean
  hasCustomCover?: boolean
  onChangeCover?: () => void
  onResetCover?: () => void
  /** Track filter bar (rendered in-flow on Android/Web, synced to UIGlassEffect on iOS). */
  filterValue?: string
  filterPlaceholder?: string
  onFilterChange?: (next: string) => void
}

let currentConfig: MobileChromeConfig | null = null
let currentOwner: symbol | null = null
let activeFilterElement: HTMLElement | null = null
let activeFilterOwner: symbol | null = null
let listSheetOpen = false
let overlayCount = 0
const listeners = new Set<() => void>()

export function isMobileShell(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('m')
}

function emit(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      /* ignore */
    }
  }
}

export function subscribeMobileChrome(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getMobileChromeConfig(): MobileChromeConfig | null {
  return currentConfig
}

export function setMobileChromeConfig(cfg: MobileChromeConfig | null, owner?: symbol): void {
  if (cfg === null && owner && currentOwner && currentOwner !== owner) return
  currentOwner = cfg ? (owner ?? null) : null
  currentConfig = cfg
  emit()
}

export function getMobileFilterElement(): HTMLElement | null {
  return activeFilterElement
}

export function setMobileFilterElement(el: HTMLElement | null, owner?: symbol): void {
  if (el === null && owner && activeFilterOwner && activeFilterOwner !== owner) return
  if (activeFilterElement === el && (!owner || activeFilterOwner === owner)) return
  activeFilterOwner = el ? (owner ?? null) : null
  activeFilterElement = el
  emit()
}

export function getMobileListSheetOpen(): boolean {
  return listSheetOpen
}

export function setMobileListSheetOpen(open: boolean): void {
  if (listSheetOpen === open) return
  listSheetOpen = open
  emit()
}

export function hasMobileOverlay(): boolean {
  return overlayCount > 0 || listSheetOpen
}

/**
 * Mark a transient mobile modal/sheet as open so native iOS floating chrome
 * (tab bar, mini-player, corner capsules) hides underneath it.
 */
export function useMobileOverlay(active: boolean): void {
  useEffect(() => {
    if (!active || !isMobileShell()) return
    overlayCount += 1
    emit()
    return () => {
      overlayCount = Math.max(0, overlayCount - 1)
      emit()
    }
  }, [active])
}

/**
 * Register mobile top-bar & filter-bar bindings for the currently active view.
 * No-op on Desktop (`!isMobileShell()`).
 */
export function useMobileChrome(active: boolean, config: MobileChromeConfig): void {
  const slotActive = useContext(MobileSlotActiveContext)
  const isActive = active && slotActive
  const latestRef = useRef(config)
  latestRef.current = config
  const ownerRef = useRef<symbol | null>(null)
  if (!ownerRef.current) ownerRef.current = Symbol('mobileChrome')

  useEffect(() => {
    if (!isActive || !isMobileShell()) return
    const owner = ownerRef.current!
    // Wrap callbacks through ref so state/closures are always fresh without
    // churning effects on every keystroke, while still publishing value updates.
    setMobileChromeConfig(
      {
        ...latestRef.current,
        onBack: latestRef.current.onBack ? () => latestRef.current.onBack?.() : undefined,
        onShuffle: latestRef.current.onShuffle ? () => latestRef.current.onShuffle?.() : undefined,
        onDownload: latestRef.current.onDownload ? () => latestRef.current.onDownload?.() : undefined,
        onPlaylist: latestRef.current.onPlaylist ? () => latestRef.current.onPlaylist?.() : undefined,
        onChangeCover: latestRef.current.onChangeCover
          ? () => latestRef.current.onChangeCover?.()
          : undefined,
        onResetCover: latestRef.current.onResetCover
          ? () => latestRef.current.onResetCover?.()
          : undefined,
        onFilterChange: latestRef.current.onFilterChange
          ? (v: string) => latestRef.current.onFilterChange?.(v)
          : undefined
      },
      owner
    )
  })

  useEffect(() => {
    if (!isActive || !isMobileShell()) return
    const owner = ownerRef.current!
    return () => {
      setMobileChromeConfig(null, owner)
      setMobileFilterElement(null, owner)
    }
  }, [isActive])
}
