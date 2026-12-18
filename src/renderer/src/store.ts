import { create } from 'zustand'
import type { Album, Artist, Playlist, ProviderId, SpotifyStreamSource, Track } from '@shared/types'
import type { PlaybackCallbacks, PlaybackHandle } from './providers/types'
import { getProvider } from './providers/registry'
import { setSpotifyStreamMode } from './providers/spotify'
import { getTrackArtists } from './artists'
import {
  coverOf,
  isSpotifyCdnDegraded,
  isSpotifyCdnUrl,
  lookupTrackCoverFallback,
  probeSpotifyCdn
} from './cover'
import {
  clearAllPreloadedLyricsCache,
  fetchAndCacheArtist,
  getCachedArtistById,
  getCachedArtistByName,
  preloadTrackContext,
  resolveAndCacheArtistByName
} from './preloadCache'
import { makeupGainDb, DEFAULT_TARGET_LUFS } from '@shared/loudness'
import {
  clearCoverCache as clearStoredCoverCache,
  getCoverCacheScope,
  setCoverCacheScopePref,
  setLibraryCoverUrls,
  warmCoverCache,
  type CoverCacheScope
} from './coverCache'
import { upgradeCoverUrl } from './cover'
import {
  arrangeRadio,
  gatherCandidates,
  inScope,
  parseRadioConfig,
  rememberSeen,
  resetSeen,
  resolveSeeds,
  selectRadioTracks,
  DEFAULT_RADIO_CONFIG,
  type RadioConfig
} from './radio'
import {
  setLevelerConfig,
  resetLeveler,
  getTrebleBoost,
  setTrebleBoost as setEqTrebleBoost,
  getEffectiveEqState,
  onEqChange,
  setExternalLevelSource,
  setSpeedToneSmoothing,
  type LevelerStrength
} from './audio/analyser'
import { normalizeSpeed } from './providers/speedControl'
import {
  buildLikesBundle,
  likesBundleFilename,
  mergeLikes,
  parseLikesBundle,
  type LikesParseError
} from '@shared/sync'

/** Outcome of writing the likes-sync file (Settings shows it on the button). */
export interface LikesExportResult {
  status: 'ok' | 'cancelled' | 'failed' | 'empty'
  /** Likes written. */
  count: number
  /** Local-file likes left out — they mean nothing on another device. */
  skipped: number
  /** Where it landed (a path on desktop, a device directory on mobile). */
  path?: string
}

/** Outcome of reading a likes-sync file back. */
export interface LikesImportResult {
  status: 'ok' | 'cancelled' | 'failed' | LikesParseError
  /** Likes that were not already here. */
  added: number
  /** Size of the resulting list. */
  total: number
}

export type RepeatMode = 'off' | 'all' | 'one'
/** Where the custom background image is applied. */
export type BgScope = 'global' | 'interface' | 'fullscreen'
/** Per-track karaoke/fullscreen background (local image or video file). */
export type KaraokeBg = { type: 'image'; url: string } | { type: 'video'; url: string }
export type Source =
  | 'home'
  | 'explore'
  | 'activity'
  | 'library'
  | 'local'
  | 'likes'
  | 'playlist'
  | 'recent'
  | 'offline'
  | 'comments'
  | 'info'
  | 'artist'
  | 'album'
  | 'mix'
  | 'wave'
  | 'profile'

export type LibraryFocus =
  | { kind: 'likes'; provider?: ProviderId }
  | { kind: 'playlists'; provider?: ProviderId }
  | { kind: 'offline'; provider?: ProviderId }
  | { kind: 'local' }
export type WindowScaleMode = 'auto' | '100' | '90' | '85' | '80' | '75'
export type InfoService = 'soundcloud' | 'yandex' | 'youtube' | 'spotify'
export type SearchSource = 'soundcloud' | 'yandex' | 'youtube' | 'spotify'
export type PlayedTrack = Track & { playedAt: number; playCountLocal?: number }
export interface Mix {
  id: string
  title: string
  subtitle: string
  cover?: string
  tracks: Track[]
}

/**
 * One visited place, held as the ARGUMENT its opener takes rather than as a state
 * snapshot: going back re-runs `openArtist`/`openAlbum`/… , which re-fetches the
 * page. That costs a request, but it is the same path the UI already uses, so
 * there is no second way to build a page that could drift from the first.
 */
export type NavEntry =
  | { kind: 'source'; source: Source }
  | { kind: 'library'; focus: LibraryFocus | null }
  | { kind: 'playlist'; id: string }
  | { kind: 'info'; service: InfoService }
  | { kind: 'artist'; artist: Artist }
  | { kind: 'album'; album: Album }
  | { kind: 'mix'; mix: Mix }

export type SpotifyConvertTarget = Exclude<SpotifyStreamSource, 'spotify'>
export type SpotifyConvertMode = 'link' | 'offline'

export interface SpotifyConvertOptions {
  scope: 'likes' | string
  scopeTracks?: Track[]
  target: SpotifyConvertTarget
  mode: SpotifyConvertMode
  skipLinked: boolean
  createPlaylist: boolean
  playlistName: string
}

export interface SpotifyConversionState {
  running: boolean
  cancelled: boolean
  total: number
  done: number
  linked: number
  downloaded: number
  alreadyLinked: number
  skipped: Track[]
  createdPlaylistId: string | null
  createdPlaylistName: string | null
  error: string | null
}

const INITIAL_SP_CONVERSION: SpotifyConversionState = {
  running: false,
  cancelled: false,
  total: 0,
  done: 0,
  linked: 0,
  downloaded: 0,
  alreadyLinked: 0,
  skipped: [],
  createdPlaylistId: null,
  createdPlaylistName: null,
  error: null
}

interface PlayerState {
  // navigation
  source: Source
  selectedPlaylistId: string | null
  infoService: InfoService
  /** Places behind the current one, oldest first. Session-only (not persisted). */
  navBack: NavEntry[]
  /** Direction of the latest navigation transition for mobile slide animations. */
  navDirection: 'push' | 'pop'

  // library
  tracks: Track[]
  folders: string[]
  loading: boolean
  error: string | null

  // likes
  likes: Track[]

  // offline cache (set of track ids available offline) + in-flight downloads
  offlineIds: string[]
  offlineTracks: Track[]
  downloading: string[]
  altSourcePickerTrack: Track | null
  openAltSourcePicker: (track: Track | null) => void
  setTrackAltSource: (track: Track, altSource: Track | null) => Promise<void>
  spConversion: SpotifyConversionState
  startSpotifyConversion: (opts: SpotifyConvertOptions) => Promise<void>
  cancelSpotifyConversion: () => void
  clearSpotifyConversionReport: () => void
  clearAltSources: (
    scope:
      | { kind: 'all' }
      | { kind: 'likes' }
      | { kind: 'playlist'; playlistId: string }
      | { kind: 'trackIds'; trackIds: string[] }
  ) => Promise<void>
  importSpotifyPlaylistByUrl: (urlOrId: string) => Promise<Playlist | null>

  // recently played (most-recent first), with play timestamps
  recentlyPlayed: PlayedTrack[]
  // total seconds actually listened (accumulated from real playback progress,
  // not track durations) — drives the "listening time" stat
  listenedSec: number

  // playlists & library drill-down
  playlists: Playlist[]
  libraryFocus: LibraryFocus | null

  // track search (provider chosen via searchSource)
  searchSource: SearchSource
  // Smart availability: which backends are reachable for THIS user. SoundCloud
  // is RKN-blocked in RU without a VPN → the app auto-picks a working source and
  // falls back on stream failure, instead of asking the user to choose.
  scReachable: boolean
  ymReachable: boolean
  ytmReachable: boolean
  spReachable: boolean
  availabilityChecked: boolean
  autoSource: boolean
  spotifyStreamSource: SpotifyStreamSource
  searchQuery: string
  searchResults: Track[]
  searchArtists: Artist[]
  searchAlbums: Album[]
  searchLoading: boolean

  // global search history (most-recent first)
  searchHistory: string[]

  // artist page
  selectedArtist: Artist | null
  artistTracks: Track[]
  artistSimilar: Artist[]
  artistAlbums: Album[]
  artistLoading: boolean
  // album page
  selectedAlbum: Album | null
  albumTracks: Track[]
  albumLoading: boolean

  // daily mixes
  mixes: Mix[]
  mixesLoading: boolean
  mixesReal: boolean
  mixSource: 'sc' | 'generated'
  selectedMix: Mix | null
  myWave: Mix | null
  /** true while the queue is an endless rotor radio (keeps fetching more). */
  waveActive: boolean
  /** rotor station id backing the active wave (`user:onyourwave`, `artist:<id>`,
   *  `track:<id>`) — drives top-up + feedback. null when not on a Yandex station. */
  waveStationId: string | null

  // personal radio (our own, built from likes — see radio.ts)
  /** null until the user has been through the setup sheet. */
  radioConfig: RadioConfig | null
  radioSetupOpen: boolean
  /** true while the queue is our endless personal radio. */
  radioActive: boolean
  radioLoading: boolean

  // soundcloud account
  scAuth: Artist | null
  scConnecting: boolean
  scLikes: Track[]

  // O(1) membership for "is this track liked" (app likes ∪ SoundCloud likes)
  likedIds: Set<string>

  // yandex music account
  ymAuth: Artist | null
  ymConnecting: boolean

  // youtube music account (optional — resolves anti-bot stream checks)
  ytmAuth: Artist | null
  ytmConnecting: boolean

  // spotify account
  spAuth: Artist | null
  spConnecting: boolean

  // local profile (overrides SoundCloud identity when set)
  profileName: string
  profileAvatar: string | null

  // lyrics panel
  lyricsOpen: boolean

  // right panel visibility
  rightOpen: boolean

  // settings modal
  settingsOpen: boolean

  // equalizer panel
  eqOpen: boolean

  // appearance
  theme: string
  dynamicAccent: string
  skin: string
  // Visual is orthogonal to skin: 'default' keeps each skin's normal look,
  // 'universal' swaps the home surface for the bento dashboard + shows count
  // badges on the collapsed sidebar. Chrome (player, layout) stays per-skin.
  visual: string
  // Graphics quality preset: standard | balanced | optimized | performance.
  // Higher tiers progressively shed GPU-heavy effects (glass blur, grain,
  // infinite animations, visualizer rAF). standard = unchanged current look.
  graphics: string
  // Frame-rate cap for the in-app visualizer/animations. 15–120; 120 = uncapped.
  fpsLimit: number
  disableVisualizers: boolean
  borderless: boolean
  coverCacheScope: CoverCacheScope
  customAccent: string
  customBg: string | null
  // Whether the global custom background is a still image or a video (mp4/webm…).
  // Karaoke already renders video backgrounds; this lets the global one do the same.
  bgKind: 'image' | 'video'
  // Per-track cover overrides (trackId → media:// url). Falls back to the
  // provider artwork when absent. Reset removes the override.
  customCovers: Record<string, string>
  // Per-tab/playlist header-art overrides (tabKey → media:// url). Falls back to
  // the first track's artwork when absent. Key = source name for system tabs
  // ('likes'|'recent'|'local'|'offline'), or the playlist id for user playlists.
  customTabCovers: Record<string, string>
  // Comment borrowing for tracks that can't have native comments (Yandex/local):
  // maps such a track's id → a chosen SoundCloud track id (bare, no `sc:` prefix)
  // whose comment stream is shown in their stead. Persisted, reset per-track.
  scCommentLinks: Record<string, string>
  // Per-track karaoke/fullscreen background (independent of the global bg).
  // image/video are media:// urls.
  karaokeBgs: Record<string, KaraokeBg>
  // A karaoke/fullscreen background applied to ALL tracks — the fallback used when
  // a track has no per-track entry in `karaokeBgs`. null = none.
  karaokeBgAll: KaraokeBg | null
  // Where a newly-picked karaoke background is applied: only the current track
  // ('track') or every track ('all').
  karaokeBgScope: 'track' | 'all'
  // Client hotkeys: action id → combo string (see keybindings.ts). Empty by
  // default; every binding is added by the user. Persisted as lp.keybindings.
  keybindings: Record<string, string>
  // nextgen floating player bar width, as a percent of the window (45–95).
  playerBarWidth: number
  playerBarHeight: number
  // Phone-only UI scale, as a percent (80–130, default 100). The mobile shell
  // turns it into a viewport-meta width so every CSS px scales at once — a
  // phone's density decides how big the interface reads, and two phones of the
  // same physical size can be a whole step apart. Desktop ignores it.
  uiScale: number
  // custom-background framing (object-position % + zoom scale)
  bgPosX: number
  bgPosY: number
  bgZoom: number
  bgScope: BgScope
  framingOpen: boolean
  // which image the framing modal is editing
  framingTarget: 'bg' | 'avatar'
  // profile-avatar framing (object-position % + zoom scale)
  avPosX: number
  avPosY: number
  avZoom: number
  compact: boolean
  karaokeCrumble: boolean
  sidebarCollapsed: boolean
  // search-results visibility for the "Albums & playlists" section
  showSearchAlbums: boolean
  showSearchPlaylists: boolean
  // whether the SoundCloud "Your Mixes" section shows on the home page
  showHomeMixes: boolean
  // left-sidebar sections (each independently hideable)
  showSidebarMixes: boolean
  showSidebarArtists: boolean
  lyricsSize: 'sm' | 'md' | 'lg'
  lang: 'en' | 'ru'

  // preferences
  resumeSession: boolean
  geniusFallback: boolean
  // Mirror likes out to the track's own service (sc→sc, ym→ym). Opt-in, default
  // off: it writes to the user's real account with the captured session token.
  mirrorLikes: boolean
  launchAtStartup: boolean
  // Chromium GPU compositing. Default on; turning it off (needs restart) is the
  // real lever against a weak GPU being driven every frame. Source of truth is
  // a main-process prefs file; this mirrors it for the toggle UI (loadPrefs).
  hwAccel: boolean
  /** Windowed UI zoom mode: automatic proportional ratio or manual preset (%). */
  windowScaleMode: WindowScaleMode

  // playback
  queue: Track[]
  currentIndex: number // -1 = nothing loaded
  isPlaying: boolean
  positionSec: number
  durationSec: number
  volume: number
  playbackSpeed: number
  repeat: RepeatMode
  shuffle: boolean
  // when the queue runs out, keep playing by appending related tracks
  autopilot: boolean
  autopilotLoading: boolean
  // volume normalization: even out perceived loudness across tracks using
  // per-track metadata (Yandex R128 / local ReplayGain). Target in LUFS.
  normalizeVolume: boolean
  normalizeTargetLufs: number
  /** How hard the leveler works once normalization is on. See audio/leveler.ts. */
  levelerStrength: LevelerStrength
  /** EQ "treble lift" preset, added on top of the user's own bands. */
  trebleBoost: boolean
  // crossfade duration in seconds between adjacent queued tracks (0 = off).
  crossfadeSec: number

  // navigation actions
  setSource: (source: Source) => void
  openLibrary: (focus?: LibraryFocus | null) => void
  /** Reopen the previous place. No-op with an empty history. */
  goBack: () => void
  openPlaylist: (id: string) => void
  openInfo: (service: InfoService) => void

  // playlist actions
  loadPlaylists: () => Promise<void>
  createPlaylist: (name: string, originProvider?: ProviderId, cover?: string) => Promise<Playlist>
  saveServicePlaylist: (
    name: string,
    tracks: Track[],
    originProvider?: ProviderId,
    cover?: string
  ) => Promise<Playlist>
  renamePlaylist: (id: string, name: string) => Promise<void>
  deletePlaylist: (id: string) => Promise<void>
  addToPlaylist: (id: string, track: Track) => Promise<void>
  addAllToPlaylist: (id: string, tracks: Track[]) => Promise<void>
  removeFromPlaylist: (id: string, trackId: string) => Promise<void>

  // queue persistence
  restoreQueue: () => void

  // library actions
  loadLibrary: () => Promise<void>
  addFolder: () => Promise<void>
  removeFolder: (folder: string) => Promise<void>
  rescan: () => Promise<void>

  // track search actions
  runSearch: (query: string) => Promise<void>
  setSearchSource: (source: SearchSource) => void
  // Probe SC/YM reachability at startup and pick a working default source.
  probeAvailability: () => Promise<void>
  // Toggle auto (smart) vs manual source selection.
  setAutoSource: (auto: boolean) => void
  setSpotifyStreamSource: (mode: SpotifyStreamSource) => void
  // Re-resolve a track that failed to play on the other backend and swap it in.
  playFromOtherSource: (track: Track, queueIndex: number) => Promise<void>

  // search history
  pushSearchHistory: (query: string) => void
  clearSearchHistory: () => void

  // artist navigation
  openArtist: (artist: Artist) => Promise<void>
  openArtistByName: (name: string, provider: ProviderId) => Promise<void>
  openArtistFromTrack: (track: Track) => Promise<void>
  openAlbum: (album: Album) => Promise<void>

  // daily mixes
  generateMixes: (force?: boolean) => Promise<void>
  openMix: (mix: Mix) => void
  setMixSource: (mode: 'sc' | 'generated') => Promise<void>

  // soundcloud account
  loadScAuth: () => Promise<void>
  connectSoundCloud: () => Promise<void>
  connectSoundCloudWithToken: (token: string) => Promise<boolean>
  disconnectSoundCloud: () => Promise<void>

  // yandex music account
  loadYmAuth: () => Promise<void>
  connectYandex: () => Promise<void>
  disconnectYandex: () => Promise<void>

  // youtube music account
  loadYtmAuth: () => Promise<void>
  connectYouTube: () => Promise<void>
  disconnectYouTube: () => Promise<void>

  // spotify account
  loadSpAuth: () => Promise<void>
  connectSpotify: () => Promise<void>
  disconnectSpotify: () => Promise<void>

  // import liked tracks from a service into the local likes; returns count added
  importYandexLikes: () => Promise<number>
  importSoundcloudLikes: () => Promise<number>
  importSpotifyLikes: () => Promise<number>
  // remove previously-imported likes of a provider from the global likes; returns count removed
  removeImportedLikes: (provider: 'soundcloud' | 'yandex' | 'spotify') => Promise<number>

  // yandex personal radio ("My Wave")
  loadMyWave: () => Promise<void>
  playMyWave: (startIndex?: number) => void
  // Play a SPECIFIC already-shown wave track (no fresh fetch) — for the orbit
  // covers, where the user expects the cover they clicked to actually play.
  playWaveTrack: (index: number) => void
  // Seeded radio ("Моя волна по треку/артисту"): Yandex rotor stations, or a
  // SoundCloud autopilot station seeded from the track. No-op for local tracks.
  startTrackRadio: (track: Track) => Promise<void>
  startArtistRadio: (track: Track) => Promise<void>
  startArtistRadioById: (artistId: string, provider: Track['providerId'], name: string) => Promise<void>

  // personal radio (own, service-independent — see radio.ts)
  openRadioSetup: () => void
  closeRadioSetup: () => void
  /** Save the config and (optionally) start playing straight away. */
  saveRadioConfig: (cfg: RadioConfig, play?: boolean) => Promise<void>
  startPersonalRadio: () => Promise<void>

  // profile
  setProfileName: (name: string) => void
  pickProfileAvatar: () => Promise<void>
  clearProfileAvatar: () => void

  // lyrics
  toggleLyrics: () => void

  // panels
  toggleRightPanel: () => void
  setSettingsOpen: (open: boolean) => void
  setEqOpen: (open: boolean) => void

  // appearance
  setTheme: (theme: string) => void
  setSkin: (skin: string) => void
  setVisual: (visual: string) => void
  setGraphics: (g: string) => void
  setFpsLimit: (n: number) => void
  setDisableVisualizers: (v: boolean) => void
  setBorderless: (v: boolean) => void
  setCoverCacheScope: (scope: CoverCacheScope) => void
  clearCoverCache: () => Promise<void>
  setCustomAccent: (hex: string) => void
  pickBackground: () => Promise<void>
  pickBackgroundVideo: () => Promise<void>
  clearBackground: () => void
  setTrackCover: (trackId: string) => Promise<void>
  resetTrackCover: (trackId: string) => void
  setTabCover: (tabKey: string) => Promise<void>
  resetTabCover: (tabKey: string) => void
  linkScComments: (trackId: string, scTrackId: string) => void
  unlinkScComments: (trackId: string) => void
  setKaraokeImage: (trackId: string) => Promise<void>
  setKaraokeVideoFile: (trackId: string) => Promise<void>
  resetKaraokeBg: (trackId: string) => void
  resetKaraokeBgAll: () => void
  setKaraokeBgScope: (scope: 'track' | 'all') => void
  setPlayerBarWidth: (pct: number) => void
  setPlayerBarHeight: (pct: number) => void
  setUiScale: (pct: number) => void
  setBgFraming: (f: Partial<{ x: number; y: number; zoom: number }>) => void
  setBgScope: (scope: BgScope) => void
  openFraming: () => void
  closeFraming: () => void
  setAvatarFraming: (f: Partial<{ x: number; y: number; zoom: number }>) => void
  openAvatarFraming: () => void
  setCompact: (v: boolean) => void
  setKaraokeCrumble: (v: boolean) => void
  toggleSidebar: () => void
  setShowSearchAlbums: (v: boolean) => void
  setShowSearchPlaylists: (v: boolean) => void
  setShowHomeMixes: (v: boolean) => void
  setShowSidebarMixes: (v: boolean) => void
  setShowSidebarArtists: (v: boolean) => void
  setLyricsSize: (v: 'sm' | 'md' | 'lg') => void
  setLang: (v: 'en' | 'ru') => void
  setKeybinding: (actionId: string, combo: string) => void
  clearKeybinding: (actionId: string) => void

  // preferences
  setResumeSession: (v: boolean) => void
  setGeniusFallback: (v: boolean) => void
  setMirrorLikes: (v: boolean) => void
  setLaunchAtStartup: (v: boolean) => Promise<void>
  setHwAccel: (v: boolean) => Promise<void>
  setWindowScaleMode: (mode: WindowScaleMode) => void
  loadPrefs: () => Promise<void>
  clearLyricsCache: () => Promise<void>
  clearMixesCache: () => Promise<void>

  // likes actions
  loadLikes: () => Promise<void>
  toggleLike: (track: Track) => Promise<void>
  exportLikesToServices: (
    provider: 'soundcloud' | 'yandex' | 'spotify',
    onProgress?: (done: number, total: number) => void
  ) => Promise<number>
  // Cross-platform likes sync through our own JSON file (shared/sync.ts): the
  // desktop and the phone have no server between them, so the file IS the
  // transport. Export writes every portable like in order; import merges a file
  // back, imported order first.
  exportLikesFile: () => Promise<LikesExportResult>
  importLikesFile: () => Promise<LikesImportResult>

  // offline actions
  loadOffline: () => Promise<void>
  downloadTrack: (track: Track) => Promise<void>
  downloadAll: (tracks: Track[]) => Promise<void>
  removeOffline: (trackId: string) => Promise<void>

  // playback actions
  playQueue: (tracks: Track[], startIndex: number) => void
  enqueue: (tracks: Track[]) => void
  togglePlay: () => void
  next: () => void
  prev: () => void
  jumpTo: (index: number) => void
  clearUpcoming: () => void
  reorderQueue: (from: number, to: number) => void
  removeFromQueue: (index: number) => void
  seek: (sec: number) => void
  setVolume: (v: number) => void
  setPlaybackSpeed: (speed: number) => void
  stepPlaybackSpeed: (delta: number) => void
  cycleRepeat: () => void
  toggleShuffle: () => void
  toggleAutopilot: () => void
  setNormalizeVolume: (v: boolean) => void
  setNormalizeTargetLufs: (n: number) => void
  setLevelerStrength: (s: LevelerStrength) => void
  setTrebleBoost: (v: boolean) => void
  setCrossfadeSec: (n: number) => void
}

// The live playback handle lives outside React state — it's an imperative
// resource, not render data.
let handle: PlaybackHandle | null = null

// Crossfade plumbing. During a transition two handles are live: `handle` (the
// outgoing, still "active") and `incoming` (fading in). Each handle is tagged
// with a token; only the one whose token equals `activeToken` drives shared
// state, so the incoming handle's callbacks stay inert until it's promoted.
let incoming: PlaybackHandle | null = null
let tokenSeq = 0
let activeToken = 0
let incomingToken = 0
let crossfading = false
let crossfadeTimer: ReturnType<typeof setTimeout> | null = null
let crossfadeTargetIndex = -1
/**
 * Seconds the NEXT handle should fade in over, once it actually starts producing
 * sound. Set by loadIndex, consumed by the first position tick — see onTime.
 */
let pendingFadeIn = 0
/** The same, for the incoming handle of an overlapping crossfade. */
let pendingIncomingFadeIn = 0
/**
 * A sequential (no-overlap) transition waiting to hand over: which queue index to
 * load, over how long to fade the new track in, and the position at which the
 * outgoing track runs out. See startSequentialFade.
 */
let sequentialPending: { index: number; dur: number; at: number } | null = null

// Real-listening-time accounting. `lastTickPos` is the previous reported play
// position for the current track; positive deltas under 2s are summed into the
// listenedSec accumulator (seeks/track-changes jump more and are ignored). Reset
// to 0 whenever a new track loads. Persist is throttled to avoid hammering disk.
let lastTickPos = 0
let lastListenPersist = 0
// Throttle now-playing file publishing to ~1s (position ticks fire far more often).
let lastNpPublish = 0

// Synchronous map of trackId -> local media:// URL for offline-cached tracks, so
// loadIndex can swap a streamed SoundCloud track for its downloaded file without
// an async hop mid-playback. Populated by loadOffline().
const offlineUrls = new Map<string, string>()

// Tracks we've already tried to re-source on the other backend after a play
// failure — prevents an infinite SC↔YM bounce if neither can play a track.
const triedCrossSourceFallback = new Set<string>()

/**
 * Default search source for a fresh install: Russian-language systems default
 * to Yandex Music (works without a VPN in RU; SoundCloud is RKN-blocked), all
 * others to SoundCloud. Once the user (or the smart probe) picks a source it's
 * persisted, so this only decides the very first run.
 */
const initialSearchSource = (): SearchSource => {
  const saved = localStorage.getItem('lp.searchSource')
  if (saved === 'yandex' || saved === 'soundcloud' || saved === 'youtube' || saved === 'spotify') return saved
  const langs = [navigator.language, ...(navigator.languages || [])].filter(Boolean)
  const isRu = langs.some((l) => l.toLowerCase().startsWith('ru'))
  return isRu ? 'yandex' : 'soundcloud'
}

const VOLUME_KEY = 'lp.volume'
const initialVolume = (() => {
  const v = Number(localStorage.getItem(VOLUME_KEY))
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.8
})()

const SPEED_KEY = 'lp.playbackSpeed'
const initialPlaybackSpeed = (() => {
  const raw = localStorage.getItem(SPEED_KEY)
  if (!raw) return 1
  const v = Number(raw)
  return Number.isFinite(v) && v > 0 ? normalizeSpeed(v) : 1
})()

const RECENT_KEY = 'lp.recent'
const RECENT_MAX = 80
const initialRecent: PlayedTrack[] = (() => {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const parsed = raw ? (JSON.parse(raw) as PlayedTrack[]) : []
    if (!Array.isArray(parsed)) return []
    return parsed.map((t) => ({ ...t, playedAt: t.playedAt ?? 0 }))
  } catch {
    return []
  }
})()

const QUEUE_KEY = 'lp.queue'
// Set while a restored session is being loaded, cleared once the app is still
// alive a few seconds later. Finding it set at startup means loading that track
// took the app down — see restoreQueue.
const RESTORE_KEY = 'lp.restoring'
const RESTORE_SAFE_MS = 8000

const SEARCH_HISTORY_KEY = 'lp.searchHistory'
const SEARCH_HISTORY_MAX = 8
const initialSearchHistory: string[] = (() => {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY)
    const parsed = raw ? (JSON.parse(raw) as string[]) : []
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string') : []
  } catch {
    return []
  }
})()

/** Read a numeric localStorage value, falling back when absent/NaN (0 stays valid). */
const readNum = (key: string, def: number): number => {
  const raw = localStorage.getItem(key)
  if (raw === null) return def
  const v = Number(raw)
  return Number.isFinite(v) ? v : def
}

function initialLevelerStrength(): LevelerStrength {
  const raw = localStorage.getItem('lp.levelerStrength')
  return raw === 'light' || raw === 'strong' ? raw : 'medium'
}

export const usePlayer = create<PlayerState>((set, get) => {
  function persistQueue(): void {
    const { queue, currentIndex } = get()
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify({ queue, currentIndex }))
    } catch {
      /* storage full / unavailable — non-fatal */
    }
  }

  function setKaraokeBg(trackId: string, bg: KaraokeBg): void {
    const next = { ...get().karaokeBgs, [trackId]: bg }
    set({ karaokeBgs: next })
    try {
      localStorage.setItem('lp.karaokeBgs', JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }

  function setKaraokeBgAll(bg: KaraokeBg): void {
    set({ karaokeBgAll: bg })
    try {
      localStorage.setItem('lp.karaokeBgAll', JSON.stringify(bg))
    } catch {
      /* ignore */
    }
  }

  // Route a freshly-picked karaoke background to the current scope: the single
  // track, or the shared all-tracks slot.
  function applyKaraokeBg(trackId: string, bg: KaraokeBg): void {
    if (get().karaokeBgScope === 'all') setKaraokeBgAll(bg)
    else setKaraokeBg(trackId, bg)
  }

  /** Push the current track + play state to Discord (no-op when RPC is off). */
  function updatePresence(): void {
    try {
      const { queue, currentIndex, isPlaying, positionSec, durationSec } = get()
      const track = currentIndex >= 0 ? queue[currentIndex] : undefined
      if (!track) {
        window.api.discordUpdate(null)
        window.api.nowPlayingUpdate(null)
        return
      }
      window.api.discordUpdate({
        title: track.title,
        artist: track.artist,
        album: track.album,
        // Only http(s) covers work as a Discord image (SoundCloud artwork);
        // local files have data: URLs which Discord can't load.
        artwork: track.artwork && /^https?:\/\//.test(track.artwork) ? track.artwork : undefined,
        startedAt: Date.now() - Math.round(positionSec * 1000),
        playing: isPlaying
      })
    } catch {
      /* ignore */
    }
    publishNowPlaying()
  }

  /**
   * Mirror now-playing to ~/.latency (via main) for external readers like the Rockstar Minecraft
   * client's MusicInfo HUD. Cheap enough to call on every position tick — main only rewrites the
   * tiny JSON and re-encodes the cover when the artwork actually changes.
   */
  function publishNowPlaying(): void {
    try {
      const { queue, currentIndex, isPlaying, positionSec, durationSec } = get()
      const track = currentIndex >= 0 ? queue[currentIndex] : undefined
      if (!track) {
        window.api.nowPlayingUpdate(null)
        return
      }
      window.api.nowPlayingUpdate({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: track.artwork,
        positionSec,
        durationSec,
        playing: isPlaying,
        playbackRate: get().playbackSpeed || 1
      })
    } catch {
      /* ignore */
    }
  }

  /**
   * Mirror the current track + play state to the OS media controls. Chromium maps
   * navigator.mediaSession onto the Windows System Media Transport Controls
   * (SMTC), so this is what fills the system media overlay with cover/title/
   * artist/progress — without it Windows shows "unknown application".
   */
  // On iOS (Capacitor WKWebView) a native bridge owns the lock screen
  // (MPRemoteCommandCenter / MPNowPlayingInfoCenter). Driving navigator.mediaSession
  // from here fights it — it re-introduces the ±10s skip buttons and can leave the
  // OS unsure which session is "now playing". Leave the whole web media session to
  // the native bridge on iOS. (Desktop Electron has no window.Capacitor → unaffected.)
  function osMediaSessionOwnedByNative(): boolean {
    const cap = (window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string }
    }).Capacitor
    return !!(cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios')
  }

  let smtcKeepAliveEl: HTMLAudioElement | null = null
  let smtcSilentUrl: string | null = null
  function ensureSmtcKeepAlive(): HTMLAudioElement | null {
    if (typeof document === 'undefined' || document.documentElement.classList.contains('m')) {
      return null
    }
    if (typeof window.api?.spWebPlayTrack !== 'function') return null
    if (!smtcKeepAliveEl) {
      if (!smtcSilentUrl) {
        const sampleRate = 8000
        const dataBytes = sampleRate * 2
        const buf = new ArrayBuffer(44 + dataBytes)
        const v = new DataView(buf)
        const str = (off: number, s: string): void => {
          for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i))
        }
        str(0, 'RIFF')
        v.setUint32(4, 36 + dataBytes, true)
        str(8, 'WAVE')
        str(12, 'fmt ')
        v.setUint32(16, 16, true)
        v.setUint16(20, 1, true)
        v.setUint16(22, 1, true)
        v.setUint32(24, sampleRate, true)
        v.setUint32(28, sampleRate * 2, true)
        v.setUint16(32, 2, true)
        v.setUint16(34, 16, true)
        str(36, 'data')
        v.setUint32(40, dataBytes, true)
        smtcSilentUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
      }
      const el = new Audio(smtcSilentUrl)
      el.loop = true
      el.volume = 0.01
      el.muted = false
      smtcKeepAliveEl = el
    }
    return smtcKeepAliveEl
  }

  function syncSmtcKeepAlive(hasTrack: boolean, playing: boolean): void {
    const needsExternalFocus = Boolean(hasTrack && handle?.externalAudio)
    if (!needsExternalFocus) {
      if (smtcKeepAliveEl && !smtcKeepAliveEl.paused) smtcKeepAliveEl.pause()
      return
    }
    const el = ensureSmtcKeepAlive()
    if (!el) return
    if (playing) {
      if (el.paused) void el.play().catch(() => {})
    } else if (!el.paused) {
      el.pause()
    }
  }

  let lastSmtcFallbackTrackId = ''
  function updateMediaSession(): void {
    if (osMediaSessionOwnedByNative()) return
    if (!('mediaSession' in navigator)) return
    try {
      const { queue, currentIndex, isPlaying, positionSec, durationSec, customCovers } = get()
      const ms = navigator.mediaSession
      const track = currentIndex >= 0 ? queue[currentIndex] : undefined
      if (!track) {
        syncSmtcKeepAlive(false, false)
        ms.metadata = null
        ms.playbackState = 'none'
        return
      }
      syncSmtcKeepAlive(true, isPlaying)
      const art = coverOf(track, customCovers) || track.artwork
      ms.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || '',
        album: track.album || '',
        // http(s) covers and local data: URLs both work for SMTC artwork.
        artwork: art ? [{ src: art, sizes: '512x512' }] : []
      })
      if (
        track.providerId === 'spotify' &&
        !customCovers[track.id] &&
        isSpotifyCdnUrl(art) &&
        lastSmtcFallbackTrackId !== track.id
      ) {
        lastSmtcFallbackTrackId = track.id
        const targetId = track.id
        const triggerFallback = (): void => {
          void lookupTrackCoverFallback(track).then((ymUrl) => {
            if (!ymUrl) return
            const cur = get().queue[get().currentIndex]
            if (!cur || cur.id !== targetId) return
            updateMediaSession()
          })
        }
        if (isSpotifyCdnDegraded()) triggerFallback()
        else void probeSpotifyCdn().then((ok) => { if (!ok) triggerFallback() })
      }
      ms.playbackState = isPlaying ? 'playing' : 'paused'
      syncMediaSessionPosition()
    } catch {
      /* MediaSession unsupported — ignore */
    }
  }

  function syncMediaSessionPosition(): void {
    if (osMediaSessionOwnedByNative()) return
    if (!('mediaSession' in navigator)) return
    const { durationSec, positionSec, playbackSpeed } = get()
    if (durationSec > 0 && Number.isFinite(durationSec)) {
      try {
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          position: Math.max(0, Math.min(positionSec, durationSec)),
          playbackRate: playbackSpeed || 1
        })
      } catch {
        /* position can briefly exceed duration during a track swap — ignore */
      }
    }
  }

  /**
   * Wire the OS media buttons (play/pause/next/prev/seek) to the player controls.
   * Registered once at startup; each handler reads the latest controls via get().
   */
  function bindMediaSessionHandlers(): void {
    if (osMediaSessionOwnedByNative()) return
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const on = (action: MediaSessionAction, fn: MediaSessionActionHandler): void => {
      try {
        ms.setActionHandler(action, fn)
      } catch {
        /* action unsupported by this Chromium build — ignore */
      }
    }
    on('play', () => {
      if (!get().isPlaying) get().togglePlay()
    })
    on('pause', () => {
      if (get().isPlaying) get().togglePlay()
    })
    on('previoustrack', () => get().prev())
    on('nexttrack', () => get().next())
    on('seekto', (d) => {
      if (d.seekTime != null) get().seek(d.seekTime)
    })
    on('seekbackward', (d) => {
      get().seek(Math.max(0, get().positionSec - (d.seekOffset ?? 10)))
    })
    on('seekforward', (d) => {
      get().seek(Math.min(get().durationSec, get().positionSec + (d.seekOffset ?? 10)))
    })
    window.api?.onSmtcAction?.((action, arg) => {
      const s = get()
      if (action === 'play') {
        if (!s.isPlaying) s.togglePlay()
      } else if (action === 'pause') {
        if (s.isPlaying) s.togglePlay()
      } else if (action === 'previoustrack') {
        s.prev()
      } else if (action === 'nexttrack') {
        s.next()
      } else if (action === 'seekto' && typeof arg === 'number') {
        s.seek(arg)
      } else if (action === 'seekbackward') {
        s.seek(Math.max(0, s.positionSec - (arg ?? 10)))
      } else if (action === 'seekforward') {
        s.seek(Math.min(s.durationSec, s.positionSec + (arg ?? 10)))
      }
    })
  }

  function recordRecent(track: Track): void {
    const prev = get().recentlyPlayed.find((t) => t.id === track.id)
    const existing = get().recentlyPlayed.filter((t) => t.id !== track.id)
    const playCountLocal = (prev?.playCountLocal ?? (prev ? 1 : 0)) + 1
    const recentlyPlayed = [{ ...track, playedAt: Date.now(), playCountLocal }, ...existing].slice(
      0,
      RECENT_MAX
    )
    set({ recentlyPlayed })
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recentlyPlayed))
    } catch {
      /* non-fatal */
    }
  }

  /**
   * Autopilot: when the queue is exhausted, find tracks related to a recent
   * SoundCloud track, append the fresh ones, and start playing the first of them.
   * No-op (returns false) when there's no SoundCloud seed or nothing new comes back.
   */
  async function extendQueueWithRelated(): Promise<boolean> {
    const { queue } = get()
    if (queue.length === 0) return false
    // Seed from a RANDOM one of the last few SoundCloud tracks rather than always the
    // newest: related-tracks is deterministic, so a fixed seed walks the same path
    // every time and the station starts repeating itself.
    const candidates = [...queue]
      .reverse()
      .filter(
        (t) =>
          (t.providerId === 'soundcloud' && t.id.startsWith('sc:')) ||
          (t.providerId === 'youtube' && t.id.startsWith('yt:'))
      )
      .slice(0, 5)
    const seed = candidates.length
      ? candidates[Math.floor(Math.random() * candidates.length)]
      : undefined
    if (!seed) return false

    set({ autopilotLoading: true })
    try {
      const related =
        seed.providerId === 'youtube'
          ? await window.api.ytmRelated(seed.id.slice(3))
          : await window.api.scRelated(seed.id.slice(3))
      const have = new Set(get().queue.map((t) => t.id))
      const fresh = selectRadioTracks(related, have)
      if (fresh.length === 0) {
        set({ autopilotLoading: false })
        return false
      }
      const arranged = arrangeRadio(fresh)
      rememberSeen(arranged.map((t) => t.id))
      const startIndex = get().queue.length
      set({ queue: [...get().queue, ...arranged], autopilotLoading: false })
      loadIndex(startIndex, true)
      persistQueue()
      return true
    } catch {
      set({ autopilotLoading: false })
      return false
    }
  }

  /**
   * Fetch the next batch of My Wave tracks and append the fresh ones to the queue.
   * Passing the last queued track id makes the rotor return the NEXT tracks rather
   * than the same opening batch. When `playFirstNew` is set it also starts playing
   * the first appended track (used when the queue ran dry); otherwise it's a silent
   * top-up (lookahead prefetch) that leaves the current track alone.
   */
  async function topUpWave(playFirstNew: boolean): Promise<boolean> {
    try {
      const q = get().queue
      const lastId = q.length ? q[q.length - 1].id : undefined
      const stationId = get().waveStationId ?? 'user:onyourwave'
      const wave = await window.api.ymStationWave(stationId, lastId)
      const have = new Set(q.map((t) => t.id))
      const fresh = wave.tracks.filter((t) => !have.has(t.id))
      if (fresh.length === 0) return false
      const startIndex = get().queue.length
      set({ queue: [...get().queue, ...fresh] })
      if (playFirstNew) loadIndex(startIndex, true)
      persistQueue()
      return true
    } catch {
      return false
    }
  }

  /**
   * Start a SoundCloud "station" seeded from a track: build a queue of the track
   * plus its related tracks and turn on autopilot, so it keeps extending from the
   * newest SoundCloud track as it plays. SoundCloud exposes no first-class radio,
   * so this related-seeded autopilot is the closest equivalent.
   *
   * `scRelated` is deterministic — the same track always answers with the same list in
   * the same order — so a station started twice used to be the same station twice. Two
   * things fix that without turning it into a shuffle: the pool is widened by expanding
   * a random one of the neighbours as well, and everything the radio has served lately
   * is skipped (radio.ts owns that memory). The clicked track still plays first.
   */
  async function startScStation(track: Track): Promise<void> {
    const isYt = track.providerId === 'youtube' && track.id.startsWith('yt:')
    const isSc = track.providerId === 'soundcloud' && track.id.startsWith('sc:')
    if (!isSc && !isYt) return
    try {
      const related = isYt
        ? await window.api.ytmRelated(track.id.slice(3))
        : await window.api.scRelated(track.id.slice(3))
      let candidates = related.filter((t) => t.id !== track.id)
      const pickedFirst = selectRadioTracks(candidates, new Set([track.id]))
      const branch = pickedFirst.length ? pickedFirst[Math.floor(Math.random() * pickedFirst.length)] : null
      if (branch && !isYt && branch.id.startsWith('sc:')) {
        try {
          const more = await window.api.scRelated(branch.id.slice(3))
          candidates = [...candidates, ...more]
        } catch {
          /* the first batch is enough */
        }
      }
      const pool = selectRadioTracks(candidates, new Set([track.id]))
      const queue = arrangeRadio(pool, track)
      if (queue.length === 0) return
      rememberSeen(queue.map((t) => t.id))
      set({ queue, waveActive: false, waveStationId: null, radioActive: false, autopilot: true })
      try {
        localStorage.setItem('lp.autopilot', '1')
      } catch {
        /* ignore */
      }
      loadIndex(0, true)
      persistQueue()
    } catch {
      /* best-effort */
    }
  }

  /**
   * Personal radio: gather a batch around a random handful of the configured seeds and
   * either start playing it or append it to what is already queued.
   */
  async function topUpRadio(playFirstNew: boolean): Promise<boolean> {
    const cfg = get().radioConfig
    if (!cfg) return false
    const likes = mergedLikes()
    const seeds = resolveSeeds(cfg, likes)
    if (!seeds.length) return false
    set({ radioLoading: true })
    try {
      const have = new Set(get().queue.map((t) => t.id))
      const pool = await gatherCandidates(seeds, cfg, window.api as never, get().ymAuth != null, {
        excludeIds: have
      })
      if (pool.length === 0) {
        set({ radioLoading: false })
        return false
      }
      const arranged = arrangeRadio(pool)
      rememberSeen(arranged.map((t) => t.id))
      const startIndex = get().queue.length
      set({ queue: [...get().queue, ...arranged], radioLoading: false })
      if (playFirstNew) loadIndex(startIndex, true)
      persistQueue()
      return true
    } catch {
      set({ radioLoading: false })
      return false
    }
  }

  /** Liked tracks from both places, newest first, deduped — the radio's raw material. */
  function mergedLikes(): Track[] {
    const out: Track[] = []
    const seen = new Set<string>()
    for (const t of [...get().likes, ...get().scLikes]) {
      if (t?.id && !seen.has(t.id)) {
        seen.add(t.id)
        out.push(t)
      }
    }
    return out
  }

  const extendQueueWithWave = (): Promise<boolean> => topUpWave(true)

  // Keep at least this many tracks queued ahead while the wave plays, so the
  // next/prev buttons always have a target (an empty look-ahead used to wedge the
  // player). Prefetch is guarded so it never runs twice concurrently.
  const WAVE_LOOKAHEAD = 3
  let wavePrefetching = false
  async function maybePrefetchWave(): Promise<void> {
    if (wavePrefetching || !get().waveActive) return
    const { queue, currentIndex } = get()
    if (queue.length - currentIndex - 1 >= WAVE_LOOKAHEAD) return
    wavePrefetching = true
    try {
      await topUpWave(false)
    } finally {
      wavePrefetching = false
    }
  }

  // Rotor feedback drives My Wave's recommendations — without trackStarted/Finished
  // the station keeps replaying the same opening batch. Best-effort, Yandex-only.
  function reportWaveFinished(): void {
    const { waveActive, currentIndex, queue, positionSec, waveStationId } = get()
    if (!waveActive || currentIndex < 0) return
    const cur = queue[currentIndex]
    if (cur?.providerId === 'yandex') {
      const station = waveStationId ?? 'user:onyourwave'
      window.api.ymWaveFeedback(station, 'trackFinished', cur.id, Math.max(0, Math.round(positionSec)))
    }
  }
  function reportWaveStarted(track: Track): void {
    const { waveActive, waveStationId } = get()
    if (waveActive && track.providerId === 'yandex') {
      window.api.ymWaveFeedback(waveStationId ?? 'user:onyourwave', 'trackStarted', track.id, 0)
    }
  }

  function isTrackUnplayable(t: Track | undefined): boolean {
    return Boolean(t?.unavailable && !t.altSource && !offlineUrls.has(t.id))
  }

  function resolvePlayableTrack(track: Track): Track {
    const cachedUrl = offlineUrls.get(track.id)
    if (
      cachedUrl &&
      (track.providerId === 'soundcloud' ||
        track.providerId === 'yandex' ||
        track.providerId === 'youtube' ||
        track.providerId === 'spotify')
    ) {
      return { ...track, providerId: 'local', uri: cachedUrl }
    }
    if (track.altSource) {
      const altCached = offlineUrls.get(track.altSource.id)
      if (altCached && track.altSource.providerId !== 'local') {
        return { ...track.altSource, providerId: 'local', uri: altCached }
      }
      return track.altSource
    }
    return track
  }

  function findPlayableIndex(queue: Track[], startIdx: number, dir: 1 | -1): number {
    for (let i = startIdx; i >= 0 && i < queue.length; i += dir) {
      if (!isTrackUnplayable(queue[i])) return i
    }
    return -1
  }

  /** Per-track loudness makeup gain (dB), honoring the normalization setting. */
  function normDbFor(track: Track): number {
    const { normalizeVolume, normalizeTargetLufs } = get()
    if (!normalizeVolume) return 0
    return makeupGainDb(track.loudnessLufs, track.peak, normalizeTargetLufs)
  }

  /**
   * Hand the leveler its config. Metadata makeup (above) and this are two halves of
   * one setting: the makeup uses a track's own measured loudness when the service
   * published it, the leveler measures whatever is playing and evens it out — which
   * is the only half that does anything for SoundCloud or an untagged file.
   */
  function pushLeveler(): void {
    const { normalizeVolume, normalizeTargetLufs, levelerStrength } = get()
    setLevelerConfig({
      enabled: normalizeVolume,
      targetLufs: normalizeTargetLufs,
      strength: levelerStrength
    })
  }

  /**
   * Build the playback callbacks for a handle tagged with `token`. Only the
   * handle whose token equals `activeToken` mutates shared state — so a still-
   * fading-in incoming handle stays inert until it's promoted.
   */
  function makeCallbacks(token: number): PlaybackCallbacks {
    const active = (): boolean => token === activeToken
    return {
      onTime: (sec) => {
        // The incoming handle of a crossfade reports too, and this is the one thing
        // it is allowed to do before promotion: start its own fade-in, for the same
        // reason the active handle's is deferred (below).
        if (!active()) {
          if (token === incomingToken && pendingIncomingFadeIn > 0 && sec > 0) {
            const rampSec = pendingIncomingFadeIn
            pendingIncomingFadeIn = 0
            incoming?.setFade(1, rampSec)
          }
          return
        }
        // Start a pending fade-in on the first tick that shows real progress: a
        // handle resolves its stream asynchronously (and iOS then buffers), so a
        // ramp begun at load time would run out while the track was still silent
        // and the audio would arrive at full volume — the fade would be inaudible.
        if (pendingFadeIn > 0 && sec > 0) {
          const rampSec = pendingFadeIn
          pendingFadeIn = 0
          handle?.setFade(1, rampSec)
        }
        // Accumulate REAL listened time: only positive sub-2s deltas while playing
        // count (ignores the jump from a seek or the reset on a new track).
        const d = sec - lastTickPos
        lastTickPos = sec
        if (d > 0 && d < 2 && get().isPlaying) {
          const listenedSec = get().listenedSec + d
          set({ positionSec: sec, listenedSec })
          const now = Date.now()
          if (now - lastListenPersist > 5000) {
            lastListenPersist = now
            try {
              localStorage.setItem('lp.listenedSec', String(Math.round(listenedSec)))
            } catch {
              /* non-fatal */
            }
          }
        } else {
          set({ positionSec: sec })
        }
        maybeStartCrossfade(sec)
        // Tick-driven safety net for the sequential hand-over (see
        // finishSequentialFade): the outgoing track has run out, so switch now even
        // if its timer hasn't fired.
        if (sequentialPending && sec >= sequentialPending.at - 0.05) finishSequentialFade()
        const nowMs = Date.now()
        if (nowMs - lastNpPublish > 1000) {
          lastNpPublish = nowMs
          publishNowPlaying()
          syncMediaSessionPosition()
        }
      },
      onDuration: (sec) => {
        if (!active()) return
        set({ durationSec: sec })
        updateMediaSession()
        publishNowPlaying()
      },
      onPlayingChange: (playing) => {
        if (!active()) return
        // During a crossfade the OUTGOING track (still the active handle until the
        // fade completes) reaches its natural end and — per the HTML media spec —
        // fires `pause` right before `ended`. That pause must be ignored: the
        // incoming track is already audibly playing, but its own `play` event was
        // swallowed earlier (it wasn't the active token yet), so honoring this
        // pause would strand isPlaying=false while sound continues — leaving the
        // play/pause button showing "paused" and unresponsive (togglePlay would
        // call play() on an already-playing handle). A real user pause can't reach
        // here mid-crossfade: togglePlay cancels the crossfade first. This is the
        // sibling guard to the `if (crossfading) return` already in onEnded.
        if ((crossfading || pendingFadeIn > 0) && !playing) return
        set({ isPlaying: playing })
        updatePresence()
        updateMediaSession()
      },
      onError: (message, unavailable) => {
        // A failure on the incoming (inactive) handle aborts the crossfade.
        if (!active()) {
          if (incoming) cancelCrossfade()
          return
        }
        const failing = get().queue[get().currentIndex]
        if (unavailable && failing) {
          const flagged: Track = { ...failing, unavailable: true }
          void get().setTrackAltSource(flagged, flagged.altSource ?? null)
          if (get().queue.length > 1) {
            get().next()
            return
          }
          set({ altSourcePickerTrack: flagged, isPlaying: false })
          return
        }
        // Smart availability at PLAY time: SoundCloud's media CDN can be blocked
        // even when search works, so a track resolves but won't stream. In auto
        // mode, transparently re-resolve the SAME track on the other source and
        // play that instead of just surfacing an error.
        if (get().autoSource && failing && !triedCrossSourceFallback.has(failing.id)) {
          triedCrossSourceFallback.add(failing.id)
          void get().playFromOtherSource(failing, get().currentIndex)
          return
        }
        set({ error: message })
      },
      onEnded: () => {
        if (!active()) return
        // A sequential fade is running and the outgoing track has just run out —
        // hand over now instead of waiting for a timer that may be throttled.
        if (sequentialPending) return finishSequentialFade()
        // During a crossfade the promotion timer advances us. If the outgoing
        // track ends mid-fade, finish the handover immediately if incoming is ready.
        if (crossfading) {
          if (incoming && crossfadeTargetIndex >= 0) {
            finishCrossfade(crossfadeTargetIndex)
          }
          return
        }
        const { repeat } = get()
        if (repeat === 'one') {
          handle?.seek(0)
          handle?.play()
        } else {
          get().next()
        }
      }
    }
  }

  /** Abort an in-progress crossfade, restoring the outgoing track to full level. */
  function cancelCrossfade(): void {
    if (crossfadeTimer) {
      clearTimeout(crossfadeTimer)
      crossfadeTimer = null
    }
    crossfadeTargetIndex = -1
    if (incoming) {
      incoming.destroy()
      incoming = null
    }
    pendingIncomingFadeIn = 0
    sequentialPending = null
    if (crossfading) handle?.setFade(1)
    crossfading = false
  }

  /** When the active track nears its end, begin fading into the next queued one. */
  function maybeStartCrossfade(sec: number): void {
    const { crossfadeSec, durationSec, repeat, shuffle, currentIndex, queue, isPlaying } = get()
    if (!isPlaying || crossfading) return
    if (crossfadeSec <= 0 || repeat === 'one') return
    if (!Number.isFinite(durationSec) || durationSec <= 0) return
    let nextIndex = currentIndex + 1
    if (shuffle && queue.length > 1) {
      const candidates = queue
        .map((t, idx) => ({ t, idx }))
        .filter((x) => x.idx !== currentIndex && !isTrackUnplayable(x.t))
      if (candidates.length === 0) return
      nextIndex = candidates[Math.floor(Math.random() * candidates.length)].idx
    } else {
      nextIndex = findPlayableIndex(queue, currentIndex + 1, 1)
      if (nextIndex < 0) {
        if (repeat === 'all') nextIndex = findPlayableIndex(queue, 0, 1)
        if (nextIndex < 0) return // queue end → wave/autopilot handles it
      }
    }
    const remaining = durationSec - sec
    if (remaining > crossfadeSec || remaining <= 0.2) return
    const dur = Math.min(crossfadeSec, remaining)
    // A platform with one shared player can't have both tracks live at once, so it
    // gets the sequential transition instead (see PlaybackHandle.canOverlap).
    if (handle && handle.canOverlap === false) {
      // That transition leans on JS timers, and iOS suspends those with the app. A
      // stalled fade would mean the next track never starts, so while nobody is
      // looking we skip it and let onEnded advance the queue the way it always does.
      if (!document.hidden) startSequentialFade(nextIndex, dur)
      return
    }
    startCrossfade(nextIndex, dur)
  }

  /**
   * The no-overlap hand-over (iOS). Fades the outgoing track down over `dur`, and
   * only when it's silent loads the next one, which fades in from zero.
   *
   * `dur` always ends where the track does (the caller starts this once the
   * remaining time has dropped to it), so nothing is cut short and no silence is
   * inserted — what's missing next to a real crossfade is the overlap, not the
   * smoothness. Attempting the overlap is what broke playback here: a second
   * handle re-points the single AVPlayer at the new item (an instant cut), and
   * retiring the old handle then pauses the player the new track is using.
   */
  function startSequentialFade(nextIndex: number, dur: number): void {
    const { queue, durationSec } = get()
    if (!queue[nextIndex]) return
    // Same flag the overlapping path uses: it makes onEnded defer to this timer
    // (the outgoing track hits its natural end mid-fade) and keeps the `pause`
    // that comes with that end from being mistaken for a user pause.
    crossfading = true
    sequentialPending = { index: nextIndex, dur, at: durationSec }
    handle?.setFade(0, dur)
    crossfadeTimer = setTimeout(finishSequentialFade, Math.round(dur * 1000))
  }

  /**
   * Hand over to the faded-in track. Driven by the timer above and, as a fallback,
   * by the position ticks (which come from the native player and keep arriving when
   * a locked screen throttles timers — losing the fade is survivable, never
   * advancing is not).
   */
  function finishSequentialFade(): void {
    const pending = sequentialPending
    if (!pending) return
    sequentialPending = null
    if (crossfadeTimer) {
      clearTimeout(crossfadeTimer)
      crossfadeTimer = null
    }
    crossfading = false
    // Hidden ⇒ the fade-in's ramp would be throttled too, and a silent track is
    // worse than an abrupt one.
    loadIndex(pending.index, true, document.hidden ? 0 : pending.dur)
  }

  /** Start playing `nextIndex` behind the current track and cross-fade over `dur`. */
  function startCrossfade(nextIndex: number, dur: number): void {
    const { queue, volume, playbackSpeed } = get()
    const track = queue[nextIndex]
    if (!track || isTrackUnplayable(track)) return
    const playTrack = resolvePlayableTrack(track)
    const provider = getProvider(playTrack.providerId)
    if (!provider) return

    crossfading = true
    const token = ++tokenSeq
    incomingToken = token
    const inc = provider.createPlayback(playTrack, makeCallbacks(token))
    incoming = inc
    inc.setVolume(volume)
    inc.setNormalization(normDbFor(track))
    if (playbackSpeed !== 1) inc.setSpeed?.(playbackSpeed)
    inc.setFade(0)
    inc.play()
    // The ramp waits for the incoming track's first tick (see onTime) — starting it
    // here would spend the fade while the stream was still resolving.
    pendingIncomingFadeIn = dur

    // Tell the rotor the outgoing wave track finished, fade it out, and attribute
    // the incoming track as the one now started/recorded (it's what plays next).
    reportWaveFinished()
    handle?.setFade(0, dur)
    recordRecent(track)
    reportWaveStarted(track)

    crossfadeTargetIndex = nextIndex
    crossfadeTimer = setTimeout(() => finishCrossfade(nextIndex), Math.round(dur * 1000))
  }

  /** Promote the incoming handle to be the active track once the fade completes. */
  function finishCrossfade(nextIndex: number): void {
    if (crossfadeTimer) {
      clearTimeout(crossfadeTimer)
      crossfadeTimer = null
    }
    crossfadeTargetIndex = -1
    if (!incoming) {
      crossfading = false
      return
    }
    const newHandle = incoming
    incoming = null
    // If the incoming track was slow enough that its fade-in never started, it is
    // still silent — promote it at full level rather than to nothing.
    if (pendingIncomingFadeIn > 0) {
      pendingIncomingFadeIn = 0
      newHandle.setFade(1)
    }
    handle?.destroy()
    handle = newHandle
    activeToken = incomingToken
    crossfading = false
    lastTickPos = 0
    resetLeveler()
    const track = get().queue[nextIndex]
    // The promoted handle is already playing; its `play` event fired while it was
    // still the inactive (incoming) token and was swallowed, so force isPlaying
    // true here to guarantee the button/OS state matches the audible track.
    set({
      currentIndex: nextIndex,
      positionSec: 0,
      durationSec: track?.durationSec ?? 0,
      isPlaying: true
    })
    updateMediaSession()
    updatePresence()
    if (track) preloadTrackContext(track, get().geniusFallback)
    persistQueue()
    void maybePrefetchWave()
  }

  function loadIndex(index: number, autoplay: boolean, fadeInSec = 0): void {
    cancelCrossfade()
    const { queue, volume } = get()
    // Tell the rotor the outgoing wave track finished before we switch.
    reportWaveFinished()
    if (index < 0 || index >= queue.length) {
      handle?.destroy()
      handle = null
      set({ currentIndex: -1, isPlaying: false, positionSec: 0, durationSec: 0 })
      updatePresence()
      updateMediaSession()
      return
    }
    const rawTrack = queue[index]
    if (isTrackUnplayable(rawTrack)) {
      const nextPlayable = findPlayableIndex(queue, index + 1, 1)
      if (nextPlayable >= 0) {
        loadIndex(nextPlayable, autoplay, fadeInSec)
        return
      }
      handle?.destroy()
      handle = null
      set({ currentIndex: -1, isPlaying: false, positionSec: 0, durationSec: 0 })
      updatePresence()
      updateMediaSession()
      return
    }
    const track = rawTrack
    // Play from offline cache or linked alternative source when present while keeping
    // the original `track` identity for history/likes/presence.
    const playTrack = resolvePlayableTrack(track)
    const provider = getProvider(playTrack.providerId)
    if (!provider) {
      set({ error: `No provider registered for "${playTrack.providerId}"` })
      return
    }

    handle?.destroy()
    lastTickPos = 0
    const token = ++tokenSeq
    activeToken = token
    set({ currentIndex: index, positionSec: 0, durationSec: track.durationSec ?? 0, error: null })
    // Surface the new track to the OS media overlay immediately (before it plays).
    updateMediaSession()

    handle = provider.createPlayback(playTrack, makeCallbacks(token))
    handle.setVolume(volume)
    handle.setNormalization(normDbFor(track))
    if (get().playbackSpeed !== 1) handle.setSpeed?.(get().playbackSpeed)
    // New track, new loudness: the leveler must measure this one rather than carry
    // the last one's level over (audio/leveler.ts explains why that matters).
    resetLeveler()
    // Arriving from a fade hand-over: start silent and let the first tick ramp up.
    pendingFadeIn = fadeInSec > 0 ? fadeInSec : 0
    if (fadeInSec > 0) {
      handle.setFade(0)
      setTimeout(() => {
        if (pendingFadeIn > 0 && token === activeToken) {
          pendingFadeIn = 0
          handle?.setFade(1)
        }
      }, 3500)
    }
    if (autoplay) {
      handle.play()
      recordRecent(track)
      reportWaveStarted(track)
    }
    preloadTrackContext(track, get().geniusFallback)
    persistQueue()
    // Keep a few tracks queued ahead so next/prev never hit an empty queue.
    void maybePrefetchWave()
  }

  // O(1) liked lookup for track rows: rebuilt whenever likes/scLikes change so
  // a 300+ liked list doesn't make every row scan the array on each state tick.
  const syncLibraryCovers = (): void => {
    const st = get()
    const urls: string[] = []
    const addUrl = (u?: string): void => {
      if (!u) return
      urls.push(u)
      const up = upgradeCoverUrl(u)
      if (up && up !== u) urls.push(up)
    }
    for (const t of st.likes) addUrl(t.artwork)
    for (const t of st.scLikes) addUrl(t.artwork)
    for (const t of st.offlineTracks) addUrl(t.artwork)
    for (const t of st.tracks) addUrl(t.artwork)
    for (const m of st.mixes) {
      addUrl(m.cover)
      for (const t of m.tracks) addUrl(t.artwork)
    }
    for (const p of st.playlists) {
      addUrl(p.cover)
      for (const t of p.tracks) addUrl(t.artwork)
    }
    setLibraryCoverUrls(urls)
  }

  const syncLikedIds = (): void => {
    set({ likedIds: new Set([...get().likes, ...get().scLikes].map((t) => t.id)) })
    syncLibraryCovers()
  }

  /**
   * Which build is writing a likes-sync file. `html.m` is set by
   * mobile/src/main.tsx and by nothing else, so it is the honest test — the
   * pointer type is not (a touchscreen laptop runs the desktop app). Used for the
   * bundle's `platform` field and the filename it suggests.
   */
  const syncPlatform = (): 'desktop' | 'mobile' =>
    document.documentElement.classList.contains('m') ? 'mobile' : 'desktop'

  // Fire-and-forget: mirror a like/unlike out to the track's own service when the
  // opt-in toggle is on and that provider is signed in. Local tracks have no
  // service, so they're skipped. Desktop-only (guarded `?.` — no-op on mobile).
  const mirrorLike = (track: Track, liked: boolean): void => {
    if (!get().mirrorLikes) return
    if (track.providerId === 'soundcloud' && get().scAuth) {
      window.api?.scSetLike?.(track.id, liked).catch(() => {})
    } else if (track.providerId === 'yandex' && get().ymAuth) {
      window.api?.ymSetLike?.(track.id, liked).catch(() => {})
    } else if (track.providerId === 'spotify' && get().spAuth) {
      window.api?.spSetLike?.(track.id, liked).catch(() => {})
    }
  }

  // ---- navigation history ----------------------------------------------------
  // Session-only, and deliberately so: a back stack that outlived a restart would
  // offer to return to a page last seen days ago.
  const NAV_MAX = 24
  /** True while goBack reopens a page, so that reopening doesn't re-push it. */
  let navRestoring = false

  /** Where we are now, in the form its opener would take. */
  function currentNav(): NavEntry {
    const s = get()
    if (s.source === 'library') {
      return { kind: 'library', focus: s.libraryFocus ?? null }
    }
    if (s.source === 'playlist' && s.selectedPlaylistId)
      return { kind: 'playlist', id: s.selectedPlaylistId }
    if (s.source === 'info') return { kind: 'info', service: s.infoService }
    if (s.source === 'artist' && s.selectedArtist)
      return { kind: 'artist', artist: s.selectedArtist }
    if (s.source === 'album' && s.selectedAlbum) return { kind: 'album', album: s.selectedAlbum }
    if (s.source === 'mix' && s.selectedMix) return { kind: 'mix', mix: s.selectedMix }
    return { kind: 'source', source: s.source }
  }

  function sameNav(a: NavEntry, b: NavEntry): boolean {
    if (a.kind === 'source' && b.kind === 'source') return a.source === b.source
    if (a.kind === 'library' && b.kind === 'library') {
      const aProv = a.focus && 'provider' in a.focus ? (a.focus.provider ?? null) : null
      const bProv = b.focus && 'provider' in b.focus ? (b.focus.provider ?? null) : null
      return (a.focus?.kind ?? null) === (b.focus?.kind ?? null) && aProv === bProv
    }
    if (a.kind === 'playlist' && b.kind === 'playlist') return a.id === b.id
    if (a.kind === 'info' && b.kind === 'info') return a.service === b.service
    if (a.kind === 'artist' && b.kind === 'artist') return a.artist.id === b.artist.id
    if (a.kind === 'album' && b.kind === 'album') return a.album.id === b.album.id
    if (a.kind === 'mix' && b.kind === 'mix') return a.mix.id === b.mix.id
    return false
  }

  /**
   * Record the current place before `target` takes over. Every navigation action
   * calls this with what it is about to open, which is what keeps re-selecting the
   * page you are already on (tapping a tab twice, reopening the same artist) out of
   * the history — so back always moves.
   */
  const ROOT_TAB_ORDER: Record<string, number> = { home: 0, library: 1, explore: 2 }

  function pushNav(target: NavEntry): void {
    if (navRestoring) return
    const from = currentNav()
    if (sameNav(from, target)) return
    let navDirection: 'push' | 'pop' = 'push'
    if (from.kind === 'source' && target.kind === 'source') {
      const a = ROOT_TAB_ORDER[from.source]
      const b = ROOT_TAB_ORDER[target.source]
      if (a !== undefined && b !== undefined && b < a) navDirection = 'pop'
    } else if (from.kind === 'library' && target.kind === 'source') {
      const b = ROOT_TAB_ORDER[target.source]
      if (b !== undefined && b < 1) navDirection = 'pop'
    } else if (from.kind === 'source' && target.kind === 'library') {
      const a = ROOT_TAB_ORDER[from.source]
      if (a !== undefined && 1 < a) navDirection = 'pop'
    } else if (from.kind === 'library' && target.kind === 'library' && from.focus && !target.focus) {
      navDirection = 'pop'
    }
    set({ navBack: [...get().navBack, from].slice(-NAV_MAX), navDirection })
  }

  // Register the OS media-key / overlay button handlers once at startup.
  bindMediaSessionHandlers()

  return {
    source: 'home',
    selectedPlaylistId: null,
    infoService: 'soundcloud',
    navBack: [],
    navDirection: 'push',

    tracks: [],
    folders: [],
    loading: false,
    error: null,

    likes: [],

    offlineIds: [],
    offlineTracks: [],
    downloading: [],
    altSourcePickerTrack: null,
    spConversion: { ...INITIAL_SP_CONVERSION },

    openAltSourcePicker(track) {
      set({ altSourcePickerTrack: track })
    },

    cancelSpotifyConversion() {
      set((s) => ({
        spConversion: s.spConversion.running ? { ...s.spConversion, cancelled: true } : s.spConversion
      }))
    },

    clearSpotifyConversionReport() {
      set((s) => (s.spConversion.running ? {} : { spConversion: { ...INITIAL_SP_CONVERSION } }))
    },

    async importSpotifyPlaylistByUrl(urlOrId) {
      if (typeof window.api?.spImportPlaylist !== 'function') return null
      const res = await window.api.spImportPlaylist(urlOrId)
      if (!res || res.tracks.length === 0) return null
      const created = await get().saveServicePlaylist(
        res.title,
        res.tracks,
        'spotify',
        res.cover
      )
      syncLibraryCovers()
      void warmCoverCache(
        [res.cover, ...res.tracks.map((t) => upgradeCoverUrl(t.artwork) || t.artwork)].filter(
          (u): u is string => Boolean(u)
        ),
        true
      )
      return created
    },

    async clearAltSources(scope) {
      const stripList = <T extends Track>(arr: T[], ids?: Set<string>): T[] =>
        arr.map((t) => {
          if (!t.altSource) return t
          if (ids && !ids.has(t.id)) return t
          const copy = { ...t }
          delete copy.altSource
          return copy
        })

      const idSet =
        scope.kind === 'trackIds'
          ? new Set(scope.trackIds)
          : scope.kind === 'likes'
            ? new Set(get().likes.filter((t) => t.altSource).map((t) => t.id))
            : scope.kind === 'playlist'
              ? new Set(
                  (get().playlists.find((p) => p.id === scope.playlistId)?.tracks || [])
                    .filter((t) => t.altSource)
                    .map((t) => t.id)
                )
              : undefined

      try {
        const res = await window.api?.clearAltSources?.(scope)
        if (res) {
          set((s) => ({
            likes: res.likes,
            playlists: res.playlists,
            queue: stripList(s.queue, idSet),
            recentlyPlayed: stripList(s.recentlyPlayed, idSet),
            searchResults: stripList(s.searchResults, idSet),
            artistTracks: stripList(s.artistTracks, idSet),
            albumTracks: stripList(s.albumTracks, idSet)
          }))
          syncLikedIds()
          return
        }
      } catch {
        /* fallback in-memory */
      }
      set((s) => ({
        likes: scope.kind === 'playlist' ? s.likes : stripList(s.likes, idSet),
        playlists: s.playlists.map((p) => {
          if (scope.kind === 'playlist' && p.id !== scope.playlistId) return p
          if (scope.kind === 'likes') return p
          return { ...p, tracks: stripList(p.tracks, idSet) }
        }),
        queue: stripList(s.queue, idSet),
        recentlyPlayed: stripList(s.recentlyPlayed, idSet),
        searchResults: stripList(s.searchResults, idSet),
        artistTracks: stripList(s.artistTracks, idSet),
        albumTracks: stripList(s.albumTracks, idSet)
      }))
      syncLikedIds()
    },

    async startSpotifyConversion(opts) {
      if (get().spConversion.running) return
      if (typeof window.api?.spResolveCrossSource !== 'function') return

      let rawTracks: Track[] = []
      if (opts.scope === 'likes') {
        rawTracks = get().likes
      } else if (opts.scope.startsWith('local:')) {
        const pid = opts.scope.slice('local:'.length)
        rawTracks = get().playlists.find((p) => p.id === pid)?.tracks ?? []
      } else if (opts.scopeTracks) {
        rawTracks = opts.scopeTracks
      } else if (opts.scope.startsWith('sp:')) {
        const aid = opts.scope.slice('sp:'.length)
        rawTracks = await window.api.spAlbumTracks(aid, 'playlist').catch(() => [])
      }

      const seen = new Set<string>()
      const list = rawTracks.filter((t) => {
        if (t.providerId !== 'spotify' || seen.has(t.id)) return false
        seen.add(t.id)
        return true
      })

      set({
        spConversion: {
          ...INITIAL_SP_CONVERSION,
          running: list.length > 0,
          total: list.length
        }
      })
      if (list.length === 0) return

      const applyPatchedTrack = async (updated: Track): Promise<void> => {
        const patchList = <T extends Track>(arr: T[]): T[] =>
          arr.map((t) =>
            t.id === updated.id
              ? { ...t, unavailable: updated.unavailable, altSource: updated.altSource }
              : t
          )
        try {
          const res = await window.api?.updateTrackMeta?.(updated)
          if (res) {
            set((s) => ({
              likes: res.likes,
              playlists: res.playlists,
              queue: patchList(s.queue),
              recentlyPlayed: patchList(s.recentlyPlayed),
              searchResults: patchList(s.searchResults),
              artistTracks: patchList(s.artistTracks),
              albumTracks: patchList(s.albumTracks)
            }))
            syncLikedIds()
            return
          }
        } catch {
          /* fallback to in-memory update */
        }
        set((s) => ({
          likes: patchList(s.likes),
          playlists: s.playlists.map((p) => ({ ...p, tracks: patchList(p.tracks) })),
          queue: patchList(s.queue),
          recentlyPlayed: patchList(s.recentlyPlayed),
          searchResults: patchList(s.searchResults),
          artistTracks: patchList(s.artistTracks),
          albumTracks: patchList(s.albumTracks)
        }))
        syncLikedIds()
      }

      const converted: Track[] = []
      let cursor = 0
      const workers = Math.min(3, list.length)

      const worker = async (): Promise<void> => {
        while (true) {
          if (get().spConversion.cancelled) break
          const idx = cursor++
          if (idx >= list.length) break
          const track = list[idx]
          let resultTrack: Track | null = null
          let linkedNow = false
          let alreadyNow = false
          let downloadedNow = false

          try {
            if (opts.skipLinked && track.altSource) {
              resultTrack = track
              alreadyNow = true
            } else {
              const matched = await window.api.spResolveCrossSource(track, opts.target)
              if (matched) {
                const updated: Track = { ...track, altSource: matched }
                await applyPatchedTrack(updated)
                resultTrack = updated
                linkedNow = true
              }
            }

            if (resultTrack && opts.mode === 'offline' && !get().offlineIds.includes(resultTrack.id)) {
              const stored = await window.api.offlineDownload(resultTrack)
              if (stored) {
                const url = await window.api.offlineLocalUrl(resultTrack.id)
                if (url) offlineUrls.set(resultTrack.id, url)
                downloadedNow = true
                set((s) => ({
                  offlineIds: s.offlineIds.includes(resultTrack!.id)
                    ? s.offlineIds
                    : [...s.offlineIds, resultTrack!.id],
                  offlineTracks: [
                    stored,
                    ...s.offlineTracks.filter((x) => x.id !== resultTrack!.id)
                  ]
                }))
              }
            }
          } catch {
            resultTrack = null
          }

          if (resultTrack) {
            converted.push(resultTrack)
          }

          set((s) => ({
            spConversion: {
              ...s.spConversion,
              done: s.spConversion.done + 1,
              linked: s.spConversion.linked + (linkedNow ? 1 : 0),
              alreadyLinked: s.spConversion.alreadyLinked + (alreadyNow ? 1 : 0),
              downloaded: s.spConversion.downloaded + (downloadedNow ? 1 : 0),
              skipped: resultTrack ? s.spConversion.skipped : [...s.spConversion.skipped, track]
            }
          }))
        }
      }

      try {
        await Promise.all(Array.from({ length: workers }, () => worker()))

        let createdPlaylistId: string | null = null
        let createdPlaylistName: string | null = null
        if (opts.createPlaylist && converted.length > 0) {
          const name = opts.playlistName.trim() || 'Spotify (конверт.)'
          const beforeIds = new Set(get().playlists.map((p) => p.id))
          const afterCreate = await window.api.createPlaylist(name, 'spotify')
          const created = afterCreate.find((p) => !beforeIds.has(p.id))
          if (created) {
            const ordered = converted.slice()
            const orderMap = new Map(list.map((t, i) => [t.id, i]))
            ordered.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0))
            const afterAdd = await window.api.addTracksToPlaylist(created.id, ordered)
            set({ playlists: afterAdd })
            createdPlaylistId = created.id
            createdPlaylistName = created.name
          } else {
            set({ playlists: afterCreate })
          }
        }

        set((s) => ({
          spConversion: {
            ...s.spConversion,
            running: false,
            createdPlaylistId,
            createdPlaylistName
          }
        }))
      } catch (err) {
        set((s) => ({
          spConversion: {
            ...s.spConversion,
            running: false,
            error: err instanceof Error ? err.message : String(err)
          }
        }))
      }
    },

    async setTrackAltSource(track, altSource) {
      const updated: Track = { ...track }
      if (altSource) updated.altSource = altSource
      else delete updated.altSource

      const patchList = <T extends Track>(list: T[]): T[] =>
        list.map((t) =>
          t.id === updated.id
            ? { ...t, unavailable: updated.unavailable, altSource: updated.altSource }
            : t
        )

      try {
        const res = await window.api?.updateTrackMeta?.(updated)
        if (res) {
          set((s) => ({
            likes: res.likes,
            playlists: res.playlists,
            queue: patchList(s.queue),
            recentlyPlayed: patchList(s.recentlyPlayed),
            searchResults: patchList(s.searchResults),
            artistTracks: patchList(s.artistTracks),
            albumTracks: patchList(s.albumTracks),
            altSourcePickerTrack: null,
            spConversion: altSource
              ? {
                  ...s.spConversion,
                  skipped: s.spConversion.skipped.filter((x) => x.id !== updated.id)
                }
              : s.spConversion
          }))
          syncLikedIds()
          if (altSource && get().spConversion.createdPlaylistId) {
            const pid = get().spConversion.createdPlaylistId!
            const targetPl = get().playlists.find((p) => p.id === pid)
            if (targetPl && !targetPl.tracks.some((x) => x.id === updated.id)) {
              const nextPlaylists = await window.api.addToPlaylist(pid, updated).catch(() => null)
              if (nextPlaylists) set({ playlists: nextPlaylists })
            }
          }
          return
        }
      } catch {
        /* fallback to in-memory update */
      }
      set((s) => ({
        likes: patchList(s.likes),
        playlists: s.playlists.map((p) => ({ ...p, tracks: patchList(p.tracks) })),
        queue: patchList(s.queue),
        recentlyPlayed: patchList(s.recentlyPlayed),
        searchResults: patchList(s.searchResults),
        artistTracks: patchList(s.artistTracks),
        albumTracks: patchList(s.albumTracks),
        altSourcePickerTrack: null,
        spConversion: altSource
          ? {
              ...s.spConversion,
              skipped: s.spConversion.skipped.filter((x) => x.id !== updated.id)
            }
          : s.spConversion
      }))
      syncLikedIds()
    },

    recentlyPlayed: initialRecent,
    listenedSec: readNum('lp.listenedSec', 0),

    playlists: [],
    libraryFocus: null,

    searchSource: initialSearchSource(),
    // Assume reachable until the startup probe says otherwise (optimistic).
    scReachable: true,
    ymReachable: true,
    ytmReachable: true,
    spReachable: true,
    availabilityChecked: false,
    // Auto (smart) source is the default; user can pin a source in Settings.
    autoSource: localStorage.getItem('lp.autoSource') !== '0',
    spotifyStreamSource:
      (localStorage.getItem('lp.spStreamSource') as SpotifyStreamSource | null) || 'spotify',
    searchQuery: '',
    searchResults: [],
    searchArtists: [],
    searchAlbums: [],
    searchLoading: false,

    searchHistory: initialSearchHistory,

    selectedArtist: null,
    artistTracks: [],
    artistSimilar: [],
    artistAlbums: [],
    artistLoading: false,
    selectedAlbum: null,
    albumTracks: [],
    albumLoading: false,

    mixes: [],
    mixesLoading: false,
    mixesReal: false,
    mixSource: localStorage.getItem('lp.mixSource') === 'generated' ? 'generated' : 'sc',
    selectedMix: null,
    myWave: null,
    waveActive: false,
    waveStationId: null,

    radioConfig: parseRadioConfig(localStorage.getItem('lp.radio')),
    radioSetupOpen: false,
    radioActive: false,
    radioLoading: false,

    scAuth: null,
    scConnecting: false,
    scLikes: [],
    likedIds: new Set<string>(),

    ymAuth: null,
    ymConnecting: false,

    ytmAuth: null,
    ytmConnecting: false,
    spAuth: null,
    spConnecting: false,

    profileName: localStorage.getItem('lp.profileName') || '',
    profileAvatar: localStorage.getItem('lp.profileAvatar'),

    lyricsOpen: false,
    rightOpen: true,
    settingsOpen: false,
    eqOpen: false,
    // 'light' was removed — migrate any saved value back to the default.
    theme: ((): string => {
      const t = localStorage.getItem('lp.theme') || 'crimson'
      // 'light' and 'green' were removed — migrate them to the crimson default.
      return t === 'light' || t === 'green' ? 'crimson' : t
    })(),
    dynamicAccent: '#7b5cff',
    // nextgen is the flagship skin: default to it unless the user explicitly
    // chose oldgen. Any legacy value (incl. the removed 'postgen') → nextgen.
    skin: (() => {
      const v = localStorage.getItem('lp.skin')
      return v === 'oldgen' || v === 'liquid' ? v : 'nextgen'
    })(),
    // Visual layer (orthogonal to skin). Legacy postgen users effectively wanted
    // this look — but we don't auto-migrate; default everyone to 'default'.
    visual: (() => {
      const v = localStorage.getItem('lp.visual')
      return v === 'universal' ? 'universal' : 'default'
    })(),
    graphics: (() => {
      const v = localStorage.getItem('lp.graphics') || ''
      return ['balanced', 'optimized', 'performance'].includes(v) ? v : 'standard'
    })(),
    fpsLimit: (() => {
      const n = parseInt(localStorage.getItem('lp.fpsLimit') || '', 10)
      return Number.isFinite(n) && n >= 15 && n <= 120 ? n : 60
    })(),
    disableVisualizers: localStorage.getItem('lp.disableVisualizers') === '1',
    borderless: localStorage.getItem('lp.borderless') === '1',
    coverCacheScope: getCoverCacheScope(),
    customAccent: localStorage.getItem('lp.customAccent') || '#ff2e54',
    customBg: localStorage.getItem('lp.bg'),
    bgKind: (localStorage.getItem('lp.bgKind') as 'image' | 'video') || 'image',
    customCovers: (() => {
      try {
        const raw = localStorage.getItem('lp.customCovers')
        const obj = raw ? (JSON.parse(raw) as Record<string, string>) : {}
        return obj && typeof obj === 'object' ? obj : {}
      } catch {
        return {}
      }
    })(),
    customTabCovers: (() => {
      try {
        const raw = localStorage.getItem('lp.customTabCovers')
        const obj = raw ? (JSON.parse(raw) as Record<string, string>) : {}
        return obj && typeof obj === 'object' ? obj : {}
      } catch {
        return {}
      }
    })(),
    scCommentLinks: (() => {
      try {
        const raw = localStorage.getItem('lp.scCommentLinks')
        const obj = raw ? (JSON.parse(raw) as Record<string, string>) : {}
        return obj && typeof obj === 'object' ? obj : {}
      } catch {
        return {}
      }
    })(),
    karaokeBgs: (() => {
      try {
        const raw = localStorage.getItem('lp.karaokeBgs')
        const obj = raw ? (JSON.parse(raw) as Record<string, KaraokeBg>) : {}
        return obj && typeof obj === 'object' ? obj : {}
      } catch {
        return {}
      }
    })(),
    karaokeBgAll: (() => {
      try {
        const raw = localStorage.getItem('lp.karaokeBgAll')
        return raw ? (JSON.parse(raw) as KaraokeBg) : null
      } catch {
        return null
      }
    })(),
    karaokeBgScope: (localStorage.getItem('lp.karaokeBgScope') as 'track' | 'all') || 'track',
    keybindings: (() => {
      try {
        const raw = localStorage.getItem('lp.keybindings')
        const obj = raw ? (JSON.parse(raw) as Record<string, string>) : {}
        return obj && typeof obj === 'object' ? obj : {}
      } catch {
        return {}
      }
    })(),
    playerBarWidth: Math.min(95, Math.max(45, readNum('lp.playerBarW', 64))),
    playerBarHeight: Math.min(100, Math.max(60, readNum('lp.playerBarH', 100))),
    uiScale: Math.min(130, Math.max(80, readNum('lp.uiScale', 100))),
    bgPosX: readNum('lp.bgPosX', 50),
    bgPosY: readNum('lp.bgPosY', 50),
    bgZoom: readNum('lp.bgZoom', 1),
    bgScope: (localStorage.getItem('lp.bgScope') as BgScope) || 'global',
    framingOpen: false,
    framingTarget: 'bg',
    avPosX: readNum('lp.avPosX', 50),
    avPosY: readNum('lp.avPosY', 50),
    avZoom: readNum('lp.avZoom', 1),
    compact: localStorage.getItem('lp.compact') === '1',
    karaokeCrumble: localStorage.getItem('lp.karaokeCrumble') !== '0',
    sidebarCollapsed: localStorage.getItem('lp.sidebarCollapsed') === '1',
    showSearchAlbums: localStorage.getItem('lp.searchAlbums') !== '0',
    showSearchPlaylists: localStorage.getItem('lp.searchPlaylists') === '1',
    showHomeMixes: localStorage.getItem('lp.homeMixes') !== '0',
    showSidebarMixes: localStorage.getItem('lp.sbMixes') !== '0',
    showSidebarArtists: localStorage.getItem('lp.sbArtists') !== '0',
    lyricsSize: (localStorage.getItem('lp.lyricsSize') as 'sm' | 'md' | 'lg') || 'md',
    lang: (localStorage.getItem('lp.lang') as 'en' | 'ru') || 'en',
    resumeSession: localStorage.getItem('lp.resume') !== '0',
    geniusFallback: localStorage.getItem('lp.genius') !== '0',
    mirrorLikes: localStorage.getItem('lp.mirrorLikes') === '1',
    launchAtStartup: false,
    hwAccel: true,
    windowScaleMode: (() => {
      const saved = localStorage.getItem('lp.windowScaleMode')
      if (
        saved === 'auto' ||
        saved === '100' ||
        saved === '90' ||
        saved === '85' ||
        saved === '80' ||
        saved === '75'
      ) {
        return saved
      }
      return localStorage.getItem('lp.autoWindowScale') === '0' ? '100' : 'auto'
    })(),

    queue: [],
    currentIndex: -1,
    isPlaying: false,
    positionSec: 0,
    durationSec: 0,
    volume: initialVolume,
    playbackSpeed: initialPlaybackSpeed,
    repeat: 'off',
    shuffle: false,
    autopilot: localStorage.getItem('lp.autopilot') === '1',
    autopilotLoading: false,
    normalizeVolume: localStorage.getItem('lp.normalizeVolume') === '1',
    normalizeTargetLufs: (() => {
      const n = Number(localStorage.getItem('lp.normalizeTargetLufs'))
      return Number.isFinite(n) && n >= -30 && n <= -5 ? n : DEFAULT_TARGET_LUFS
    })(),
    levelerStrength: initialLevelerStrength(),
    trebleBoost: getTrebleBoost(),
    crossfadeSec: Math.min(12, Math.max(0, readNum('lp.crossfadeSec', 0))),

    setSource(source) {
      pushNav(source === 'library' ? { kind: 'library', focus: null } : { kind: 'source', source })
      set(source === 'library' ? { source, libraryFocus: null } : { source })
    },

    openLibrary(focus = null) {
      pushNav({ kind: 'library', focus: focus ?? null })
      set({ source: 'library', libraryFocus: focus ?? null })
    },

    goBack() {
      const stack = get().navBack
      const entry = stack[stack.length - 1]
      if (!entry) return
      set({ navBack: stack.slice(0, -1), navDirection: 'pop' })
      navRestoring = true
      try {
        if (entry.kind === 'source') get().setSource(entry.source)
        else if (entry.kind === 'library') get().openLibrary(entry.focus)
        else if (entry.kind === 'playlist') get().openPlaylist(entry.id)
        else if (entry.kind === 'info') get().openInfo(entry.service)
        else if (entry.kind === 'artist') void get().openArtist(entry.artist)
        else if (entry.kind === 'album') void get().openAlbum(entry.album)
        else get().openMix(entry.mix)
      } finally {
        // The two async openers push (if at all) before their first await, so the
        // flag has done its job by the time this runs.
        navRestoring = false
      }
    },

    openPlaylist(id) {
      pushNav({ kind: 'playlist', id })
      set({ source: 'playlist', selectedPlaylistId: id })
    },

    openInfo(service) {
      pushNav({ kind: 'info', service })
      set({ source: 'info', infoService: service })
    },

    async loadPlaylists() {
      const playlists = await window.api.getPlaylists()
      set({ playlists })
      syncLibraryCovers()
    },

    async createPlaylist(name, originProvider, cover) {
      const beforeIds = new Set(get().playlists.map((p) => p.id))
      const playlists = await window.api.createPlaylist(name, originProvider, cover)
      set({ playlists })
      return playlists.find((p) => !beforeIds.has(p.id)) ?? playlists[playlists.length - 1]
    },

    async saveServicePlaylist(name, tracks, originProvider, cover) {
      const created = await get().createPlaylist(name, originProvider, cover)
      if (tracks.length > 0 && created) {
        const playlists = await window.api.addTracksToPlaylist(created.id, tracks)
        set({ playlists })
        return playlists.find((p) => p.id === created.id) ?? created
      }
      return created
    },

    async renamePlaylist(id, name) {
      const playlists = await window.api.renamePlaylist(id, name)
      set({ playlists })
    },

    async deletePlaylist(id) {
      const playlists = await window.api.removePlaylist(id)
      const { selectedPlaylistId, source } = get()
      // Drop it from the back history too — it would reopen as an empty page.
      const navBack = get().navBack.filter((e) => e.kind !== 'playlist' || e.id !== id)
      // if we just deleted the open playlist, fall back to Local
      if (selectedPlaylistId === id) {
        set({
          playlists,
          navBack,
          selectedPlaylistId: null,
          source: source === 'playlist' ? 'local' : source
        })
      } else {
        set({ playlists, navBack })
      }
    },

    async addToPlaylist(id, track) {
      const playlists = await window.api.addToPlaylist(id, track)
      set({ playlists })
    },

    async addAllToPlaylist(id, tracks) {
      if (tracks.length === 0) return
      const playlists = await window.api.addTracksToPlaylist(id, tracks)
      set({ playlists })
    },

    async removeFromPlaylist(id, trackId) {
      const playlists = await window.api.removeFromPlaylist(id, trackId)
      set({ playlists })
    },

    async loadLikes() {
      const likes = await window.api.getLikes()
      set({ likes })
      syncLikedIds()
    },

    async toggleLike(track) {
      const likes = await window.api.toggleLike(track)
      set({ likes })
      syncLikedIds()
      // Reflect the resulting state (added → like, removed → unlike) on the service.
      mirrorLike(track, likes.some((t) => t.id === track.id))
    },

    async exportLikesToServices(provider, onProgress) {
      const authed =
        provider === 'soundcloud'
          ? get().scAuth
          : provider === 'spotify'
            ? get().spAuth
            : get().ymAuth
      if (!authed) return 0
      const setLike =
        provider === 'soundcloud'
          ? window.api?.scSetLike
          : provider === 'spotify'
            ? window.api?.spSetLike
            : window.api?.ymSetLike
      if (!setLike) return 0
      const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      const isSc = provider === 'soundcloud'
      // SoundCloud writes go through DataDome, whose behavioural analysis hard-bans
      // rapid bursts (a fast batch escalates to a captcha, then a temporary IP
      // block). So SC exports crawl at a human-like ~15-20s/like with a daily cap;
      // the plain Yandex API has no such guard and runs fast.
      const gap = (): number => (isSc ? 15000 + Math.floor(Math.random() * 5000) : 350)
      // Per-day SC budget so a big library can't re-trigger the ban in one sitting.
      const SC_DAILY_CAP = 150
      let dayCount = 0
      if (isSc) {
        const today = new Date().toISOString().slice(0, 10)
        if (localStorage.getItem('lp.scExportDay') !== today) {
          localStorage.setItem('lp.scExportDay', today)
          localStorage.setItem('lp.scExportCount', '0')
        }
        dayCount = Number(localStorage.getItem('lp.scExportCount') || '0')
      }
      const tracks = get().likes.filter((t) => t.providerId === provider)
      let ok = 0
      let done = 0
      for (const t of tracks) {
        if (isSc && dayCount >= SC_DAILY_CAP) {
          console.warn(`[export] SoundCloud daily cap (${SC_DAILY_CAP}) reached — stopping`)
          break
        }
        try {
          if (await setLike(t.id, true)) ok++
        } catch {
          /* skip this track, keep going */
        }
        done++
        onProgress?.(done, tracks.length)
        if (isSc) {
          dayCount++
          localStorage.setItem('lp.scExportCount', String(dayCount))
        }
        await delay(gap())
      }
      return ok
    },

    async exportLikesFile() {
      const likes = get().likes
      const { bundle, skipped } = buildLikesBundle(likes, syncPlatform())
      if (!bundle.tracks.length) return { status: 'empty', count: 0, skipped }
      try {
        // Pretty-printed: the file is the user's, and 2-space JSON is diffable and
        // readable in any editor. A few thousand likes is still well under a MB.
        const path = await window.api.saveJsonFile(
          likesBundleFilename(bundle.platform),
          JSON.stringify(bundle, null, 2)
        )
        if (!path) return { status: 'cancelled', count: 0, skipped }
        return { status: 'ok', count: bundle.tracks.length, skipped, path }
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) })
        return { status: 'failed', count: 0, skipped }
      }
    },

    async importLikesFile() {
      let file: { name: string; text: string } | null = null
      try {
        file = await window.api.openJsonFile()
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) })
        return { status: 'failed', added: 0, total: get().likes.length }
      }
      if (!file) return { status: 'cancelled', added: 0, total: get().likes.length }

      const parsed = parseLikesBundle(file.text)
      if (!parsed.ok) return { status: parsed.error, added: 0, total: get().likes.length }

      const { likes, added } = mergeLikes(get().likes, parsed.bundle.tracks)
      // Nothing new: still write, because the ORDER may differ and matching the
      // other device's order is half of what the file is for.
      try {
        const saved = await window.api.setLikes(likes)
        set({ likes: saved })
        syncLikedIds()
        return { status: 'ok', added, total: saved.length }
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) })
        return { status: 'failed', added: 0, total: get().likes.length }
      }
    },

    async loadOffline() {
      try {
        const [offlineIds, offlineTracks] = await Promise.all([
          window.api.offlineList(),
          window.api.offlineTracks()
        ])
        // Resolve each id's local URL once, into the synchronous swap map.
        offlineUrls.clear()
        await Promise.all(
          offlineIds.map(async (id) => {
            const url = await window.api.offlineLocalUrl(id)
            if (url) offlineUrls.set(id, url)
          })
        )
        set({ offlineIds, offlineTracks })
        syncLibraryCovers()
      } catch {
        /* ignore */
      }
    },

    async downloadTrack(track) {
      if (get().offlineIds.includes(track.id) || get().downloading.includes(track.id)) return
      set({ downloading: [...get().downloading, track.id] })
      try {
        const stored = await window.api.offlineDownload(track)
        const ok = !!stored
        if (ok) {
          const url = await window.api.offlineLocalUrl(track.id)
          if (url) offlineUrls.set(track.id, url)
        }
        set((s) => ({
          downloading: s.downloading.filter((id) => id !== track.id),
          offlineIds: ok ? [...s.offlineIds, track.id] : s.offlineIds,
          offlineTracks: ok ? [stored as Track, ...s.offlineTracks] : s.offlineTracks,
          error: ok ? s.error : 'Download failed (network error)'
        }))
      } catch {
        set((s) => ({ downloading: s.downloading.filter((id) => id !== track.id) }))
      }
    },

    async downloadAll(tracks) {
      // Sequential so we don't hammer SoundCloud's CDN with N parallel requests.
      // downloadTrack already no-ops on already-cached / in-flight ids; local files
      // are already on disk so there's nothing to cache.
      for (const track of tracks) {
        if (track.providerId === 'local') continue
        if (get().offlineIds.includes(track.id)) continue
        await get().downloadTrack(track)
      }
    },

    async removeOffline(trackId) {
      try {
        await window.api.offlineRemove(trackId)
        offlineUrls.delete(trackId)
        set((s) => ({
          offlineIds: s.offlineIds.filter((id) => id !== trackId),
          offlineTracks: s.offlineTracks.filter((t) => t.id !== trackId)
        }))
      } catch {
        /* ignore */
      }
    },

    setSearchSource(source) {
      set({ searchSource: source })
      try {
        localStorage.setItem('lp.searchSource', source)
      } catch {
        /* ignore */
      }
    },

    setAutoSource(auto) {
      set({ autoSource: auto })
      try {
        localStorage.setItem('lp.autoSource', auto ? '1' : '0')
      } catch {
        /* ignore */
      }
      // Turning auto back on immediately re-probes and re-picks a working source.
      if (auto) void get().probeAvailability()
    },

    setSpotifyStreamSource(mode) {
      set({ spotifyStreamSource: mode })
      setSpotifyStreamMode(mode)
      try {
        localStorage.setItem('lp.spStreamSource', mode)
      } catch {
        /* ignore */
      }
    },

    async probeAvailability() {
      const [sc, ym, ytm, sp] = await Promise.all([
        get().scAuth ? Promise.resolve(true) : window.api.scReachable().catch(() => false),
        get().ymAuth ? Promise.resolve(true) : window.api.ymReachable().catch(() => false),
        window.api.ytmReachable().catch(() => false),
        window.api.spReachable?.().catch(() => false) ?? Promise.resolve(false)
      ])
      set({
        scReachable: sc,
        ymReachable: ym,
        ytmReachable: ytm,
        spReachable: sp,
        availabilityChecked: true
      })

      if (get().autoSource) {
        const cur = get().searchSource
        const curOk = cur === 'soundcloud' ? sc : cur === 'yandex' ? ym : cur === 'youtube' ? ytm : sp
        if (!curOk) {
          const next: SearchSource = ym ? 'yandex' : ytm ? 'youtube' : sc ? 'soundcloud' : cur
          if (next !== cur) {
            set({ searchSource: next })
            try {
              localStorage.setItem('lp.searchSource', next)
            } catch {
              /* ignore */
            }
          }
        }
      }
    },

    async playFromOtherSource(track, queueIndex) {
      const from = track.providerId
      const fallbacks: SearchSource[] = (['yandex', 'youtube', 'soundcloud'] as SearchSource[]).filter(
        (s) => s !== from
      )
      if (from === 'soundcloud') set({ scReachable: false })
      else if (from === 'yandex') set({ ymReachable: false })
      else if (from === 'youtube') set({ ytmReachable: false })

      const artist = track.artists?.[0]?.name || track.artist || ''
      const q = `${artist} ${track.title}`.trim()
      const titleLc = track.title.toLowerCase()

      for (const to of fallbacks) {
        try {
          const results =
            to === 'yandex'
              ? await window.api.ymSearch(q)
              : to === 'youtube'
                ? await window.api.ytmSearch(q)
                : await window.api.scSearch(q)
          if (!results.length) continue
          const match =
            results.find((r) => r.title.toLowerCase().includes(titleLc)) ||
            results.find((r) => titleLc.includes(r.title.toLowerCase())) ||
            results[0]
          set({ searchSource: to })
          try {
            localStorage.setItem('lp.searchSource', to)
          } catch {
            /* ignore */
          }
          const queue = [...get().queue]
          if (queueIndex >= 0 && queueIndex < queue.length) {
            queue[queueIndex] = match
            set({ queue })
            get().jumpTo(queueIndex)
          }
          return
        } catch {
          /* try next fallback */
        }
      }
      const fromLabel =
        from === 'soundcloud' ? 'SoundCloud' : from === 'yandex' ? 'Yandex' : 'YouTube Music'
      set({ error: `Track unavailable on ${fromLabel}` })
    },

    async runSearch(query) {
      set({ searchQuery: query })
      const q = query.trim()
      if (!q) {
        set({ searchResults: [], searchArtists: [], searchAlbums: [], searchLoading: false })
        return
      }

      const fetchFrom = async (
        src: SearchSource
      ): Promise<{ results: Track[]; artists: Artist[]; albums: Album[] }> => {
        if (src === 'yandex') {
          const [results, artists, albums, playlists] = await Promise.all([
            window.api.ymSearch(q),
            window.api.ymSearchArtists(q).catch(() => []),
            window.api.ymSearchAlbums(q).catch(() => []),
            window.api.ymSearchPlaylists(q).catch(() => [])
          ])
          return { results, artists, albums: [...albums, ...playlists] }
        }
        if (src === 'youtube') {
          const [results, artists, albums, playlists] = await Promise.all([
            window.api.ytmSearch(q),
            window.api.ytmSearchArtists(q).catch(() => []),
            window.api.ytmSearchAlbums(q).catch(() => []),
            window.api.ytmSearchPlaylists(q).catch(() => [])
          ])
          return { results, artists, albums: [...albums, ...playlists] }
        }
        if (src === 'spotify') {
          const [results, artists, albums, playlists] = await Promise.all([
            window.api.spSearch(q),
            window.api.spSearchArtists(q).catch(() => []),
            window.api.spSearchAlbums(q).catch(() => []),
            window.api.spSearchPlaylists(q).catch(() => [])
          ])
          return { results, artists, albums: [...albums, ...playlists] }
        }
        const [results, artists, albums, playlists] = await Promise.all([
          window.api.scSearch(q),
          window.api.scSearchUsers(q).catch(() => []),
          window.api.scSearchAlbums(q).catch(() => []),
          window.api.scSearchPlaylists(q).catch(() => [])
        ])
        return { results, artists, albums: [...albums, ...playlists] }
      }

      const primary = get().searchSource
      const others: SearchSource[] = (['yandex', 'youtube', 'soundcloud'] as SearchSource[]).filter(
        (s) => s !== primary
      )
      set({ searchLoading: true, error: null })

      const label = (s: string): string =>
        s === 'yandex'
          ? 'Yandex'
          : s === 'youtube'
            ? 'YouTube Music'
            : s === 'spotify'
              ? 'Spotify'
              : 'SoundCloud'

      try {
        const out = await fetchFrom(primary)
        set({
          searchResults: out.results,
          searchArtists: out.artists,
          searchAlbums: out.albums,
          searchLoading: false
        })
      } catch (e) {
        if (get().autoSource) {
          for (const other of others) {
            try {
              const out = await fetchFrom(other)
              set({
                searchResults: out.results,
                searchArtists: out.artists,
                searchAlbums: out.albums,
                searchLoading: false,
                searchSource: other,
                scReachable: other === 'soundcloud' ? true : get().scReachable,
                ymReachable: other === 'yandex' ? true : get().ymReachable,
                ytmReachable: other === 'youtube' ? true : get().ytmReachable
              })
              try {
                localStorage.setItem('lp.searchSource', other)
              } catch {
                /* ignore */
              }
              return
            } catch {
              /* try next fallback */
            }
          }
        }
        set({
          searchLoading: false,
          error: `${label(primary)}: ${e instanceof Error ? e.message : String(e)}`
        })
      }
    },

    pushSearchHistory(query) {
      const q = query.trim()
      if (!q) return
      const next = [q, ...get().searchHistory.filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(
        0,
        SEARCH_HISTORY_MAX
      )
      set({ searchHistory: next })
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next))
      } catch {
        /* non-fatal */
      }
    },

    clearSearchHistory() {
      set({ searchHistory: [] })
      try {
        localStorage.removeItem(SEARCH_HISTORY_KEY)
      } catch {
        /* ignore */
      }
    },

    async openArtist(artist) {
      pushNav({ kind: 'artist', artist })
      const stillHere = (): boolean => get().selectedArtist?.id === artist.id

      if (artist.provider === 'local') {
        const { tracks, likes, playlists } = get()
        const pool = new Map<string, Track>()
        const target = artist.name.trim().toLowerCase()
        for (const t of [...tracks, ...likes, ...playlists.flatMap((p) => p.tracks)]) {
          if (getTrackArtists(t).some((a) => a.name.toLowerCase() === target)) pool.set(t.id, t)
        }
        set({
          source: 'artist',
          selectedArtist: artist,
          artistTracks: [...pool.values()],
          artistSimilar: [],
          artistAlbums: [],
          artistLoading: false,
          error: null
        })
        return
      }

      const cached = getCachedArtistById(artist.provider, artist.id)
      if (cached) {
        set({
          source: 'artist',
          selectedArtist: cached.artist,
          artistTracks: cached.tracks,
          artistSimilar: cached.similar,
          artistAlbums: cached.albums,
          artistLoading: false,
          error: null
        })
        return
      }

      set({
        source: 'artist',
        selectedArtist: artist,
        artistTracks: [],
        artistSimilar: [],
        artistAlbums: [],
        artistLoading: true,
        error: null
      })

      try {
        const page = await fetchAndCacheArtist(artist)
        if (!stillHere()) return
        if (page) {
          set({
            selectedArtist: page.artist,
            artistTracks: page.tracks,
            artistAlbums: page.albums,
            artistSimilar: page.similar,
            artistLoading: false
          })
        } else {
          set({ artistLoading: false })
        }
      } catch (e) {
        if (stillHere()) {
          set({
            artistLoading: false,
            error: `${artist.provider}: ${e instanceof Error ? e.message : String(e)}`
          })
        }
      }
    },

    async openArtistByName(name, provider) {
      const clean = name.trim()
      if (!clean) return
      if (provider === 'local') {
        await get().openArtist({ id: clean, name: clean, provider: 'local' })
        return
      }
      const cached = getCachedArtistByName(provider, clean)
      if (cached) {
        await get().openArtist(cached.artist)
        return
      }
      pushNav({ kind: 'artist', artist: { id: clean, name: clean, provider } })
      set({
        source: 'artist',
        selectedArtist: { id: clean, name: clean, provider },
        artistTracks: [],
        artistSimilar: [],
        artistAlbums: [],
        artistLoading: true,
        error: null
      })
      const page = await resolveAndCacheArtistByName(clean, provider)
      if (page) {
        set({
          selectedArtist: page.artist,
          artistTracks: page.tracks,
          artistAlbums: page.albums,
          artistSimilar: page.similar,
          artistLoading: false
        })
      } else {
        await get().openArtist({ id: clean, name: clean, provider: 'local' })
      }
    },

    async openAlbum(album) {
      pushNav({ kind: 'album', album })
      set({ source: 'album', selectedAlbum: album, albumTracks: [], albumLoading: true, error: null })
      try {
        const tracks =
          album.provider === 'yandex'
            ? album.kind === 'playlist'
              ? await window.api.ymPlaylistTracks(album.id)
              : await window.api.ymAlbumTracks(album.id)
            : album.provider === 'youtube'
              ? await window.api.ytmAlbumTracks(album.id)
              : album.provider === 'spotify'
                ? await window.api.spAlbumTracks(album.id, album.kind)
                : album.provider === 'soundcloud'
                  ? // SoundCloud albums and sets are both /playlists/{id}
                    await window.api.scAlbumTracks(album.id)
                  : []
        if (get().selectedAlbum?.id === album.id) set({ albumTracks: tracks, albumLoading: false })
      } catch (e) {
        const provName =
          album.provider === 'yandex'
            ? 'Yandex'
            : album.provider === 'youtube'
              ? 'YouTube Music'
              : album.provider === 'spotify'
                ? 'Spotify'
                : 'SoundCloud'
        set({
          albumLoading: false,
          error: `${provName}: ${e instanceof Error ? e.message : String(e)}`
        })
      }
    },

    async openArtistFromTrack(track) {
      if (track.providerId === 'yandex') {
        if (track.artistId) {
          await get().openArtist({
            id: track.artistId,
            name: track.artist || 'Artist',
            provider: 'yandex'
          })
          return
        }
        // Some YM tracks (wave/rotor/podcast rows) carry no artistId. Resolve the
        // artist straight from the track id — same trick as the SoundCloud branch
        // below, and for the same reason: it never involves the NAME, so an artist
        // called `*` or `✶` still resolves. Falling through to the `local` branch
        // would render only the 0–1 locally-matching tracks.
        if (track.id.startsWith('ym:')) {
          try {
            const artist = await window.api.ymTrackArtist?.(track.id.slice(3))
            if (artist) {
              await get().openArtist(artist)
              return
            }
          } catch {
            /* fall through to name search */
          }
        }
        // Last resort: match by name. Fragile — the search drops/normalizes symbols.
        if (track.artist) {
          try {
            const artists = await window.api.ymSearchArtists(track.artist)
            const match =
              artists.find((a) => a.name.toLowerCase() === track.artist!.toLowerCase()) ||
              artists[0]
            if (match) {
              await get().openArtist(match)
              return
            }
          } catch {
            /* fall through to local */
          }
        }
      }
      if (track.providerId === 'youtube') {
        if (track.artistId) {
          await get().openArtist({
            id: track.artistId,
            name: track.artist || 'Artist',
            provider: 'youtube'
          })
          return
        }
        if (track.id.startsWith('yt:')) {
          try {
            const artist = await window.api.ytmTrackArtist?.(track.id.slice(3))
            if (artist) {
              await get().openArtist(artist)
              return
            }
          } catch {
            /* fall through to name search */
          }
        }
        if (track.artist) {
          try {
            const artists = await window.api.ytmSearchArtists(track.artist)
            const match =
              artists.find((a) => a.name.toLowerCase() === track.artist!.toLowerCase()) ||
              artists[0]
            if (match) {
              await get().openArtist(match)
              return
            }
          } catch {
            /* fall through to local */
          }
        }
      }
      if (track.providerId === 'spotify') {
        if (track.artistId) {
          await get().openArtist({
            id: track.artistId,
            name: track.artist || 'Artist',
            provider: 'spotify'
          })
          return
        }
        if (track.id.startsWith('sp:')) {
          try {
            const artist = await window.api.spTrackArtist?.(track.id.slice(3))
            if (artist) {
              await get().openArtist(artist)
              return
            }
          } catch {
            /* fall through to name search */
          }
        }
        if (track.artist) {
          try {
            const artists = await window.api.spSearchArtists(track.artist)
            const match =
              artists.find((a) => a.name.toLowerCase() === track.artist!.toLowerCase()) ||
              artists[0]
            if (match) {
              await get().openArtist(match)
              return
            }
          } catch {
            /* fall through to local */
          }
        }
      }
      if (track.providerId === 'soundcloud') {
        if (track.artistId) {
          await get().openArtist({
            id: track.artistId,
            name: track.artist || 'Artist',
            provider: 'soundcloud'
          })
          return
        }
        // Tracks pulled from feeds/mixes/related often omit the uploader id, so
        // artistId is missing. Resolve the uploader straight from the track id —
        // this reuses the working getUserTracks(id) path and is immune to fragile
        // username matching (e.g. profiles with symbols like `✶` that break search).
        if (track.id.startsWith('sc:')) {
          try {
            const artist = await window.api.scTrackArtist(track.id.slice(3))
            if (artist) {
              await get().openArtist(artist)
              return
            }
          } catch {
            /* fall through to name search */
          }
        }
        // Last resort: resolve the profile by name (older liked tracks, etc.).
        if (track.artist) {
          try {
            const users = await window.api.scSearchUsers(track.artist)
            const match =
              users.find((u) => u.name.toLowerCase() === track.artist!.toLowerCase()) || users[0]
            if (match) {
              await get().openArtist(match)
              return
            }
          } catch {
            /* fall through to local */
          }
        }
      }
      if (track.artist) {
        await get().openArtist({ id: track.artist, name: track.artist, provider: 'local' })
      }
    },

    async generateMixes(force = false) {
      const today = new Date().toISOString().slice(0, 10)
      if (!force) {
        try {
          const raw = localStorage.getItem('lp.mixes.v2')
          if (raw) {
            const cached = JSON.parse(raw) as { date: string; mixes: Mix[]; real?: boolean }
            if (cached.date === today && cached.mixes?.length) {
              set({ mixes: cached.mixes, mixesReal: !!cached.real })
              return
            }
          }
        } catch {
          /* ignore */
        }
      }

      const persist = (mixes: Mix[], real: boolean): void => {
        try {
          localStorage.setItem('lp.mixes.v2', JSON.stringify({ date: today, mixes, real }))
        } catch {
          /* ignore quota */
        }
      }

      set({ mixesLoading: true })

      // 1) When signed in (and not forced to generated), use the real SC mixes.
      if (get().scAuth && get().mixSource !== 'generated') {
        try {
          const personal = await window.api.scPersonalMixes()
          if (personal.length) {
            const mixes: Mix[] = personal.slice(0, 10).map((m, i) => ({
              id: `mix-${today}-${i + 1}`,
              title: m.title,
              subtitle: m.subtitle || 'From your SoundCloud',
              cover: m.cover,
              tracks: m.tracks
            }))
            set({ mixes, mixesReal: true, mixesLoading: false })
            persist(mixes, true)
            return
          }
        } catch {
          /* fall back to generated */
        }
      }

      // 2) Generated from taste — merge local/all-service likes, SC likes, and recents.
      const baseLikes = [...get().likes, ...get().scLikes]
      let likes = baseLikes
      if (get().scAuth) {
        try {
          const my = await window.api.scMyLikes()
          if (my.length) {
            const seenIds = new Set(baseLikes.map((x) => x.id))
            likes = [...baseLikes, ...my.filter((x) => !seenIds.has(x.id))]
          }
        } catch {
          /* keep merged likes */
        }
      }
      const recents = get().recentlyPlayed
      if (likes.length === 0 && recents.length === 0) {
        set({ mixes: [], mixesReal: false, mixesLoading: false })
        return
      }

      try {
        // Seed candidates — one per artist so mixes stay distinct (up to 10 mixes)
        // across SoundCloud, Yandex Music, YouTube Music, Spotify, and Local.
        type Cand = { bareId: string; track: Track }
        const cands: Cand[] = []
        const artistSeen = new Set<string>()
        const pushCand = (track: Track): void => {
          const t = track.altSource ?? track
          const artistKey = (track.artist || t.artist || t.id).toLowerCase()
          if (artistSeen.has(artistKey)) return
          if (t.providerId === 'soundcloud' && t.id.startsWith('sc:')) {
            artistSeen.add(artistKey)
            cands.push({ bareId: t.id.slice(3), track: t })
          } else if (t.providerId === 'yandex' && t.id.startsWith('ym:')) {
            artistSeen.add(artistKey)
            cands.push({ bareId: t.id.slice(3), track: t })
          } else if (t.providerId === 'youtube' && t.id.startsWith('yt:')) {
            artistSeen.add(artistKey)
            cands.push({ bareId: t.id.slice(3), track: t })
          } else if (t.providerId === 'spotify' && t.id.startsWith('sp:')) {
            artistSeen.add(artistKey)
            cands.push({ bareId: t.id.slice(3), track: t })
          }
        }

        // Likes first, then recents — gather enough distinct artists for up to 10 mixes.
        for (const t of likes) pushCand(t)
        if (cands.length < 14) for (const t of recents) pushCand(t)

        // Supplement from liked/recent LOCAL artists resolved across available platforms.
        if (cands.length < 14) {
          const localArtists: string[] = []
          const seenLocal = new Set<string>()
          for (const t of [...likes, ...recents]) {
            const a = (t.artist || '').trim()
            const key = a.toLowerCase()
            if (a && t.providerId === 'local' && !artistSeen.has(key) && !seenLocal.has(key)) {
              seenLocal.add(key)
              localArtists.push(a)
            }
          }
          for (const a of localArtists) {
            if (cands.length >= 16) break
            try {
              const users = await window.api.scSearchUsers(a).catch(() => [])
              const u = users.find((x) => x.name.toLowerCase() === a.toLowerCase()) || users[0]
              if (u) {
                const tracks = await window.api.scUserTracks(u.id).catch(() => [])
                if (tracks[0]) {
                  pushCand(tracks[0])
                  continue
                }
              }
              const ymArtists = await window.api.ymSearchArtists(a).catch(() => [])
              if (ymArtists[0]) {
                const tracks = await window.api.ymArtistTracks(ymArtists[0].id).catch(() => [])
                if (tracks[0]) {
                  pushCand(tracks[0])
                  continue
                }
              }
              const ytArtists = await window.api.ytmSearchArtists(a).catch(() => [])
              if (ytArtists[0]) {
                const tracks = await window.api.ytmArtistTracks(ytArtists[0].id).catch(() => [])
                if (tracks[0]) {
                  pushCand(tracks[0])
                  continue
                }
              }
            } catch {
              /* try next */
            }
          }
        }

        if (cands.length === 0) {
          set({ mixes: [], mixesLoading: false })
          return
        }

        // Rotate seeds by day (or randomly when manually refreshed)
        const rot = force ? Math.floor(Math.random() * cands.length) : Math.floor(Date.now() / 86_400_000)
        const ordered = cands.map((_, i) => cands[(i + rot) % cands.length])
        const chosen = ordered.slice(0, Math.min(14, cands.length))

        const buildSpotifyMixTracks = async (track: Track, bareId: string): Promise<Track[]> => {
          let artistId = track.artistId
          if (!artistId) {
            const artistObj = await window.api.spTrackArtist(bareId).catch(() => null)
            artistId = artistObj?.id
          }
          if (!artistId && track.artist) {
            const artists = await window.api.spSearchArtists(track.artist).catch(() => [])
            artistId = artists[0]?.id
          }
          if (!artistId) return []
          const [topTracks, similar] = await Promise.all([
            window.api.spArtistTracks(artistId).catch(() => []),
            window.api.spSimilarArtists(artistId).catch(() => [])
          ])
          const simTracks = await Promise.all(
            similar.slice(0, 3).map((ar) => window.api.spArtistTracks(ar.id).catch(() => []))
          )
          return [...topTracks.slice(0, 8), ...simTracks.flatMap((list) => list.slice(0, 5))]
        }

        const mixes: Mix[] = []
        let n = 1
        for (const c of chosen) {
          if (mixes.length >= 10) break
          try {
            let related: Track[] = []
            if (c.track.providerId === 'yandex') {
              related = (await window.api.ymTrackWave(c.bareId)).tracks
            } else if (c.track.providerId === 'youtube') {
              related = await window.api.ytmRelated(c.bareId)
            } else if (c.track.providerId === 'spotify') {
              related = await buildSpotifyMixTracks(c.track, c.bareId)
            } else {
              related = await window.api.scRelated(c.bareId)
            }
            const tseen = new Set<string>()
            const tracks: Track[] = []
            for (const t of [c.track, ...related]) {
              if (!tseen.has(t.id)) {
                tseen.add(t.id)
                tracks.push(t)
              }
            }
            if (tracks.length < 4) continue
            const artist = c.track.artist || 'your likes'
            mixes.push({
              id: `mix-${today}-${n}`,
              title: `${artist} Mix`,
              subtitle: `Based on ${artist} & similar artists`,
              cover: tracks.find((t) => t.artwork)?.artwork,
              tracks
            })
            n++
          } catch {
            /* skip this seed */
          }
        }
        set({ mixes, mixesReal: false, mixesLoading: false })
        persist(mixes, false)
      } catch {
        set({ mixesLoading: false })
      }
    },

    openMix(mix) {
      pushNav({ kind: 'mix', mix })
      set({ source: 'mix', selectedMix: mix })
    },

    toggleLyrics() {
      set({ lyricsOpen: !get().lyricsOpen })
    },

    toggleRightPanel() {
      set({ rightOpen: !get().rightOpen })
    },

    setSettingsOpen(open) {
      set({ settingsOpen: open })
    },

    setEqOpen(open) {
      set({ eqOpen: open })
    },

    setTheme(theme) {
      set({ theme })
      try {
        localStorage.setItem('lp.theme', theme)
      } catch {
        /* ignore */
      }
    },

    setSkin(skin) {
      const v = skin === 'oldgen' ? 'oldgen' : skin === 'liquid' ? 'liquid' : 'nextgen'
      set({ skin: v })
      try {
        localStorage.setItem('lp.skin', v)
      } catch {
        /* ignore */
      }
    },

    setVisual(visual) {
      const v = visual === 'universal' ? 'universal' : 'default'
      set({ visual: v })
      try {
        localStorage.setItem('lp.visual', v)
      } catch {
        /* ignore */
      }
    },

    setGraphics(g) {
      const v = ['balanced', 'optimized', 'performance'].includes(g) ? g : 'standard'
      set({ graphics: v })
      try {
        localStorage.setItem('lp.graphics', v)
      } catch {
        /* ignore */
      }
    },

    setFpsLimit(n) {
      const v = Math.max(15, Math.min(120, Math.round(n)))
      set({ fpsLimit: v })
      try {
        localStorage.setItem('lp.fpsLimit', String(v))
      } catch {
        /* ignore */
      }
    },

    setDisableVisualizers(v) {
      set({ disableVisualizers: v })
      try {
        localStorage.setItem('lp.disableVisualizers', v ? '1' : '0')
      } catch {
        /* ignore */
      }
    },

    setBorderless(v) {
      set({ borderless: v })
      try {
        localStorage.setItem('lp.borderless', v ? '1' : '0')
      } catch {
        /* ignore */
      }
    },

    setCoverCacheScope(scope) {
      setCoverCacheScopePref(scope)
      set({ coverCacheScope: scope })
    },

    async clearCoverCache() {
      await clearStoredCoverCache()
    },

    setCustomAccent(hex) {
      // Choosing a custom color implies switching to the custom theme.
      set({ customAccent: hex, theme: 'custom' })
      try {
        localStorage.setItem('lp.customAccent', hex)
        localStorage.setItem('lp.theme', 'custom')
      } catch {
        /* ignore */
      }
    },

    async pickBackground() {
      const url = await window.api.pickBackground()
      if (url) {
        // New image → reset framing to centered/fit, then open the framing modal.
        set({ customBg: url, bgKind: 'image', bgPosX: 50, bgPosY: 50, bgZoom: 1, framingOpen: true })
        try {
          localStorage.setItem('lp.bg', url)
          localStorage.setItem('lp.bgKind', 'image')
          localStorage.setItem('lp.bgPosX', '50')
          localStorage.setItem('lp.bgPosY', '50')
          localStorage.setItem('lp.bgZoom', '1')
        } catch {
          /* ignore */
        }
      }
    },

    async pickBackgroundVideo() {
      const url = await window.api.pickVideo()
      if (url) {
        // Same deal as an image: reset the framing so a leftover zoom/pan from the
        // previous wallpaper can't crop the new clip, then offer to frame it.
        set({ customBg: url, bgKind: 'video', bgPosX: 50, bgPosY: 50, bgZoom: 1, framingOpen: true })
        try {
          localStorage.setItem('lp.bg', url)
          localStorage.setItem('lp.bgKind', 'video')
          localStorage.setItem('lp.bgPosX', '50')
          localStorage.setItem('lp.bgPosY', '50')
          localStorage.setItem('lp.bgZoom', '1')
        } catch {
          /* ignore */
        }
      }
    },

    clearBackground() {
      set({ customBg: null, bgKind: 'image', framingOpen: false, bgPosX: 50, bgPosY: 50, bgZoom: 1 })
      try {
        localStorage.removeItem('lp.bg')
        localStorage.removeItem('lp.bgKind')
      } catch {
        /* ignore */
      }
    },

    async setTrackCover(trackId) {
      // Reuse the same image picker as backgrounds/avatars — returns a media://
      // url pointing at the chosen file (no copy), or null if cancelled.
      const url = await window.api.pickBackground()
      if (!url) return
      const next = { ...get().customCovers, [trackId]: url }
      set({ customCovers: next })
      try {
        localStorage.setItem('lp.customCovers', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    resetTrackCover(trackId) {
      // Remove the override → the provider (SoundCloud/Yandex/local) artwork shows again.
      const next = { ...get().customCovers }
      if (!(trackId in next)) return
      delete next[trackId]
      set({ customCovers: next })
      try {
        localStorage.setItem('lp.customCovers', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    setKeybinding(actionId, combo) {
      // One combo maps to exactly one action — drop it from whoever held it
      // before (Discord-style reassignment), then assign it here.
      const next: Record<string, string> = {}
      for (const [a, c] of Object.entries(get().keybindings)) {
        if (c !== combo) next[a] = c
      }
      next[actionId] = combo
      set({ keybindings: next })
      try {
        localStorage.setItem('lp.keybindings', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    clearKeybinding(actionId) {
      const next = { ...get().keybindings }
      if (!(actionId in next)) return
      delete next[actionId]
      set({ keybindings: next })
      try {
        localStorage.setItem('lp.keybindings', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    async setTabCover(tabKey) {
      if (!tabKey) return
      // Same image picker as track covers/backgrounds (media:// on desktop, data:
      // on mobile), so the chosen image survives reloads via localStorage.
      const url = await window.api.pickBackground()
      if (!url) return
      const next = { ...get().customTabCovers, [tabKey]: url }
      set({ customTabCovers: next })
      try {
        localStorage.setItem('lp.customTabCovers', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    resetTabCover(tabKey) {
      const next = { ...get().customTabCovers }
      if (!(tabKey in next)) return
      delete next[tabKey]
      set({ customTabCovers: next })
      try {
        localStorage.setItem('lp.customTabCovers', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    linkScComments(trackId, scTrackId) {
      if (!trackId || !scTrackId) return
      const next = { ...get().scCommentLinks, [trackId]: scTrackId }
      set({ scCommentLinks: next })
      try {
        localStorage.setItem('lp.scCommentLinks', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    unlinkScComments(trackId) {
      const next = { ...get().scCommentLinks }
      if (!(trackId in next)) return
      delete next[trackId]
      set({ scCommentLinks: next })
      try {
        localStorage.setItem('lp.scCommentLinks', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    async setKaraokeImage(trackId) {
      const url = await window.api.pickBackground()
      if (url) applyKaraokeBg(trackId, { type: 'image', url })
    },

    async setKaraokeVideoFile(trackId) {
      const url = await window.api.pickVideo()
      if (url) applyKaraokeBg(trackId, { type: 'video', url })
    },

    resetKaraokeBg(trackId) {
      const next = { ...get().karaokeBgs }
      if (!(trackId in next)) return
      delete next[trackId]
      set({ karaokeBgs: next })
      try {
        localStorage.setItem('lp.karaokeBgs', JSON.stringify(next))
      } catch {
        /* ignore */
      }
    },

    resetKaraokeBgAll() {
      if (!get().karaokeBgAll) return
      set({ karaokeBgAll: null })
      try {
        localStorage.removeItem('lp.karaokeBgAll')
      } catch {
        /* ignore */
      }
    },

    setKaraokeBgScope(scope) {
      set({ karaokeBgScope: scope })
      try {
        localStorage.setItem('lp.karaokeBgScope', scope)
      } catch {
        /* ignore */
      }
    },

    setPlayerBarWidth(pct) {
      const w = Math.min(95, Math.max(45, Math.round(pct)))
      set({ playerBarWidth: w })
      try {
        localStorage.setItem('lp.playerBarW', String(w))
      } catch {
        /* ignore */
      }
    },

    setPlayerBarHeight(pct) {
      const h = Math.min(100, Math.max(60, Math.round(pct)))
      set({ playerBarHeight: h })
      try {
        localStorage.setItem('lp.playerBarH', String(h))
      } catch {
        /* ignore */
      }
    },

    setUiScale(pct) {
      const s = Math.min(130, Math.max(80, Math.round(pct / 5) * 5))
      set({ uiScale: s })
      try {
        localStorage.setItem('lp.uiScale', String(s))
      } catch {
        /* ignore */
      }
    },

    setBgFraming(f) {
      set((s) => {
        const next = {
          bgPosX: f.x ?? s.bgPosX,
          bgPosY: f.y ?? s.bgPosY,
          bgZoom: f.zoom ?? s.bgZoom
        }
        try {
          localStorage.setItem('lp.bgPosX', String(next.bgPosX))
          localStorage.setItem('lp.bgPosY', String(next.bgPosY))
          localStorage.setItem('lp.bgZoom', String(next.bgZoom))
        } catch {
          /* ignore */
        }
        return next
      })
    },

    setBgScope(scope) {
      set({ bgScope: scope })
      try {
        localStorage.setItem('lp.bgScope', scope)
      } catch {
        /* ignore */
      }
    },

    openFraming() {
      if (get().customBg) set({ framingOpen: true, framingTarget: 'bg' })
    },

    closeFraming() {
      set({ framingOpen: false })
    },

    setAvatarFraming(f) {
      set((s) => {
        const next = {
          avPosX: f.x ?? s.avPosX,
          avPosY: f.y ?? s.avPosY,
          avZoom: f.zoom ?? s.avZoom
        }
        try {
          localStorage.setItem('lp.avPosX', String(next.avPosX))
          localStorage.setItem('lp.avPosY', String(next.avPosY))
          localStorage.setItem('lp.avZoom', String(next.avZoom))
        } catch {
          /* ignore */
        }
        return next
      })
    },

    openAvatarFraming() {
      const { profileAvatar, scAuth } = get()
      if (profileAvatar || scAuth?.avatar) set({ framingOpen: true, framingTarget: 'avatar' })
    },

    setShowSearchAlbums(v) {
      set({ showSearchAlbums: v })
      localStorage.setItem('lp.searchAlbums', v ? '1' : '0')
    },

    setShowSearchPlaylists(v) {
      set({ showSearchPlaylists: v })
      localStorage.setItem('lp.searchPlaylists', v ? '1' : '0')
    },

    setShowHomeMixes(v) {
      set({ showHomeMixes: v })
      localStorage.setItem('lp.homeMixes', v ? '1' : '0')
    },

    setShowSidebarMixes(v) {
      set({ showSidebarMixes: v })
      localStorage.setItem('lp.sbMixes', v ? '1' : '0')
    },

    setShowSidebarArtists(v) {
      set({ showSidebarArtists: v })
      localStorage.setItem('lp.sbArtists', v ? '1' : '0')
    },

    setCompact(v) {
      set({ compact: v })
      localStorage.setItem('lp.compact', v ? '1' : '0')
    },
    setKaraokeCrumble(v) {
      set({ karaokeCrumble: v })
      localStorage.setItem('lp.karaokeCrumble', v ? '1' : '0')
    },

    toggleSidebar() {
      const v = !get().sidebarCollapsed
      set({ sidebarCollapsed: v })
      localStorage.setItem('lp.sidebarCollapsed', v ? '1' : '0')
    },

    setLyricsSize(v) {
      set({ lyricsSize: v })
      localStorage.setItem('lp.lyricsSize', v)
    },

    setLang(v) {
      set({ lang: v })
      localStorage.setItem('lp.lang', v)
    },

    setResumeSession(v) {
      set({ resumeSession: v })
      localStorage.setItem('lp.resume', v ? '1' : '0')
    },

    setGeniusFallback(v) {
      set({ geniusFallback: v })
      localStorage.setItem('lp.genius', v ? '1' : '0')
    },

    setMirrorLikes(v) {
      set({ mirrorLikes: v })
      localStorage.setItem('lp.mirrorLikes', v ? '1' : '0')
    },

    async setLaunchAtStartup(v) {
      set({ launchAtStartup: v })
      try {
        await window.api.setLaunchAtStartup(v)
      } catch {
        /* ignore */
      }
    },

    async setHwAccel(v) {
      set({ hwAccel: v })
      try {
        await window.api.setHardwareAcceleration(v)
      } catch {
        /* ignore */
      }
    },

    setWindowScaleMode(mode) {
      set({ windowScaleMode: mode })
      try {
        localStorage.setItem('lp.windowScaleMode', mode)
      } catch {
        /* ignore */
      }
      void window.api?.setAutoWindowScale?.(mode)
    },

    async loadPrefs() {
      try {
        const v = await window.api.getLaunchAtStartup()
        set({ launchAtStartup: v })
      } catch {
        /* ignore */
      }
      try {
        const h = await window.api.getHardwareAcceleration()
        set({ hwAccel: h })
      } catch {
        /* ignore */
      }
      void window.api?.setAutoWindowScale?.(get().windowScaleMode)
    },

    async clearLyricsCache() {
      clearAllPreloadedLyricsCache()
      try {
        await window.api.clearLyricsCache()
      } catch {
        /* ignore */
      }
    },

    async clearMixesCache() {
      try {
        localStorage.removeItem('lp.mixes.v2')
      } catch {
        /* ignore */
      }
      await get().generateMixes(true)
    },

    async setMixSource(mode) {
      set({ mixSource: mode })
      try {
        localStorage.setItem('lp.mixSource', mode)
        localStorage.removeItem('lp.mixes.v2')
      } catch {
        /* ignore */
      }
      await get().generateMixes(true)
    },

    async loadScAuth() {
      try {
        if (await window.api.scIsAuthed()) {
          const me = await window.api.scMe()
          set({ scAuth: me })
          window.api
            .scMyLikes()
            .then((scLikes) => {
              set({ scLikes })
              syncLikedIds()
            })
            .catch(() => {})
        }
      } catch {
        /* not signed in */
      }
    },

    async connectSoundCloud() {
      set({ scConnecting: true })
      try {
        const user = await window.api.scLogin()
        set({ scAuth: user, scConnecting: false })
        if (user) {
          window.api
            .scMyLikes()
            .then((scLikes) => {
              set({ scLikes })
              syncLikedIds()
            })
            .catch(() => {})
          try {
            localStorage.removeItem('lp.mixes.v2')
          } catch {
            /* ignore */
          }
          await get().generateMixes(true)
        }
      } catch {
        set({ scConnecting: false })
      }
    },

    async connectSoundCloudWithToken(token) {
      if (!window.api?.scLoginWithToken) return false
      set({ scConnecting: true })
      try {
        const user = await window.api.scLoginWithToken(token)
        set({ scAuth: user, scConnecting: false })
        if (!user) return false
        window.api
          .scMyLikes()
          .then((scLikes) => {
            set({ scLikes })
            syncLikedIds()
          })
          .catch(() => {})
        try {
          localStorage.removeItem('lp.mixes.v2')
        } catch {
          /* ignore */
        }
        await get().generateMixes(true)
        return true
      } catch {
        set({ scConnecting: false })
        return false
      }
    },

    async disconnectSoundCloud() {
      try {
        await window.api.scLogout()
      } catch {
        /* ignore */
      }
      set({ scAuth: null, scLikes: [] })
      syncLikedIds()
      try {
        localStorage.removeItem('lp.mixes.v2')
      } catch {
        /* ignore */
      }
      await get().generateMixes(true)
    },

    async loadYmAuth() {
      try {
        if (await window.api.ymIsAuthed()) {
          const me = await window.api.ymMe()
          set({ ymAuth: me })
        }
      } catch {
        /* not signed in */
      }
    },

    async connectYandex() {
      set({ ymConnecting: true })
      try {
        const user = await window.api.ymLogin()
        set({ ymAuth: user, ymConnecting: false })
        if (user) get().loadMyWave()
      } catch {
        set({ ymConnecting: false })
      }
    },

    async disconnectYandex() {
      try {
        await window.api.ymLogout()
      } catch {
        /* ignore */
      }
      set({ ymAuth: null, myWave: null })
    },

    async loadYtmAuth() {
      try {
        if (await window.api.ytmIsAuthed?.()) {
          const me = await window.api.ytmMe?.()
          set({ ytmAuth: me ?? null })
        }
      } catch {
        /* not signed in */
      }
    },

    async connectYouTube() {
      if (typeof window.api.ytmLogin !== 'function') return
      set({ ytmConnecting: true })
      try {
        const user = await window.api.ytmLogin()
        set({ ytmAuth: user, ytmConnecting: false })
      } catch {
        set({ ytmConnecting: false })
      }
    },

    async disconnectYouTube() {
      try {
        await window.api.ytmLogout?.()
      } catch {
        /* ignore */
      }
      set({ ytmAuth: null })
    },

    async loadSpAuth() {
      try {
        if (await window.api.spIsAuthed?.()) {
          const me = await window.api.spMe?.()
          set({ spAuth: me ?? null })
          if (me && get().likes.some((t) => t.providerId === 'spotify')) {
            void window.api
              .spMyLikes?.()
              .then(async (fresh) => {
                if (!fresh?.length) return
                const updated = await window.api.refreshLikesAvailability?.(fresh)
                if (updated) {
                  set({ likes: updated })
                  syncLikedIds()
                }
              })
              .catch(() => {})
          }
        }
      } catch {
        /* not signed in */
      }
    },

    async connectSpotify() {
      if (typeof window.api.spLogin !== 'function') return
      set({ spConnecting: true })
      try {
        const user = await window.api.spLogin()
        set({ spAuth: user, spConnecting: false })
      } catch {
        set({ spConnecting: false })
      }
    },

    async disconnectSpotify() {
      try {
        await window.api.spLogout?.()
      } catch {
        /* ignore */
      }
      set({ spAuth: null })
    },

    async importSpotifyLikes() {
      if (!get().spAuth) return 0
      const before = get().likes.length
      try {
        const tracks = await window.api.spMyLikes()
        if (!tracks.length) return 0
        await window.api.refreshLikesAvailability?.(tracks)
        const likes = await window.api.addManyLikes(tracks)
        set({ likes })
        syncLikedIds()
        void warmCoverCache(
          tracks
            .map((t) => upgradeCoverUrl(t.artwork) || t.artwork)
            .filter((u): u is string => Boolean(u)),
          true
        )
        return likes.length - before
      } catch (e) {
        set({ error: `Spotify: ${e instanceof Error ? e.message : String(e)}` })
        return 0
      }
    },

    async importYandexLikes() {
      if (!get().ymAuth) return 0
      const before = get().likes.length
      try {
        const tracks = await window.api.ymMyLikes()
        if (!tracks.length) return 0
        const likes = await window.api.addManyLikes(tracks)
        set({ likes })
        syncLikedIds()
        void warmCoverCache(
          tracks
            .map((t) => upgradeCoverUrl(t.artwork) || t.artwork)
            .filter((u): u is string => Boolean(u)),
          true
        )
        return likes.length - before
      } catch (e) {
        set({ error: `Yandex: ${e instanceof Error ? e.message : String(e)}` })
        return 0
      }
    },

    async importSoundcloudLikes() {
      if (!get().scAuth) return 0
      const before = get().likes.length
      try {
        const tracks = await window.api.scMyLikes()
        if (!tracks.length) return 0
        const likes = await window.api.addManyLikes(tracks)
        set({ likes })
        syncLikedIds()
        void warmCoverCache(
          tracks
            .map((t) => upgradeCoverUrl(t.artwork) || t.artwork)
            .filter((u): u is string => Boolean(u)),
          true
        )
        return likes.length - before
      } catch (e) {
        set({ error: `SoundCloud: ${e instanceof Error ? e.message : String(e)}` })
        return 0
      }
    },

    async removeImportedLikes(provider) {
      const before = get().likes.length
      try {
        const likes = await window.api.removeProviderLikes(provider)
        set({ likes })
        syncLikedIds()
        return before - likes.length
      } catch {
        return 0
      }
    },

    async loadMyWave() {
      if (!get().ymAuth) {
        set({ myWave: null })
        return
      }
      try {
        const wave = await window.api.ymMyWave()
        if (wave.tracks.length >= 4) {
          set({
            myWave: {
              id: 'ym-wave',
              title: get().lang === 'ru' ? 'Моя волна' : 'My Wave',
              subtitle: get().lang === 'ru' ? 'Персональная волна Яндекса' : 'Yandex personal radio',
              cover: wave.cover,
              tracks: wave.tracks
            }
          })
        } else {
          set({ myWave: null })
        }
      } catch {
        set({ myWave: null })
      }
    },

    setProfileName(name) {
      set({ profileName: name })
      try {
        localStorage.setItem('lp.profileName', name)
      } catch {
        /* ignore */
      }
    },

    async pickProfileAvatar() {
      // Reuses the image-picker IPC (returns a media:// URL or null).
      const url = await window.api.pickBackground()
      if (url) {
        // Reset framing to centered/fit, then open the framing modal for the avatar.
        set({
          profileAvatar: url,
          avPosX: 50,
          avPosY: 50,
          avZoom: 1,
          framingOpen: true,
          framingTarget: 'avatar'
        })
        try {
          localStorage.setItem('lp.profileAvatar', url)
          localStorage.setItem('lp.avPosX', '50')
          localStorage.setItem('lp.avPosY', '50')
          localStorage.setItem('lp.avZoom', '1')
        } catch {
          /* ignore */
        }
      }
    },

    clearProfileAvatar() {
      set({ profileAvatar: null })
      try {
        localStorage.removeItem('lp.profileAvatar')
      } catch {
        /* ignore */
      }
    },

    async loadLibrary() {
      set({ loading: true })
      const state = await window.api.getLibrary()
      set({ tracks: state.tracks, folders: state.folders, loading: false })
    },

    async addFolder() {
      set({ loading: true })
      const state = await window.api.addFolder()
      set({ tracks: state.tracks, folders: state.folders, loading: false })
    },

    async removeFolder(folder) {
      set({ loading: true })
      const state = await window.api.removeFolder(folder)
      set({ tracks: state.tracks, folders: state.folders, loading: false })
    },

    async rescan() {
      set({ loading: true })
      const state = await window.api.rescan()
      set({ tracks: state.tracks, folders: state.folders, loading: false })
    },

    playQueue(tracks, startIndex) {
      if (tracks.length === 0) return
      set({ queue: tracks, waveActive: false, waveStationId: null })
      loadIndex(startIndex, true)
      persistQueue()
    },

    enqueue(tracks) {
      if (tracks.length === 0) return
      const { queue, currentIndex } = get()
      // Nothing playing yet → just start the list (an empty queue can't show
      // "next up", so appending alone would silently swallow the tracks).
      if (currentIndex < 0 || queue.length === 0) {
        get().playQueue(tracks, 0)
        return
      }
      set({ queue: [...queue, ...tracks] })
      persistQueue()
    },

    async playMyWave(startIndex = 0) {
      // Pull a FRESH batch every time the wave starts (the cached myWave is only
      // for the home/wave-page preview) — otherwise each start replays the same
      // tracks. loadMyWave re-fetches from the rotor and rotates via feedback.
      await get().loadMyWave()
      const wave = get().myWave
      if (!wave || wave.tracks.length === 0) return
      set({ queue: wave.tracks, waveActive: true, waveStationId: 'user:onyourwave' })
      // The fresh batch may differ in length from what the caller saw — clamp the
      // start index so a stale random/shuffle index can't fall off the end.
      loadIndex(Math.min(Math.max(0, startIndex), wave.tracks.length - 1), true)
      persistQueue()
    },

    playWaveTrack(index) {
      // Play the CURRENT cached wave tracks as-is (no re-fetch), so the cover the
      // user clicked is exactly what plays. The wave stays active and keeps
      // refilling near the end via the normal feedback path.
      const wave = get().myWave
      if (!wave || wave.tracks.length === 0) return
      set({ queue: wave.tracks, waveActive: true, waveStationId: 'user:onyourwave' })
      loadIndex(Math.min(Math.max(0, index), wave.tracks.length - 1), true)
      persistQueue()
    },

    async startTrackRadio(track) {
      if (track.providerId === 'yandex') {
        if (!get().ymAuth) return
        const bare = String(track.uri).replace(/^ym:/, '')
        const wave = await window.api.ymTrackWave(bare)
        if (!wave.tracks.length) return
        set({ queue: wave.tracks, waveActive: true, waveStationId: `track:${bare}`, source: 'wave' })
        loadIndex(0, true)
        persistQueue()
      } else if (track.providerId === 'soundcloud' || track.providerId === 'youtube') {
        await startScStation(track)
      }
    },

    async startArtistRadio(track) {
      if (track.providerId === 'yandex') {
        await get().startArtistRadioById(track.artistId ?? '', 'yandex', track.artist ?? '')
      } else if (track.providerId === 'youtube') {
        if (track.artistId) {
          await get().startArtistRadioById(track.artistId, 'youtube', track.artist ?? '')
        } else {
          await startScStation(track)
        }
      } else if (track.providerId === 'soundcloud') {
        // SoundCloud has no artist-radio API — seed an autopilot station from the track.
        await startScStation(track)
      }
    },

    async startArtistRadioById(artistId, provider, _name) {
      if (provider === 'youtube' && artistId) {
        try {
          const tracks = await window.api.ytmArtistRadio(artistId)
          if (!tracks.length) return
          const queue = arrangeRadio(tracks.slice(1), tracks[0])
          rememberSeen(queue.map((t) => t.id))
          set({ queue, waveActive: false, waveStationId: null, radioActive: false, autopilot: true })
          try {
            localStorage.setItem('lp.autopilot', '1')
          } catch {}
          loadIndex(0, true)
          persistQueue()
        } catch {}
        return
      }
      if (provider !== 'yandex' || !artistId || !get().ymAuth) return
      const wave = await window.api.ymArtistWave(artistId)
      if (!wave.tracks.length) return
      set({ queue: wave.tracks, waveActive: true, waveStationId: `artist:${artistId}`, source: 'wave' })
      loadIndex(0, true)
      persistQueue()
    },

    openRadioSetup() {
      set({ radioSetupOpen: true })
    },

    closeRadioSetup() {
      set({ radioSetupOpen: false })
    },

    async saveRadioConfig(cfg, play = true) {
      const clean: RadioConfig = {
        seedMode: cfg.seedMode,
        seedTrackIds: cfg.seedMode === 'manual' ? [...new Set(cfg.seedTrackIds)] : [],
        scope: cfg.scope
      }
      set({ radioConfig: clean, radioSetupOpen: false })
      try {
        localStorage.setItem('lp.radio', JSON.stringify(clean))
      } catch {
        /* ignore */
      }
      if (play) await get().startPersonalRadio()
    },

    async startPersonalRadio() {
      const cfg = get().radioConfig ?? DEFAULT_RADIO_CONFIG
      if (!get().radioConfig) {
        // Nothing configured yet: ask first, and let the sheet start it.
        set({ radioSetupOpen: true })
        return
      }
      const seeds = resolveSeeds(cfg, mergedLikes())
      if (!seeds.length) {
        set({
          error:
            get().lang === 'ru'
              ? 'Радио строится из ваших лайков — сначала лайкните несколько треков'
              : 'The radio is built from your likes — like a few tracks first',
          radioSetupOpen: true
        })
        return
      }
      set({ radioLoading: true })
      try {
        // When starting/restarting the wave, drop old queue & reset prior seen history
        // while nudging brand-new tracks (not in the just-played wave/recent list) to open.
        const prevAvoid = new Set<string>([
          ...get().queue.map((t) => t.id),
          ...get().recentlyPlayed.slice(0, 12).map((t) => t.id)
        ])
        resetSeen()
        const fresh = await gatherCandidates(seeds, cfg, window.api as never, get().ymAuth != null, {
          preferFreshOver: prevAvoid
        })
        if (!fresh.length) {
          // Usually a scope that nothing can satisfy — e.g. Yandex only, with no
          // Yandex likes (or no account), so there is nothing to expand from.
          set({
            radioLoading: false,
            error:
              get().lang === 'ru'
                ? 'Не нашлось треков под эти настройки — попробуйте другой источник'
                : 'Nothing matched these settings — try another source',
            radioSetupOpen: true
          })
          return
        }
        // Start with a fresh track so restarting the wave immediately surfaces new music.
        const starter = fresh.find((t) => !prevAvoid.has(t.id)) ?? fresh[0]
        const queue = arrangeRadio(fresh, starter)
        rememberSeen(queue.map((t) => t.id))
        set({
          queue,
          currentIndex: -1,
          radioActive: true,
          radioLoading: false,
          waveActive: false,
          waveStationId: null,
          autopilot: false
        })
        loadIndex(0, true)
        persistQueue()
      } catch {
        set({ radioLoading: false })
      }
    },

    restoreQueue() {
      try {
        const raw = localStorage.getItem(QUEUE_KEY)
        if (!raw) return
        // A restore flag left over from the previous launch means the app died
        // while loading that very track, and repeating it would kill this launch
        // too — an Android WebView running out of heap on a downloaded file did
        // exactly that, and the only way out was clearing the app's storage. Bring
        // the queue back, leave the track alone, and let the flag go.
        const crashedRestoring = localStorage.getItem(RESTORE_KEY) === '1'
        localStorage.removeItem(RESTORE_KEY)
        const saved = JSON.parse(raw) as { queue: Track[]; currentIndex: number }
        if (!Array.isArray(saved.queue) || saved.queue.length === 0) return
        set({ queue: saved.queue })
        if (crashedRestoring) return
        if (saved.currentIndex >= 0 && saved.currentIndex < saved.queue.length) {
          localStorage.setItem(RESTORE_KEY, '1')
          loadIndex(saved.currentIndex, false) // restore paused, ready to resume
          window.setTimeout(() => localStorage.removeItem(RESTORE_KEY), RESTORE_SAFE_MS)
        }
      } catch {
        /* ignore corrupt state */
      }
    },

    togglePlay() {
      const { isPlaying, currentIndex, queue } = get()
      if (currentIndex === -1 && queue.length > 0) {
        loadIndex(0, true)
        return
      }
      if (!handle) return
      // A pause/resume mid-crossfade would leave the incoming handle running on its
      // own — collapse the transition first so only one track is live.
      if (crossfading) cancelCrossfade()
      if (isPlaying) handle.pause()
      else handle.play()
    },

    next() {
      const { currentIndex, queue, repeat, shuffle, autopilot, waveActive, radioActive } = get()
      if (queue.length === 0) return
      if (shuffle) {
        const pool = queue
          .map((t, idx) => ({ t, idx }))
          .filter((x) => !isTrackUnplayable(x.t) && (queue.length <= 1 || x.idx !== currentIndex))
        if (pool.length > 0) {
          loadIndex(pool[Math.floor(Math.random() * pool.length)].idx, true)
          return
        }
      }
      const nextIndex = findPlayableIndex(queue, currentIndex + 1, 1)
      if (nextIndex < 0) {
        if (repeat === 'all') {
          const wrap = findPlayableIndex(queue, 0, 1)
          if (wrap >= 0) {
            loadIndex(wrap, true)
            return
          }
        }
        if (radioActive) {
          // Endless personal radio: build the next batch from the seeds and play on.
          set({ isPlaying: false })
          void topUpRadio(true).then((extended) => {
            if (!extended) set({ isPlaying: false })
          })
        } else if (waveActive) {
          // Endless My Wave: pull more radio tracks and continue.
          set({ isPlaying: false })
          void extendQueueWithWave().then((extended) => {
            if (!extended) set({ isPlaying: false })
          })
        } else if (autopilot) {
          // Keep the music going: append related tracks and play on. If nothing
          // comes back, fall back to stopping.
          set({ isPlaying: false })
          void extendQueueWithRelated().then((extended) => {
            if (!extended) set({ isPlaying: false })
          })
        } else {
          set({ isPlaying: false })
        }
        return
      }
      loadIndex(nextIndex, true)
    },

    prev() {
      cancelCrossfade()
      const { currentIndex, queue, positionSec } = get()
      // Standard behavior: restart current track if >3s in, else go back.
      if (positionSec > 3) {
        handle?.seek(0)
        return
      }
      const prevIdx = findPlayableIndex(queue, Math.max(0, currentIndex - 1), -1)
      if (prevIdx >= 0) loadIndex(prevIdx, true)
    },

    jumpTo(index) {
      const { queue } = get()
      const tr = queue[index]
      if (!tr) return
      if (isTrackUnplayable(tr)) {
        set({ altSourcePickerTrack: tr })
        return
      }
      loadIndex(index, true)
    },

    clearUpcoming() {
      const { queue, currentIndex } = get()
      if (currentIndex < 0) return
      set({ queue: queue.slice(0, currentIndex + 1) })
      persistQueue()
    },

    reorderQueue(from, to) {
      const { queue, currentIndex } = get()
      if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return
      const next = queue.slice()
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      // Track where the playing item lands so we never reload it. Pure index math
      // (robust to duplicate track ids in the queue).
      let newIndex = currentIndex
      if (from === currentIndex) {
        newIndex = to
      } else {
        if (from < currentIndex) newIndex--
        if (to <= newIndex) newIndex++
      }
      set({ queue: next, currentIndex: newIndex })
      persistQueue()
    },

    removeFromQueue(index) {
      const { queue, currentIndex } = get()
      if (index < 0 || index >= queue.length) return
      // Removing the currently playing track is handled by skipping to the next one.
      if (index === currentIndex) {
        get().next()
        // After advancing, drop the old track from the queue and fix the index.
        const after = get()
        const q = after.queue.slice()
        q.splice(index, 1)
        set({
          queue: q,
          currentIndex: after.currentIndex > index ? after.currentIndex - 1 : after.currentIndex
        })
        persistQueue()
        return
      }
      const next = queue.slice()
      next.splice(index, 1)
      set({ queue: next, currentIndex: index < currentIndex ? currentIndex - 1 : currentIndex })
      persistQueue()
    },

    seek(sec) {
      cancelCrossfade()
      handle?.seek(sec)
      set({ positionSec: sec })
      updatePresence()
      updateMediaSession()
    },

    setVolume(v) {
      const volume = Math.min(1, Math.max(0, v))
      handle?.setVolume(volume)
      localStorage.setItem(VOLUME_KEY, String(volume))
      set({ volume })
    },

    setPlaybackSpeed(speed) {
      const next = normalizeSpeed(speed)
      handle?.setSpeed?.(next)
      incoming?.setSpeed?.(next)
      setSpeedToneSmoothing(next)
      try {
        localStorage.setItem(SPEED_KEY, String(next))
      } catch {
        /* ignore */
      }
      set({ playbackSpeed: next })
      updateMediaSession()
      publishNowPlaying()
      // Re-sync after the 180ms rate glide completes so OS timeline catches the exact settled speed
      setTimeout(() => {
        syncMediaSessionPosition()
        publishNowPlaying()
      }, 220)
    },

    stepPlaybackSpeed(delta) {
      get().setPlaybackSpeed(get().playbackSpeed + delta)
    },

    cycleRepeat() {
      const order: RepeatMode[] = ['off', 'all', 'one']
      const next = order[(order.indexOf(get().repeat) + 1) % order.length]
      set({ repeat: next })
    },

    toggleShuffle() {
      set({ shuffle: !get().shuffle })
    },

    toggleAutopilot() {
      const autopilot = !get().autopilot
      set({ autopilot })
      try {
        localStorage.setItem('lp.autopilot', autopilot ? '1' : '0')
      } catch {
        /* ignore */
      }
      // If turning it on while sitting at the end of an exhausted queue, kick in now.
      if (autopilot) {
        const { currentIndex, queue, isPlaying } = get()
        if (queue.length > 0 && currentIndex === queue.length - 1 && !isPlaying) {
          void extendQueueWithRelated()
        }
      }
    },

    setNormalizeVolume(v) {
      set({ normalizeVolume: v })
      try {
        localStorage.setItem('lp.normalizeVolume', v ? '1' : '0')
      } catch {
        /* ignore */
      }
      // Apply to the currently playing track right away.
      const { queue, currentIndex, normalizeTargetLufs } = get()
      const track = currentIndex >= 0 ? queue[currentIndex] : undefined
      if (track) {
        handle?.setNormalization(v ? makeupGainDb(track.loudnessLufs, track.peak, normalizeTargetLufs) : 0)
      }
      pushLeveler()
    },

    setNormalizeTargetLufs(n) {
      const t = Math.max(-30, Math.min(-5, Math.round(n)))
      set({ normalizeTargetLufs: t })
      try {
        localStorage.setItem('lp.normalizeTargetLufs', String(t))
      } catch {
        /* ignore */
      }
      const { queue, currentIndex, normalizeVolume } = get()
      const track = currentIndex >= 0 ? queue[currentIndex] : undefined
      if (track && normalizeVolume) {
        handle?.setNormalization(makeupGainDb(track.loudnessLufs, track.peak, t))
      }
      pushLeveler()
    },

    setLevelerStrength(strength) {
      const s: LevelerStrength = strength === 'light' || strength === 'strong' ? strength : 'medium'
      set({ levelerStrength: s })
      try {
        localStorage.setItem('lp.levelerStrength', s)
      } catch {
        /* ignore */
      }
      pushLeveler()
    },

    setTrebleBoost(v) {
      set({ trebleBoost: v })
      // The EQ module owns the value and its persistence (it is part of the curve);
      // this state is the reactive mirror Settings renders from.
      setEqTrebleBoost(v)
    },

    setCrossfadeSec(n) {
      const s = Math.max(0, Math.min(12, Math.round(n)))
      set({ crossfadeSec: s })
      try {
        localStorage.setItem('lp.crossfadeSec', String(s))
      } catch {
        /* ignore */
      }
    }
  }
})

// Seed the audio graph with the persisted leveling config. Done here rather than
// inside `create` because it reads the finished state; the graph itself is built on
// first play and re-reads this then, so ordering does not matter.
setLevelerConfig({
  enabled: usePlayer.getState().normalizeVolume,
  targetLufs: usePlayer.getState().normalizeTargetLufs,
  strength: usePlayer.getState().levelerStrength
})
setSpeedToneSmoothing(usePlayer.getState().playbackSpeed)

// Mirror EQ curve & live spectrum levels for desktop background YouTube Music playback.
if (
  typeof document !== 'undefined' &&
  !document.documentElement.classList.contains('m') &&
  typeof window !== 'undefined' &&
  typeof window.api?.ytmWebSetEq === 'function'
) {
  const pushYtmEq = (st: { gains: number[]; enabled: boolean }): void => {
    void window.api.ytmWebSetEq?.(st.gains, st.enabled).catch(() => {})
  }
  pushYtmEq(getEffectiveEqState())
  onEqChange(pushYtmEq)

  if (typeof window.api?.onYtmLevels === 'function') {
    let lastYtmBins: number[] = []
    let lastYtmAt = 0
    window.api.onYtmLevels((bins) => {
      lastYtmBins = bins
      lastYtmAt = Date.now()
    })
    setExternalLevelSource((out) => {
      const s = usePlayer.getState()
      const cur = s.currentIndex >= 0 ? s.queue[s.currentIndex] : undefined
      if (!s.isPlaying || !cur) return false
      const effProv = cur.altSource ? cur.altSource.providerId : cur.providerId
      if (effProv !== 'youtube' && cur.providerId !== 'spotify') return false
      if (Date.now() - lastYtmAt > 250 || lastYtmBins.length === 0) return false
      const n = out.length
      for (let i = 0; i < n; i++) {
        const idx = Math.min(lastYtmBins.length - 1, Math.floor((i / n) * lastYtmBins.length))
        out[i] = lastYtmBins[idx] || 0
      }
      return true
    })
  }
}
