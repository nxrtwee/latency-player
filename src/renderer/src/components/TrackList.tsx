import { useCallback, useMemo, useState } from 'react'
import { usePlayer } from '../store'
import { formatTotal } from '../util'
import {
  PlayIcon,
  SearchIcon,
  ShuffleIcon,
  ClockIcon,
  DownloadIcon,
  CheckIcon,
  ImageIcon,
  PlusIcon,
  RefreshIcon,
  RadioIcon,
  HeartIcon,
  FolderIcon,
  QueueIcon
} from './Icons'
import { TrackRow } from './TrackRow'
import { ListMenu } from './ListMenu'
import { MobileCollectionHero } from './MobileCollectionHero'
import { isMobileShell, useMobileChrome } from '../mobileChrome'
import { useT } from '../i18n'
import { useVirtualRows } from '../useVirtualRows'
import { COARSE_POINTER, ROW_H_TOUCH, ROW_H_TOUCH_COMPACT } from '../touch'
import type { Track } from '@shared/types'

// Pinned .trow heights (see styles.css) — windowing math depends on them.
const ROW_H_NORMAL = 54
const ROW_H_COMPACT = 38

export function TrackList(): JSX.Element {
  const t = useT()
  const source = usePlayer((s) => s.source)
  const tracks = usePlayer((s) => s.tracks)
  const loading = usePlayer((s) => s.loading)
  const addFolder = usePlayer((s) => s.addFolder)
  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const offlineTracks = usePlayer((s) => s.offlineTracks)
  const recentlyPlayed = usePlayer((s) => s.recentlyPlayed)
  const playlists = usePlayer((s) => s.playlists)
  const selectedPlaylistId = usePlayer((s) => s.selectedPlaylistId)
  const playQueue = usePlayer((s) => s.playQueue)
  const shuffle = usePlayer((s) => s.shuffle)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const downloadAll = usePlayer((s) => s.downloadAll)
  const downloading = usePlayer((s) => s.downloading)
  const offlineIds = usePlayer((s) => s.offlineIds)
  const customTabCovers = usePlayer((s) => s.customTabCovers)
  const openRadioSetup = usePlayer((s) => s.openRadioSetup)
  const radioActive = usePlayer((s) => s.radioActive)
  const setTabCover = usePlayer((s) => s.setTabCover)
  const resetTabCover = usePlayer((s) => s.resetTabCover)

  const [textQuery, setTextQuery] = useState('')

  const selectedPlaylist = playlists.find((p) => p.id === selectedPlaylistId)

  const baseList = useMemo(() => {
    if (source === 'likes') {
      // app likes + the signed-in user's real SoundCloud likes, deduped
      const seen = new Set<string>()
      const merged: Track[] = []
      for (const t of [...likes, ...scLikes]) {
        if (!seen.has(t.id)) {
          seen.add(t.id)
          merged.push(t)
        }
      }
      return merged
    }
    if (source === 'recent') return recentlyPlayed
    if (source === 'offline') return offlineTracks
    if (source === 'playlist') return selectedPlaylist?.tracks ?? []
    return tracks
  }, [source, likes, scLikes, offlineTracks, recentlyPlayed, selectedPlaylist, tracks])

  const metaMap: Partial<Record<string, { label: string; title: string; desc: string }>> = {
    likes: { label: t('playlist'), title: t('yourLikes'), desc: t('likesDesc') },
    recent: { label: t('history'), title: t('recentlyPlayed'), desc: t('recentDesc') },
    // "Folders" is a desktop notion: on touch the library is imported file by
    // file through the system picker (see the mobile shim's addFolder).
    local: {
      label: t('library'),
      title: t('localFiles'),
      desc: COARSE_POINTER ? t('localDescTouch') : t('localDesc')
    },
    offline: { label: t('library'), title: t('downloaded'), desc: t('downloadedDesc') },
    playlist: { label: t('playlist'), title: selectedPlaylist?.name ?? t('playlist'), desc: '' }
  }
  const meta = metaMap[source] ?? { label: '', title: '', desc: '' }
  const title = meta.title

  const list = useMemo(() => {
    const q = textQuery.trim().toLowerCase()
    if (!q) return baseList
    return baseList.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.artist || '').toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q)
    )
  }, [baseList, textQuery])

  // A user can pin a custom header image per tab/playlist; else fall back to the
  // first track's artwork. Keyed by source name (system tabs) or playlist id.
  const tabKey = source === 'playlist' ? selectedPlaylistId ?? '' : source
  const skin = usePlayer((s) => s.skin)
  const canCustomizeCover =
    !!tabKey && ['likes', 'recent', 'local', 'offline', 'playlist'].includes(source)
  const customTabCover = customTabCovers[tabKey]
  const headerCover =
    customTabCover ??
    (source === 'playlist' ? selectedPlaylist?.cover : undefined) ??
    baseList.find((t) => t.artwork)?.artwork
  const totalSec = list.reduce((sum, t) => sum + (t.durationSec ?? 0), 0)
  const phone = isMobileShell()

  // "Download all" state: streaming tracks not yet cached are downloadable; local
  // files are already on disk. Busy while any list track is in flight.
  const dlBusy = list.some((t) => downloading.includes(t.id))
  const dlPending = list.filter((t) => t.providerId !== 'local' && !offlineIds.includes(t.id))
  const allSaved = list.length > 0 && dlPending.length === 0

  const compact = usePlayer((s) => s.compact)
  // Touch rows are taller (they carry the artist on a second line — see
  // portrait.css), and the windowing spacers below have to agree with the CSS.
  // Compact has its own touch height too: reading the desktop's 38px here while
  // portrait.css drew a 64px row is what made compact mode unusable on a phone.
  // COARSE_POINTER is false for a mouse, so desktop keeps 54/38 exactly.
  const ROW_H = COARSE_POINTER
    ? compact
      ? ROW_H_TOUCH_COMPACT
      : ROW_H_TOUCH
    : compact
      ? ROW_H_COMPACT
      : ROW_H_NORMAL
  const { containerRef, win } = useVirtualRows(list.length, ROW_H, '.cscroll-view')

  // Stable so React.memo on TrackRow can skip re-rendering rows during scroll.
  const play = useCallback(
    (index: number): void => {
      playQueue(list, index)
    },
    [playQueue, list]
  )
  function shufflePlay(): void {
    if (!list.length) return
    if (!shuffle) toggleShuffle()
    play(Math.floor(Math.random() * list.length))
  }

  useMobileChrome(phone, {
    showBack: true,
    shuffleDisabled: !list.length,
    onShuffle: shufflePlay,
    downloadMode: source === 'local' ? 'add' : 'download',
    downloadState:
      source === 'local'
        ? loading
          ? 'busy'
          : 'idle'
        : dlBusy
          ? 'busy'
          : allSaved
            ? 'done'
            : 'idle',
    downloadDisabled: source === 'local' ? loading : !list.length || dlBusy || allSaved,
    onDownload: () => {
      if (source === 'local') void addFolder()
      else void downloadAll(list)
    },
    playlistMode: 'menu',
    playlistDisabled: !list.length,
    listTracks: list,
    canCustomizeCover,
    hasCustomCover: Boolean(customTabCover),
    onChangeCover: () => setTabCover(tabKey),
    onResetCover: () => resetTabCover(tabKey),
    filterValue: textQuery,
    filterPlaceholder: t('filterTracks'),
    onFilterChange: setTextQuery
  })

  function emptyText(): string {
    if (source === 'likes') return t('emptyLikes')
    if (source === 'recent') return t('emptyRecent')
    if (source === 'offline') return t('emptyOffline')
    if (source === 'playlist') return t('emptyPlaylist')
    if (loading) return COARSE_POINTER ? t('importing') : t('scanning')
    return COARSE_POINTER ? t('emptyLocalTouch') : t('emptyLocal')
  }

  const mobileBadgeIcon =
    source === 'likes' ? (
      <HeartIcon size={18} />
    ) : source === 'offline' ? (
      <DownloadIcon size={18} />
    ) : source === 'recent' ? (
      <ClockIcon size={18} />
    ) : source === 'local' ? (
      <FolderIcon size={18} />
    ) : (
      <QueueIcon size={18} />
    )

  return (
    <section className={`tracklist ${phone ? 'mcol-page' : ''}`}>
      {phone ? (
        <MobileCollectionHero
          cover={headerCover}
          eyebrow={meta.label && source !== 'likes' ? meta.label : undefined}
          title={title}
          subtitle={
            list.length > 0 ? (
              <>
                <span>
                  {list.length} {t('tracks')}
                </span>
                {totalSec > 0 && (
                  <>
                    <span className="dot">•</span>
                    <span>{formatTotal(totalSec)}</span>
                  </>
                )}
              </>
            ) : (
              meta.desc || undefined
            )
          }
          badgeIcon={mobileBadgeIcon}
          onPlay={() => play(0)}
          playDisabled={!list.length}
          filter={{
            value: textQuery,
            placeholder: t('filterTracks'),
            onChange: setTextQuery
          }}
        />
      ) : (
        <>
          <div className="ph-aurora" />
          {skin === 'liquid' && (
            <div className="liq-hero-backdrop" aria-hidden="true">
              {headerCover && <img key={headerCover} src={headerCover} alt="" />}
              <div className="liq-hero-scrim" />
            </div>
          )}

          <header className="ph">
            <div className="ph-cover">
              {headerCover ? <img src={headerCover} alt="" /> : <span className="ph-cover-glyph">♪</span>}
              {canCustomizeCover && (
                <div className="ph-cover-edit">
                  <button
                    className="ph-cover-btn"
                    title={t('changeCover')}
                    onClick={() => setTabCover(tabKey)}
                  >
                    <ImageIcon size={14} />
                  </button>
                  {customTabCover && (
                    <button
                      className="ph-cover-btn"
                      title={t('resetCover')}
                      onClick={() => resetTabCover(tabKey)}
                    >
                      <RefreshIcon size={14} />
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="ph-info">
              {meta.label && <span className="ph-label">{meta.label}</span>}
              <h1 className="ph-title">{title}</h1>
              <div className="ph-meta">
                <span>
                  {list.length} {t('tracks')}
                </span>
                {totalSec > 0 && (
                  <>
                    <span className="dot">•</span>
                    <span>{formatTotal(totalSec)}</span>
                  </>
                )}
              </div>
              {meta.desc && <p className="ph-desc">{meta.desc}</p>}

              <div className="ph-actions">
                <button className="btn-play" onClick={() => play(0)} disabled={!list.length}>
                  <PlayIcon size={18} />
                  <span>{t('play')}</span>
                </button>
                {/* Import lives here on touch as well as in the drawer: the drawer's
                    copy is a scroll away and closes itself when you open this page,
                    which is exactly when an empty library needs the button. */}
                {COARSE_POINTER && source === 'local' && (
                  <button
                    className="btn-round"
                    title={t('importTracks')}
                    disabled={loading}
                    onClick={() => addFolder()}
                  >
                    {loading ? <span className="btn-spin" /> : <PlusIcon size={18} />}
                  </button>
                )}
                <button className="btn-round" title="Shuffle" onClick={shufflePlay} disabled={!list.length}>
                  <ShuffleIcon size={18} />
                </button>
                <button
                  className={`btn-round ${allSaved ? 'done' : ''}`}
                  title={dlBusy ? t('downloadingAll') : allSaved ? t('downloaded') : t('downloadAll')}
                  onClick={() => downloadAll(list)}
                  disabled={!list.length || dlBusy || allSaved}
                >
                  {dlBusy ? (
                    <span className="btn-spin" />
                  ) : allSaved ? (
                    <CheckIcon size={18} />
                  ) : (
                    <DownloadIcon size={18} />
                  )}
                </button>
                {source === 'likes' && (
                  <button
                    className={`btn-round ${radioActive ? 'active' : ''}`}
                    title={t('personalRadio')}
                    aria-label={t('personalRadio')}
                    onClick={() => openRadioSetup()}
                  >
                    <RadioIcon size={18} />
                  </button>
                )}
                <ListMenu tracks={list} />
              </div>
            </div>
          </header>

          <div className="tl-toolbar">
            <div className="search-box">
              <SearchIcon size={16} />
              <input
                className="search"
                placeholder={t('filterTracks')}
                value={textQuery}
                onChange={(e) => setTextQuery(e.target.value)}
              />
            </div>
          </div>
        </>
      )}

      <div className="tl-head">
        <span className="c-index">#</span>
        <span className="c-title">{t('title')}</span>
        <span className="c-artist">{t('artist')}</span>
        <span className="c-like" />
        <span className="c-time">
          <ClockIcon size={15} />
        </span>
        <span className="c-more" />
      </div>

      {list.length === 0 ? (
        <div className="empty">{emptyText()}</div>
      ) : (
        <div className="rows" ref={containerRef}>
          {win.start > 0 && <div style={{ height: win.start * ROW_H, flexShrink: 0 }} />}
          {list.slice(win.start, win.end).map((track, i) => {
            const idx = win.start + i
            return <TrackRow key={`${track.id}-${idx}`} track={track} index={idx} onPlay={play} />
          })}
          {win.end < list.length && (
            <div style={{ height: (list.length - win.end) * ROW_H, flexShrink: 0 }} />
          )}
        </div>
      )}

      {list.length > 0 && (
        <div className="tl-footer">
          {list.length} {t('tracks')}
          {totalSec > 0 ? `, ${formatTotal(totalSec)}` : ''}
        </div>
      )}
    </section>
  )
}
