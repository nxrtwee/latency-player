import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import { formatTime } from '@renderer/util'
import { extractDynamicAccentPalette, extractPalette, type DynamicAccentPalette, type Palette } from '@renderer/palette'
import { handleCoverError, useCover } from '@renderer/cover'
import { useMobileOverlay } from '@renderer/mobileChrome'
import { ArtistLinks } from '@renderer/components/ArtistLinks'
import { FsQueue } from '@renderer/components/FsQueue'
import { CommentsPage } from '@renderer/components/CommentsPage'
import { SyncEditor } from '@renderer/components/SyncEditor'
import {
  getCachedLyrics,
  invalidateTrackLyricsCache,
  setCachedLyricsResult
} from '@renderer/preloadCache'
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  CommentIcon,
  EqualizerIcon,
  FilmIcon,
  HeartFilledIcon,
  HeartIcon,
  MoreIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  PrevIcon,
  RadioIcon,
  RefreshIcon,
  RepeatIcon,
  RepeatOneIcon,
  SearchIcon,
  ShuffleIcon,
  SoundCloudIcon,
  SpotifyIcon,
  YandexIcon,
  YouTubeMusicIcon
} from '@renderer/components/Icons'
import {
  isNativeIOSFullPlayerSupported,
  onNativeFullPlayerAction,
  syncNativeFullPlayer,
  type NativeRect
} from '../api/nativeFullPlayer'

interface SyncedLyrics {
  source: string
  synced: boolean
  manual?: boolean
  lines: { timeSec: number; text: string }[]
  plain: string | null
}

interface LyricsCandidate {
  id: number
  source?: 'lrclib' | 'genius' | 'lyricsovh'
  trackName: string
  artistName: string
  albumName?: string
  duration?: number
  synced: boolean
  plain: boolean
  score: number
  syncedLyrics?: string | null
}

const TRANSPORT_IDLE_MS = 3600
const BUBBLE_POP_MS = 280
const COMMENT_WINDOW_SEC = 4.5
const MAX_BUBBLE_WORDS = 3
const MAX_BUBBLE_CHARS = 22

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

function cleanQueryTitle(rawTitle: string): string {
  return (
    (rawTitle || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, ' ')
      .replace(/[\[\]\(\)\{\}]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || (rawTitle || '').trim()
  )
}

function providerLabel(
  providerId: string | undefined,
  yandexName: string,
  localName: string
): { key: string; name: string } {
  if (providerId === 'youtube') return { key: 'youtube', name: 'YouTube Music' }
  if (providerId === 'spotify') return { key: 'spotify', name: 'Spotify' }
  if (providerId === 'yandex') return { key: 'yandex', name: yandexName }
  if (providerId === 'soundcloud') return { key: 'soundcloud', name: 'SoundCloud' }
  return { key: 'local', name: localName }
}

function SourceBadge({ provider }: { provider: string }): JSX.Element {
  if (provider === 'youtube') return <YouTubeMusicIcon size={15} />
  if (provider === 'spotify') return <SpotifyIcon size={15} />
  if (provider === 'yandex') return <YandexIcon size={15} />
  if (provider === 'soundcloud') return <SoundCloudIcon size={15} />
  return <span className="mfp-local-dot" />
}

function WaveBarsGlyph(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2.5" y="8" width="2.2" height="6" rx="1.1" fill="currentColor" />
      <rect x="6.5" y="4.5" width="2.2" height="11.5" rx="1.1" fill="currentColor" />
      <rect x="10.5" y="6.5" width="2.2" height="9" rx="1.1" fill="currentColor" />
      <rect x="14.5" y="9.5" width="2.2" height="5" rx="1.1" fill="currentColor" />
    </svg>
  )
}

function BubbleGroup({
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

  // Finish sweep slightly before the line boundary so every word glows cleanly before popping.
  const litCursor = popping
    ? charMeta.total + 2
    : Math.min(charMeta.total + 1, (Math.min(1, Math.max(0, progress)) / 0.88) * charMeta.total)

  return (
    <div
      key={lineKey}
      className={`mfp-bubbles-group ${popping ? 'is-popping' : 'is-entering'}`}
      aria-hidden={popping || undefined}
    >
      {charMeta.mapped.map((b, bi) => {
        const bubbleLit = !popping && litCursor > b.start && litCursor <= b.start + b.chars.length + 1.5
        return (
          <div
            key={`${lineKey}-${bi}`}
            className={`mfp-lyric-bubble ${bubbleLit ? 'is-sweeping' : ''}`}
            style={{ '--bi': bi } as CSSProperties}
          >
            {b.chars.map((ch, ci) => {
              const gIdx = b.start + ci
              const sung = popping || gIdx + 0.35 <= litCursor
              const head = !popping && Math.abs(gIdx - litCursor) < 1.5
              return (
                <span
                  key={ci}
                  className={`mfp-lchar ${sung ? 'sung' : ''} ${head ? 'head' : ''}`}
                >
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
      className={`mfp-comment-bubble ${popping ? 'is-popping' : 'is-entering'}`}
      aria-hidden={popping || undefined}
    >
      <div className="mfp-comment-avatar-wrap">
        {item.avatar && !avatarFailed ? (
          <img
            className="mfp-comment-avatar"
            src={item.avatar}
            alt=""
            onError={() => setAvatarFailed(true)}
          />
        ) : (
          <span className="mfp-comment-avatar-fallback">{initial}</span>
        )}
      </div>
      <div className="mfp-comment-content">
        <div className="mfp-comment-user">{item.user || 'Listener'}</div>
        <div className="mfp-comment-body">{item.body}</div>
      </div>
    </div>
  )
}

export function MobileFullPlayer(): JSX.Element {
  const tr = useT()
  const lang = usePlayer((s) => s.lang)
  const track = usePlayer((s) => (s.currentIndex >= 0 ? s.queue[s.currentIndex] : undefined))
  const positionSec = usePlayer((s) => s.positionSec)
  const durationSec = usePlayer((s) => s.durationSec)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const togglePlay = usePlayer((s) => s.togglePlay)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const seek = usePlayer((s) => s.seek)
  const toggleLyrics = usePlayer((s) => s.toggleLyrics)
  const uiScale = usePlayer((s) => s.uiScale)

  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const toggleLike = usePlayer((s) => s.toggleLike)
  const shuffle = usePlayer((s) => s.shuffle)
  const repeat = usePlayer((s) => s.repeat)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const cycleRepeat = usePlayer((s) => s.cycleRepeat)
  const playlists = usePlayer((s) => s.playlists)
  const addToPlaylist = usePlayer((s) => s.addToPlaylist)
  const removeFromPlaylist = usePlayer((s) => s.removeFromPlaylist)
  const createPlaylist = usePlayer((s) => s.createPlaylist)
  const startTrackRadio = usePlayer((s) => s.startTrackRadio)
  const startArtistRadio = usePlayer((s) => s.startArtistRadio)
  const openAltSourcePicker = usePlayer((s) => s.openAltSourcePicker)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const scCommentLinks = usePlayer((s) => s.scCommentLinks)

  const eqOpen = usePlayer((s) => s.eqOpen)
  const setEqOpen = usePlayer((s) => s.setEqOpen)
  const playbackSpeed = usePlayer((s) => s.playbackSpeed)
  const stepPlaybackSpeed = usePlayer((s) => s.stepPlaybackSpeed)
  const setPlaybackSpeed = usePlayer((s) => s.setPlaybackSpeed)

  const customBg = usePlayer((s) => s.customBg)
  const bgKind = usePlayer((s) => s.bgKind)
  const bgPosX = usePlayer((s) => s.bgPosX)
  const bgPosY = usePlayer((s) => s.bgPosY)
  const bgZoom = usePlayer((s) => s.bgZoom)
  const bgScope = usePlayer((s) => s.bgScope)
  const perTrackBg = usePlayer((s) => (track ? s.karaokeBgs[track.id] : undefined))
  const karaokeBgAll = usePlayer((s) => s.karaokeBgAll)
  const karaokeBgScope = usePlayer((s) => s.karaokeBgScope)
  const setKaraokeImage = usePlayer((s) => s.setKaraokeImage)
  const setKaraokeVideoFile = usePlayer((s) => s.setKaraokeVideoFile)
  const resetKaraokeBg = usePlayer((s) => s.resetKaraokeBg)
  const resetKaraokeBgAll = usePlayer((s) => s.resetKaraokeBgAll)
  const setKaraokeBgScope = usePlayer((s) => s.setKaraokeBgScope)
  const setTrackCover = usePlayer((s) => s.setTrackCover)
  const resetTrackCover = usePlayer((s) => s.resetTrackCover)
  const hasCustomCover = usePlayer((s) => (track ? !!s.customCovers[track.id] : false))

  const karaokeBg = perTrackBg ?? karaokeBgAll
  const isPerTrackBg = !!perTrackBg
  const showFsBg = !!customBg && bgScope !== 'interface'
  const hasKaraokeBg = !!karaokeBg

  const cover = useCover(track)
  const liked = track
    ? likes.some((x) => x.id === track.id) || scLikes.some((x) => x.id === track.id)
    : false

  const [closing, setClosing] = useState(false)
  const [transportVisible, setTransportVisible] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [showComments, setShowComments] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const [editing, setEditing] = useState(false)
  const [newPlName, setNewPlName] = useState('')

  const [palette, setPalette] = useState<Palette | null>(null)
  const [dynPalette, setDynPalette] = useState<DynamicAccentPalette | null>(null)

  const [lyrics, setLyrics] = useState<SyncedLyrics | null>(null)
  const [candidates, setCandidates] = useState<LyricsCandidate[]>([])
  const [manualTitle, setManualTitle] = useState('')
  const [manualArtist, setManualArtist] = useState('')
  const [pickerLoading, setPickerLoading] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const forceRef = useRef(false)
  const [timedComments, setTimedComments] = useState<TimedComment[]>([])

  const [scrubSec, setScrubSec] = useState<number | null>(null)
  const seekBarRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  const closeSlotRef = useRef<HTMLDivElement>(null)
  const topPillSlotRef = useRef<HTMLDivElement>(null)
  const transportSlotRef = useRef<HTMLDivElement>(null)
  const likeSlotRef = useRef<HTMLDivElement>(null)
  const moreSlotRef = useRef<HTMLDivElement>(null)
  const sourceSlotRef = useRef<HTMLDivElement>(null)

  const nativeIOS = isNativeIOSFullPlayerSupported()

  const requestClose = useCallback(() => {
    setClosing(true)
    setTimeout(() => toggleLyrics(), 240)
  }, [toggleLyrics])

  // Auto-hide transport controls after inactivity
  const idleTimerRef = useRef<number>()
  const showAndArmTransport = useCallback(() => {
    setTransportVisible(true)
    window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(() => {
      setTransportVisible(false)
    }, TRANSPORT_IDLE_MS)
  }, [])

  const toggleTransportOnTap = useCallback(() => {
    window.clearTimeout(idleTimerRef.current)
    setTransportVisible((prevVal) => {
      const nextVal = !prevVal
      if (nextVal) {
        idleTimerRef.current = window.setTimeout(() => {
          setTransportVisible(false)
        }, TRANSPORT_IDLE_MS)
      }
      return nextVal
    })
  }, [])

  useEffect(() => {
    return () => window.clearTimeout(idleTimerRef.current)
  }, [])

  // Extract cover palettes (top/bottom + vivid accent/secondary/ambient)
  useEffect(() => {
    let cancelled = false
    if (!cover) {
      setPalette(null)
      setDynPalette(null)
      return
    }
    void extractPalette(cover).then((p) => {
      if (!cancelled) setPalette(p)
    })
    void extractDynamicAccentPalette(cover).then((dp) => {
      if (!cancelled) setDynPalette(dp)
    })
    return () => {
      cancelled = true
    }
  }, [cover])

  // Video background lifecycle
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
  }, [karaokeBg, showFsBg])

  useEffect(() => {
    const v = videoRef.current
    if (!v || karaokeBg?.type !== 'video' || !isPerTrackBg) return
    const dur = v.duration
    if (dur && isFinite(dur) && positionSec < dur && Math.abs(v.currentTime - positionSec) > 1.2) {
      v.currentTime = positionSec
    }
  }, [positionSec, karaokeBg, isPerTrackBg])

  // Fetch ONLY synced lyrics (LRCLIB / manual sync) — discard plain/static lyrics on mobile
  const trackKey = track ? `${track.title}|${track.artist}` : ''
  useEffect(() => {
    if (!track) {
      setLyrics(null)
      setCandidates([])
      return
    }
    setManualTitle(cleanQueryTitle(track.title))
    setManualArtist(track.artist || '')
    let cancelled = false
    const force = forceRef.current
    forceRef.current = false
    setLyrics(null)
    setCandidates([])

    async function loadSyncedOnly(): Promise<void> {
      if (!track) return
      if (!force) {
        const mem = getCachedLyrics(track.title, track.artist || '', track.durationSec)
        if (mem) {
          const syncedCands = (mem.candidates as LyricsCandidate[]).filter(
            (c) => c.synced && c.source !== 'genius'
          )
          if (syncedCands.length > 0) setCandidates(syncedCands)
          if (mem.lyrics && mem.lyrics.synced && mem.lyrics.lines?.length > 0) {
            setLyrics(mem.lyrics as SyncedLyrics)
            return
          }
        }
      } else {
        invalidateTrackLyricsCache(track.title, track.artist || '', track.durationSec)
      }

      if (!force) {
        try {
          const cached = await window.api.getLyrics(
            track.title,
            track.artist || '',
            track.durationSec,
            false,
            false
          )
          if (cancelled) return
          if (cached && cached.synced && cached.lines?.length > 0) {
            setLyrics(cached as SyncedLyrics)
            setCachedLyricsResult(track.title, track.artist || '', track.durationSec, cached)
            return
          }
        } catch {}
      }

      try {
        if (window.api?.searchLyricsCandidates) {
          const candRes = await window.api.searchLyricsCandidates(
            track.title,
            track.artist || '',
            track.durationSec
          )
          if (cancelled) return
          const syncedCands = ((candRes?.candidates || []) as LyricsCandidate[]).filter(
            (c) => c.synced && c.source !== 'genius'
          )
          setCandidates(syncedCands)
          const fallback = !!candRes?.isFallbackTitleOnly
          const autoCand = syncedCands.find((c) => c.score >= 0.68) || (!fallback ? syncedCands[0] : undefined)
          if (!fallback && autoCand) {
            const applied = await window.api.applyLyricsCandidate(
              track.title,
              track.artist || '',
              track.durationSec,
              autoCand
            )
            if (cancelled) return
            if (applied && applied.synced && applied.lines?.length > 0) {
              setLyrics(applied as SyncedLyrics)
              setCachedLyricsResult(
                track.title,
                track.artist || '',
                track.durationSec,
                applied,
                syncedCands,
                fallback
              )
              return
            }
          }
        }
      } catch {}
    }

    void loadSyncedOnly()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey, reloadKey])

  // 60fps smooth clock interpolation for buttery left-to-right letter sweep
  const clockAnchorRef = useRef({ pos: positionSec, ts: performance.now() })
  const [smoothPos, setSmoothPos] = useState(positionSec)

  useEffect(() => {
    clockAnchorRef.current = { pos: positionSec, ts: performance.now() }
    setSmoothPos(positionSec)
  }, [positionSec])

  const hasSyncedLines = Boolean(lyrics?.synced && lyrics.lines.length > 0)
  useEffect(() => {
    if (!isPlaying || !hasSyncedLines) return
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
  }, [isPlaying, hasSyncedLines, playbackSpeed])

    const curIsSc = track?.providerId === 'soundcloud' && !!track?.id.startsWith('sc:')
  const curLinkedScId = track && !curIsSc ? scCommentLinks[track.id] : undefined
  const commentScId = curIsSc ? track!.id.slice(3) : curLinkedScId

  // Fetch timed SoundCloud / linked comments for top floating bubbles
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
  const karyLines = useMemo(() => (lyrics?.synced ? lyrics.lines : []), [lyrics])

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

  // Track exiting line so its bubbles pop when advancing to the next line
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

  // Active timed comment bubble near the top of the player (no timestamp displayed)
  const currentCommentData = useMemo<FloatingCommentItem | null>(() => {
    if (!commentScId || timedComments.length === 0) return null
    let matchedIdx = -1
    for (let i = 0; i < timedComments.length; i++) {
      const c = timedComments[i]
      if (c.timeSec > effectivePos) break
      if (effectivePos - c.timeSec <= COMMENT_WINDOW_SEC) {
        matchedIdx = i
      }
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

  const anySheetOpen = moreOpen || queueOpen || showComments || showPicker || editing || eqOpen
  useMobileOverlay(anySheetOpen)

  const provInfo = providerLabel(
    track?.altSource?.providerId ?? track?.providerId,
    tr('yandexMusic'),
    tr('localFiles')
  )
  const sourceCaption = lang === 'ru' ? 'Сейчас играет из' : 'Playing from'
  const accentHex = dynPalette?.primary || '#8b5cff'
  const accent2Hex = dynPalette?.secondary || '#c084fc'
  const ambientHex = dynPalette?.ambient || '#2a1b54'

  // Sync native iOS Liquid Glass controls
  const sendNativeOverlayState = useCallback(() => {
    if (!nativeIOS) return
    const scale = Math.min(130, Math.max(80, uiScale || 100)) / 100
    const measure = (el: HTMLElement | null): NativeRect | undefined => {
      if (!el) return undefined
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) return undefined
      return {
        x: Math.round(r.left * scale * 10) / 10,
        y: Math.round(r.top * scale * 10) / 10,
        width: Math.round(r.width * scale * 10) / 10,
        height: Math.round(r.height * scale * 10) / 10
      }
    }
    syncNativeFullPlayer({
      visible: !closing && !anySheetOpen,
      transportVisible: transportVisible && !closing && !anySheetOpen,
      playing: isPlaying,
      liked,
      shuffle,
      repeat,
      sourceProvider: provInfo.key,
      sourceLabel: sourceCaption,
      sourceName: provInfo.name,
      accentHex,
      frames: {
        close: measure(closeSlotRef.current),
        topPill: measure(topPillSlotRef.current),
        transport: measure(transportSlotRef.current),
        like: measure(likeSlotRef.current),
        more: measure(moreSlotRef.current),
        source: measure(sourceSlotRef.current)
      }
    })
  }, [
    nativeIOS,
    uiScale,
    closing,
    anySheetOpen,
    transportVisible,
    isPlaying,
    liked,
    shuffle,
    repeat,
    provInfo.key,
    provInfo.name,
    sourceCaption,
    accentHex
  ])

  const sendNativeRef = useRef(sendNativeOverlayState)
  sendNativeRef.current = sendNativeOverlayState

  useLayoutEffect(() => {
    sendNativeOverlayState()
  }, [sendNativeOverlayState])

  useEffect(() => {
    if (!nativeIOS) return
    const onGeometry = (): void => sendNativeRef.current()
    const ro = new ResizeObserver(onGeometry)
    if (closeSlotRef.current) ro.observe(closeSlotRef.current)
    if (sourceSlotRef.current) ro.observe(sourceSlotRef.current)
    if (transportSlotRef.current) ro.observe(transportSlotRef.current)
    window.addEventListener('resize', onGeometry)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', onGeometry)
      syncNativeFullPlayer({
        visible: false,
        transportVisible: false,
        playing: false,
        liked: false,
        shuffle: false,
        repeat: 'off',
        sourceProvider: 'local',
        sourceLabel: '',
        sourceName: '',
        accentHex: '#ff2e54'
      })
    }
  }, [nativeIOS])

  useEffect(() => {
    if (!nativeIOS) return
    return onNativeFullPlayerAction((act) => {
      if (act === 'close') requestClose()
      else if (act === 'shuffle') toggleShuffle()
      else if (act === 'repeat') cycleRepeat()
      else if (act === 'prev') {
        showAndArmTransport()
        prev()
      } else if (act === 'play') {
        showAndArmTransport()
        togglePlay()
      } else if (act === 'next') {
        showAndArmTransport()
        next()
      } else if (act === 'like') {
        if (track) toggleLike(track)
      } else if (act === 'more') setMoreOpen(true)
      else if (act === 'source') setQueueOpen(true)
    })
  }, [
    nativeIOS,
    requestClose,
    toggleShuffle,
    cycleRepeat,
    showAndArmTransport,
    prev,
    togglePlay,
    next,
    track,
    toggleLike
  ])

  // Scrubbable gradient seek bar handlers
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

  // Synced-only picker search
  async function executeSyncedSearch(e?: React.FormEvent): Promise<void> {
    if (e) e.preventDefault()
    const qTitle = manualTitle.trim()
    const qArtist = manualArtist.trim()
    if (!qTitle || !window.api?.searchLyricsCandidates) return
    setPickerLoading(true)
    try {
      const res = await window.api.searchLyricsCandidates(
        qTitle,
        qArtist,
        track?.durationSec,
        !qArtist
      )
      setCandidates(
        ((res?.candidates || []) as LyricsCandidate[]).filter((c) => c.synced && c.source !== 'genius')
      )
    } finally {
      setPickerLoading(false)
    }
  }

  async function selectSyncedCandidate(cand: LyricsCandidate): Promise<void> {
    if (!track) return
    setShowPicker(false)
    const applied = await window.api.applyLyricsCandidate(
      track.title,
      track.artist || '',
      track.durationSec,
      cand
    )
    if (applied && applied.synced && applied.lines?.length > 0) {
      setLyrics(applied as SyncedLyrics)
      setCachedLyricsResult(track.title, track.artist || '', track.durationSec, applied)
    }
  }

  const canTrackRadio =
    track &&
    ((track.providerId === 'yandex' && !!ymAuth) ||
      track.providerId === 'soundcloud' ||
      track.providerId === 'youtube')
  const canArtistRadio =
    track &&
    ((track.providerId === 'yandex' && !!ymAuth && !!track.artistId) ||
      track.providerId === 'soundcloud' ||
      track.providerId === 'youtube')

  const rootStyle = {
    '--mfp-accent': accentHex,
    '--mfp-accent-2': accent2Hex,
    '--mfp-ambient': ambientHex,
    '--mfp-top': palette?.top ?? ambientHex,
    '--mfp-bottom': palette?.bottom ?? '#090810'
  } as CSSProperties

  return (
    <div
      className={`mfp-root ${closing ? 'is-closing' : ''} ${nativeIOS ? 'is-native-ios' : ''}`}
      style={rootStyle}
      onClick={toggleTransportOnTap}
    >
      {/* Dynamic cover palette ambient backdrop */}
      <div className="mfp-backdrop" aria-hidden="true" />

      {/* Top ~62% softened full-bleed cover dissolving smoothly into the palette */}
      <div className="mfp-art-stage" aria-hidden="true">
        {karaokeBg?.type === 'video' ? (
          <video ref={videoRef} className="mfp-art-media" src={karaokeBg.url} autoPlay loop muted playsInline />
        ) : karaokeBg?.type === 'image' ? (
          <img className="mfp-art-media" src={karaokeBg.url} alt="" />
        ) : !hasKaraokeBg && showFsBg && bgKind === 'video' ? (
          <video
            ref={videoRef}
            className="mfp-art-media"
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
        ) : cover ? (
          <img
            key={cover}
            className="mfp-art-media"
            src={cover}
            alt=""
            onError={(e) => handleCoverError(e, track)}
          />
        ) : (
          <div className="mfp-art-fallback">♫</div>
        )}
      </div>

      {/* Top floating bar slots (native UIGlassEffect on iOS, frosted glass on Android/Web) */}
      <div className="mfp-top-bar" onClick={(e) => e.stopPropagation()}>
        <div ref={closeSlotRef} className="mfp-slot mfp-close-slot">
          <button
            type="button"
            className="mfp-glass-circle"
            onClick={requestClose}
            aria-label={tr('close')}
          >
            <ChevronDownIcon size={20} />
          </button>
        </div>

        <div ref={topPillSlotRef} className="mfp-slot mfp-top-pill-slot">
          <div className="mfp-glass-pill">
            <button
              type="button"
              className={`mfp-glass-pill-btn ${shuffle ? 'active' : ''}`}
              onClick={toggleShuffle}
              aria-label="Shuffle"
            >
              <ShuffleIcon size={18} />
            </button>
            <button
              type="button"
              className={`mfp-glass-pill-btn ${repeat !== 'off' ? 'active' : ''}`}
              onClick={cycleRepeat}
              aria-label={`Repeat: ${repeat}`}
            >
              {repeat === 'one' ? <RepeatOneIcon size={18} /> : <RepeatIcon size={18} />}
            </button>
          </div>
        </div>
      </div>

      {/* Floating timed comments near the top (avatar, nickname, body — no timestamp) */}
      {(currentCommentData || poppingComment) && !anySheetOpen && (
        <div
          className={`mfp-comment-stage ${transportVisible ? 'is-dimmed' : ''}`}
          aria-live="polite"
        >
          {poppingComment && (
            <FloatingCommentBubble
              key={`cpop-${poppingComment.key}`}
              item={poppingComment}
              popping={true}
            />
          )}
          {currentCommentData && (
            <FloatingCommentBubble
              key={`ccur-${currentCommentData.key}`}
              item={currentCommentData}
              popping={false}
            />
          )}
        </div>
      )}

      {/* Center tap-to-reveal transport [Prev | Play/Pause | Next] */}
      <div className={`mfp-center-stage ${transportVisible ? 'is-visible' : ''}`}>
        <div
          ref={transportSlotRef}
          className="mfp-slot mfp-transport-slot"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="mfp-transport-side"
            onClick={() => {
              showAndArmTransport()
              prev()
            }}
            aria-label="Previous"
          >
            <PrevIcon size={22} />
          </button>
          <button
            type="button"
            className="mfp-transport-play"
            onClick={() => {
              showAndArmTransport()
              togglePlay()
            }}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
          </button>
          <button
            type="button"
            className="mfp-transport-side"
            onClick={() => {
              showAndArmTransport()
              next()
            }}
            aria-label="Next"
          >
            <NextIcon size={22} />
          </button>
        </div>
      </div>

      {/* Floating synced-lyrics bubbles above the progress bar */}
      {(currentLineData || poppingLine) && (
        <div
          className={`mfp-bubbles-stage ${transportVisible ? 'is-dimmed' : ''}`}
          aria-live="polite"
        >
          {poppingLine && (
            <BubbleGroup
              key={`pop-${poppingLine.key}`}
              lineKey={poppingLine.key}
              bubbles={poppingLine.bubbles}
              progress={1}
              popping={true}
            />
          )}
          {currentLineData && (
            <BubbleGroup
              key={`cur-${currentLineData.key}`}
              lineKey={currentLineData.key}
              bubbles={currentLineData.bubbles}
              progress={activeProgress}
              popping={false}
            />
          )}
        </div>
      )}

      {/* Always-visible bottom controls: cover-adapted gradient progress, title/artist + like/more, source pill */}
      <div className="mfp-bottom-dock">
        <div
          ref={seekBarRef}
          className={`mfp-seek-wrap ${scrubSec !== null ? 'is-scrubbing' : ''}`}
          onClick={(e) => e.stopPropagation()}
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
          <div className="mfp-seek-track">
            <div className="mfp-seek-fill" style={{ width: `${progressPct}%` }} />
            <div className="mfp-seek-thumb" style={{ left: `${progressPct}%` }} />
          </div>
          <div className="mfp-times">
            <span>{formatTime(displayPos)}</span>
            <span>{formatTime(durationSec)}</span>
          </div>
        </div>

        <div className="mfp-meta-row" onClick={(e) => e.stopPropagation()}>
          <div className="mfp-meta-text">
            <div className="mfp-title">
              <span>{track?.title ?? tr('nothingPlaying')}</span>
              {track?.explicit && <span className="t-explicit-badge">E</span>}
            </div>
            {track && (
              <div className="mfp-artist">
                <ArtistLinks track={track} onAfterOpen={requestClose} />
              </div>
            )}
          </div>

          <div className="mfp-meta-actions">
            <div ref={likeSlotRef} className="mfp-slot mfp-circle-slot">
              <button
                type="button"
                className={`mfp-glass-circle ${liked ? 'liked' : ''}`}
                onClick={() => track && toggleLike(track)}
                aria-label="Like"
              >
                {liked ? <HeartFilledIcon size={19} /> : <HeartIcon size={19} />}
              </button>
            </div>
            <div ref={moreSlotRef} className="mfp-slot mfp-circle-slot">
              <button
                type="button"
                className="mfp-glass-circle"
                onClick={() => setMoreOpen(true)}
                aria-label={tr('moreActions')}
              >
                <MoreIcon size={19} />
              </button>
            </div>
          </div>
        </div>

        <div ref={sourceSlotRef} className="mfp-slot mfp-source-slot" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="mfp-source-pill" onClick={() => setQueueOpen(true)}>
            <span className="mfp-source-wave">
              <WaveBarsGlyph />
            </span>
            <span className="mfp-source-text">
              <small>{sourceCaption}</small>
              <strong>
                <SourceBadge provider={provInfo.key} />
                <span>{provInfo.name}</span>
              </strong>
            </span>
            <span className="mfp-source-chevron">›</span>
          </button>
        </div>
      </div>

      {/* Queue slide-up sheet opened from "Сейчас играет из ..." */}
      {queueOpen &&
        createPortal(
          <div className="mlist-sheet-backdrop" onClick={() => setQueueOpen(false)}>
            <div className="mlist-sheet mfp-queue-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="mlist-sheet-head">
                <span>{tr('queue')}</span>
                <button
                  type="button"
                  className="mlist-sheet-close"
                  onClick={() => setQueueOpen(false)}
                  aria-label={tr('close')}
                >
                  <CloseIcon size={18} />
                </button>
              </div>
              <FsQueue />
            </div>
          </div>,
          document.body
        )}

      {/* Player More Actions Sheet (Speed, Playlists, EQ, Comments, Synced Lyrics, Background) */}
      {moreOpen &&
        track &&
        createPortal(
          <div className="mlist-sheet-backdrop" onClick={() => setMoreOpen(false)}>
            <div className="mlist-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="mlist-sheet-head mtrack-sheet-head">
                <div className="mtrack-sheet-info">
                  <div className="mtrack-sheet-art">
                    {cover ? <img src={cover} alt="" /> : <span>♫</span>}
                  </div>
                  <div className="mtrack-sheet-text">
                    <strong>{track.title}</strong>
                    <small>{track.artist || 'Unknown artist'}</small>
                  </div>
                </div>
                <button
                  type="button"
                  className="mlist-sheet-close"
                  onClick={() => setMoreOpen(false)}
                  aria-label={tr('close')}
                >
                  <CloseIcon size={18} />
                </button>
              </div>

              {/* Speed Up / Slowed */}
              <div className="mfp-sheet-speed">
                <span className="mfp-sheet-speed-lbl">Speed Up / Slowed</span>
                <div className="fs-speed-bar">
                  <button
                    type="button"
                    className="fs-speed-step"
                    disabled={playbackSpeed <= 0.5}
                    onClick={() => stepPlaybackSpeed(-0.05)}
                    aria-label="Slower"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className={`fs-speed-val ${playbackSpeed !== 1 ? 'active' : ''}`}
                    onClick={() => setPlaybackSpeed(1)}
                  >
                    X{playbackSpeed.toFixed(2)}
                  </button>
                  <button
                    type="button"
                    className="fs-speed-step"
                    disabled={playbackSpeed >= 2.0}
                    onClick={() => stepPlaybackSpeed(0.05)}
                    aria-label="Faster"
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="mlist-sheet-actions">
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    setMoreOpen(false)
                    setEqOpen(true)
                  }}
                >
                  <EqualizerIcon size={16} />
                  <span>{tr('equalizer')}</span>
                </button>
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    setMoreOpen(false)
                    setShowComments(true)
                  }}
                >
                  <CommentIcon size={16} />
                  <span>{tr('commentsSidebar')}</span>
                </button>
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    setMoreOpen(false)
                    setShowPicker(true)
                  }}
                >
                  <SearchIcon size={16} />
                  <span>{tr('lyricsChooseVersion')}</span>
                </button>
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    forceRef.current = true
                    setReloadKey((k) => k + 1)
                    setMoreOpen(false)
                  }}
                >
                  <RefreshIcon size={16} />
                  <span>{tr('resetLyrics')}</span>
                </button>
                {lyrics && (
                  <button
                    type="button"
                    className="mlist-sheet-row"
                    onClick={() => {
                      setMoreOpen(false)
                      setEditing(true)
                    }}
                  >
                    <ClockIcon size={16} />
                    <span>{lyrics.manual ? tr('editSync') : tr('syncManually')}</span>
                  </button>
                )}
                {(track.unavailable || track.altSource || track.providerId === 'spotify') && (
                  <button
                    type="button"
                    className="mlist-sheet-row"
                    onClick={() => {
                      openAltSourcePicker(track)
                      setMoreOpen(false)
                    }}
                  >
                    <SearchIcon size={16} />
                    <span>{track.altSource ? tr('altChangeSource') : tr('altFindSource')}</span>
                  </button>
                )}
                {canTrackRadio && (
                  <button
                    type="button"
                    className="mlist-sheet-row"
                    onClick={() => {
                      void startTrackRadio(track)
                      setMoreOpen(false)
                    }}
                  >
                    <RadioIcon size={16} />
                    <span>
                      {track.providerId === 'yandex' ? tr('waveByTrack') : tr('stationFromTrack')}
                    </span>
                  </button>
                )}
                {canArtistRadio && (
                  <button
                    type="button"
                    className="mlist-sheet-row"
                    onClick={() => {
                      void startArtistRadio(track)
                      setMoreOpen(false)
                    }}
                  >
                    <RadioIcon size={16} />
                    <span>
                      {track.providerId === 'yandex' ? tr('waveByArtist') : tr('stationFromArtist')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    setTrackCover(track.id)
                    setMoreOpen(false)
                  }}
                >
                  <FilmIcon size={16} />
                  <span>{tr('changeCover')}</span>
                </button>
                {hasCustomCover && (
                  <button
                    type="button"
                    className="mlist-sheet-row"
                    onClick={() => {
                      resetTrackCover(track.id)
                      setMoreOpen(false)
                    }}
                  >
                    <RefreshIcon size={16} />
                    <span>{tr('resetCover')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    setKaraokeBgScope(karaokeBgScope === 'track' ? 'all' : 'track')
                    setKaraokeImage(track.id)
                    setMoreOpen(false)
                  }}
                >
                  <FilmIcon size={16} />
                  <span>{tr('kbgImage')}</span>
                </button>
                <button
                  type="button"
                  className="mlist-sheet-row"
                  onClick={() => {
                    setKaraokeVideoFile(track.id)
                    setMoreOpen(false)
                  }}
                >
                  <FilmIcon size={16} />
                  <span>{tr('kbgVideoFile')}</span>
                </button>
                {!!perTrackBg && (
                  <button
                    type="button"
                    className="mlist-sheet-row danger"
                    onClick={() => {
                      resetKaraokeBg(track.id)
                      setMoreOpen(false)
                    }}
                  >
                    <CloseIcon size={16} />
                    <span>{tr('kbgReset')}</span>
                  </button>
                )}
                {!!karaokeBgAll && (
                  <button
                    type="button"
                    className="mlist-sheet-row danger"
                    onClick={() => {
                      resetKaraokeBgAll()
                      setMoreOpen(false)
                    }}
                  >
                    <CloseIcon size={16} />
                    <span>{tr('kbgResetAll')}</span>
                  </button>
                )}
              </div>

              <div className="mlist-sheet-subhead">{tr('addToPlaylist')}</div>
              <div className="mlist-sheet-list">
                {playlists.length === 0 && (
                  <div className="mlist-sheet-empty">{tr('noPlaylistsYet')}</div>
                )}
                {playlists.map((pl) => {
                  const has = pl.tracks.some((x) => x.id === track.id)
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      className={`mlist-sheet-row ${has ? 'is-checked' : ''}`}
                      onClick={() => {
                        if (has) removeFromPlaylist(pl.id, track.id)
                        else addToPlaylist(pl.id, track)
                      }}
                    >
                      <span className={`mpl-check ${has ? 'on' : ''}`}>
                        {has ? <CheckIcon size={13} /> : <PlusIcon size={13} />}
                      </span>
                      <span className="mlist-sheet-pl-name">{pl.name}</span>
                      <small>{pl.tracks.length}</small>
                    </button>
                  )
                })}
              </div>

              <div className="mlist-sheet-create">
                <input
                  type="text"
                  placeholder={tr('newPlaylistPh')}
                  value={newPlName}
                  onChange={(e) => setNewPlName(e.target.value)}
                  onKeyDown={async (e) => {
                    const n = newPlName.trim()
                    if (e.key === 'Enter' && n) {
                      const pl = await createPlaylist(n)
                      await addToPlaylist(pl.id, track)
                      setNewPlName('')
                      setMoreOpen(false)
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={!newPlName.trim()}
                  onClick={async () => {
                    const n = newPlName.trim()
                    if (!n) return
                    const pl = await createPlaylist(n)
                    await addToPlaylist(pl.id, track)
                    setNewPlName('')
                    setMoreOpen(false)
                  }}
                >
                  {tr('add')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Synced-only Lyrics Candidate Picker Modal */}
      {showPicker &&
        createPortal(
          <div className="mlist-sheet-backdrop" onClick={() => setShowPicker(false)}>
            <div className="mlist-sheet mfp-picker-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="mlist-sheet-head">
                <span>{tr('lyricsChooseVersion')}</span>
                <button
                  type="button"
                  className="mlist-sheet-close"
                  onClick={() => setShowPicker(false)}
                  aria-label={tr('close')}
                >
                  <CloseIcon size={18} />
                </button>
              </div>

              <form className="lyrics-manual-search" onSubmit={(e) => void executeSyncedSearch(e)}>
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
                <button
                  type="submit"
                  className="lyrics-search-submit"
                  disabled={!manualTitle.trim() || pickerLoading}
                >
                  <SearchIcon size={15} />
                  {pickerLoading ? '…' : tr('lyricsSearchButton')}
                </button>
              </form>

              <div className="mlist-sheet-list">
                {candidates.length === 0 ? (
                  <div className="mlist-sheet-empty">{tr('lyricsNotFoundQuery')}</div>
                ) : (
                  candidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      className="lyrics-cand-card"
                      onClick={() => void selectSyncedCandidate(cand)}
                    >
                      <div className="lyrics-cand-main">
                        <div className="lyrics-cand-title">{cand.trackName}</div>
                        <div className="lyrics-cand-artist">{cand.artistName}</div>
                      </div>
                      <div className="lyrics-cand-meta">
                        {cand.duration ? (
                          <span className="lyrics-cand-dur">{formatTime(cand.duration)}</span>
                        ) : null}
                        <span className="lyrics-cand-badge synced">{tr('lyricsSyncedBadge')}</span>
                        <span className="lyrics-cand-score">{Math.round(cand.score * 100)}%</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {showComments && track && (
        <div className="fs-comments-pane" onClick={(e) => e.stopPropagation()}>
          <CommentsPage embedded onClose={() => setShowComments(false)} />
        </div>
      )}

      {editing && track && (
        <SyncEditor
          track={track}
          seedText={lyrics?.lines.map((l) => l.text).join('\n') || ''}
          onClose={() => setEditing(false)}
          onSaved={() => {
            invalidateTrackLyricsCache(track.title, track.artist || '', track.durationSec)
            setEditing(false)
            setReloadKey((k) => k + 1)
          }}
        />
      )}
    </div>
  )
}
