import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { usePlayer, type Source } from '@renderer/store'
import { CustomScroll } from '@renderer/components/CustomScroll'
import { TrackList } from '@renderer/components/TrackList'
import { MobileHomePage } from './MobileHomePage'
import { ExplorePage } from '@renderer/components/ExplorePage'
import { ActivityPage } from '@renderer/components/ActivityPage'
import { ArtistPage } from '@renderer/components/ArtistPage'
import { AlbumPage } from '@renderer/components/AlbumPage'
import { MixPage } from '@renderer/components/MixPage'
import { WavePage } from '@renderer/components/WavePage'
import { InfoPage } from '@renderer/components/InfoPage'
import { ProfilePage } from '@renderer/components/ProfilePage'
import { CommentsPage } from '@renderer/components/CommentsPage'
import { MobileLibraryPage } from './MobileLibraryPage'
import { Settings } from '@renderer/components/Settings'
import { Equalizer } from '@renderer/components/Equalizer'
import { RadioSetup } from '@renderer/components/RadioSetup'
import { UnavailableTrackModal } from '@renderer/components/UnavailableTrackModal'
import { BgFraming } from '@renderer/components/BgFraming'
import { Splash } from '@renderer/components/Splash'
import { DynamicCoverGlow, useDynamicThemeSync } from '@renderer/components/DynamicCoverGlow'
import {
  hasMobileOverlay,
  MobileSlotActiveContext,
  subscribeMobileChrome
} from '@renderer/mobileChrome'
import { BottomTabs } from './shell/BottomTabs'
import { PlayerDock } from './shell/PlayerDock'
import { MobilePageChrome } from './shell/MobilePageChrome'
import { MobileFullPlayer } from './shell/MobileFullPlayer'
import { TokenSheet } from './shell/TokenSheet'
import { installMediaSession } from './api/mediaSession'
import { installResolvePrefetch } from './api/resolveCache'
import { installNativeLevels } from './api/nativeLevels'
import { installNativeEq } from './api/nativeEq'
import { installNativeLeveler } from './api/nativeLeveler'
import { installStatusBar } from './api/statusBar'
import { hydrateAuthBackup } from './api/authCache'
import { applyUiScale } from './uiScale'

/**
 * The phone shell.
 *
 * It renders the DESKTOP components and the desktop DOM — same `.app` /
 * `.app-body` / `main.content` / `CustomScroll` skeleton, same page router keyed
 * off the shared store's `source`, same PlayerBar, same fullscreen player, same
 * Settings modal. Nothing here re-implements a screen; the phone-shaped
 * deviations are three pieces of chrome the desktop has no use for (TopBar,
 * Drawer, BottomTabs) plus the portrait.css layer.
 *
 * Deliberately NOT rendered: TitleBar (no OS window), Resizer (no pointer) and
 * RightPanel (no room — its queue lives in the fullscreen player). The Equalizer,
 * which the desktop opens from that right panel, IS rendered: Settings gained a
 * phone-only row that opens it. Its 10 bands are applied by the Web Audio graph on
 * Android and by the native audio tap on iOS (mobile/src/api/nativeEq.ts).
 */
export function MobileApp(): JSX.Element {
  const [splashDone, setSplashDone] = useState(false)

  const source = usePlayer((s) => s.source)
  const libraryFocus = usePlayer((s) => s.libraryFocus)
  const selectedPlaylistId = usePlayer((s) => s.selectedPlaylistId)
  const selectedArtistId = usePlayer((s) => s.selectedArtist?.id)
  const selectedAlbumId = usePlayer((s) => s.selectedAlbum?.id)
  const selectedMixId = usePlayer((s) => s.selectedMix?.id)
  const infoService = usePlayer((s) => s.infoService)
  const error = usePlayer((s) => s.error)

  const lyricsOpen = usePlayer((s) => s.lyricsOpen)
  const settingsOpen = usePlayer((s) => s.settingsOpen)
  const eqOpen = usePlayer((s) => s.eqOpen)
  const radioSetupOpen = usePlayer((s) => s.radioSetupOpen)
  const framingOpen = usePlayer((s) => s.framingOpen)
  const altSourceOpen = usePlayer((s) => s.altSourcePickerTrack !== null)

  const theme = usePlayer((s) => s.theme)
  const graphics = usePlayer((s) => s.graphics)
  const lyricsSize = usePlayer((s) => s.lyricsSize)
  const borderless = usePlayer((s) => s.borderless)
  const compact = usePlayer((s) => s.compact)
  const customAccent = usePlayer((s) => s.customAccent)
  const uiScale = usePlayer((s) => s.uiScale)

  const customBg = usePlayer((s) => s.customBg)
  const bgKind = usePlayer((s) => s.bgKind)
  const bgPosX = usePlayer((s) => s.bgPosX)
  const bgPosY = usePlayer((s) => s.bgPosY)
  const bgZoom = usePlayer((s) => s.bgZoom)
  const bgScope = usePlayer((s) => s.bgScope)
  const showInterfaceBg = !!customBg && bgScope !== 'fullscreen'

  const loadLibrary = usePlayer((s) => s.loadLibrary)
  const loadLikes = usePlayer((s) => s.loadLikes)
  const loadOffline = usePlayer((s) => s.loadOffline)
  const loadPlaylists = usePlayer((s) => s.loadPlaylists)
  const restoreQueue = usePlayer((s) => s.restoreQueue)
  const generateMixes = usePlayer((s) => s.generateMixes)
  const loadScAuth = usePlayer((s) => s.loadScAuth)
  const loadYmAuth = usePlayer((s) => s.loadYmAuth)
  const loadSpAuth = usePlayer((s) => s.loadSpAuth)
  const loadMyWave = usePlayer((s) => s.loadMyWave)
  const probeAvailability = usePlayer((s) => s.probeAvailability)
  const resumeSession = usePlayer((s) => s.resumeSession)

  useDynamicThemeSync()

  // Mobile uses its own dedicated theme (`nextgen` + `universal` base tokens
  // overridden by portrait.css) while preserving the user's accent palette.
  useEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-theme', theme)
    root.setAttribute('data-skin', 'nextgen')
    root.setAttribute('data-visual', 'universal')
    root.setAttribute('data-graphics', graphics)
    root.setAttribute('data-hwaccel', '1')
    root.setAttribute('data-compact', compact ? '1' : '0')
    root.setAttribute('data-borderless', borderless ? '1' : '0')
    root.setAttribute('data-lyrics', lyricsSize)
    if (theme === 'custom') root.style.setProperty('--accent', customAccent)
    else if (theme !== 'dynamic') root.style.removeProperty('--accent')
  }, [theme, graphics, compact, borderless, lyricsSize, customAccent])

  // Interface scale — the Settings slider only writes the pref; the viewport
  // rewrite lives in the phone shell (uiScale.ts explains why it is the viewport
  // and not CSS zoom). main.tsx already applied the saved value pre-paint, so
  // this effect exists for live changes.
  useEffect(() => {
    applyUiScale(uiScale)
  }, [uiScale])

  // Bootstrap. The desktop's loaders (they all go through window.api, which the
  // mobile shim implements) plus the five native installs that only exist here:
  // lock-screen transport, neighbour stream prefetch, the native level tap that
  // drives the visualizer, the EQ mirror into that same tap, and the status-bar
  // style.
  const booted = useRef(false)
  useEffect(() => {
    if (booted.current) return
    booted.current = true
    void loadLibrary()
    void loadPlaylists()
    void loadOffline().then(() => {
      if (resumeSession) restoreQueue()
    })
    void hydrateAuthBackup().then(() => {
      void loadYmAuth().then(() => loadMyWave())
      void loadSpAuth()
      void Promise.all([loadLikes(), loadScAuth()]).then(() => {
        void generateMixes()
        void probeAvailability()
      })
    })
    installMediaSession()
    installResolvePrefetch()
    installNativeLevels()
    installNativeEq()
    installNativeLeveler()
    installStatusBar()
    // Refresh live auth/likes/wave once network connectivity returns or app resumes.
    let lastRefresh = 0
    const refreshAuthOnReturn = (): void => {
      if (document.hidden || Date.now() - lastRefresh < 60_000) return
      lastRefresh = Date.now()
      void loadYmAuth().then(() => {
        if (!usePlayer.getState().myWave) void loadMyWave()
      })
      void loadSpAuth()
      void loadScAuth()
    }
    window.addEventListener('online', refreshAuthOnReturn)
    document.addEventListener('visibilitychange', refreshAuthOnReturn)
    return () => {
      window.removeEventListener('online', refreshAuthOnReturn)
      document.removeEventListener('visibilitychange', refreshAuthOnReturn)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Warm the decode cache for the wallpaper so the fullscreen player shows it
  // without a first-open flash (desktop does the same).
  useEffect(() => {
    if (!customBg || bgKind === 'video') return
    const img = new Image()
    img.src = customBg
    void img.decode?.().catch(() => {})
  }, [customBg, bgKind])

  // A video wallpaper is the only thing here that keeps a decoder running, and
  // there are two moments when nobody can see it: the fullscreen player covers it
  // (it draws its own copy), and the app is in the background. On a phone the
  // second one is most of the day, so this is battery, not just CPU. Same logic
  // and the same `pause` self-heal as the desktop's App.tsx.
  const bgVideoRef = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const v = bgVideoRef.current
    if (!v) return
    const sync = (): void => {
      if (usePlayer.getState().lyricsOpen || document.hidden) v.pause()
      else v.play().catch(() => {})
    }
    sync()
    v.addEventListener('pause', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      v.removeEventListener('pause', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [lyricsOpen, customBg, bgKind, showInterfaceBg])

  const viewKey =
    source === 'library' && libraryFocus
      ? `lib-${libraryFocus.kind}-${'provider' in libraryFocus ? (libraryFocus.provider ?? 'all') : 'local'}`
      : source === 'playlist'
        ? `pl-${selectedPlaylistId}`
        : source === 'artist'
          ? `ar-${selectedArtistId}`
          : source === 'album'
            ? `al-${selectedAlbumId}`
            : source === 'mix'
              ? `mix-${selectedMixId}`
              : source === 'info'
                ? `in-${infoService}`
                : source

  // Classic iOS navigation controller push / pop transitions:
  // State is adjusted synchronously during render when `viewKey` changes so there is
  // zero 1-frame flash before the animation starts, and the departing screen keeps its
  // exact React key & scroll position in slot[0] while sliding away.
  type PageSlot = { key: string; source: Source; role: 'idle' | 'entering' | 'leaving'; dir: 'push' | 'pop'; seq: number }
  const transSeqRef = useRef(0)
  const [pageSlots, setPageSlots] = useState<PageSlot[]>(() => [
    { key: viewKey, source, role: 'idle', dir: 'push', seq: 0 }
  ])
  const currentSlot = pageSlots.find((s) => s.role !== 'leaving') ?? pageSlots[pageSlots.length - 1]
  if (currentSlot.key !== viewKey) {
    transSeqRef.current += 1
    const seq = transSeqRef.current
    const dir = usePlayer.getState().navDirection
    setPageSlots([
      { key: currentSlot.key, source: currentSlot.source, role: 'leaving', dir, seq },
      { key: viewKey, source, role: 'entering', dir, seq }
    ])
  }

  const finishTransition = (seq: number): void => {
    setPageSlots((prev) => {
      const entering = prev.find((s) => s.role === 'entering' && s.seq === seq)
      if (!entering) return prev
      return [{ key: entering.key, source: entering.source, role: 'idle', dir: entering.dir, seq }]
    })
  }

  const activeTransitionSeq = pageSlots.find((s) => s.role === 'entering')?.seq ?? null
  useEffect(() => {
    if (activeTransitionSeq === null) return
    const timer = setTimeout(() => finishTransition(activeTransitionSeq), 460)
    return () => clearTimeout(timer)
  }, [activeTransitionSeq])

  const overlayOpen = useSyncExternalStore(subscribeMobileChrome, hasMobileOverlay)

  const chromeHidden =
    !splashDone ||
    lyricsOpen ||
    eqOpen ||
    radioSetupOpen ||
    framingOpen ||
    altSourceOpen ||
    overlayOpen

  const renderPageContent = (s: Source): JSX.Element =>
    s === 'home' ? (
      <MobileHomePage />
    ) : s === 'explore' ? (
      <ExplorePage />
    ) : s === 'activity' ? (
      <ActivityPage />
    ) : s === 'artist' ? (
      <ArtistPage />
    ) : s === 'album' ? (
      <AlbumPage />
    ) : s === 'mix' ? (
      <MixPage />
    ) : s === 'wave' ? (
      <WavePage />
    ) : s === 'info' ? (
      <InfoPage />
    ) : s === 'profile' ? (
      <ProfilePage />
    ) : s === 'comments' ? (
      <CommentsPage />
    ) : s === 'library' ? (
      <MobileLibraryPage />
    ) : (
      <TrackList />
    )

  const page = (
    <div className="m-page-stage">
      {pageSlots.map((slot) => {
        const animClass =
          slot.role === 'entering'
            ? slot.dir === 'pop'
              ? 'm-page-pop-in'
              : 'm-page-push-in'
            : slot.role === 'leaving'
              ? slot.dir === 'pop'
                ? 'm-page-pop-out'
                : 'm-page-push-out'
              : ''
        return (
          <div
            key={slot.key}
            className={`m-page-layer ${animClass}`}
            aria-hidden={slot.role === 'leaving' ? true : undefined}
            onAnimationEnd={(e) => {
              if (
                slot.role === 'entering' &&
                e.target === e.currentTarget &&
                (e.animationName === 'mPushIn' || e.animationName === 'mPopIn')
              ) {
                finishTransition(slot.seq)
              }
            }}
          >
            <MobileSlotActiveContext.Provider value={slot.role !== 'leaving'}>
              <CustomScroll>{renderPageContent(slot.source)}</CustomScroll>
            </MobileSlotActiveContext.Provider>
          </div>
        )
      })}
    </div>
  )

  return (
    <div className={`app ${showInterfaceBg ? 'has-bg' : ''}`}>
      <DynamicCoverGlow />
      {showInterfaceBg && (
        <div className="app-bg">
          {bgKind === 'video' ? (
            <video
              ref={bgVideoRef}
              src={customBg!}
              autoPlay
              loop
              muted
              playsInline
              style={{
                objectPosition: `${bgPosX}% ${bgPosY}%`,
                transformOrigin: `${bgPosX}% ${bgPosY}%`,
                // Keeps `.app-bg video`'s compositor promotion (see styles.css).
                transform: `scale(${bgZoom}) translateZ(0)`
              }}
            />
          ) : (
            <img
              src={customBg!}
              alt=""
              style={{
                objectPosition: `${bgPosX}% ${bgPosY}%`,
                transformOrigin: `${bgPosX}% ${bgPosY}%`,
                transform: `scale(${bgZoom})`
              }}
            />
          )}
          <div className="app-bg-scrim" />
        </div>
      )}

      <div className="app-body">
        <main className="content">
          {error && (
            <div className="error-banner" onClick={() => usePlayer.setState({ error: null })}>
              {error}
            </div>
          )}
          {page}
        </main>
      </div>

      {/* Root-level chrome: `.app > .app-body` is a z-index:1 stacking context,
          so anything that must paint over the page (capsule 30, tabs 31, page
          chrome 35, fullscreen player 40, modals 60) has to be a sibling of it. */}
      <MobilePageChrome chromeHidden={chromeHidden || settingsOpen} />
      {settingsOpen && <Settings />}
      <PlayerDock chromeHidden={chromeHidden} />
      <BottomTabs chromeHidden={chromeHidden} />

      {lyricsOpen && <MobileFullPlayer />}
      {/* After Settings on purpose: it is opened FROM Settings, and with both being
          full-bleed sheets at z-index 60 the later sibling is the one on top. */}
      {eqOpen && <Equalizer />}
      {radioSetupOpen && <RadioSetup />}
      {framingOpen && <BgFraming />}
      <UnavailableTrackModal />
      {/* Paste-a-token sign-in: driven imperatively by the shim's scLogin /
          ymLogin, so it renders nothing until a connect button asks. */}
      <TokenSheet />
      {!splashDone && <Splash onDone={() => setSplashDone(true)} />}
    </div>
  )
}
