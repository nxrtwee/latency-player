import { useEffect, useState } from 'react'
import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import {
  getMobileChromeConfig,
  getMobileFilterElement,
  getMobileListSheetOpen,
  setMobileListSheetOpen,
  subscribeMobileChrome,
  type MobileChromeConfig
} from '@renderer/mobileChrome'
import {
  BackIcon,
  CheckIcon,
  CloseIcon,
  DownloadIcon,
  ImageIcon,
  PlusIcon,
  QueueIcon,
  RefreshIcon,
  ShuffleIcon
} from '@renderer/components/Icons'
import {
  isNativeIOSPageChromeSupported,
  onNativeFilterTextChanged,
  onNativePageChromeAction,
  syncNativeFilterBar,
  syncNativePageChrome
} from '../api/nativePageChrome'

const THEME_HEX: Record<string, string> = {
  crimson: '#ff2e54',
  purple: '#8b5cff',
  blue: '#3aa0ff',
  pink: '#ff48d0'
}

function PlaylistAddGlyph({ size = 18 }: { size?: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M3.5 5.5h10.5M3.5 10h10.5M3.5 14.5h6M14.2 11.8v5.4M11.5 14.5h5.4"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function MobilePageChrome({ chromeHidden }: { chromeHidden: boolean }): JSX.Element | null {
  const t = useT()
  const source = usePlayer((s) => s.source)
  const libraryFocus = usePlayer((s) => s.libraryFocus)
  const navBackLen = usePlayer((s) => s.navBack.length)
  const goBack = usePlayer((s) => s.goBack)
  const openLibrary = usePlayer((s) => s.openLibrary)
  const setSource = usePlayer((s) => s.setSource)

  const theme = usePlayer((s) => s.theme)
  const customAccent = usePlayer((s) => s.customAccent)
  const dynamicAccent = usePlayer((s) => s.dynamicAccent)
  const uiScale = usePlayer((s) => s.uiScale)

  const playlists = usePlayer((s) => s.playlists)
  const enqueue = usePlayer((s) => s.enqueue)
  const addAllToPlaylist = usePlayer((s) => s.addAllToPlaylist)
  const createPlaylist = usePlayer((s) => s.createPlaylist)

  const [, setTick] = useState(0)
  const [newPlName, setNewPlName] = useState('')
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    return subscribeMobileChrome(() => setTick((n) => (n + 1) % 1_000_000))
  }, [])

  const cfg: MobileChromeConfig | null = getMobileChromeConfig()
  const filterEl = getMobileFilterElement()
  const sheetOpen = getMobileListSheetOpen()
  const nativeIOS = isNativeIOSPageChromeSupported()

  const isRootTab =
    source === 'home' ||
    source === 'explore' ||
    (source === 'library' && libraryFocus === null)

  const showBack = !chromeHidden && (cfg?.showBack ?? !isRootTab)
  const accentHex =
    theme === 'dynamic'
      ? dynamicAccent
      : theme === 'custom'
        ? customAccent
        : THEME_HEX[theme] || '#ff2e54'

  const handleBack = (): void => {
    if (cfg?.onBack) {
      cfg.onBack()
      return
    }
    if (navBackLen > 0) {
      goBack()
    } else if (source === 'library' && libraryFocus) {
      openLibrary(null)
    } else {
      setSource('home')
    }
  }

  const handlePlaylistAction = (): void => {
    if (cfg?.playlistMode === 'menu') {
      setMobileListSheetOpen(true)
      return
    }
    cfg?.onPlaylist?.()
  }

  // Native iOS action wiring
  useEffect(() => {
    if (!nativeIOS) return
    const unsubAct = onNativePageChromeAction((act) => {
      const latest = getMobileChromeConfig()
      if (act === 'back') handleBack()
      else if (act === 'shuffle') latest?.onShuffle?.()
      else if (act === 'download') latest?.onDownload?.()
      else if (act === 'playlist') {
        if (latest?.playlistMode === 'menu') setMobileListSheetOpen(true)
        else latest?.onPlaylist?.()
      }
    })
    const unsubFilter = onNativeFilterTextChanged((txt) => {
      getMobileChromeConfig()?.onFilterChange?.(txt)
    })
    return () => {
      unsubAct()
      unsubFilter()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeIOS, navBackLen, source, libraryFocus])

  // Sync top corner glass controls to native iOS
  useEffect(() => {
    if (!nativeIOS) return
    syncNativePageChrome({
      visible: !chromeHidden,
      showBack,
      showShuffle: Boolean(cfg?.onShuffle),
      shuffleDisabled: Boolean(cfg?.shuffleDisabled),
      downloadMode: cfg?.downloadMode ?? 'none',
      downloadState: cfg?.downloadState ?? 'idle',
      downloadDisabled: Boolean(cfg?.downloadDisabled),
      playlistMode: cfg?.playlistMode ?? 'none',
      playlistSaved: Boolean(cfg?.playlistSaved),
      playlistBusy: Boolean(cfg?.playlistBusy),
      playlistDisabled: Boolean(cfg?.playlistDisabled),
      accentHex
    })
  }, [
    nativeIOS,
    chromeHidden,
    showBack,
    cfg?.onShuffle,
    cfg?.shuffleDisabled,
    cfg?.downloadMode,
    cfg?.downloadState,
    cfg?.downloadDisabled,
    cfg?.playlistMode,
    cfg?.playlistSaved,
    cfg?.playlistBusy,
    cfg?.playlistDisabled,
    accentHex
  ])

  // Sync floating native Liquid Glass filter bar frame on iOS
  useEffect(() => {
    if (!nativeIOS) return
    if (chromeHidden || !filterEl || !cfg?.onFilterChange) {
      syncNativeFilterBar({
        visible: false,
        value: '',
        placeholder: '',
        alpha: 0
      })
      return
    }

    const scale = Math.min(130, Math.max(80, uiScale || 100)) / 100
    const sendFrame = (): void => {
      const latestCfg = getMobileChromeConfig()
      if (!filterEl.isConnected || !latestCfg?.onFilterChange) {
        syncNativeFilterBar({ visible: false, value: '', placeholder: '', alpha: 0 })
        return
      }
      const r = filterEl.getBoundingClientRect()
      if (r.width < 40 || r.height < 20) {
        syncNativeFilterBar({
          visible: false,
          value: latestCfg.filterValue ?? '',
          placeholder: latestCfg.filterPlaceholder ?? '',
          alpha: 0
        })
        return
      }
      const safeTopStr = getComputedStyle(document.documentElement).getPropertyValue('--m-safe-top')
      const safeTop = parseFloat(safeTopStr) || 0
      const topLimit = safeTop + 44
      const alpha =
        r.top >= topLimit + 18 ? 1 : r.top <= topLimit ? 0 : (r.top - topLimit) / 18
      syncNativeFilterBar({
        visible: alpha > 0.02,
        value: latestCfg.filterValue ?? '',
        placeholder: latestCfg.filterPlaceholder ?? '',
        alpha,
        frame: {
          x: Math.round(r.left * scale * 10) / 10,
          y: Math.round(r.top * scale * 10) / 10,
          width: Math.round(r.width * scale * 10) / 10,
          height: Math.round(r.height * scale * 10) / 10
        }
      })
    }

    sendFrame()
    const scroller = filterEl.closest('.cscroll-view')
    const onScroll = (): void => sendFrame()
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sendFrame) : null
    ro?.observe(filterEl)

    // Track slide-in animation smoothly for 440ms
    let raf = 0
    const endAt = performance.now() + 440
    const tick = (): void => {
      sendFrame()
      if (performance.now() < endAt) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf)
      scroller?.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      ro?.disconnect()
    }
  }, [nativeIOS, chromeHidden, filterEl, cfg?.filterValue, cfg?.filterPlaceholder, cfg?.onFilterChange, uiScale])

  const hasLeftAction = Boolean(cfg?.onShuffle || cfg?.downloadMode)
  const hasRightAction = Boolean(cfg?.playlistMode)
  const showActions = !chromeHidden && (hasLeftAction || hasRightAction)
  const listTracks = cfg?.listTracks ?? []

  return (
    <>
      {!nativeIOS && !chromeHidden && (showBack || showActions) && (
        <div className="m-page-chrome" aria-hidden={chromeHidden || undefined}>
          {showBack ? (
            <button
              type="button"
              className="m-glass-circle-btn"
              onClick={handleBack}
              aria-label={t('back')}
              title={t('back')}
            >
              <BackIcon size={19} />
            </button>
          ) : (
            <span />
          )}

          {showActions && (
            <div className="m-glass-action-pill">
              {cfg?.onShuffle && (
                <button
                  type="button"
                  className="m-glass-pill-btn"
                  onClick={cfg.onShuffle}
                  disabled={cfg.shuffleDisabled}
                  aria-label="Shuffle"
                  title="Shuffle"
                >
                  <ShuffleIcon size={18} />
                </button>
              )}
              {cfg?.downloadMode && (
                <button
                  type="button"
                  className={`m-glass-pill-btn ${cfg.downloadState === 'done' ? 'done' : ''}`}
                  onClick={cfg.onDownload}
                  disabled={cfg.downloadDisabled}
                  aria-label={cfg.downloadMode === 'add' ? t('importTracks') : t('downloadAll')}
                >
                  {cfg.downloadState === 'busy' ? (
                    <span className="btn-spin" />
                  ) : cfg.downloadState === 'done' ? (
                    <CheckIcon size={18} />
                  ) : cfg.downloadMode === 'add' ? (
                    <PlusIcon size={18} />
                  ) : (
                    <DownloadIcon size={18} />
                  )}
                </button>
              )}
              {hasLeftAction && hasRightAction && <span className="m-glass-divider" />}
              {cfg?.playlistMode && (
                <button
                  type="button"
                  className={`m-glass-pill-btn ${cfg.playlistSaved ? 'done' : ''}`}
                  onClick={handlePlaylistAction}
                  disabled={cfg.playlistDisabled || cfg.playlistBusy}
                  aria-label={cfg.playlistMode === 'save' ? t('libSavePlaylistToLib') : t('addAllToPlaylist')}
                >
                  {cfg.playlistBusy ? (
                    <span className="btn-spin" />
                  ) : cfg.playlistSaved ? (
                    <CheckIcon size={18} />
                  ) : cfg.playlistMode === 'save' ? (
                    <PlusIcon size={18} />
                  ) : (
                    <PlaylistAddGlyph size={18} />
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {sheetOpen && cfg && (
        <div
          className="mlist-sheet-backdrop"
          onClick={() => setMobileListSheetOpen(false)}
        >
          <div className="mlist-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mlist-sheet-head">
              <span>{t('moreActions')}</span>
              <button
                type="button"
                className="mlist-sheet-close"
                onClick={() => setMobileListSheetOpen(false)}
                aria-label="Close"
              >
                <CloseIcon size={18} />
              </button>
            </div>

            <div className="mlist-sheet-actions">
              <button
                type="button"
                className="mlist-sheet-row"
                disabled={listTracks.length === 0}
                onClick={() => {
                  enqueue(listTracks)
                  setMobileListSheetOpen(false)
                }}
              >
                <QueueIcon size={17} />
                <span>{t('addAllToQueue')}</span>
              </button>

              {cfg.canCustomizeCover && cfg.onChangeCover && (
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    cfg.onChangeCover?.()
                    setMobileListSheetOpen(false)
                  }}
                >
                  <ImageIcon size={17} />
                  <span>{t('changeCover')}</span>
                </button>
              )}

              {cfg.canCustomizeCover && cfg.hasCustomCover && cfg.onResetCover && (
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    cfg.onResetCover?.()
                    setMobileListSheetOpen(false)
                  }}
                >
                  <RefreshIcon size={17} />
                  <span>{t('resetCover')}</span>
                </button>
              )}
            </div>

            <div className="mlist-sheet-subhead">{t('addAllToPlaylist')}</div>
            <div className="mlist-sheet-list">
              {playlists.length === 0 ? (
                <div className="mlist-sheet-empty">{t('noPlaylistsYet')}</div>
              ) : (
                playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    className="mlist-sheet-row"
                    disabled={listTracks.length === 0}
                    onClick={async () => {
                      await addAllToPlaylist(pl.id, listTracks)
                      setMobileListSheetOpen(false)
                    }}
                  >
                    <PlaylistAddGlyph size={16} />
                    <span className="mlist-sheet-pl-name">{pl.name}</span>
                    <small>{pl.tracks.length}</small>
                  </button>
                ))
              )}
            </div>

            <div className="mlist-sheet-create">
              <input
                type="text"
                placeholder={t('newPlaylistPh')}
                value={newPlName}
                onChange={(e) => setNewPlName(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && newPlName.trim() && !creating) {
                    setCreating(true)
                    try {
                      const pl = await createPlaylist(newPlName.trim())
                      if (listTracks.length > 0) await addAllToPlaylist(pl.id, listTracks)
                      setNewPlName('')
                      setMobileListSheetOpen(false)
                    } finally {
                      setCreating(false)
                    }
                  }
                }}
              />
              <button
                type="button"
                disabled={!newPlName.trim() || creating}
                onClick={async () => {
                  const n = newPlName.trim()
                  if (!n || creating) return
                  setCreating(true)
                  try {
                    const pl = await createPlaylist(n)
                    if (listTracks.length > 0) await addAllToPlaylist(pl.id, listTracks)
                    setNewPlName('')
                    setMobileListSheetOpen(false)
                  } finally {
                    setCreating(false)
                  }
                }}
              >
                {t('add')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
