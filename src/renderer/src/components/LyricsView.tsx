import {
  memo,
  type CSSProperties,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTime } from '../util'
import { Waveform } from './Waveform'
import { Slider } from './Slider'
import { OverlayScrollbar } from './OverlayScrollbar'
import { grabScroll } from '../grabScroll'
import { extractPalette, type Palette } from '../palette'
import { handleCoverError, useCover } from '../cover'
import { COARSE_POINTER } from '../touch'
import { SyncEditor } from './SyncEditor'
import { DesktopLiquidPlayer } from './DesktopLiquidPlayer'
import { FsQueue } from './FsQueue'
import { ArtistLinks } from './ArtistLinks'
import {
  getCachedLyrics,
  invalidateTrackLyricsCache,
  setCachedLyricsResult
} from '../preloadCache'
import {
  PlayIcon,
  PauseIcon,
  PrevIcon,
  NextIcon,
  ChevronDownIcon,
  ImageIcon,
  RefreshIcon,
  ClockIcon,
  CloseIcon,
  FilmIcon,
  LyricsIcon,
  CommentIcon,
  EqualizerIcon,
  HeartIcon,
  HeartFilledIcon,
  ShuffleIcon,
  RepeatIcon,
  RepeatOneIcon,
  SearchIcon
} from './Icons'
import { CommentsPage } from './CommentsPage'

interface Lyrics {
  source: string
  synced: boolean
  manual?: boolean
  lines: { timeSec: number; text: string }[]
  plain: string | null
}

interface LyricsCandidate {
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

/** Idle delay before the immersive karaoke view drops everything but the text. */
const CHROME_IDLE_MS = 6000

/** Tidy plain (Genius / LRCLIB-plain) lyrics: trim and collapse blank runs. */
function cleanPlain(plain: string): string[] {
  const lines = plain.split('\n').map((l) => l.trim())
  const cleaned: string[] = []
  for (const l of lines) {
    if (l === '' && cleaned[cleaned.length - 1] === '') continue
    cleaned.push(l)
  }
  while (cleaned.length && cleaned[cleaned.length - 1] === '') cleaned.pop()
  return cleaned
}

// Deterministic 0..1 pseudo-random from an integer — so each letter's fall tilt /
// drift stays stable across re-renders (no reshuffle on every position tick).
function rand01(n: number): number {
  const x = Math.sin(n * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

// One synced karaoke line, split into per-character spans so a finished line can
// crumble: the glyphs tip, drift and drop away (via CSS on `.kary-line.past`)
// instead of the whole line snapping to a dimmed state.
//
// Memoized because LyricsView re-renders on every position tick (~5×/s), but a
// line's spans only need to rebuild when its text or active/past state actually
// changes — which happens once per line boundary. All props are stable between
// boundaries (seek is a stable store action; opacity/state derive from
// activeIndex), so memo skips the per-char work in-between.
const KaryLine = memo(function KaryLine({
  text,
  state,
  opacity,
  seed,
  timeSec,
  seek,
  progress,
  crumble,
  innerRef
}: {
  text: string
  state: 'active' | 'past' | 'future'
  opacity: number
  seed: number
  timeSec: number
  seek: (t: number) => void
  progress?: number
  crumble: boolean
  innerRef?: Ref<HTMLParagraphElement>
}): JSX.Element {
  const chars = useMemo(() => [...(text || '♪')], [text])
  // On the active line, letters "spend" (crumble) one after another as the song
  // moves through the line — driven by `progress` (0..1), not a fixed timer.
  // We finish the crumble a little BEFORE the line ends (progress hits 1 exactly
  // when the next line takes over): dividing by 0.85 makes every letter land by
  // ~85% through the line, so none are left mid-fall when it flips to `.past`
  // (which would then drop them late, after the next line already appeared).
  const spentCount =
    state === 'active' && typeof progress === 'number'
      ? Math.round(Math.min(1, progress / 0.85) * chars.length)
      : 0
  // Crumble disabled (settings toggle off): render the line as plain text — no
  // per-char spans — so it just dims/scales between states like before.
  if (!crumble) {
    return (
      <p
        ref={innerRef}
        className={`kary-line ${state === 'active' ? 'active' : ''} ${state === 'past' ? 'past' : ''}`}
        style={{ opacity }}
        onClick={() => seek(timeSec)}
      >
        {text || '♪'}
      </p>
    )
  }
  return (
    <p
      ref={innerRef}
      className={`kary-line ${state === 'active' ? 'active' : ''} ${state === 'past' ? 'past' : ''}`}
      style={{ opacity }}
      onClick={() => seek(timeSec)}
    >
      {chars.map((ch, i) => {
        const r = rand01(seed * 131 + i)
        const r2 = rand01(seed * 131 + i * 7 + 3)
        return (
          <span
            key={i}
            className={`kary-char ${state === 'active' && i < spentCount ? 'spent' : ''}`}
            style={
              {
                '--ki': i,
                '--kr': `${(r * 2 - 1) * 26}deg`,
                '--kx': `${(r2 * 2 - 1) * 0.3}em`
              } as CSSProperties
            }
          >
            {ch === ' ' ? ' ' : ch}
          </span>
        )
      })}
    </p>
  )
})

function cleanQueryTitle(rawTitle: string): string {
  return (rawTitle || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, ' ')
    .replace(/[\[\]\(\)\{\}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || (rawTitle || '').trim()
}

export function LyricsView(): JSX.Element {
  const tr = useT()
  const track = usePlayer((s) => (s.currentIndex >= 0 ? s.queue[s.currentIndex] : undefined))
  const positionSec = usePlayer((s) => s.positionSec)
  const durationSec = usePlayer((s) => s.durationSec)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const togglePlay = usePlayer((s) => s.togglePlay)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const seek = usePlayer((s) => s.seek)
  const karaokeCrumble = usePlayer((s) => s.karaokeCrumble)
  const toggleLyrics = usePlayer((s) => s.toggleLyrics)
  const customBg = usePlayer((s) => s.customBg)
  const bgKind = usePlayer((s) => s.bgKind)
  const bgPosX = usePlayer((s) => s.bgPosX)
  const bgPosY = usePlayer((s) => s.bgPosY)
  const bgZoom = usePlayer((s) => s.bgZoom)
  const bgScope = usePlayer((s) => s.bgScope)
  const setTrackCover = usePlayer((s) => s.setTrackCover)
  const resetTrackCover = usePlayer((s) => s.resetTrackCover)
  const cover = useCover(track)
  const hasCustomCover = usePlayer((s) => (track ? !!s.customCovers[track.id] : false))

  // Equalizer button in the corner row — phone only. The desktop opens the EQ from
  // the right panel, and its fullscreen player is a karaoke screen with no such
  // row; the phone has no right panel at all, so this is the only way to reach the
  // EQ without leaving the player. Read at render time — the mobile bundle adds
  // `html.m` after its module graph is evaluated.
  const isPhoneShell = document.documentElement.classList.contains('m')
  const skin = usePlayer((s) => s.skin)
  const setEqOpen = usePlayer((s) => s.setEqOpen)
  const eqOpen = usePlayer((s) => s.eqOpen)
  const playbackSpeed = usePlayer((s) => s.playbackSpeed)
  const stepPlaybackSpeed = usePlayer((s) => s.stepPlaybackSpeed)
  const setPlaybackSpeed = usePlayer((s) => s.setPlaybackSpeed)
  const disableVisualizers = usePlayer((s) => s.disableVisualizers)
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false)
  const speedWrapRef = useRef<HTMLDivElement>(null)

  // Like / shuffle / repeat used to sit in a row of their own above the phone's
  // queue (FsQueue's old `.fs-extras`). They read better where the desktop puts
  // them: the heart in the cover's top-right corner like the right panel's, and
  // the other two at the ends of the transport row. Desktop's fullscreen player is
  // karaoke and has none of this, so all three are COARSE_POINTER-only.
  const likes = usePlayer((s) => s.likes)
  const scLikes = usePlayer((s) => s.scLikes)
  const toggleLike = usePlayer((s) => s.toggleLike)
  const shuffle = usePlayer((s) => s.shuffle)
  const repeat = usePlayer((s) => s.repeat)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const cycleRepeat = usePlayer((s) => s.cycleRepeat)
  const liked = track
    ? likes.some((x) => x.id === track.id) || scLikes.some((x) => x.id === track.id)
    : false

  // Per-track karaoke background (image / video / youtube), independent of the
  // global interface background. Takes precedence in the fullscreen player. Falls
  // back to the all-tracks karaoke background when this track has no own entry.
  const perTrackBg = usePlayer((s) => (track ? s.karaokeBgs[track.id] : undefined))
  const karaokeBgAll = usePlayer((s) => s.karaokeBgAll)
  const karaokeBgScope = usePlayer((s) => s.karaokeBgScope)
  const setKaraokeImage = usePlayer((s) => s.setKaraokeImage)
  const setKaraokeVideoFile = usePlayer((s) => s.setKaraokeVideoFile)
  const resetKaraokeBg = usePlayer((s) => s.resetKaraokeBg)
  const resetKaraokeBgAll = usePlayer((s) => s.resetKaraokeBgAll)
  const setKaraokeBgScope = usePlayer((s) => s.setKaraokeBgScope)

  // Effective karaoke background: a per-track override wins; otherwise the shared
  // all-tracks one. `isPerTrackBg` gates the position-sync (see the video effect).
  const karaokeBg = perTrackBg ?? karaokeBgAll
  const isPerTrackBg = !!perTrackBg

  // The image shows in fullscreen for 'fullscreen' and 'global' scopes.
  const showFsBg = !!customBg && bgScope !== 'interface'

  const [lyrics, setLyrics] = useState<Lyrics | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'none' | 'ok' | 'candidates'>('idle')
  const [candidates, setCandidates] = useState<LyricsCandidate[]>([])
  const [isFallback, setIsFallback] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const [manualTitle, setManualTitle] = useState('')
  const [manualArtist, setManualArtist] = useState('')
  const [directUrl, setDirectUrl] = useState('')
  const [urlBusy, setUrlBusy] = useState(false)
  const [urlErr, setUrlErr] = useState<string | null>(null)

  useEffect(() => {
    if (!speedMenuOpen) return
    const onDown = (e: PointerEvent): void => {
      if (speedWrapRef.current && !speedWrapRef.current.contains(e.target as Node)) {
        setSpeedMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [speedMenuOpen])
  const [urlCfBlocked, setUrlCfBlocked] = useState(false)
  const [verifyingGenius, setVerifyingGenius] = useState(false)
  const [offset, setOffset] = useState(0)
  const [palette, setPalette] = useState<Palette | null>(null)
  const [editing, setEditing] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [closing, setClosing] = useState(false)
  const [bgReady, setBgReady] = useState(false)
  // Touch only: on a phone this screen IS the player (there is no right panel and
  // the capsule is a display), so its default view is the phone layout everyone
  // knows — big art, title, visualizer, transport, and the queue underneath
  // (components/FsQueue.tsx). The karaoke text is a MODE of that screen, opened
  // from the corner button, not a second tab. Desktop has only ever been karaoke,
  // so `lyricsMode` is constant true there and `immersive` constant false.
  const [touchLyrics, setTouchLyrics] = useState(false)
  const [showComments, setShowComments] = useState(false)
  const [cornerOpen, setCornerOpen] = useState(false)
  const lyricsMode = !COARSE_POINTER || touchLyrics
  const immersive = false

  // Only reveal the custom background once it's fully decoded — then it crossfades
  // in over the gradient base, so there's never a half-loaded flash on open. Video
  // backgrounds stream their own frames (nothing to pre-decode) so they show at once.
  useEffect(() => {
    if (!showFsBg || !customBg) {
      setBgReady(false)
      return
    }
    if (bgKind === 'video') {
      setBgReady(true)
      return
    }
    let cancelled = false
    setBgReady(false)
    const img = new Image()
    img.src = customBg
    const done = (): void => {
      if (!cancelled) setBgReady(true)
    }
    img.decode().then(done).catch(done)
    return () => {
      cancelled = true
    }
  }, [customBg, showFsBg, bgKind])

  function requestClose(): void {
    setClosing(true)
    setTimeout(() => toggleLyrics(), 240)
  }
  const viewportRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLParagraphElement>(null)
  const karyScrollRef = useRef<HTMLDivElement>(null)
  const lyricsAreaRef = useRef<HTMLDivElement>(null)
  // Set by the "reset" button so the next fetch bypasses the cache and refetches.
  const forceRef = useRef(false)

  // Karaoke background controls (image / video file menu)
  const videoRef = useRef<HTMLVideoElement>(null)
  const kbgRef = useRef<HTMLDivElement>(null)
  const [kbgMenu, setKbgMenu] = useState(false)

  // Immersive karaoke (touch only): after a few idle seconds everything except the
  // text fades away, and the next tap anywhere brings it back. `chromeOn` is true
  // at every other moment — desktop, the phone's player view, and the first
  // seconds after entering the text mode — so nothing can get stuck hidden. The
  // background menu holds the timer off: it is a popover the user is reading, and
  // fading it out under them reads as a bug. The equalizer sheet holds it off for a
  // second reason — it covers the player, so the idle seconds would pass unseen and
  // closing it would drop the user onto a stripped screen. A track with no lyrics
  // holds it off too — hiding the chrome over "no text found" would leave a blank
  // screen the user has to guess how to escape.
  const [chromeOn, setChromeOn] = useState(true)
  const hideRef = useRef<number>()
  const bumpChrome = useCallback(() => {
    setChromeOn(true)
    window.clearTimeout(hideRef.current)
    if (immersive && !kbgMenu && !eqOpen && !showPicker && status === 'ok') {
      hideRef.current = window.setTimeout(() => setChromeOn(false), CHROME_IDLE_MS)
    }
  }, [immersive, kbgMenu, eqOpen, showPicker, status])
  useEffect(() => {
    bumpChrome()
    return () => window.clearTimeout(hideRef.current)
  }, [bumpChrome])

  // close the karaoke-bg menu on an outside click
  useEffect(() => {
    if (!kbgMenu) return
    function onDoc(e: MouseEvent): void {
      if (kbgRef.current && !kbgRef.current.contains(e.target as Node)) setKbgMenu(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [kbgMenu])

  // --- video background sync: keep it looping; coarse seek follows the player ---
  // The clip is a decorative backdrop, so it loops continuously even while the
  // music is paused — pausing it froze the background, which read as a bug. We only
  // ensure playback is running; the `loop` attribute handles the restart.
  useEffect(() => {
    const v = videoRef.current
    if (!v || karaokeBg?.type !== 'video') return
    v.play().catch(() => {})
  }, [karaokeBg])

  // Phones can carry a video background too now (the mobile picker copies the clip
  // into app storage — see mobile/src/api/wallpaper.ts), and this is the screen
  // that stays open the longest. Decoding a clip nobody can see is pure battery
  // burn, so it stops with the page: backgrounding the app (or minimizing the
  // window) flips `document.hidden`. The interface-wide clip in App.tsx does the
  // same for the same reason.
  useEffect(() => {
    const sync = (): void => {
      const v = videoRef.current
      if (!v) return
      if (document.hidden) v.pause()
      else v.play().catch(() => {})
    }
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])

  useEffect(() => {
    const v = videoRef.current
    if (!v || karaokeBg?.type !== 'video') return
    // The all-tracks background is decorative/ambient — let it loop freely rather
    // than snapping to each song's position (which would jump on every track
    // change). Only a per-track clip, chosen to match that one song, follows the
    // playhead.
    if (!isPerTrackBg) return
    const dur = v.duration
    // Only map the song position onto the clip when the clip is long enough;
    // shorter clips/edits just loop. Correct only real drift (user seek / start).
    if (dur && isFinite(dur) && positionSec < dur && Math.abs(v.currentTime - positionSec) > 1.2) {
      v.currentTime = positionSec
    }
  }, [positionSec, karaokeBg, isPerTrackBg])

  const trackKey = track ? `${track.title}|${track.artist}` : ''

  // backdrop palette from cover art
  useEffect(() => {
    let cancelled = false
    if (cover) {
      extractPalette(cover).then((p) => !cancelled && setPalette(p))
    } else {
      setPalette(null)
    }
    return () => {
      cancelled = true
    }
  }, [cover])

  useEffect(() => {
    if (!track || !lyricsMode) {
      setLyrics(null)
      setStatus('idle')
      setCandidates([])
      setIsFallback(false)
      setShowPicker(false)
      setManualTitle('')
      setManualArtist('')
      setDirectUrl('')
      setUrlErr(null)
      setUrlCfBlocked(false)
      return
    }
    setManualTitle(cleanQueryTitle(track.title))
    setManualArtist(track.artist || '')
    setDirectUrl('')
    setUrlErr(null)
    setUrlCfBlocked(false)
    let cancelled = false
    const force = forceRef.current
    forceRef.current = false
    setStatus('loading')
    setLyrics(null)
    setCandidates([])
    setIsFallback(false)
    setShowPicker(false)

    async function loadLyrics(): Promise<void> {
      if (!track) return

      // 0. Check in-memory preloaded lyrics + candidates first for zero-latency open.
      if (!force) {
        const mem = getCachedLyrics(track.title, track.artist || '', track.durationSec)
        if (mem) {
          if (mem.candidates.length > 0) {
            setCandidates(mem.candidates as LyricsCandidate[])
            setIsFallback(mem.isFallbackTitleOnly)
          }
          if (mem.lyrics && (mem.lyrics.synced || mem.lyrics.plain || mem.lyrics.manual)) {
            setLyrics(mem.lyrics as Lyrics)
            setStatus('ok')
            return
          }
        }
      } else {
        invalidateTrackLyricsCache(track.title, track.artist || '', track.durationSec)
      }

      // 1. If not forcing reload, check if an authoritative synced or manual cache exists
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
          if (cached && (cached.synced || cached.manual)) {
            setLyrics(cached as Lyrics)
            setCachedLyricsResult(track.title, track.artist || '', track.durationSec, cached)
            setStatus('ok')
            return
          }
        } catch {}
      }

      // 2. Search candidates via smart letter-based matching
      try {
        if (!window.api?.searchLyricsCandidates) {
          const res = await window.api.getLyrics(track.title, track.artist || '', track.durationSec)
          if (cancelled) return
          if (res && (res.synced || res.plain)) {
            setLyrics(res as Lyrics)
            setCachedLyricsResult(track.title, track.artist || '', track.durationSec, res)
            setStatus('ok')
          } else {
            setStatus('none')
          }
          return
        }

        const candRes = await window.api.searchLyricsCandidates(
          track.title,
          track.artist || '',
          track.durationSec
        )
        if (cancelled) return

        const cands = (candRes?.candidates || []) as LyricsCandidate[]
        const fallback = !!candRes?.isFallbackTitleOnly

        if (cands.length === 0) {
          if (usePlayer.getState().geniusFallback) {
            const geniusRes = await window.api.getLyrics(
              track.title,
              track.artist || '',
              track.durationSec,
              true,
              true
            )
            if (cancelled) return
            if (geniusRes && (geniusRes.synced || geniusRes.plain)) {
              setLyrics(geniusRes as Lyrics)
              setCachedLyricsResult(track.title, track.artist || '', track.durationSec, geniusRes, [])
              setStatus('ok')
              return
            }
          }
          setStatus('none')
          return
        }

        setCandidates(cands)
        setIsFallback(fallback)

        // Pick auto-apply candidate: prefer LRCLIB over Genius unless Genius fallback is enabled.
        const useGenius = usePlayer.getState().geniusFallback
        const autoCand =
          cands.find((c) => c.source !== 'genius' && c.score >= 0.72) ||
          (useGenius ? cands.find((c) => c.score >= 0.72) : undefined)
        if (!fallback && autoCand) {
          const applied = await window.api.applyLyricsCandidate(
            track.title,
            track.artist || '',
            track.durationSec,
            autoCand
          )
          if (cancelled) return
          if (applied && (applied.synced || applied.plain)) {
            setLyrics(applied as Lyrics)
            setCachedLyricsResult(
              track.title,
              track.artist || '',
              track.durationSec,
              applied,
              cands,
              fallback
            )
            setStatus('ok')
            return
          }
        }

        // Multiple candidates or title-only fallback: prompt user to pick
        setStatus('candidates')
        setShowPicker(true)
      } catch {
        try {
          const fallbackRes = await window.api.getLyrics(
            track.title,
            track.artist || '',
            track.durationSec
          )
          if (cancelled) return
          if (fallbackRes && (fallbackRes.synced || fallbackRes.plain)) {
            setLyrics(fallbackRes as Lyrics)
            setStatus('ok')
            return
          }
        } catch {}

        if (!cancelled) setStatus('none')
      }
    }

    void loadLyrics()

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey, reloadKey, lyricsMode])

  async function selectCandidate(cand: LyricsCandidate): Promise<void> {
    if (!track) return
    setStatus('loading')
    setShowPicker(false)
    try {
      const res = await window.api.applyLyricsCandidate(
        track.title,
        track.artist || '',
        track.durationSec,
        cand
      )
      if (res && (res.synced || res.plain)) {
        setLyrics(res as Lyrics)
        setCachedLyricsResult(track.title, track.artist || '', track.durationSec, res)
        setStatus('ok')
      } else {
        setStatus('none')
      }
    } catch {
      setStatus('none')
    }
  }

  async function searchOnlyByTitle(): Promise<void> {
    if (!track) return
    setStatus('loading')
    try {
      const cleanTitle =
        track.title
          .replace(/\[[^\]]*\]/g, ' ')
          .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, ' ')
          .replace(/[\[\]\(\)\{\}]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || track.title
      let cands: LyricsCandidate[] = []
      if (window.api?.searchLyricsCandidates) {
        const res = await window.api.searchLyricsCandidates(cleanTitle, '', track.durationSec, true)
        cands = (res?.candidates || []) as LyricsCandidate[]
      }
      if (cands.length > 0) {
        setCandidates(cands)
        setIsFallback(true)
        setShowPicker(true)
        setStatus('candidates')
      } else {
        const fallbackRes = await window.api.getLyrics(cleanTitle, '', track.durationSec, false, true)
        if (fallbackRes && (fallbackRes.synced || fallbackRes.plain)) {
          setLyrics(fallbackRes as Lyrics)
          setStatus('ok')
        } else {
          setStatus('none')
        }
      }
    } catch {
      setStatus('none')
    }
  }

  async function executeManualSearch(e?: React.FormEvent): Promise<void> {
    if (e) e.preventDefault()
    const qTitle = manualTitle.trim()
    const qArtist = manualArtist.trim()
    if (!qTitle) return

    setStatus('loading')
    try {
      let cands: LyricsCandidate[] = []
      let fallback = false
      if (window.api?.searchLyricsCandidates) {
        const res = await window.api.searchLyricsCandidates(
          qTitle,
          qArtist,
          track?.durationSec,
          !qArtist
        )
        cands = (res?.candidates || []) as LyricsCandidate[]
        fallback = !qArtist || !!res?.isFallbackTitleOnly
      }

      setCandidates(cands)
      setIsFallback(fallback)
      setShowPicker(true)
      setStatus('candidates')
    } catch {
      setCandidates([])
      setShowPicker(true)
      setStatus('candidates')
    }
  }

  async function openPickerManual(): Promise<void> {
    if (!track) return
    if (showPicker) {
      setShowPicker(false)
      setStatus(lyrics ? 'ok' : 'none')
      return
    }
    setManualTitle(cleanQueryTitle(track.title))
    setManualArtist(track.artist || '')
    if (candidates.length > 0) {
      setShowPicker(true)
      setStatus('candidates')
      return
    }
    setStatus('loading')
    try {
      if (window.api?.searchLyricsCandidates) {
        const res = await window.api.searchLyricsCandidates(
          track.title,
          track.artist || '',
          track.durationSec
        )
        const cands = (res?.candidates || []) as LyricsCandidate[]
        if (cands.length > 0) {
          setCandidates(cands)
          setIsFallback(!!res?.isFallbackTitleOnly)
          setShowPicker(true)
          setStatus('candidates')
          return
        }
      }
      setShowPicker(true)
      setStatus('candidates')
    } catch {
      setShowPicker(true)
      setStatus('candidates')
    }
  }

  async function submitDirectUrl(e?: React.FormEvent): Promise<void> {
    if (e) e.preventDefault()
    if (!track || !window.api?.applyLyricsUrl) return
    const u = directUrl.trim()
    if (!u || urlBusy) return
    setUrlBusy(true)
    setUrlErr(null)
    setUrlCfBlocked(false)
    try {
      const res = await window.api.applyLyricsUrl(track.title, track.artist || '', track.durationSec, u)
      if (res.ok) {
        setLyrics(res.result as Lyrics)
        setCachedLyricsResult(track.title, track.artist || '', track.durationSec, res.result)
        setShowPicker(false)
        setStatus('ok')
        setDirectUrl('')
      } else {
        setUrlCfBlocked(res.reason === 'cloudflare_blocked')
        setUrlErr(
          res.reason === 'cloudflare_blocked'
            ? tr('lyricsUrlCfBlocked')
            : res.reason === 'invalid_url'
              ? tr('lyricsUrlInvalid')
              : tr('lyricsUrlFailed')
        )
      }
    } catch {
      setUrlErr(tr('lyricsUrlFailed'))
    } finally {
      setUrlBusy(false)
    }
  }

  async function runVerifyGenius(): Promise<void> {
    if (!track || !window.api?.verifyGenius || verifyingGenius) return
    setVerifyingGenius(true)
    try {
      const u = directUrl.trim()
      const ok = await window.api.verifyGenius(
        /^https?:\/\/([^/]*\.)?genius\.com\//i.test(u) ? u : undefined
      )
      if (ok) {
        setUrlCfBlocked(false)
        setUrlErr(null)
        if (/^https?:\/\/([^/]*\.)?genius\.com\//i.test(u)) {
          await submitDirectUrl()
        } else if (showPicker) {
          await executeManualSearch()
        } else {
          forceRef.current = true
          setReloadKey((k) => k + 1)
        }
      }
    } finally {
      setVerifyingGenius(false)
    }
  }

  // Karaoke only for REAL synced lyrics (LRCLIB-synced or a manual sync). Genius
  // and other plain lyrics have no timestamps, so we no longer fake the timing —
  // they're shown as static text (the user can sync them by hand if they want).
  const karyLines = useMemo(() => {
    if (!lyrics) return []
    if (lyrics.synced && lyrics.lines.length) return lyrics.lines
    return []
  }, [lyrics])
  const plainLines = useMemo(() => {
    if (!lyrics || lyrics.synced) return []
    return lyrics.plain ? cleanPlain(lyrics.plain) : []
  }, [lyrics])

  const activeIndex = useMemo(() => {
    const lines = karyLines
    if (lines.length === 0) return -1
    let lo = 0
    let hi = lines.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (lines[mid].timeSec <= positionSec + 0.15) {
        ans = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    return ans
  }, [karyLines, positionSec])

  // How far we are THROUGH the active line, 0..1 — from its own timestamp to the
  // next line's (or the track end for the last line). Drives the active line's
  // letters crumbling away as they're sung, one after another.
  const activeProgress = useMemo(() => {
    if (activeIndex < 0 || activeIndex >= karyLines.length) return 0
    const start = karyLines[activeIndex].timeSec
    const end =
      activeIndex + 1 < karyLines.length
        ? karyLines[activeIndex + 1].timeSec
        : durationSec || start + 8
    if (end <= start) return 1
    return Math.max(0, Math.min(1, (positionSec - start) / (end - start)))
  }, [activeIndex, karyLines, positionSec, durationSec])

  // Block mouse-wheel scrolling inside the lyrics area entirely — wheel-scrolling
  // over the masked karaoke viewport while a backdrop-filter is in the frame
  // freezes Chromium's repaint (the karaoke "freeze" bug). Scrolling here is done
  // only by dragging the overlay scrollbar, which sets scrollTop on the main
  // thread and never triggers the freeze. Must be a non-passive listener so
  // preventDefault actually cancels the scroll.
  useEffect(() => {
    const el = lyricsAreaRef.current
    if (!el) return
    const block = (e: WheelEvent): void => e.preventDefault()
    el.addEventListener('wheel', block, { passive: false })
    return () => el.removeEventListener('wheel', block)
    // The phone's player view doesn't render this element at all (constant on desktop).
  }, [lyricsMode])

  // keep the active line centered in the karaoke viewport
  useEffect(() => {
    const vp = viewportRef.current
    const el = activeRef.current
    if (vp && el) setOffset(vp.clientHeight / 2 - (el.offsetTop + el.offsetHeight / 2))
  }, [activeIndex, status, lyricsMode])

  function lineOpacity(i: number): number {
    if (activeIndex < 0) return i < 3 ? 0.5 : 0.2
    const d = Math.abs(i - activeIndex)
    return [1, 0.5, 0.28, 0.12][d] ?? 0
  }

  const isManual = !!lyrics?.manual
  const seedText = lyrics?.plain || karyLines.map((l) => l.text).join('\n') || ''

  async function removeManual(): Promise<void> {
    if (!track) return
    await window.api.deleteManualSync(track.title, track.artist || '', track.durationSec)
    invalidateTrackLyricsCache(track.title, track.artist || '', track.durationSec)
    setReloadKey((k) => k + 1)
  }

  // A per-track karaoke background takes precedence over the global one.
  const hasKaraokeBg = !!karaokeBg
  const fsHasBg = hasKaraokeBg || showFsBg

  if (skin === 'liquid' && !COARSE_POINTER && !isPhoneShell) {
    return (
      <DesktopLiquidPlayer
        track={track}
        cover={cover}
        palette={palette}
        closing={closing}
        requestClose={requestClose}
        lyrics={lyrics}
        karyLines={karyLines}
        plainLines={plainLines}
        status={status}
        showPicker={showPicker}
        setShowPicker={setShowPicker}
        candidates={candidates}
        manualTitle={manualTitle}
        setManualTitle={setManualTitle}
        manualArtist={manualArtist}
        setManualArtist={setManualArtist}
        executeManualSearch={executeManualSearch}
        selectCandidate={selectCandidate}
        openPickerManual={openPickerManual}
        onRefreshLyrics={() => {
          forceRef.current = true
          setReloadKey((k) => k + 1)
        }}
        isManual={isManual}
        removeManual={removeManual}
        editing={editing}
        setEditing={setEditing}
        seedText={seedText}
        onSavedSync={() => {
          setEditing(false)
          setReloadKey((k) => k + 1)
        }}
        karaokeBg={karaokeBg}
        isPerTrackBg={isPerTrackBg}
        showFsBg={showFsBg}
        bgReady={bgReady}
        customBg={customBg}
        bgKind={bgKind}
        bgPosX={bgPosX}
        bgPosY={bgPosY}
        bgZoom={bgZoom}
      />
    )
  }

  return (
    <div
      className={`fsplayer ${closing ? 'closing' : ''} ${fsHasBg ? 'has-image' : ''} ${
        immersive ? 'fs-immersive' : ''
      } ${immersive && !chromeOn ? 'fs-chrome-off' : ''} ${
        COARSE_POINTER && !touchLyrics ? 'fs-player-mode' : ''
      }`}
      style={{ '--fs-glow': palette?.top } as CSSProperties}
      onPointerDown={immersive ? bumpChrome : undefined}
    >
      {/* Opaque gradient base is ALWAYS present so that while the custom image
          decodes there's a neutral backdrop — never a flash of the UI behind. */}
      <div
        className="fsplayer-bg"
        style={{
          background: palette
            ? `linear-gradient(165deg, ${palette.top} 0%, ${palette.bottom} 70%, #060807 100%)`
            : 'linear-gradient(165deg, #141019, #070509)'
        }}
      />
      {/* Per-track karaoke background layer (image / video file). */}
      {karaokeBg?.type === 'image' && (
        <img className="fsplayer-bg-img" src={karaokeBg.url} alt="" />
      )}
      {karaokeBg?.type === 'video' && (
        <video
          ref={videoRef}
          className="fsplayer-bg-video"
          src={karaokeBg.url}
          autoPlay
          loop
          muted
          playsInline
        />
      )}
      {!hasKaraokeBg && showFsBg && bgReady && bgKind === 'video' && (
        <video
          ref={videoRef}
          className="fsplayer-bg-video"
          src={customBg!}
          autoPlay
          loop
          muted
          playsInline
          // The app background carries the user's framing; a per-track karaoke
          // clip (above) does not — that one is whatever the track ships with.
          style={{
            objectPosition: `${bgPosX}% ${bgPosY}%`,
            transformOrigin: `${bgPosX}% ${bgPosY}%`,
            transform: `scale(${bgZoom})`
          }}
        />
      )}
      {!hasKaraokeBg && showFsBg && bgReady && bgKind !== 'video' && (
        <img
          className="fsplayer-bg-img"
          src={customBg!}
          alt=""
          style={{
            objectPosition: `${bgPosX}% ${bgPosY}%`,
            transformOrigin: `${bgPosX}% ${bgPosY}%`,
            transform: `scale(${bgZoom})`
          }}
        />
      )}
      <div className={`fsplayer-scrim ${fsHasBg ? 'on-image' : ''}`} />

      <button className="fsplayer-close" title="Close" onClick={requestClose}>
        <ChevronDownIcon size={22} />
      </button>

      {/* Bottom-right corner stack: lyric actions (reset / sync) sit above the
          per-track background button, all as round icon buttons. On a phone the
          stack is a top-left row, and it gains the switch into the karaoke text —
          the phone's default view is the player itself. */}
      {track && (
        <div
          className={`fsplayer-corner ${COARSE_POINTER ? (cornerOpen ? 'expanded' : 'collapsed') : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          {COARSE_POINTER && (
            <button
              type="button"
              className={`fsplayer-bg-btn fs-corner-toggle ${cornerOpen ? 'on' : ''}`}
              onClick={() => setCornerOpen((v) => !v)}
              title={tr('moreActions')}
              aria-expanded={cornerOpen}
            >
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M3.5 5.5h11M3.5 10h8M3.5 14.5h11M14.5 8l2.5 2-2.5 2"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {(!COARSE_POINTER || cornerOpen) && (
            <>
              {COARSE_POINTER && (
                <button
                  className={`fsplayer-bg-btn fs-lyrics-btn ${touchLyrics ? 'on' : ''}`}
                  onClick={() => setTouchLyrics((v) => !v)}
                  title={tr('lyrics')}
                >
                  <LyricsIcon size={19} />
                </button>
              )}
              {isPhoneShell && (
                <button
                  className={`fsplayer-bg-btn ${showComments ? 'on' : ''}`}
                  onClick={() => setShowComments((v) => !v)}
                  title={tr('commentsSidebar')}
                >
                  <CommentIcon size={18} />
                </button>
              )}
              {lyricsMode && (status === 'ok' || status === 'none' || status === 'candidates') && (
                <>
                  {isManual && (
                    <button
                      className="fsplayer-bg-btn"
                      onClick={removeManual}
                      title={tr('removeManualSync')}
                    >
                      <CloseIcon size={18} />
                    </button>
                  )}
                  <button
                    className={`fsplayer-bg-btn ${showPicker ? 'on' : ''}`}
                    onClick={() => void openPickerManual()}
                    title={tr('lyricsChooseVersion')}
                  >
                    <SearchIcon size={17} />
                  </button>
                  <button
                    className="fsplayer-bg-btn"
                    onClick={() => {
                      forceRef.current = true
                      setReloadKey((k) => k + 1)
                    }}
                    title={tr('resetLyrics')}
                  >
                    <RefreshIcon size={17} />
                  </button>
                  <button
                    className="fsplayer-bg-btn"
                    onClick={() => setEditing(true)}
                    disabled={!seedText}
                    title={isManual ? tr('editSync') : tr('syncManually')}
                  >
                    <ClockIcon size={18} />
                  </button>
                </>
              )}
              {isPhoneShell && (
                <button
                  className="fsplayer-bg-btn"
                  onClick={() => setEqOpen(true)}
                  title={tr('equalizer')}
                >
                  <EqualizerIcon size={18} />
                </button>
              )}
              <div className="fsplayer-kbg" ref={kbgRef}>
                <button
                  className={`fsplayer-bg-btn kbg-toggle ${hasKaraokeBg ? 'on' : ''}`}
                  title={tr('trackBackground')}
                  onClick={() => setKbgMenu((v) => !v)}
                >
                  <FilmIcon size={19} />
                </button>
                {kbgMenu && (
                  <div className="kbg-menu" onClick={(e) => e.stopPropagation()}>
                    <div className="kbg-menu-head">{tr('trackBackground')}</div>
                    <div className="kbg-scope-label">{tr('kbgScope')}</div>
                    <div className="mix-toggle kbg-scope">
                      <button
                        className={karaokeBgScope === 'track' ? 'active' : ''}
                        onClick={() => setKaraokeBgScope('track')}
                      >
                        {tr('kbgScopeTrack')}
                      </button>
                      <button
                        className={karaokeBgScope === 'all' ? 'active' : ''}
                        onClick={() => setKaraokeBgScope('all')}
                      >
                        {tr('kbgScopeAll')}
                      </button>
                    </div>
                    <button className="kbg-opt" onClick={() => { setKaraokeImage(track.id); setKbgMenu(false) }}>
                      {tr('kbgImage')}
                    </button>
                    <button className="kbg-opt" onClick={() => { setKaraokeVideoFile(track.id); setKbgMenu(false) }}>
                      {tr('kbgVideoFile')}
                    </button>
                    {!!perTrackBg && (
                      <button
                        className="kbg-opt danger"
                        onClick={() => { resetKaraokeBg(track.id); setKbgMenu(false) }}
                      >
                        {tr('kbgReset')}
                      </button>
                    )}
                    {!!karaokeBgAll && (
                      <button
                        className="kbg-opt danger"
                        onClick={() => { resetKaraokeBgAll(); setKbgMenu(false) }}
                      >
                        {tr('kbgResetAll')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      <div className="fsplayer-inner">
        <div className="fsplayer-side">
          <div className="fsplayer-art">
            {cover ? (
              <img key={cover} src={cover} alt="" onError={(e) => handleCoverError(e, track)} />
            ) : (
              <span>♫</span>
            )}
            {isPhoneShell && track && (
              <div
                ref={speedWrapRef}
                className={`fs-speed-wrap ${speedMenuOpen ? 'open' : ''}`}
                onClick={(e) => e.stopPropagation()}
              >
                {speedMenuOpen ? (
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
                      title={tr('speedResetHint')}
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
                ) : (
                  <button
                    type="button"
                    className={`np-speed-pill fs-speed-pill ${playbackSpeed !== 1 ? 'active' : ''}`}
                    title={tr('speedTouchHint')}
                    onClick={() => setSpeedMenuOpen(true)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      stepPlaybackSpeed(-0.05)
                    }}
                  >
                    X{playbackSpeed.toFixed(2)}
                  </button>
                )}
              </div>
            )}
            {!COARSE_POINTER && track && (
              <div className="cover-edit">
                <button
                  className="cover-edit-btn"
                  title={tr('changeCover')}
                  onClick={() => setTrackCover(track.id)}
                >
                  <ImageIcon size={16} />
                </button>
                {hasCustomCover && (
                  <button
                    className="cover-edit-btn"
                    title={tr('resetCover')}
                    onClick={() => resetTrackCover(track.id)}
                  >
                    <RefreshIcon size={16} />
                  </button>
                )}
              </div>
            )}
            {COARSE_POINTER && track?.explicit && (
              <span className="fs-art-explicit" title="Explicit">
                E
              </span>
            )}
          </div>
          {COARSE_POINTER ? (
            <div className="fsplayer-meta-row">
              <div className="fsplayer-meta-text">
                <div className="fsplayer-title">{track?.title ?? tr('nothingPlaying')}</div>
                {track && (
                  <div className="fsplayer-artist">
                    <ArtistLinks track={track} onAfterOpen={requestClose} />
                  </div>
                )}
              </div>
              {track && (
                <button
                  className={`fsplayer-meta-like ${liked ? 'liked' : ''}`}
                  title={liked ? 'Unlike' : 'Like'}
                  onClick={() => toggleLike(track)}
                >
                  {liked ? <HeartFilledIcon size={21} /> : <HeartIcon size={21} />}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="fsplayer-title">
                {track?.title ?? tr('nothingPlaying')}
                {track?.explicit && (
                  <span className="t-explicit-badge lg" title="Explicit">
                    E
                  </span>
                )}
              </div>
              {track && (
                <div className="fsplayer-artist">
                  <ArtistLinks track={track} onAfterOpen={requestClose} />
                </div>
              )}
            </>
          )}
          {!COARSE_POINTER && isManual && <span className="sync-badge side">{tr('manualSynced')}</span>}
        </div>

        {lyricsMode && (
        <div className="fsplayer-lyrics" ref={lyricsAreaRef}>
          {status === 'loading' && <div className="lyrics-msg">{tr('searchingLyrics')}</div>}
          {status === 'none' && !showPicker && (
            <div className="lyrics-msg">
              {tr('noLyrics')}
              <span className="lyrics-sub">{tr('checkedSources')}</span>
              <div className="lyrics-msg-actions">
                <button
                  type="button"
                  className="sync-btn ghost lyrics-fallback-btn"
                  onClick={() => void searchOnlyByTitle()}
                >
                  <SearchIcon size={15} />
                  {tr('lyricsSearchFallbackTitle')}
                </button>
                <button
                  type="button"
                  className="sync-btn ghost lyrics-fallback-btn"
                  onClick={() => void openPickerManual()}
                >
                  <SearchIcon size={15} />
                  {tr('lyricsManualSearch')}
                </button>
                {typeof window.api?.verifyGenius === 'function' && (
                  <button
                    type="button"
                    className="sync-btn ghost lyrics-fallback-btn"
                    disabled={verifyingGenius}
                    onClick={() => void runVerifyGenius()}
                  >
                    {verifyingGenius ? tr('lyricsVerifyingGenius') : tr('lyricsVerifyGenius')}
                  </button>
                )}
              </div>
              {typeof window.api?.applyLyricsUrl === 'function' && (
                <form className="lyrics-url-form" onSubmit={(e) => void submitDirectUrl(e)}>
                  <input
                    type="text"
                    className="lyrics-search-input"
                    placeholder={tr('lyricsUrlPlaceholder')}
                    value={directUrl}
                    onChange={(e) => {
                      setDirectUrl(e.target.value)
                      setUrlErr(null)
                      setUrlCfBlocked(false)
                    }}
                  />
                  <button
                    type="submit"
                    className="lyrics-search-submit"
                    disabled={urlBusy || !directUrl.trim()}
                  >
                    {urlBusy ? '…' : tr('lyricsUrlLoad')}
                  </button>
                  {urlErr && <div className="lyrics-url-err">{urlErr}</div>}
                  {urlCfBlocked && typeof window.api?.verifyGenius === 'function' && (
                    <button
                      type="button"
                      className="sync-btn ghost"
                      disabled={verifyingGenius}
                      onClick={() => void runVerifyGenius()}
                    >
                      {verifyingGenius ? tr('lyricsVerifyingGenius') : tr('lyricsVerifyGenius')}
                    </button>
                  )}
                </form>
              )}
            </div>
          )}
          {(status === 'candidates' || showPicker) && (
            <div className="lyrics-picker">
              <div className="lyrics-picker-head">
                <div className="lyrics-picker-title">
                  {candidates.length > 0
                    ? isFallback
                      ? tr('lyricsFoundFallback').replace('{n}', String(candidates.length))
                      : tr('lyricsFoundCandidates').replace('{n}', String(candidates.length))
                    : tr('lyricsManualSearch')}
                </div>
                <div className="lyrics-picker-sub">
                  {candidates.length > 0
                    ? isFallback
                      ? tr('lyricsFallbackSub')
                      : tr('lyricsCandidatesSub')
                    : tr('lyricsNotFoundQuery')}
                </div>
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
                <button
                  type="submit"
                  className="lyrics-search-submit"
                  disabled={!manualTitle.trim()}
                >
                  <SearchIcon size={15} />
                  {tr('lyricsSearchButton')}
                </button>
                {typeof window.api?.verifyGenius === 'function' && (
                  <button
                    type="button"
                    className="sync-btn ghost"
                    disabled={verifyingGenius}
                    onClick={() => void runVerifyGenius()}
                  >
                    {verifyingGenius ? tr('lyricsVerifyingGenius') : tr('lyricsVerifyGenius')}
                  </button>
                )}
              </form>

              {typeof window.api?.applyLyricsUrl === 'function' && (
                <form className="lyrics-url-form in-picker" onSubmit={(e) => void submitDirectUrl(e)}>
                  <input
                    type="text"
                    className="lyrics-search-input"
                    placeholder={tr('lyricsUrlPlaceholder')}
                    value={directUrl}
                    onChange={(e) => {
                      setDirectUrl(e.target.value)
                      setUrlErr(null)
                      setUrlCfBlocked(false)
                    }}
                  />
                  <button
                    type="submit"
                    className="lyrics-search-submit"
                    disabled={urlBusy || !directUrl.trim()}
                  >
                    {urlBusy ? '…' : tr('lyricsUrlLoad')}
                  </button>
                  {urlErr && <div className="lyrics-url-err">{urlErr}</div>}
                  {urlCfBlocked && typeof window.api?.verifyGenius === 'function' && (
                    <button
                      type="button"
                      className="sync-btn ghost"
                      disabled={verifyingGenius}
                      onClick={() => void runVerifyGenius()}
                    >
                      {verifyingGenius ? tr('lyricsVerifyingGenius') : tr('lyricsVerifyGenius')}
                    </button>
                  )}
                </form>
              )}

              {candidates.length > 0 ? (
                <div className="lyrics-cand-list" onMouseDown={grabScroll}>
                  {candidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      className="lyrics-cand-card"
                      onClick={() => void selectCandidate(cand)}
                    >
                      <div className="lyrics-cand-main">
                        <div className="lyrics-cand-title">{cand.trackName}</div>
                        <div className="lyrics-cand-artist">
                          {cand.artistName}
                          {cand.albumName ? (
                            <span className="lyrics-cand-album"> • {cand.albumName}</span>
                          ) : null}
                        </div>
                      </div>
                      <div className="lyrics-cand-meta">
                        {cand.duration ? (
                          <span className="lyrics-cand-dur">{formatTime(cand.duration)}</span>
                        ) : null}
                        <span
                          className={`lyrics-cand-badge ${
                            cand.source === 'genius'
                              ? 'genius'
                              : cand.source === 'lyricsovh'
                                ? 'plain'
                                : cand.synced
                                  ? 'synced'
                                  : 'plain'
                          }`}
                        >
                          {cand.source === 'genius'
                            ? 'Genius'
                            : cand.source === 'lyricsovh'
                              ? 'Lyrics.ovh'
                              : cand.synced
                                ? tr('lyricsSyncedBadge')
                                : tr('lyricsPlainBadge')}
                        </span>
                        <span className="lyrics-cand-score">{Math.round(cand.score * 100)}%</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="lyrics-picker-empty">
                  {tr('lyricsNotFoundQuery')}
                </div>
              )}

              <div className="lyrics-picker-actions">
                {!isFallback && (
                  <button
                    type="button"
                    className="sync-btn ghost"
                    onClick={() => void searchOnlyByTitle()}
                  >
                    <SearchIcon size={15} />
                    {tr('lyricsSearchFallbackTitle')}
                  </button>
                )}
                <button
                  type="button"
                  className="sync-btn ghost"
                  onClick={() => {
                    setShowPicker(false)
                    setStatus(lyrics ? 'ok' : 'none')
                  }}
                >
                  {tr('cancel')}
                </button>
              </div>
            </div>
          )}
          {!showPicker && status === 'ok' && karyLines.length > 0 && (
            <div className="kary-viewport" ref={viewportRef}>
              <div className="kary" style={{ transform: `translateY(${offset}px)` }}>
                {karyLines.map((line, i) => (
                  <KaryLine
                    key={i}
                    innerRef={i === activeIndex ? activeRef : undefined}
                    text={line.text}
                    state={i === activeIndex ? 'active' : i < activeIndex ? 'past' : 'future'}
                    opacity={lineOpacity(i)}
                    seed={i}
                    timeSec={line.timeSec}
                    seek={seek}
                    progress={i === activeIndex ? activeProgress : undefined}
                    crumble={karaokeCrumble}
                  />
                ))}
              </div>
            </div>
          )}
          {!showPicker && status === 'ok' && karyLines.length === 0 && plainLines.length > 0 && (
            <div className="kary-viewport static">
              <div className="kary-scroll" ref={karyScrollRef} onMouseDown={grabScroll}>
                <div className="kary-static">
                {plainLines.map((line, i) => (
                  <p key={i} className="kary-line static">
                    {line || ' '}
                  </p>
                ))}
                </div>
              </div>
              <OverlayScrollbar scrollRef={karyScrollRef} />
              <div className="kary-note" title={tr('plainLyricsNote')}>
                {tr('plainLyricsNote')} · {lyrics?.source}
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      <div className="fsplayer-controls">
        {COARSE_POINTER ? (
          <div className="fsplayer-seek-block">
            {disableVisualizers ? (
              <Slider
                className="fsplayer-seek-slider"
                value={positionSec}
                max={durationSec || 1}
                step={0.1}
                onChange={seek}
                ariaLabel="Seek"
              />
            ) : (
              <Waveform
                className="fsplayer-wave fsplayer-wave-main"
                seed={track?.id ?? 'latency'}
                positionSec={positionSec}
                durationSec={durationSec}
                onSeek={seek}
                bars={64}
                reactivity={0.85}
              />
            )}
            <div className="fsplayer-times">
              <span className="pb-time">{formatTime(positionSec)}</span>
              <span className="pb-time">{formatTime(durationSec)}</span>
            </div>
          </div>
        ) : (
          <>
            <span className="pb-time">{formatTime(positionSec)}</span>
            {disableVisualizers ? (
              <Slider
                className="fsplayer-seek-slider"
                value={positionSec}
                max={durationSec || 1}
                step={0.1}
                onChange={seek}
                ariaLabel="Seek"
              />
            ) : (
              <Waveform
                className="fsplayer-wave"
                seed={track?.id ?? 'latency'}
                positionSec={positionSec}
                durationSec={durationSec}
                onSeek={seek}
                bars={120}
                reactivity={0.85}
              />
            )}
            <span className="pb-time">{formatTime(durationSec)}</span>
          </>
        )}
        <div className="fsplayer-transport">
          {COARSE_POINTER && (
            <button
              className={`icon-btn ${repeat !== 'off' ? 'on' : ''}`}
              title={`Repeat: ${repeat}`}
              onClick={cycleRepeat}
            >
              {repeat === 'one' ? <RepeatOneIcon size={19} /> : <RepeatIcon size={19} />}
            </button>
          )}
          <button className="icon-btn" title="Previous" onClick={prev}>
            <PrevIcon size={22} />
          </button>
          <button className="play-btn" title="Play/Pause" onClick={togglePlay}>
            {isPlaying ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
          </button>
          <button className="icon-btn" title="Next" onClick={next}>
            <NextIcon size={22} />
          </button>
          {COARSE_POINTER && (
            <button
              className={`icon-btn ${shuffle ? 'on' : ''}`}
              title="Shuffle"
              onClick={toggleShuffle}
            >
              <ShuffleIcon size={19} />
            </button>
          )}
        </div>
      </div>

      {/* Phone player view: the queue is always on screen under the transport, the
          way every phone player draws it — not a panel one has to go and find. */}
      {COARSE_POINTER && !touchLyrics && <FsQueue />}

      {/* Immersive karaoke, chrome hidden: this swallows the tap that brings the
          chrome back, so it cannot also land on a lyric line (which would seek). */}
      {immersive && !chromeOn && <div className="fs-tap-catch" onClick={bumpChrome} />}

      {showComments && track && (
        <div className="fs-comments-pane" onClick={(e) => e.stopPropagation()}>
          <CommentsPage embedded onClose={() => setShowComments(false)} />
        </div>
      )}

      {editing && track && (
        <SyncEditor
          track={track}
          seedText={seedText}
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
