import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTime } from '../util'
import { extractDynamicAccentPalette, type DynamicAccentPalette, type Palette } from '../palette'
import { coverOf, handleCoverError } from '../cover'
import { grabScroll } from '../grabScroll'
import { useVirtualRows } from '../useVirtualRows'
import { invalidateTrackLyricsCache } from '../preloadCache'
import { ArtistLinks } from './ArtistLinks'
import { CommentsPage } from './CommentsPage'
import { OverlayScrollbar } from './OverlayScrollbar'
import { SyncEditor } from './SyncEditor'
import {
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  CommentIcon,
  EqualizerIcon,
  FilmIcon,
  HeartFilledIcon,
  HeartIcon,
  ImageIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  QueueIcon,
  RefreshIcon,
  RepeatIcon,
  RepeatOneIcon,
  SearchIcon,
  ShuffleIcon,
  SoundCloudIcon,
  SpotifyIcon,
  YandexIcon,
  YouTubeMusicIcon
} from './Icons'
import type { Track } from '@shared/types'

export interface LiquidLyricsCandidate {
  id: number
  source?: 'lrclib' | 'genius' | 'lyricsovh'
  url?: string
  trackName: string
  artistName: string
  albumName?: string
  duration?: number
  synced: boolean
  plain: boolean
  score: number
  syncedLyrics?: string | null
  plainLyrics?: string | null
}

interface TimedComment {
  timeSec: number
  body: string
  user: string
  avatar?: string
}

interface FloatingCommentItem {
  key: string
  user: string
  body: string
  avatar?: string
}

const BUBBLE_POP_MS = 280
const COMMENT_WINDOW_SEC = 4.5
const MAX_BUBBLE_WORDS = 4
const MAX_BUBBLE_CHARS = 28

function splitLineIntoBubbles(rawText: string): string[] {
  const clean = (rawText || '').replace(/\s+/g, ' ').trim()
  if (!clean || clean === '♪' || clean === '•••') return []
  const words = clean.split(' ')
  const out: string[] = []
  let bucket: string[] = []
  let charLen = 0
  for (const w of words) {
    const nextLen = bucket.length === 0 ? w.length : charLen + 1 + w.length
    if (bucket.length > 0 && (bucket.length >= MAX_BUBBLE_WORDS || nextLen > MAX_BUBBLE_CHARS)) {
      out.push(bucket.join(' '))
      bucket = [w]
      charLen = w.length
    } else {
      bucket.push(w)
      charLen = nextLen
    }
  }
  if (bucket.length > 0) out.push(bucket.join(' '))
  return out
}

function LiquidBubbleGroup({
  lineKey,
  bubbles,
  progress,
  popping
}: {
  lineKey: string
  bubbles: string[]
  progress: number
  popping: boolean
}): JSX.Element {
  const charMeta = useMemo(() => {
    let offset = 0
    const mapped = bubbles.map((text) => {
      const chars = [...text]
      const start = offset
      offset += chars.length
      return { text, chars, start }
    })
    return { mapped, total: offset }
  }, [bubbles])

  const litCursor = popping
    ? charMeta.total + 2
    : Math.min(charMeta.total + 1, (Math.min(1, Math.max(0, progress)) / 0.88) * charMeta.total)

  return (
    <div
      key={lineKey}
      className={`dlp-bubbles-group ${popping ? 'is-popping' : 'is-entering'}`}
      aria-hidden={popping || undefined}
    >
      {charMeta.mapped.map((b, bi) => {
        const bubbleLit = !popping && litCursor > b.start && litCursor <= b.start + b.chars.length + 1.5
        return (
          <div
            key={`${lineKey}-${bi}`}
            className={`dlp-lyric-bubble ${bubbleLit ? 'is-sweeping' : ''}`}
            style={{ '--bi': bi } as CSSProperties}
          >
            {b.chars.map((ch, ci) => {
              const gIdx = b.start + ci
              const sung = popping || gIdx + 0.35 <= litCursor
              const head = !popping && Math.abs(gIdx - litCursor) < 1.5
              return (
                <span key={ci} className={`dlp-lchar ${sung ? 'sung' : ''} ${head ? 'head' : ''}`}>
                  {ch === ' ' ? '\u00A0' : ch}
                </span>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

function FloatingCommentBubble({
  item,
  popping
}: {
  item: FloatingCommentItem
  popping: boolean
}): JSX.Element {
  const [avatarFailed, setAvatarFailed] = useState(false)
  const initial = (item.user || '?').trim().charAt(0).toUpperCase() || '?'

  return (
    <div
      className={`dlp-comment-bubble ${popping ? 'is-popping' : 'is-entering'}`}
      aria-hidden={popping || undefined}
    >
      <div className="dlp-comment-avatar-wrap">
        {item.avatar && !avatarFailed ? (
          <img
            className="dlp-comment-avatar"
            src={item.avatar}
            alt=""
            onError={() => setAvatarFailed(true)}
          />
        ) : (
          <span className="dlp-comment-avatar-fallback">{initial}</span>
        )}
      </div>
      <div className="dlp-comment-content">
        <div className="dlp-comment-user">{item.user || 'Listener'}</div>
        <div className="dlp-comment-body">{item.body}</div>
      </div>
    </div>
  )
}

function providerLabel(
  pid: string | undefined,
  yandexName: string,
  localName: string
): { key: string; name: string } {
  switch (pid) {
    case 'soundcloud':
      return { key: 'soundcloud', name: 'SoundCloud' }
    case 'yandex':
      return { key: 'yandex', name: yandexName }
    case 'youtube':
      return { key: 'youtube', name: 'YouTube Music' }
    case 'spotify':
      return { key: 'spotify', name: 'Spotify' }
    default:
      return { key: 'local', name: localName }
  }
}

function SourceBadge({ provider }: { provider: string }): JSX.Element {
  switch (provider) {
    case 'soundcloud':
      return <SoundCloudIcon size={14} />
    case 'yandex':
      return <YandexIcon size={14} />
    case 'youtube':
      return <YouTubeMusicIcon size={14} />
    case 'spotify':
      return <SpotifyIcon size={14} />
    default:
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.7" />
          <circle cx="10" cy="10" r="2.2" fill="currentColor" />
        </svg>
      )
  }
}

function WaveBarsGlyph(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2" y="7" width="2.2" height="6" rx="1.1" fill="currentColor" />
      <rect x="6" y="4" width="2.2" height="12" rx="1.1" fill="currentColor" />
      <rect x="10" y="2.5" width="2.2" height="15" rx="1.1" fill="currentColor" />
      <rect x="14" y="5.5" width="2.2" height="9" rx="1.1" fill="currentColor" />
    </svg>
  )
}

export interface DesktopLiquidPlayerProps {
  track: Track | undefined
  cover: string | undefined
  palette: Palette | null
  closing: boolean
  requestClose: () => void
  lyrics: { source: string; synced: boolean; manual?: boolean; lines: { timeSec: number; text: string }[]; plain: string | null } | null
  karyLines: { timeSec: number; text: string }[]
  plainLines: string[]
  status: 'idle' | 'loading' | 'none' | 'ok' | 'candidates'
  showPicker: boolean
  setShowPicker: (v: boolean) => void
  candidates: LiquidLyricsCandidate[]
  manualTitle: string
  setManualTitle: (v: string) => void
  manualArtist: string
  setManualArtist: (v: string) => void
  executeManualSearch: (e?: React.FormEvent) => Promise<void>
  selectCandidate: (c: LiquidLyricsCandidate) => Promise<void>
  openPickerManual: () => Promise<void>
  onRefreshLyrics: () => void
  isManual: boolean
  removeManual: () => Promise<void>
  editing: boolean
  setEditing: (v: boolean) => void
  seedText: string
  onSavedSync: () => void
  karaokeBg: { type: 'image' | 'video'; url: string } | null | undefined
  isPerTrackBg: boolean
  showFsBg: boolean
  bgReady: boolean
  customBg: string | null
  bgKind: 'image' | 'video'
  bgPosX: number
  bgPosY: number
  bgZoom: number
}

export function DesktopLiquidPlayer({
  track,
  cover,
  palette,
  closing,
  requestClose,
  lyrics,
  karyLines,
  plainLines,
  status,
  showPicker,
  setShowPicker,
  candidates,
  manualTitle,
  setManualTitle,
  manualArtist,
  setManualArtist,
  executeManualSearch,
  selectCandidate,
  openPickerManual,
  onRefreshLyrics,
  isManual,
  removeManual,
  editing,
  setEditing,
  seedText,
  onSavedSync,
  karaokeBg,
  isPerTrackBg,
  showFsBg,
  bgReady,
  customBg,
  bgKind,
  bgPosX,
  bgPosY,
  bgZoom
}: DesktopLiquidPlayerProps): JSX.Element {
  const tr = useT()
  const lang = usePlayer((s) => s.lang)
  const positionSec = usePlayer((s) => s.positionSec)
  const durationSec = usePlayer((s) => s.durationSec)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const togglePlay = usePlayer((s) => s.togglePlay)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const seek = usePlayer((s) => s.seek)
  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const toggleLike = usePlayer((s) => s.toggleLike)
  const shuffle = usePlayer((s) => s.shuffle)
  const repeat = usePlayer((s) => s.repeat)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const cycleRepeat = usePlayer((s) => s.cycleRepeat)
  const playbackSpeed = usePlayer((s) => s.playbackSpeed)
  const stepPlaybackSpeed = usePlayer((s) => s.stepPlaybackSpeed)
  const setEqOpen = usePlayer((s) => s.setEqOpen)
  const eqOpen = usePlayer((s) => s.eqOpen)
  const setTrackCover = usePlayer((s) => s.setTrackCover)
  const resetTrackCover = usePlayer((s) => s.resetTrackCover)
  const hasCustomCover = usePlayer((s) => (track ? !!s.customCovers[track.id] : false))
  const karaokeBgAll = usePlayer((s) => s.karaokeBgAll)
  const karaokeBgScope = usePlayer((s) => s.karaokeBgScope)
  const setKaraokeImage = usePlayer((s) => s.setKaraokeImage)
  const setKaraokeVideoFile = usePlayer((s) => s.setKaraokeVideoFile)
  const resetKaraokeBg = usePlayer((s) => s.resetKaraokeBg)
  const resetKaraokeBgAll = usePlayer((s) => s.resetKaraokeBgAll)
  const setKaraokeBgScope = usePlayer((s) => s.setKaraokeBgScope)
  const scCommentLinks = usePlayer((s) => s.scCommentLinks)

  const liked = track
    ? likes.some((x) => x.id === track.id) || scLikes.some((x) => x.id === track.id)
    : false

  const [dynPalette, setDynPalette] = useState<DynamicAccentPalette | null>(null)
  const [queueOpen, setQueueOpen] = useState(true)
  const [queueFilter, setQueueFilter] = useState('')
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [overIdx, setOverIdx] = useState<number | null>(null)
  const [showComments, setShowComments] = useState(false)
  const [kbgMenu, setKbgMenu] = useState(false)
  const [scrubSec, setScrubSec] = useState<number | null>(null)
  const [timedComments, setTimedComments] = useState<TimedComment[]>([])

  const seekBarRef = useRef<HTMLDivElement>(null)
  const qListRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const clockAnchorRef = useRef<{ pos: number; ts: number }>({ pos: positionSec, ts: performance.now() })
  const [smoothPos, setSmoothPos] = useState(positionSec)

  const queue = usePlayer((s) => s.queue)
  const currentIndex = usePlayer((s) => s.currentIndex)
  const customCovers = usePlayer((s) => s.customCovers)
  const compact = usePlayer((s) => s.compact)
  const jumpTo = usePlayer((s) => s.jumpTo)
  const clearUpcoming = usePlayer((s) => s.clearUpcoming)
  const removeFromQueue = usePlayer((s) => s.removeFromQueue)
  const reorderQueue = usePlayer((s) => s.reorderQueue)

  const upcoming = useMemo(
    () =>
      (currentIndex >= 0 ? queue.slice(currentIndex + 1) : []).map((tr, i) => ({
        track: tr,
        absIndex: currentIndex + 1 + i
      })),
    [queue, currentIndex]
  )
  const fq = queueFilter.trim().toLowerCase()
  const filteredUpcoming = useMemo(
    () =>
      fq
        ? upcoming.filter(
            ({ track: tr }) =>
              tr.title.toLowerCase().includes(fq) || (tr.artist || '').toLowerCase().includes(fq)
          )
        : upcoming,
    [upcoming, fq]
  )
  const qDragEnabled = !fq
  const Q_ROW = compact ? 48 : 54
  const { containerRef: qRef, win: qWin } = useVirtualRows(filteredUpcoming.length, Q_ROW, '.dlp-q-list')

  const handleQueueDrop = (targetAbsIndex: number): void => {
    if (dragIdx != null && dragIdx !== targetAbsIndex) {
      reorderQueue(dragIdx, targetAbsIndex)
    }
    setDragIdx(null)
    setOverIdx(null)
  }

  useEffect(() => {
    let cancelled = false
    if (!cover) {
      setDynPalette(null)
      return
    }
    void extractDynamicAccentPalette(cover).then((dp) => {
      if (!cancelled) setDynPalette(dp)
    })
    return () => {
      cancelled = true
    }
  }, [cover])

  // Video sync for custom/karaoke video backgrounds
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const sync = (): void => {
      if (document.hidden) v.pause()
      else v.play().catch(() => {})
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [karaokeBg, showFsBg, bgReady])

  useEffect(() => {
    const v = videoRef.current
    if (!v || karaokeBg?.type !== 'video' || !isPerTrackBg) return
    const dur = v.duration
    if (dur && isFinite(dur) && positionSec < dur && Math.abs(v.currentTime - positionSec) > 1.2) {
      v.currentTime = positionSec
    }
  }, [positionSec, karaokeBg, isPerTrackBg])

  // 60fps interpolated position for crisp letter sweep inside bubbles
  const hasSynced = karyLines.length > 0
  useEffect(() => {
    clockAnchorRef.current = { pos: positionSec, ts: performance.now() }
    setSmoothPos(positionSec)
  }, [positionSec, track?.id])

  useEffect(() => {
    if (!isPlaying || !hasSynced) return
    let raf = 0
    const spd = playbackSpeed || 1
    const step = (): void => {
      const elapsed = (performance.now() - clockAnchorRef.current.ts) / 1000
      const est = clockAnchorRef.current.pos + Math.min(0.45, Math.max(0, elapsed * spd))
      setSmoothPos(est)
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [isPlaying, hasSynced, playbackSpeed])

  // Floating timed comments (SoundCloud / linked tracks)
  const curIsSc = track?.providerId === 'soundcloud' && !!track?.id.startsWith('sc:')
  const curLinkedScId = track && !curIsSc ? scCommentLinks[track.id] : undefined
  const commentScId = curIsSc ? track!.id.slice(3) : curLinkedScId

  useEffect(() => {
    if (!commentScId || !window.api?.scComments) {
      setTimedComments([])
      return
    }
    let cancelled = false
    setTimedComments([])
    void window.api
      .scComments(commentScId)
      .then((list) => {
        if (cancelled) return
        const valid = (Array.isArray(list) ? list : [])
          .filter((c) => typeof c?.timeSec === 'number' && typeof c?.body === 'string' && c.body.trim().length > 0)
          .sort((a, b) => a.timeSec - b.timeSec)
        setTimedComments(valid)
      })
      .catch(() => {
        if (!cancelled) setTimedComments([])
      })
    return () => {
      cancelled = true
    }
  }, [commentScId])

  const effectivePos = scrubSec ?? smoothPos
  const trackKey = track ? `${track.title}|${track.artist}` : ''

  const activeIndex = useMemo(() => {
    if (!karyLines.length) return -1
    let lo = 0
    let hi = karyLines.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (karyLines[mid].timeSec <= effectivePos + 0.12) {
        ans = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    return ans
  }, [karyLines, effectivePos])

  const activeProgress = useMemo(() => {
    if (activeIndex < 0 || activeIndex >= karyLines.length) return 0
    const start = karyLines[activeIndex].timeSec
    const end =
      activeIndex + 1 < karyLines.length ? karyLines[activeIndex + 1].timeSec : durationSec || start + 6
    if (end <= start) return 1
    return Math.max(0, Math.min(1, (effectivePos - start) / (end - start)))
  }, [activeIndex, karyLines, effectivePos, durationSec])

  const currentLineData = useMemo(() => {
    if (activeIndex < 0 || activeIndex >= karyLines.length) return null
    const line = karyLines[activeIndex]
    const bubbles = splitLineIntoBubbles(line.text)
    if (bubbles.length === 0) return null
    return { key: `${trackKey}-${activeIndex}-${line.timeSec}`, bubbles }
  }, [activeIndex, karyLines, trackKey])

  const prevLineRef = useRef<{ key: string; bubbles: string[] } | null>(null)
  const [poppingLine, setPoppingLine] = useState<{ key: string; bubbles: string[] } | null>(null)
  useEffect(() => {
    const prevLine = prevLineRef.current
    if (prevLine && prevLine.key !== currentLineData?.key) {
      setPoppingLine(prevLine)
      const timer = window.setTimeout(() => {
        setPoppingLine((curr) => (curr?.key === prevLine.key ? null : curr))
      }, BUBBLE_POP_MS)
      prevLineRef.current = currentLineData
      return () => window.clearTimeout(timer)
    }
    prevLineRef.current = currentLineData
    return undefined
  }, [currentLineData])

  const currentCommentData = useMemo<FloatingCommentItem | null>(() => {
    if (!commentScId || timedComments.length === 0) return null
    let matchedIdx = -1
    for (let i = 0; i < timedComments.length; i++) {
      const c = timedComments[i]
      if (c.timeSec > effectivePos) break
      if (effectivePos - c.timeSec <= COMMENT_WINDOW_SEC) matchedIdx = i
    }
    if (matchedIdx < 0) return null
    const c = timedComments[matchedIdx]
    return {
      key: `${commentScId}-${matchedIdx}-${c.timeSec}`,
      user: c.user,
      body: c.body.trim(),
      avatar: c.avatar
    }
  }, [commentScId, timedComments, effectivePos])

  const prevCommentRef = useRef<FloatingCommentItem | null>(null)
  const [poppingComment, setPoppingComment] = useState<FloatingCommentItem | null>(null)
  useEffect(() => {
    const prevComment = prevCommentRef.current
    if (prevComment && prevComment.key !== currentCommentData?.key) {
      setPoppingComment(prevComment)
      const timer = window.setTimeout(() => {
        setPoppingComment((curr) => (curr?.key === prevComment.key ? null : curr))
      }, BUBBLE_POP_MS)
      prevCommentRef.current = currentCommentData
      return () => window.clearTimeout(timer)
    }
    prevCommentRef.current = currentCommentData
    return undefined
  }, [currentCommentData])

  // Scrub slider helpers
  const computeSeekFromClientX = (clientX: number): number => {
    const el = seekBarRef.current
    if (!el || !durationSec) return 0
    const r = el.getBoundingClientRect()
    const frac = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)))
    return frac * durationSec
  }
  const onSeekPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.stopPropagation()
    if (!durationSec) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setScrubSec(computeSeekFromClientX(e.clientX))
  }
  const onSeekPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (scrubSec === null) return
    e.stopPropagation()
    setScrubSec(computeSeekFromClientX(e.clientX))
  }
  const onSeekPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (scrubSec === null) return
    e.stopPropagation()
    const target = computeSeekFromClientX(e.clientX)
    setScrubSec(null)
    seek(target)
  }

  const displayPos = scrubSec ?? positionSec
  const progressPct = durationSec > 0 ? Math.min(100, Math.max(0, (displayPos / durationSec) * 100)) : 0

  const provInfo = providerLabel(
    track?.altSource?.providerId ?? track?.providerId,
    tr('yandexMusic'),
    tr('localFiles')
  )
  const sourceCaption = lang === 'ru' ? 'Сейчас играет из' : 'Playing from'
  const accentHex = dynPalette?.primary || '#ff2e54'
  const accent2Hex = dynPalette?.secondary || '#c084fc'
  const ambientHex = dynPalette?.ambient || '#2a1b54'

  const rootStyle = {
    '--dlp-accent': accentHex,
    '--dlp-accent-2': accent2Hex,
    '--dlp-ambient': ambientHex,
    '--dlp-top': palette?.top ?? ambientHex,
    '--dlp-bottom': palette?.bottom ?? '#08060e'
  } as CSSProperties

  return (
    <div
      className={`dlp-root ${closing ? 'closing' : ''}`}
      style={rootStyle}
    >
      {/* Dynamic palette backdrop + full-bleed softened cover wash */}
      <div className="dlp-backdrop" aria-hidden="true" />
      <div className="dlp-art-stage" aria-hidden="true">
        {karaokeBg?.type === 'video' ? (
          <video ref={videoRef} className="dlp-art-media" src={karaokeBg.url} autoPlay loop muted playsInline />
        ) : karaokeBg?.type === 'image' ? (
          <img className="dlp-art-media" src={karaokeBg.url} alt="" />
        ) : showFsBg && bgReady && bgKind === 'video' ? (
          <video
            ref={videoRef}
            className="dlp-art-media"
            src={customBg!}
            autoPlay
            loop
            muted
            playsInline
            style={{
              objectPosition: `${bgPosX}% ${bgPosY}%`,
              transformOrigin: `${bgPosX}% ${bgPosY}%`,
              transform: `scale(${bgZoom})`
            }}
          />
        ) : showFsBg && bgReady && bgKind !== 'video' ? (
          <img
            className="dlp-art-media"
            src={customBg!}
            alt=""
            style={{
              objectPosition: `${bgPosX}% ${bgPosY}%`,
              transformOrigin: `${bgPosX}% ${bgPosY}%`,
              transform: `scale(${bgZoom})`
            }}
          />
        ) : cover ? (
          <img
            key={cover}
            className="dlp-art-media"
            src={cover}
            alt=""
            onError={(e) => handleCoverError(e, track)}
          />
        ) : null}
      </div>

      {/* Top Liquid Glass chrome bar */}
      <header className="dlp-top-bar" onClick={(e) => e.stopPropagation()}>
        <div className="dlp-top-left">
          <button
            type="button"
            className="dlp-glass-circle"
            onClick={requestClose}
            title={tr('close')}
          >
            <ChevronDownIcon size={20} />
          </button>

          <div className="dlp-glass-pill">
            <button
              type="button"
              className={`dlp-glass-pill-btn ${shuffle ? 'active' : ''}`}
              onClick={toggleShuffle}
              title="Shuffle"
            >
              <ShuffleIcon size={17} />
            </button>
            <button
              type="button"
              className={`dlp-glass-pill-btn ${repeat !== 'off' ? 'active' : ''}`}
              onClick={cycleRepeat}
              title={`Repeat: ${repeat}`}
            >
              {repeat === 'one' ? <RepeatOneIcon size={17} /> : <RepeatIcon size={17} />}
            </button>
            <button
              type="button"
              className={`dlp-glass-pill-btn speed ${playbackSpeed !== 1 ? 'active' : ''}`}
              onClick={() => stepPlaybackSpeed(0.05)}
              onContextMenu={(e) => {
                e.preventDefault()
                stepPlaybackSpeed(-0.05)
              }}
              title={tr('playbackSpeed')}
            >
              <span>{Number(playbackSpeed.toFixed(2))}×</span>
            </button>
          </div>
        </div>

        {/* Floating timed comments near top center */}
        {(currentCommentData || poppingComment) && !showPicker && (
          <div className="dlp-comment-stage" aria-live="polite">
            {poppingComment && (
              <FloatingCommentBubble key={`dcpop-${poppingComment.key}`} item={poppingComment} popping />
            )}
            {currentCommentData && (
              <FloatingCommentBubble key={`dccur-${currentCommentData.key}`} item={currentCommentData} popping={false} />
            )}
          </div>
        )}

        <div className="dlp-top-right">
          <div className="dlp-glass-pill wide">
            {track && (
              <button
                type="button"
                className={`dlp-glass-pill-btn ${showComments ? 'active' : ''}`}
                onClick={() => setShowComments((v) => !v)}
                title={tr('comments')}
              >
                <CommentIcon size={17} />
              </button>
            )}
            <button
              type="button"
              className={`dlp-glass-pill-btn ${showPicker ? 'active' : ''}`}
              onClick={() => void openPickerManual()}
              title={tr('lyricsChooseVersion')}
            >
              <SearchIcon size={17} />
            </button>
            <button
              type="button"
              className="dlp-glass-pill-btn"
              onClick={onRefreshLyrics}
              title={tr('resetLyrics')}
            >
              <RefreshIcon size={16} />
            </button>
            <button
              type="button"
              className="dlp-glass-pill-btn"
              onClick={() => setEditing(true)}
              disabled={!seedText}
              title={isManual ? tr('editSync') : tr('syncManually')}
            >
              <ClockIcon size={17} />
            </button>
            {isManual && (
              <button
                type="button"
                className="dlp-glass-pill-btn"
                onClick={() => void removeManual()}
                title={tr('removeManualSync')}
              >
                <CloseIcon size={16} />
              </button>
            )}
            <button
              type="button"
              className={`dlp-glass-pill-btn ${eqOpen ? 'active' : ''}`}
              onClick={() => setEqOpen(true)}
              title={tr('equalizer')}
            >
              <EqualizerIcon size={17} />
            </button>
            {track && (
              <button
                type="button"
                className={`dlp-glass-pill-btn ${hasCustomCover ? 'active' : ''}`}
                onClick={() => (hasCustomCover ? resetTrackCover(track.id) : setTrackCover(track.id))}
                title={hasCustomCover ? tr('resetCover') : tr('changeCover')}
              >
                <ImageIcon size={17} />
              </button>
            )}
            {track && (
              <div className="dlp-kbg-wrap">
                <button
                  type="button"
                  className={`dlp-glass-pill-btn ${karaokeBg ? 'active' : ''}`}
                  onClick={() => setKbgMenu((v) => !v)}
                  title={tr('trackBackground')}
                >
                  <FilmIcon size={17} />
                </button>
                {kbgMenu && (
                  <div className="dlp-kbg-popover">
                    <div className="kbg-menu-head">{tr('trackBackground')}</div>
                    <div className="mix-toggle kbg-scope">
                      <button
                        type="button"
                        className={karaokeBgScope === 'track' ? 'active' : ''}
                        onClick={() => setKaraokeBgScope('track')}
                      >
                        {tr('kbgScopeTrack')}
                      </button>
                      <button
                        type="button"
                        className={karaokeBgScope === 'all' ? 'active' : ''}
                        onClick={() => setKaraokeBgScope('all')}
                      >
                        {tr('kbgScopeAll')}
                      </button>
                    </div>
                    <button type="button" className="kbg-opt" onClick={() => { setKaraokeImage(track.id); setKbgMenu(false) }}>
                      {tr('kbgImage')}
                    </button>
                    <button type="button" className="kbg-opt" onClick={() => { setKaraokeVideoFile(track.id); setKbgMenu(false) }}>
                      {tr('kbgVideoFile')}
                    </button>
                    {!!karaokeBg && (
                      <button type="button" className="kbg-opt danger" onClick={() => { resetKaraokeBg(track.id); setKbgMenu(false) }}>
                        {tr('kbgReset')}
                      </button>
                    )}
                    {!!karaokeBgAll && (
                      <button type="button" className="kbg-opt danger" onClick={() => { resetKaraokeBgAll(); setKbgMenu(false) }}>
                        {tr('kbgResetAll')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main widescreen showcase stage */}
      <main className={`dlp-stage ${queueOpen ? 'has-queue' : ''}`}>
        {/* Left column: clean artwork + transport controls cleanly underneath */}
        <div className="dlp-left-col" onClick={(e) => e.stopPropagation()}>
          <div className="dlp-cover-card">
            {cover ? (
              <img key={cover} src={cover} alt="" onError={(e) => handleCoverError(e, track)} />
            ) : (
              <span className="dlp-cover-fallback">♫</span>
            )}
          </div>
          <div className="dlp-transport-row">
            <button type="button" className="dlp-tr-side" onClick={prev} title="Previous">
              <PrevIcon size={20} />
            </button>
            <button type="button" className="dlp-tr-play" onClick={togglePlay} title={isPlaying ? 'Pause' : 'Play'}>
              {isPlaying ? <PauseIcon size={26} /> : <PlayIcon size={26} />}
            </button>
            <button type="button" className="dlp-tr-side" onClick={next} title="Next">
              <NextIcon size={20} />
            </button>
          </div>
        </div>

        {/* Synced lyric bubbles / plain fallback / picker */}
        {showPicker ? (
          <div className="dlp-picker-glass" onClick={(e) => e.stopPropagation()}>
            <div className="dlp-picker-head">
              <strong>{tr('lyricsChooseVersion')}</strong>
              <button type="button" className="icon-btn" onClick={() => setShowPicker(false)}>
                <CloseIcon size={16} />
              </button>
            </div>
            <form className="lyrics-manual-search" onSubmit={(e) => void executeManualSearch(e)}>
              <input
                type="text"
                className="lyrics-search-input"
                placeholder={tr('lyricsSearchTitlePlaceholder')}
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
              />
              <input
                type="text"
                className="lyrics-search-input"
                placeholder={tr('lyricsSearchArtistPlaceholder')}
                value={manualArtist}
                onChange={(e) => setManualArtist(e.target.value)}
              />
              <button type="submit" className="lyrics-search-submit" disabled={!manualTitle.trim()}>
                <SearchIcon size={15} />
                {tr('lyricsSearchButton')}
              </button>
            </form>
            <div className="dlp-picker-list">
              {candidates.length === 0 ? (
                <div className="empty">{tr('lyricsNotFoundQuery')}</div>
              ) : (
                candidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    className="lyrics-cand-card"
                    onClick={() => void selectCandidate(cand)}
                  >
                    <div className="lyrics-cand-main">
                      <div className="lyrics-cand-title">{cand.trackName}</div>
                      <div className="lyrics-cand-artist">{cand.artistName}</div>
                    </div>
                    <div className="lyrics-cand-meta">
                      {cand.duration ? <span className="lyrics-cand-dur">{formatTime(cand.duration)}</span> : null}
                      <span className={`lyrics-cand-badge ${cand.synced ? 'synced' : 'plain'}`}>
                        {cand.synced ? tr('lyricsSyncedBadge') : tr('lyricsPlainBadge')}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (currentLineData || poppingLine) ? (
          <div className="dlp-bubbles-stage" aria-live="polite">
            {poppingLine && (
              <LiquidBubbleGroup
                key={`dpop-${poppingLine.key}`}
                lineKey={poppingLine.key}
                bubbles={poppingLine.bubbles}
                progress={1}
                popping
              />
            )}
            {currentLineData && (
              <LiquidBubbleGroup
                key={`dcur-${currentLineData.key}`}
                lineKey={currentLineData.key}
                bubbles={currentLineData.bubbles}
                progress={activeProgress}
                popping={false}
              />
            )}
          </div>
        ) : status === 'ok' && plainLines.length > 0 ? (
          <div className="dlp-plain-card" onClick={(e) => e.stopPropagation()}>
            {plainLines.map((line, i) => (
              <p key={i} className={line === '' ? 'gap' : ''}>
                {line || '\u00A0'}
              </p>
            ))}
          </div>
        ) : null}

        {/* Adapted Liquid Glass Queue pane (always visible by default in karaoke mode, toggleable via bottom pill) */}
        {queueOpen && (
          <aside className="dlp-queue-pane" onClick={(e) => e.stopPropagation()}>
            <div className="dlp-queue-head">
              <div className="dlp-queue-title">
                <span>{tr('nextInQueue')}</span>
                {upcoming.length > 0 && (
                  <small>
                    {upcoming.length} {tr('tracks')}
                  </small>
                )}
              </div>
              {upcoming.length > 0 && (
                <button type="button" className="dlp-queue-clear" onClick={clearUpcoming}>
                  {tr('clear')}
                </button>
              )}
            </div>

            {upcoming.length > 0 && (
              <div className="dlp-q-filter">
                <SearchIcon size={14} />
                <input
                  value={queueFilter}
                  placeholder={tr('filterQueue')}
                  onChange={(e) => setQueueFilter(e.target.value)}
                />
                {queueFilter && (
                  <button
                    type="button"
                    className="q-filter-clear"
                    onClick={() => setQueueFilter('')}
                    title={tr('clear')}
                  >
                    <CloseIcon size={12} />
                  </button>
                )}
              </div>
            )}

            <div className="dlp-q-scroll-wrap">
              <div className="q-list dlp-q-list" ref={qListRef} onMouseDown={grabScroll}>
                {upcoming.length === 0 && <div className="q-empty">{tr('queueEmpty')}</div>}
                {upcoming.length > 0 && filteredUpcoming.length === 0 && (
                  <div className="q-empty">{tr('noQueueMatch')}</div>
                )}
                {filteredUpcoming.length > 0 && (
                  <div className="q-window" ref={qRef}>
                    {qWin.start > 0 && <div style={{ height: qWin.start * Q_ROW, flexShrink: 0 }} />}
                    {filteredUpcoming.slice(qWin.start, qWin.end).map(({ track: qTr, absIndex }) => (
                      <div
                        key={`${qTr.id}-${absIndex}`}
                        className={`q-item ${qDragEnabled ? 'draggable' : ''} ${
                          overIdx === absIndex ? 'drag-over' : ''
                        } ${dragIdx === absIndex ? 'dragging' : ''}`}
                        draggable={qDragEnabled}
                        onDragStart={() => qDragEnabled && setDragIdx(absIndex)}
                        onDragOver={(e) => {
                          if (!qDragEnabled) return
                          e.preventDefault()
                          setOverIdx(absIndex)
                        }}
                        onDragEnd={() => {
                          setDragIdx(null)
                          setOverIdx(null)
                        }}
                        onDrop={(e) => {
                          e.preventDefault()
                          handleQueueDrop(absIndex)
                        }}
                        onClick={() => jumpTo(absIndex)}
                        title={`Play ${qTr.title}`}
                      >
                        <div className="q-thumb">
                          {coverOf(qTr, customCovers) ? (
                            <img
                              src={coverOf(qTr, customCovers)}
                              alt=""
                              onError={(e) => handleCoverError(e, qTr)}
                            />
                          ) : (
                            <span>♫</span>
                          )}
                        </div>
                        <div className="q-meta">
                          <span className="q-title">{qTr.title}</span>
                          <span className="q-artist">{qTr.artist || 'Unknown artist'}</span>
                        </div>
                        <span className="q-time">{formatTime(qTr.durationSec ?? 0)}</span>
                        <button
                          type="button"
                          className="q-remove"
                          title={tr('removeFromQueue')}
                          onClick={(e) => {
                            e.stopPropagation()
                            removeFromQueue(absIndex)
                          }}
                        >
                          <CloseIcon size={13} />
                        </button>
                      </div>
                    ))}
                    {qWin.end < filteredUpcoming.length && (
                      <div
                        style={{ height: (filteredUpcoming.length - qWin.end) * Q_ROW, flexShrink: 0 }}
                      />
                    )}
                  </div>
                )}
              </div>
              <OverlayScrollbar scrollRef={qListRef} />
            </div>
          </aside>
        )}
      </main>

      {/* Bottom always-visible shimmering progress bar + track meta + Like & Source/Queue pill */}
      <footer className="dlp-bottom-dock" onClick={(e) => e.stopPropagation()}>
        <div
          ref={seekBarRef}
          className={`dlp-seek-wrap ${scrubSec !== null ? 'is-scrubbing' : ''}`}
          onPointerDown={onSeekPointerDown}
          onPointerMove={onSeekPointerMove}
          onPointerUp={onSeekPointerUp}
          onPointerCancel={onSeekPointerUp}
          role="slider"
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={durationSec || 0}
          aria-valuenow={displayPos}
        >
          <div className="dlp-seek-track">
            <div className="dlp-seek-fill" style={{ width: `${progressPct}%` }} />
            <div className="dlp-seek-thumb" style={{ left: `${progressPct}%` }} />
          </div>
          <div className="dlp-times">
            <span>{formatTime(displayPos)}</span>
            <span>{formatTime(durationSec)}</span>
          </div>
        </div>

        <div className="dlp-meta-row">
          <div className="dlp-meta-info">
            <div className="dlp-title">
              <span>{track?.title ?? tr('nothingPlaying')}</span>
              {track?.explicit && <span className="t-explicit-badge">E</span>}
            </div>
            {track && (
              <div className="dlp-artist">
                <ArtistLinks track={track} onAfterOpen={requestClose} />
              </div>
            )}
          </div>

          <div className="dlp-meta-actions">
            <button
              type="button"
              className={`dlp-glass-circle ${liked ? 'liked' : ''}`}
              onClick={() => track && toggleLike(track)}
              title="Like"
            >
              {liked ? <HeartFilledIcon size={19} /> : <HeartIcon size={19} />}
            </button>

            <button
              type="button"
              className={`dlp-source-pill ${queueOpen ? 'active' : ''}`}
              onClick={() => setQueueOpen((v) => !v)}
              title={tr('queue')}
            >
              <span className="dlp-source-wave">
                <WaveBarsGlyph />
              </span>
              <span className="dlp-source-text">
                <small>{sourceCaption}</small>
                <strong>
                  <SourceBadge provider={provInfo.key} />
                  <span>{provInfo.name}</span>
                </strong>
              </span>
              <QueueIcon size={16} />
            </button>
          </div>
        </div>
      </footer>

      {/* Comments Drawer */}
      {showComments && track && (
        <div className="dlp-comments-drawer" onClick={(e) => e.stopPropagation()}>
          <CommentsPage embedded onClose={() => setShowComments(false)} />
        </div>
      )}

      {/* Manual Sync Editor */}
      {editing && track && (
        <SyncEditor
          track={track}
          seedText={seedText}
          onClose={() => setEditing(false)}
          onSaved={() => {
            invalidateTrackLyricsCache(track.title, track.artist || '', track.durationSec)
            onSavedSync()
          }}
        />
      )}
    </div>
  )
}
