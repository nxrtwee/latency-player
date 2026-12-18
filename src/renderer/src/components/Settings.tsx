import { useEffect, useMemo, useRef, useState } from 'react'
import { usePlayer, type SpotifyConvertMode, type SpotifyConvertTarget } from '../store'
import { useT } from '../i18n'
import type { Album, Track } from '@shared/types'
import { Toggle } from './Toggle'
import { ColorPicker } from './ColorPicker'
import { OverlayScrollbar } from './OverlayScrollbar'
import { grabScroll } from '../grabScroll'
import {
  BackIcon,
  ChevronRightIcon,
  CloseIcon,
  ClockIcon,
  DevicesIcon,
  EqualizerIcon,
  FolderIcon,
  LyricsIcon,
  PlayIcon,
  RealSoundCloudIcon,
  RealYandexMusicIcon,
  RealYouTubeMusicIcon,
  RealSpotifyIcon
} from './Icons'
import { Logo } from './Logo'
import { HotkeysSettings } from './HotkeysSettings'

const THEMES = [
  { id: 'crimson', label: 'Crimson', color: '#ff2e54' },
  { id: 'purple', label: 'Purple', color: '#8b5cff' },
  { id: 'blue', label: 'Blue', color: '#3aa0ff' },
  { id: 'pink', label: 'Pink', color: '#ff48d0' }
]

export function Settings(): JSX.Element {
  const [closing, setClosing] = useState(false)
  const close = (): void => {
    setClosing(true)
    setTimeout(() => usePlayer.getState().setSettingsOpen(false), 200)
  }

  const scAuth = usePlayer((s) => s.scAuth)
  const scConnecting = usePlayer((s) => s.scConnecting)
  const connectSoundCloud = usePlayer((s) => s.connectSoundCloud)
  const connectSoundCloudWithToken = usePlayer((s) => s.connectSoundCloudWithToken)
  const disconnectSoundCloud = usePlayer((s) => s.disconnectSoundCloud)
  const [scTokenOpen, setScTokenOpen] = useState(false)
  const [scTokenVal, setScTokenVal] = useState('')
  const [scTokenErr, setScTokenErr] = useState(false)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const ymConnecting = usePlayer((s) => s.ymConnecting)
  const connectYandex = usePlayer((s) => s.connectYandex)
  const disconnectYandex = usePlayer((s) => s.disconnectYandex)
  const ytmAuth = usePlayer((s) => s.ytmAuth)
  const ytmConnecting = usePlayer((s) => s.ytmConnecting)
  const connectYouTube = usePlayer((s) => s.connectYouTube)
  const disconnectYouTube = usePlayer((s) => s.disconnectYouTube)
  const spAuth = usePlayer((s) => s.spAuth)
  const spConnecting = usePlayer((s) => s.spConnecting)
  const connectSpotify = usePlayer((s) => s.connectSpotify)
  const disconnectSpotify = usePlayer((s) => s.disconnectSpotify)
  const importYandexLikes = usePlayer((s) => s.importYandexLikes)
  const importSoundcloudLikes = usePlayer((s) => s.importSoundcloudLikes)
  const importSpotifyLikes = usePlayer((s) => s.importSpotifyLikes)
  const removeImportedLikes = usePlayer((s) => s.removeImportedLikes)
  const mixSource = usePlayer((s) => s.mixSource)
  const setMixSource = usePlayer((s) => s.setMixSource)

  // Import / remove-imported button state: 'idle' | 'busy' | a result message.
  const [scImport, setScImport] = useState<'idle' | 'busy' | string>('idle')
  const [ymImport, setYmImport] = useState<'idle' | 'busy' | string>('idle')
  const [spImport, setSpImport] = useState<'idle' | 'busy' | string>('idle')
  const [scRemove, setScRemove] = useState<'idle' | 'busy' | string>('idle')
  const [ymRemove, setYmRemove] = useState<'idle' | 'busy' | string>('idle')
  const [spRemove, setSpRemove] = useState<'idle' | 'busy' | string>('idle')
  const [scExport, setScExport] = useState<'idle' | 'busy' | string>('idle')
  const [ymExport, setYmExport] = useState<'idle' | 'busy' | string>('idle')
  const [spExport, setSpExport] = useState<'idle' | 'busy' | string>('idle')
  const t2 = useT()
  async function runImport(
    fn: () => Promise<number>,
    setState: (v: 'idle' | 'busy' | string) => void
  ): Promise<void> {
    setState('busy')
    const n = await fn()
    setState(n > 0 ? `${t2('imported')} ${n}` : t2('importedNone'))
    setTimeout(() => setState('idle'), 4000)
  }
  async function runRemove(
    provider: 'soundcloud' | 'yandex' | 'spotify',
    setState: (v: 'idle' | 'busy' | string) => void
  ): Promise<void> {
    setState('busy')
    const n = await removeImportedLikes(provider)
    setState(n > 0 ? `${t2('removed')} ${n}` : t2('removedNone'))
    setTimeout(() => setState('idle'), 4000)
  }
  const importLabel = (s: 'idle' | 'busy' | string): string =>
    s === 'busy' ? t2('importing') : s === 'idle' ? t2('importLikes') : s
  const removeLabel = (s: 'idle' | 'busy' | string): string =>
    s === 'busy' ? t2('removing') : s === 'idle' ? t2('removeImported') : s
  // Export current local likes for one provider out to its service. Counts only
  // that provider's successes from the combined result.
  async function runExport(
    provider: 'soundcloud' | 'yandex' | 'spotify',
    setState: (v: 'idle' | 'busy' | string) => void
  ): Promise<void> {
    setState('busy')
    try {
      // SC exports crawl (~15-20s/like) to stay under DataDome — show live
      // progress so the long-running button doesn't look frozen.
      const n = await exportLikesToServices(provider, (done, total) =>
        setState(`${t2('exporting')} ${done}/${total}`)
      )
      setState(`${t2('exported')} ${n}`)
    } catch {
      setState(t2('exportLikes'))
    }
    setTimeout(() => setState('idle'), 4000)
  }
  const exportLabel = (s: 'idle' | 'busy' | string): string =>
    s === 'busy' ? t2('exporting') : s === 'idle' ? t2('exportLikes') : s

  // --- likes sync through our own JSON file (store: export/importLikesFile) ----
  const exportLikesFile = usePlayer((s) => s.exportLikesFile)
  const importLikesFile = usePlayer((s) => s.importLikesFile)
  const [fileSync, setFileSync] = useState<'idle' | 'export' | 'import'>('idle')
  // One shared result line under the two buttons: a path after an export, a count
  // after an import, a reason after a refusal. Sticks around (no timeout) — the
  // path is the one thing the user has to be able to read and act on.
  const [fileSyncMsg, setFileSyncMsg] = useState<string | null>(null)

  async function runFileExport(): Promise<void> {
    setFileSync('export')
    setFileSyncMsg(null)
    const r = await exportLikesFile()
    setFileSync('idle')
    if (r.status === 'cancelled') return
    if (r.status === 'empty') return setFileSyncMsg(t2('likesSyncNothing'))
    if (r.status === 'failed') return setFileSyncMsg(t2('likesSyncFailed'))
    const skipped = r.skipped ? ` · ${r.skipped} ${t2('likesSyncSkipped')}` : ''
    setFileSyncMsg(`${t2('likesSyncExported')}: ${r.count}${skipped}\n${r.path ?? ''}`)
  }

  async function runFileImport(): Promise<void> {
    setFileSync('import')
    setFileSyncMsg(null)
    const r = await importLikesFile()
    setFileSync('idle')
    switch (r.status) {
      case 'cancelled':
        return
      case 'notBundle':
      case 'notJson':
        return setFileSyncMsg(t2('likesSyncNotBundle'))
      case 'tooNew':
        return setFileSyncMsg(t2('likesSyncTooNew'))
      case 'empty':
        return setFileSyncMsg(t2('likesSyncEmpty'))
      case 'failed':
        return setFileSyncMsg(t2('likesSyncFailed'))
      default:
        // Zero added is a success too — the order was still applied.
        setFileSyncMsg(
          `${t2('likesSyncAdded')}: ${r.added} · ${r.total} ${t2('yourLikes').toLowerCase()} · ${t2('likesSyncOrdered')}`
        )
    }
  }

  const theme = usePlayer((s) => s.theme)
  const setTheme = usePlayer((s) => s.setTheme)
  const skin = usePlayer((s) => s.skin)
  const setSkin = usePlayer((s) => s.setSkin)
  const visual = usePlayer((s) => s.visual)
  const setVisual = usePlayer((s) => s.setVisual)
  const graphics = usePlayer((s) => s.graphics)
  const setGraphics = usePlayer((s) => s.setGraphics)
  const fpsLimit = usePlayer((s) => s.fpsLimit)
  const setFpsLimit = usePlayer((s) => s.setFpsLimit)
  const disableVisualizers = usePlayer((s) => s.disableVisualizers)
  const setDisableVisualizers = usePlayer((s) => s.setDisableVisualizers)
  const dynamicAccent = usePlayer((s) => s.dynamicAccent)
  const playerBarWidth = usePlayer((s) => s.playerBarWidth)
  const setPlayerBarWidth = usePlayer((s) => s.setPlayerBarWidth)
  const playerBarHeight = usePlayer((s) => s.playerBarHeight)
  const setPlayerBarHeight = usePlayer((s) => s.setPlayerBarHeight)
  const uiScale = usePlayer((s) => s.uiScale)
  const setUiScale = usePlayer((s) => s.setUiScale)
  const windowScaleMode = usePlayer((s) => s.windowScaleMode)
  const setWindowScaleMode = usePlayer((s) => s.setWindowScaleMode)
  const isPhoneShell = document.documentElement.classList.contains('m')
  const customAccent = usePlayer((s) => s.customAccent)
  const setCustomAccent = usePlayer((s) => s.setCustomAccent)
  const customBg = usePlayer((s) => s.customBg)
  const bgKind = usePlayer((s) => s.bgKind)
  const pickBackground = usePlayer((s) => s.pickBackground)
  const pickBackgroundVideo = usePlayer((s) => s.pickBackgroundVideo)
  const clearBackground = usePlayer((s) => s.clearBackground)
  const openFraming = usePlayer((s) => s.openFraming)
  const bgScope = usePlayer((s) => s.bgScope)
  const setBgScope = usePlayer((s) => s.setBgScope)
  const compact = usePlayer((s) => s.compact)
  const setCompact = usePlayer((s) => s.setCompact)
  const borderless = usePlayer((s) => s.borderless)
  const setBorderless = usePlayer((s) => s.setBorderless)
  const autoSource = usePlayer((s) => s.autoSource)
  const setAutoSource = usePlayer((s) => s.setAutoSource)
  const spotifyStreamSource = usePlayer((s) => s.spotifyStreamSource)
  const setSpotifyStreamSource = usePlayer((s) => s.setSpotifyStreamSource)
  const likes = usePlayer((s) => s.likes)
  const playlists = usePlayer((s) => s.playlists)
  const spConversion = usePlayer((s) => s.spConversion)
  const startSpotifyConversion = usePlayer((s) => s.startSpotifyConversion)
  const cancelSpotifyConversion = usePlayer((s) => s.cancelSpotifyConversion)
  const clearSpotifyConversionReport = usePlayer((s) => s.clearSpotifyConversionReport)
  const openAltSourcePicker = usePlayer((s) => s.openAltSourcePicker)
  const openPlaylist = usePlayer((s) => s.openPlaylist)
  const clearAltSources = usePlayer((s) => s.clearAltSources)
  const importSpotifyPlaylistByUrl = usePlayer((s) => s.importSpotifyPlaylistByUrl)

  const [convScope, setConvScope] = useState<string>('likes')
  const [convTarget, setConvTarget] = useState<SpotifyConvertTarget>('auto')
  const [convMode, setConvMode] = useState<SpotifyConvertMode>('link')
  const [convSkipLinked, setConvSkipLinked] = useState(true)
  const [convCreatePl, setConvCreatePl] = useState(true)
  const [convPlName, setConvPlName] = useState('')
  const [spRemotePlaylists, setSpRemotePlaylists] = useState<Album[]>([])
  const [spPlLoading, setSpPlLoading] = useState(false)
  const [spImportUrl, setSpImportUrl] = useState('')
  const [spImportingLink, setSpImportingLink] = useState(false)
  const [spImportLinkMsg, setSpImportLinkMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirmClearAllLinks, setConfirmClearAllLinks] = useState(false)
  const [showLinkedList, setShowLinkedList] = useState(false)
  const [selectedUnlinkIds, setSelectedUnlinkIds] = useState<Set<string>>(() => new Set())

  const spLikesCount = useMemo(
    () => likes.filter((tr) => tr.providerId === 'spotify').length,
    [likes]
  )
  const localSpPlaylists = useMemo(
    () =>
      playlists
        .map((p) => ({
          id: p.id,
          name: p.name,
          count: p.tracks.filter((tr) => tr.providerId === 'spotify').length
        }))
        .filter((p) => p.count > 0),
    [playlists]
  )

  const allLinkedTracks = useMemo(() => {
    const seen = new Set<string>()
    const out: Track[] = []
    for (const tr of [...likes, ...playlists.flatMap((p) => p.tracks)]) {
      if (tr.altSource && !seen.has(tr.id)) {
        seen.add(tr.id)
        out.push(tr)
      }
    }
    return out
  }, [likes, playlists])

  const scopeLinkedTracks = useMemo(() => {
    if (convScope === 'likes') return likes.filter((t) => Boolean(t.altSource))
    if (convScope.startsWith('local:')) {
      const pid = convScope.slice('local:'.length)
      return (playlists.find((p) => p.id === pid)?.tracks || []).filter((t) =>
        Boolean(t.altSource)
      )
    }
    return allLinkedTracks
  }, [convScope, likes, playlists, allLinkedTracks])

  async function handleImportPublicPlaylist(): Promise<void> {
    const raw = spImportUrl.trim()
    if (!raw || spImportingLink) return
    setSpImportingLink(true)
    setSpImportLinkMsg(null)
    try {
      const created = await importSpotifyPlaylistByUrl(raw)
      if (!created) {
        setSpImportLinkMsg({ ok: false, text: t('spImportLinkErr') })
        return
      }
      setSpImportUrl('')
      setConvScope(`local:${created.id}`)
      setSpImportLinkMsg({
        ok: true,
        text: t('spImportLinkOk')
          .replace('{name}', created.name)
          .replace('{n}', String(created.tracks.length))
      })
    } catch {
      setSpImportLinkMsg({ ok: false, text: t('spImportLinkErr') })
    } finally {
      setSpImportingLink(false)
    }
  }

  async function loadRemoteSpotifyPlaylists(): Promise<void> {
    if (spPlLoading || typeof window.api?.spMyPlaylists !== 'function') return
    setSpPlLoading(true)
    try {
      const list = await window.api.spMyPlaylists()
      setSpRemotePlaylists(list)
    } catch {
      /* ignore */
    } finally {
      setSpPlLoading(false)
    }
  }
  const showSearchAlbums = usePlayer((s) => s.showSearchAlbums)
  const setShowSearchAlbums = usePlayer((s) => s.setShowSearchAlbums)
  const showSearchPlaylists = usePlayer((s) => s.showSearchPlaylists)
  const setShowSearchPlaylists = usePlayer((s) => s.setShowSearchPlaylists)
  const showHomeMixes = usePlayer((s) => s.showHomeMixes)
  const setShowHomeMixes = usePlayer((s) => s.setShowHomeMixes)
  const showSidebarMixes = usePlayer((s) => s.showSidebarMixes)
  const setShowSidebarMixes = usePlayer((s) => s.setShowSidebarMixes)
  const showSidebarArtists = usePlayer((s) => s.showSidebarArtists)
  const setShowSidebarArtists = usePlayer((s) => s.setShowSidebarArtists)
  const lyricsSize = usePlayer((s) => s.lyricsSize)
  const setLyricsSize = usePlayer((s) => s.setLyricsSize)
  const resumeSession = usePlayer((s) => s.resumeSession)
  const setResumeSession = usePlayer((s) => s.setResumeSession)
  const normalizeVolume = usePlayer((s) => s.normalizeVolume)
  const setNormalizeVolume = usePlayer((s) => s.setNormalizeVolume)
  const levelerStrength = usePlayer((s) => s.levelerStrength)
  const setLevelerStrength = usePlayer((s) => s.setLevelerStrength)
  const trebleBoost = usePlayer((s) => s.trebleBoost)
  const setTrebleBoost = usePlayer((s) => s.setTrebleBoost)
  const crossfadeSec = usePlayer((s) => s.crossfadeSec)
  const setCrossfadeSec = usePlayer((s) => s.setCrossfadeSec)
  const setEqOpen = usePlayer((s) => s.setEqOpen)
  const geniusFallback = usePlayer((s) => s.geniusFallback)
  const setGeniusFallback = usePlayer((s) => s.setGeniusFallback)
  const karaokeCrumble = usePlayer((s) => s.karaokeCrumble)
  const setKaraokeCrumble = usePlayer((s) => s.setKaraokeCrumble)
  const mirrorLikes = usePlayer((s) => s.mirrorLikes)
  const setMirrorLikes = usePlayer((s) => s.setMirrorLikes)
  const exportLikesToServices = usePlayer((s) => s.exportLikesToServices)
  const launchAtStartup = usePlayer((s) => s.launchAtStartup)
  const setLaunchAtStartup = usePlayer((s) => s.setLaunchAtStartup)
  const hwAccel = usePlayer((s) => s.hwAccel)
  const setHwAccel = usePlayer((s) => s.setHwAccel)
  const [hwChanged, setHwChanged] = useState(false)
  const clearLyricsCache = usePlayer((s) => s.clearLyricsCache)
  const clearMixesCache = usePlayer((s) => s.clearMixesCache)
  const coverCacheScope = usePlayer((s) => s.coverCacheScope)
  const setCoverCacheScope = usePlayer((s) => s.setCoverCacheScope)
  const clearCoverCache = usePlayer((s) => s.clearCoverCache)
  const lang = usePlayer((s) => s.lang)
  const setLang = usePlayer((s) => s.setLang)
  const t = useT()

  const [lyricsCleared, setLyricsCleared] = useState(false)
  const [mixesCleared, setMixesCleared] = useState(false)
  const [coverCleared, setCoverCleared] = useState(false)
  const [coverStats, setCoverStats] = useState({ count: 0, bytes: 0 })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [mobileCat, setMobileCat] = useState<
    null | 'appearance' | 'playback' | 'services' | 'storage' | 'routing' | 'about'
  >(null)
  const [liquidCat, setLiquidCat] = useState<
    'all' | 'appearance' | 'playback' | 'services' | 'storage' | 'routing' | 'hotkeys' | 'discord' | 'about'
  >('appearance')
  const bodyRef = useRef<HTMLDivElement>(null)

  // Discord Rich Presence config lives in the main process (a small JSON file).
  // Desktop-only: the mobile bridge omits `discordGetConfig`, which is what hides
  // the section below — so the read has to be optional, not just the render.
  const hasDiscord = typeof window.api?.discordGetConfig === 'function'
  const [discordEnabled, setDiscordEnabled] = useState(false)
  const [discordAppId, setDiscordAppId] = useState('')
  useEffect(() => {
    window.api
      .discordGetConfig?.()
      .then((c) => {
        setDiscordEnabled(c.enabled)
        setDiscordAppId(c.clientId)
      })
      .catch(() => {})
  }, [])

  function applyDiscord(enabled: boolean, appId: string): void {
    setDiscordEnabled(enabled)
    setDiscordAppId(appId)
    void window.api.discordSetConfig(enabled, appId)
  }

  // Smart routing config (desktop Electron proxy/Yandex bypass) + copyable split-tunnel domains.
  const hasRouting = typeof window.api?.getRoutingConfig === 'function'
  const [yandexDirect, setYandexDirect] = useState(true)
  const [foreignProxy, setForeignProxy] = useState('')
  const [routingSaved, setRoutingSaved] = useState(false)
  const [domainsCopied, setDomainsCopied] = useState(false)
  useEffect(() => {
    window.api
      .getRoutingConfig?.()
      .then((c) => {
        setYandexDirect(c.yandexDirectRouting)
        setForeignProxy(c.foreignProxy)
      })
      .catch(() => {})
  }, [])

  function saveRouting(nextDirect: boolean, nextProxy: string): void {
    setYandexDirect(nextDirect)
    setForeignProxy(nextProxy)
    void window.api
      .setRoutingConfig?.({ yandexDirectRouting: nextDirect, foreignProxy: nextProxy })
      .then((res) => {
        setYandexDirect(res.yandexDirectRouting)
        setForeignProxy(res.foreignProxy)
        setRoutingSaved(true)
        setTimeout(() => setRoutingSaved(false), 1800)
      })
      .catch(() => {})
  }

  function copySplitDomains(): void {
    const domains = [
      'api.music.yandex.net',
      'music.yandex.net',
      'music.yandex.ru',
      'avatars.yandex.net',
      'storage.yandex.net',
      'oauth.yandex.ru',
      'passport.yandex.ru',
      '*.yandex.net',
      '*.yandex.ru'
    ].join('\n')
    void navigator.clipboard?.writeText(domains).catch(() => {})
    setDomainsCopied(true)
    setTimeout(() => setDomainsCopied(false), 1800)
  }

  // Offline cache size/count (refreshed on open).
  const offlineCount = usePlayer((s) => s.offlineIds.length)
  const loadOffline = usePlayer((s) => s.loadOffline)
  const [offlineSize, setOfflineSize] = useState(0)
  useEffect(() => {
    window.api.offlineSize().then(setOfflineSize).catch(() => {})
    void import('../coverCache')
      .then((m) => m.getCoverCacheStats())
      .then(setCoverStats)
      .catch(() => {})
  }, [offlineCount, coverCleared])

  async function clearOffline(): Promise<void> {
    await window.api.offlineClear()
    await loadOffline()
    setOfflineSize(0)
  }

  function fmtSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }

  const ru = lang === 'ru'
  const connectedSvcs = [scAuth, ymAuth, ytmAuth, spAuth].filter(Boolean).length
  const activeThemeColor =
    theme === 'dynamic'
      ? dynamicAccent
      : theme === 'custom'
        ? customAccent
        : (THEMES.find((x) => x.id === theme)?.color ?? '#ff2e54')
  const mobileCatTitles: Record<Exclude<typeof mobileCat, null>, string> = {
    appearance: t('appearance'),
    playback: t('playback'),
    services: ru ? 'Музыкальные сервисы' : 'Music services',
    storage: t('storage'),
    routing: t('smartRoutingTitle'),
    about: t('about')
  }
  const gfxBadgeLabel =
    graphics === 'standard'
      ? t('gfxStandard')
      : graphics === 'balanced'
        ? t('gfxBalanced')
        : graphics === 'optimized'
          ? t('gfxOptimized')
          : t('gfxPerformance')

  const settingsSections = (
    <>
      {/* Appearance */}
      <section className="set-block" data-mcat="appearance">
        <div className="set-label">{t('appearance')}</div>

        {!isPhoneShell && (
              <>
                <div className="set-row">
                  <div>
                    <span className="set-row-title">{t('skin')}</span>
                    <span className="set-row-sub">{t('skinSub')}</span>
                  </div>
                  <div className="mix-toggle">
                    <button
                      className={skin === 'oldgen' ? 'active' : ''}
                      onClick={() => setSkin('oldgen')}
                    >
                      oldgen
                    </button>
                    <button
                      className={skin === 'nextgen' ? 'active' : ''}
                      onClick={() => setSkin('nextgen')}
                    >
                      nextgen
                    </button>
                    <button
                      className={skin === 'liquid' ? 'active' : ''}
                      onClick={() => setSkin('liquid')}
                    >
                      liquid
                    </button>
                  </div>
                </div>

                {skin !== 'liquid' && (
                  <div className="set-row">
                    <div>
                      <span className="set-row-title">{t('visual')}</span>
                      <span className="set-row-sub">{t('visualSub')}</span>
                    </div>
                    <div className="mix-toggle">
                      <button
                        className={visual === 'default' ? 'active' : ''}
                        onClick={() => setVisual('default')}
                      >
                        {t('visualDefault')}
                      </button>
                      <button
                        className={visual === 'universal' ? 'active' : ''}
                        onClick={() => setVisual('universal')}
                      >
                        {t('visualUniversal')}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            <div className="set-row col">
              <div>
                <span className="set-row-title">{t('graphics')}</span>
                <span className="set-row-sub">{t('graphicsSub')}</span>
              </div>
              <div className="gfx-seg">
                {(['standard', 'balanced', 'optimized', 'performance'] as const).map((g) => (
                  <button
                    key={g}
                    className={graphics === g ? 'active' : ''}
                    onClick={() => setGraphics(g)}
                  >
                    {t(
                      g === 'standard'
                        ? 'gfxStandard'
                        : g === 'balanced'
                          ? 'gfxBalanced'
                          : g === 'optimized'
                            ? 'gfxOptimized'
                            : 'gfxPerformance'
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('fpsLimit')}</span>
                <span className="set-row-sub">{t('fpsLimitSub')}</span>
              </div>
              <div className="set-slider">
                <input
                  type="range"
                  className="slider"
                  min={15}
                  max={120}
                  step={15}
                  value={fpsLimit}
                  onChange={(e) => setFpsLimit(Number(e.target.value))}
                />
                <span className="set-slider-val">{fpsLimit >= 120 ? '∞' : fpsLimit}</span>
              </div>
            </div>

            {!isPhoneShell && typeof window.api?.setAutoWindowScale === 'function' && (
              <div className="set-row col">
                <div>
                  <span className="set-row-title">{t('autoWindowScale')}</span>
                  <span className="set-row-sub">{t('autoWindowScaleSub')}</span>
                </div>
                <div className="mix-toggle">
                  {(
                    [
                      ['auto', t('scaleAuto')],
                      ['100', '100%'],
                      ['90', '90%'],
                      ['85', '85%'],
                      ['80', '80%'],
                      ['75', '75%']
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      className={windowScaleMode === mode ? 'active' : ''}
                      onClick={() => setWindowScaleMode(mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Interface scale — phone only. A phone's CSS pixel follows its
                density bucket, not its physical size, so the same layout reads
                oversized on a 720p panel and cramped on a flagship; this is the
                knob for that. The mobile shell turns the pref into a viewport
                width (mobile/src/uiScale.ts) — on desktop the OS and the browser
                own zoom already, hence the `html.m` gate. Read at render time:
                mobile/src/main.tsx adds the class after the module graph is
                evaluated, so a module-level const would still be false. */}
            {isPhoneShell && (
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('uiScale')}</span>
                  <span className="set-row-sub">{t('uiScaleSub')}</span>
                </div>
                <div className="set-slider">
                  <input
                    type="range"
                    className="slider"
                    min={80}
                    max={130}
                    step={5}
                    value={uiScale}
                    onChange={(e) => setUiScale(Number(e.target.value))}
                  />
                  <span className="set-slider-val">{uiScale}%</span>
                </div>
              </div>
            )}

            {(skin === 'nextgen' || skin === 'liquid') && (
              /* `set-row-barw` is a styling hook, not a variant: the phone build
                 docks the capsule between two fixed insets, so this slider has
                 nothing to move and portrait.css hides the row by that class. */
              <div className="set-row set-row-barw">
                <div>
                  <span className="set-row-title">{t('playerBarWidth')}</span>
                  <span className="set-row-sub">{t('playerBarWidthSub')}</span>
                </div>
                <div className="set-slider">
                  <input
                    type="range"
                    className="slider"
                    min={45}
                    max={95}
                    value={playerBarWidth}
                    onChange={(e) => setPlayerBarWidth(Number(e.target.value))}
                  />
                  <span className="set-slider-val">{playerBarWidth}%</span>
                </div>
              </div>
            )}

            {(skin === 'nextgen' || skin === 'liquid') && (
              /* Same hook, stronger reason: the phone pins the capsule height and
                 relies on this pref staying <=72 (that is what keeps the seek row
                 a draggable slider instead of nextgen's unseekable waveform). */
              <div className="set-row set-row-barh">
                <div>
                  <span className="set-row-title">{t('playerBarHeight')}</span>
                  <span className="set-row-sub">{t('playerBarHeightSub')}</span>
                </div>
                <div className="set-slider">
                  <input
                    type="range"
                    className="slider"
                    min={60}
                    max={100}
                    value={playerBarHeight}
                    onChange={(e) => setPlayerBarHeight(Number(e.target.value))}
                  />
                  <span className="set-slider-val">{playerBarHeight}%</span>
                </div>
              </div>
            )}

            <div className="set-row">
              <span className="set-row-title">{t('language')}</span>
              <div className="mix-toggle">
                <button className={lang === 'en' ? 'active' : ''} onClick={() => setLang('en')}>
                  English
                </button>
                <button className={lang === 'ru' ? 'active' : ''} onClick={() => setLang('ru')}>
                  Русский
                </button>
              </div>
            </div>

            <div className="set-row col">
              <span className="set-row-title">{t('theme')}</span>
              <div className="theme-row">
                {THEMES.map((th) => (
                  <button
                    key={th.id}
                    className={`theme-chip ${theme === th.id ? 'active' : ''}`}
                    onClick={() => setTheme(th.id)}
                  >
                    <span className="theme-dot" style={{ background: th.color }} />
                    {th.label}
                  </button>
                ))}
                <button
                  className={`theme-chip ${theme === 'dynamic' ? 'active' : ''}`}
                  onClick={() => setTheme('dynamic')}
                >
                  <span
                    className="theme-dot"
                    style={{
                      background: `linear-gradient(135deg, ${dynamicAccent}, #ff48d0)`
                    }}
                  />
                  {t('themeDynamic')}
                </button>
                <button
                  className={`theme-chip ${theme === 'custom' ? 'active' : ''}`}
                  onClick={() => {
                    if (theme !== 'custom') setTheme('custom')
                    setPickerOpen((o) => !o)
                  }}
                >
                  <span className="theme-dot" style={{ background: customAccent }} />
                  {t('customColor')}
                </button>
              </div>
              {pickerOpen && <ColorPicker value={customAccent} onChange={setCustomAccent} />}
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('disableVisualizersTitle')}</span>
                <span className="set-row-sub">{t('disableVisualizersSub')}</span>
              </div>
              <Toggle checked={disableVisualizers} onChange={setDisableVisualizers} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('compactMode')}</span>
                <span className="set-row-sub">{t('compactSub')}</span>
              </div>
              <Toggle checked={compact} onChange={setCompact} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('borderlessTitle')}</span>
                <span className="set-row-sub">{t('borderlessSub')}</span>
              </div>
              <Toggle checked={borderless} onChange={setBorderless} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('smartSourceTitle')}</span>
                <span className="set-row-sub">{t('smartSourceSub')}</span>
              </div>
              <Toggle checked={autoSource} onChange={setAutoSource} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('searchAlbumsTitle')}</span>
                <span className="set-row-sub">{t('searchAlbumsSub')}</span>
              </div>
              <Toggle checked={showSearchAlbums} onChange={setShowSearchAlbums} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('searchPlaylistsTitle')}</span>
                <span className="set-row-sub">{t('searchPlaylistsSub')}</span>
              </div>
              <Toggle checked={showSearchPlaylists} onChange={setShowSearchPlaylists} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('homeMixesTitle')}</span>
                <span className="set-row-sub">{t('homeMixesSub')}</span>
              </div>
              <Toggle checked={showHomeMixes} onChange={setShowHomeMixes} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('sidebarMixesTitle')}</span>
                <span className="set-row-sub">{t('sidebarMixesSub')}</span>
              </div>
              <Toggle checked={showSidebarMixes} onChange={setShowSidebarMixes} />
            </div>

            <div className="set-row">
              <div>
                <span className="set-row-title">{t('sidebarArtistsTitle')}</span>
                <span className="set-row-sub">{t('sidebarArtistsSub')}</span>
              </div>
              <Toggle checked={showSidebarArtists} onChange={setShowSidebarArtists} />
            </div>

            <div className="set-row col">
              <span className="set-row-title">{t('customBackground')}</span>
              <div className="set-account">
                <button className="sync-btn ghost" onClick={() => pickBackground()}>
                  {customBg && bgKind === 'image' ? t('changeImage') : t('chooseImage')}
                </button>
                <button className="sync-btn ghost" onClick={() => pickBackgroundVideo()}>
                  {customBg && bgKind === 'video' ? t('changeVideo') : t('chooseVideo')}
                </button>
                {customBg && (
                  <button className="sync-btn ghost" onClick={() => openFraming()}>
                    {t('adjustFraming')}
                  </button>
                )}
                {customBg && (
                  <button className="sync-btn ghost" onClick={() => clearBackground()}>
                    {t('remove')}
                  </button>
                )}
              </div>
              {customBg && (
                <div className="set-subrow">
                  <span className="set-row-sub">{t('backgroundScope')}</span>
                  <div className="mix-toggle">
                    <button
                      className={bgScope === 'fullscreen' ? 'active' : ''}
                      onClick={() => setBgScope('fullscreen')}
                    >
                      {t('scopeFullscreen')}
                    </button>
                    <button
                      className={bgScope === 'interface' ? 'active' : ''}
                      onClick={() => setBgScope('interface')}
                    >
                      {t('scopeInterface')}
                    </button>
                    <button
                      className={bgScope === 'global' ? 'active' : ''}
                      onClick={() => setBgScope('global')}
                    >
                      {t('scopeGlobal')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Playback */}
          <section className="set-block" data-mcat="playback">
            <div className="set-label">{t('playback')}</div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('resumeSession')}</span>
                <span className="set-row-sub">{t('resumeSub')}</span>
              </div>
              <Toggle checked={resumeSession} onChange={setResumeSession} />
            </div>
          </section>

          {/* Sound */}
          <section className="set-block" data-mcat="playback">
            <div className="set-label">{t('soundSection')}</div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('normalizeVolume')}</span>
                <span className="set-row-sub">{t('normalizeVolumeHint')}</span>
              </div>
              <Toggle checked={normalizeVolume} onChange={setNormalizeVolume} />
            </div>
            {/* Only meaningful while leveling is on, and it is the one control whose
                effect you can hear immediately — so it sits right under the toggle. */}
            {normalizeVolume && (
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('levelerStrength')}</span>
                  <span className="set-row-sub">{t('levelerStrengthHint')}</span>
                </div>
                <div className="mix-toggle">
                  <button
                    className={levelerStrength === 'light' ? 'active' : ''}
                    onClick={() => setLevelerStrength('light')}
                  >
                    {t('levelerLight')}
                  </button>
                  <button
                    className={levelerStrength === 'medium' ? 'active' : ''}
                    onClick={() => setLevelerStrength('medium')}
                  >
                    {t('levelerMedium')}
                  </button>
                  <button
                    className={levelerStrength === 'strong' ? 'active' : ''}
                    onClick={() => setLevelerStrength('strong')}
                  >
                    {t('levelerStrong')}
                  </button>
                </div>
              </div>
            )}
            {/* Sits with the leveling controls rather than in the equalizer, because
                that is what it is for: masking the moment a quiet passage is lifted.
                It adds to the user's own bands instead of overwriting them. */}
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('trebleBoost')}</span>
                <span className="set-row-sub">{t('trebleBoostHint')}</span>
              </div>
              <Toggle checked={trebleBoost} onChange={setTrebleBoost} />
            </div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('crossfade')}</span>
                <span className="set-row-sub">{t('crossfadeHint')}</span>
              </div>
              <div className="set-slider">
                <input
                  type="range"
                  className="slider"
                  min={0}
                  max={12}
                  step={1}
                  value={crossfadeSec}
                  onChange={(e) => setCrossfadeSec(Number(e.target.value))}
                />
                <span className="set-slider-val">
                  {crossfadeSec === 0 ? t('off') : `${crossfadeSec} ${t('seconds')}`}
                </span>
              </div>
            </div>

            {/* Equalizer — phone only. The desktop opens it from the right panel,
                which the phone shell doesn't render (no room), so this row is its
                only door there. Same `html.m` read-at-render gate as uiScale above. */}
            {isPhoneShell && (
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('equalizer')}</span>
                  <span className="set-row-sub">{t('eqRowSub')}</span>
                </div>
                <button className="sync-btn ghost" onClick={() => setEqOpen(true)}>
                  {t('eqOpenBtn')}
                </button>
              </div>
            )}
          </section>

          {/* Lyrics */}
          <section className="set-block" data-mcat="playback">
            <div className="set-label">{t('lyrics')}</div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('geniusFallback')}</span>
                <span className="set-row-sub">{t('geniusSub')}</span>
              </div>
              <Toggle checked={geniusFallback} onChange={setGeniusFallback} />
            </div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('karaokeCrumble')}</span>
                <span className="set-row-sub">{t('karaokeCrumbleSub')}</span>
              </div>
              <Toggle checked={karaokeCrumble} onChange={setKaraokeCrumble} />
            </div>
            <div className="set-row">
              <span className="set-row-title">{t('textSize')}</span>
              <div className="mix-toggle">
                {(['sm', 'md', 'lg'] as const).map((s) => (
                  <button
                    key={s}
                    className={lyricsSize === s ? 'active' : ''}
                    onClick={() => setLyricsSize(s)}
                  >
                    {s === 'sm' ? 'S' : s === 'md' ? 'M' : 'L'}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* SoundCloud */}
          <section className="set-block" data-mcat="services">
            <div className="set-label">{t('scAccount')}</div>
            {scAuth ? (
              <>
                <div className="set-account">
                  <span className="sc-chip">
                    {scAuth.avatar && <img src={scAuth.avatar} alt="" />}
                    {scAuth.name}
                  </span>
                  <button className="sync-btn ghost" onClick={() => disconnectSoundCloud()}>
                    {t('signOut')}
                  </button>
                </div>
                <div className="mix-toggle" style={{ marginTop: 8 }}>
                  <button className={mixSource === 'sc' ? 'active' : ''} onClick={() => setMixSource('sc')}>
                    SC mixes
                  </button>
                  <button
                    className={mixSource === 'generated' ? 'active' : ''}
                    onClick={() => setMixSource('generated')}
                  >
                    Generated
                  </button>
                </div>
                <div className="set-btn-row" style={{ marginTop: 8 }}>
                  <button
                    className="sync-btn ghost"
                    disabled={scImport === 'busy'}
                    onClick={() => runImport(importSoundcloudLikes, setScImport)}
                  >
                    {importLabel(scImport)}
                  </button>
                  <button
                    className="sync-btn ghost"
                    disabled={scRemove === 'busy'}
                    onClick={() => runRemove('soundcloud', setScRemove)}
                  >
                    {removeLabel(scRemove)}
                  </button>
                  <button
                    className="sync-btn ghost"
                    disabled={scExport !== 'idle'}
                    onClick={() => runExport('soundcloud', setScExport)}
                  >
                    {exportLabel(scExport)}
                  </button>
                </div>
              </>
            ) : (
              <div className="set-row col">
                <div className="set-account">
                  <button
                    className="btn-play sc-signin"
                    disabled={scConnecting}
                    onClick={() => connectSoundCloud()}
                  >
                    <RealSoundCloudIcon size={18} />
                    <span>{scConnecting ? t('connecting') : t('signInSc')}</span>
                  </button>
                  {typeof window.api?.scLoginWithToken === 'function' && (
                    <button
                      className="sync-btn ghost"
                      onClick={() => {
                        setScTokenOpen((v) => !v)
                        setScTokenErr(false)
                      }}
                    >
                      {t('scViaBrowserBtn')}
                    </button>
                  )}
                </div>
                {scTokenOpen && (
                  <div className="set-subrow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, marginTop: 8 }}>
                    <span className="set-row-sub">{t('scBrowserHint')}</span>
                    <div className="set-account">
                      <button
                        className="sync-btn ghost"
                        onClick={() => void window.api.scOpenBrowserSignin?.()}
                      >
                        {t('scOpenBrowser')}
                      </button>
                    </div>
                    <div className="set-account">
                      <input
                        className="set-input"
                        placeholder="OAuth 2-... / oauth_token"
                        value={scTokenVal}
                        onChange={(e) => {
                          setScTokenVal(e.target.value)
                          setScTokenErr(false)
                        }}
                      />
                      <button
                        className="sync-btn primary"
                        disabled={scConnecting || !scTokenVal.trim()}
                        onClick={async () => {
                          const ok = await connectSoundCloudWithToken(scTokenVal)
                          if (ok) {
                            setScTokenVal('')
                            setScTokenOpen(false)
                          } else {
                            setScTokenErr(true)
                          }
                        }}
                      >
                        {t('connect')}
                      </button>
                    </div>
                    {scTokenErr && <span className="set-row-sub" style={{ color: '#ff6b81' }}>{t('tokenBad')}</span>}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Yandex Music */}
          <section className="set-block" data-mcat="services">
            <div className="set-label">{t('ymAccount')}</div>
            {ymAuth ? (
              <div className="set-account">
                <span className="sc-chip ym-chip">
                  {ymAuth.avatar ? (
                    <img src={ymAuth.avatar} alt="" />
                  ) : (
                    <RealYandexMusicIcon size={20} className="chip-logo" />
                  )}
                  <span className="ym-chip-name">{ymAuth.name}</span>
                </span>
                <button className="sync-btn ghost" onClick={() => disconnectYandex()}>
                  {t('signOut')}
                </button>
                <button
                  className="sync-btn ghost"
                  disabled={ymImport === 'busy'}
                  onClick={() => runImport(importYandexLikes, setYmImport)}
                >
                  {importLabel(ymImport)}
                </button>
                <button
                  className="sync-btn ghost"
                  disabled={ymRemove === 'busy'}
                  onClick={() => runRemove('yandex', setYmRemove)}
                >
                  {removeLabel(ymRemove)}
                </button>
                <button
                  className="sync-btn ghost"
                  disabled={ymExport !== 'idle'}
                  onClick={() => runExport('yandex', setYmExport)}
                >
                  {exportLabel(ymExport)}
                </button>
              </div>
            ) : (
              <button
                className="btn-play sc-signin"
                disabled={ymConnecting}
                onClick={() => connectYandex()}
              >
                <RealYandexMusicIcon size={18} />
                <span>{ymConnecting ? t('connecting') : t('signInYm')}</span>
              </button>
            )}
            <div className="set-hint">{t('ymPlusHint')}</div>
          </section>

          {/* YouTube Music (background web player & optional sign-in) */}
          {(typeof window.api?.ytmShowPlayerWindow === 'function' || typeof window.api?.ytmLogin === 'function') && (
            <section className="set-block" data-mcat="services">
              <div className="set-label">{t('ytmAccount')}</div>
              <div className="set-account">
                {typeof window.api?.ytmShowPlayerWindow === 'function' && (
                  <button
                    className="sync-btn ghost"
                    onClick={() => void window.api.ytmShowPlayerWindow?.()}
                  >
                    <RealYouTubeMusicIcon size={16} />
                    <span>{t('ytmOpenWindow')}</span>
                  </button>
                )}
                {ytmAuth ? (
                  <>
                    <span className="sc-chip ym-chip">
                      {ytmAuth.avatar ? (
                        <img src={ytmAuth.avatar} alt="" />
                      ) : (
                        <RealYouTubeMusicIcon size={20} className="chip-logo" />
                      )}
                      <span className="ym-chip-name">{ytmAuth.name}</span>
                    </span>
                    <button className="sync-btn ghost" onClick={() => disconnectYouTube()}>
                      {t('signOut')}
                    </button>
                  </>
                ) : (
                  typeof window.api?.ytmLogin === 'function' && (
                    <button
                      className="btn-play sc-signin"
                      disabled={ytmConnecting}
                      onClick={() => connectYouTube()}
                    >
                      <RealYouTubeMusicIcon size={18} />
                      <span>{ytmConnecting ? t('connecting') : t('signInYtm')}</span>
                    </button>
                  )
                )}
              </div>
              <div className="set-hint">{t('ytmHint')}</div>
            </section>
          )}

          {/* Spotify */}
          {typeof window.api?.spLogin === 'function' && (
            <section className="set-block" data-mcat="services">
              <div className="set-label">{t('spAccount')}</div>
              {spAuth ? (
                <div className="set-account">
                  <span className="sc-chip ym-chip">
                    {spAuth.avatar ? (
                      <img src={spAuth.avatar} alt="" />
                    ) : (
                      <RealSpotifyIcon size={20} className="chip-logo" />
                    )}
                    <span className="ym-chip-name">{spAuth.name}</span>
                  </span>
                  <button className="sync-btn ghost" onClick={() => disconnectSpotify()}>
                    {t('signOut')}
                  </button>
                  <button
                    className="sync-btn ghost"
                    disabled={spImport === 'busy'}
                    onClick={() => runImport(importSpotifyLikes, setSpImport)}
                  >
                    {importLabel(spImport)}
                  </button>
                  <button
                    className="sync-btn ghost"
                    disabled={spRemove === 'busy'}
                    onClick={() => runRemove('spotify', setSpRemove)}
                  >
                    {removeLabel(spRemove)}
                  </button>
                  <button
                    className="sync-btn ghost"
                    disabled={spExport !== 'idle'}
                    onClick={() => runExport('spotify', setSpExport)}
                  >
                    {exportLabel(spExport)}
                  </button>
                </div>
              ) : (
                <button
                  className="btn-play sp-signin"
                  disabled={spConnecting}
                  onClick={() => connectSpotify()}
                >
                  <RealSpotifyIcon size={18} />
                  <span>{spConnecting ? t('connecting') : t('signInSp')}</span>
                </button>
              )}
              <div className="set-hint">{t('spHint')}</div>
              <div className="set-row" style={{ marginTop: 12 }}>
                <div>
                  <span className="set-row-title">{t('spStreamSourceTitle')}</span>
                  <span className="set-row-sub">{t('spStreamSourceSub')}</span>
                </div>
                <div className="mix-toggle">
                  {(
                    [
                      ...(typeof window.api?.spWebPlayTrack === 'function'
                        ? ([['spotify', 'Spotify']] as const)
                        : ([] as const)),
                      ['auto', t('spStreamAuto')],
                      ['yandex', t('spStreamYm')],
                      ['soundcloud', 'SC'],
                      ['youtube', 'YT']
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      className={spotifyStreamSource === val ? 'active' : ''}
                      onClick={() => setSpotifyStreamSource(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {spotifyStreamSource === 'yandex' && !ymAuth && (
                <div className="alt-warn" style={{ marginTop: 6 }}>
                  {t('altYandexPreviewWarn')}
                </div>
              )}

              {typeof window.api?.spResolveCrossSource === 'function' && (
                <div className="sp-conv-box">
                  <div className="sp-conv-head">
                    <div>
                      <span className="set-row-title">{t('spConvertTitle')}</span>
                      <span className="set-row-sub">{t('spConvertSub')}</span>
                    </div>
                  </div>

                  <div className="sp-conv-grid">
                    <div className="set-row col">
                      <span className="set-row-sub">{t('spConvertScope')}</span>
                      <div style={{ display: 'flex', gap: 8, width: '100%', flexWrap: 'wrap' }}>
                        <select
                          className="set-input sp-conv-select"
                          value={convScope}
                          disabled={spConversion.running}
                          onChange={(e) => setConvScope(e.target.value)}
                        >
                          <option value="likes">
                            {t('spConvertLikes')} ({spLikesCount})
                          </option>
                          {localSpPlaylists.map((p) => (
                            <option key={`local:${p.id}`} value={`local:${p.id}`}>
                              {p.name} ({p.count})
                            </option>
                          ))}
                          {spRemotePlaylists.map((p) => (
                            <option key={`sp:${p.id}`} value={`sp:${p.id}`}>
                              Spotify: {p.title}
                              {p.trackCount ? ` (${p.trackCount})` : ''}
                            </option>
                          ))}
                        </select>
                        {spAuth && typeof window.api?.spMyPlaylists === 'function' && (
                          <button
                            type="button"
                            className="sync-btn ghost"
                            disabled={spPlLoading || spConversion.running}
                            onClick={() => void loadRemoteSpotifyPlaylists()}
                          >
                            {spPlLoading
                              ? t('spConvertLoadingPlaylists')
                              : t('spConvertLoadPlaylists')}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="set-row">
                      <span className="set-row-sub">{t('spConvertTarget')}</span>
                      <div className="mix-toggle">
                        {(
                          [
                            ['auto', t('spStreamAuto')],
                            ['yandex', t('spStreamYm')],
                            ['soundcloud', 'SC'],
                            ['youtube', 'YT']
                          ] as const
                        ).map(([val, label]) => (
                          <button
                            key={val}
                            type="button"
                            disabled={spConversion.running}
                            className={convTarget === val ? 'active' : ''}
                            onClick={() => setConvTarget(val)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {convTarget === 'yandex' && !ymAuth && (
                      <div className="alt-warn">{t('altYandexPreviewWarn')}</div>
                    )}

                    <div className="set-row">
                      <span className="set-row-sub">{t('spConvertMode')}</span>
                      <div className="mix-toggle">
                        <button
                          type="button"
                          disabled={spConversion.running}
                          className={convMode === 'link' ? 'active' : ''}
                          onClick={() => setConvMode('link')}
                        >
                          {t('spConvertModeLink')}
                        </button>
                        <button
                          type="button"
                          disabled={spConversion.running}
                          className={convMode === 'offline' ? 'active' : ''}
                          onClick={() => setConvMode('offline')}
                        >
                          {t('spConvertModeOffline')}
                        </button>
                      </div>
                    </div>

                    <div className="set-row">
                      <span className="set-row-sub">{t('spConvertSkipLinked')}</span>
                      <Toggle
                        checked={convSkipLinked}
                        onChange={(v) => {
                          if (!spConversion.running) setConvSkipLinked(v)
                        }}
                      />
                    </div>

                    <div className="set-row">
                      <span className="set-row-sub">{t('spConvertCreatePlaylist')}</span>
                      <Toggle
                        checked={convCreatePl}
                        onChange={(v) => {
                          if (!spConversion.running) setConvCreatePl(v)
                        }}
                      />
                    </div>

                    {convCreatePl && (
                      <input
                        className="set-input"
                        disabled={spConversion.running}
                        placeholder={t('spConvertPlaylistPlaceholder')}
                        value={convPlName}
                        onChange={(e) => setConvPlName(e.target.value)}
                      />
                    )}
                  </div>

                  <div className="sp-conv-actions">
                    {spConversion.running ? (
                      <button
                        type="button"
                        className="sync-btn ghost"
                        onClick={() => cancelSpotifyConversion()}
                      >
                        {t('spConvertStop')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="sync-btn primary"
                        disabled={convScope === 'likes' && spLikesCount === 0}
                        onClick={() =>
                          void startSpotifyConversion({
                            scope: convScope,
                            target: convTarget,
                            mode: convMode,
                            skipLinked: convSkipLinked,
                            createPlaylist: convCreatePl,
                            playlistName:
                              convPlName.trim() ||
                              `${t('spConvertPlaylistPlaceholder')} (${
                                convTarget === 'auto'
                                  ? t('spStreamAuto')
                                  : convTarget === 'yandex'
                                    ? t('spStreamYm')
                                    : convTarget === 'soundcloud'
                                      ? 'SC'
                                      : 'YT'
                              })`
                          })
                        }
                      >
                        {t('spConvertStart')}
                      </button>
                    )}
                    {!spConversion.running &&
                      (spConversion.done > 0 || spConversion.skipped.length > 0) && (
                        <button
                          type="button"
                          className="sync-btn ghost"
                          onClick={() => clearSpotifyConversionReport()}
                        >
                          {t('clearBtn')}
                        </button>
                      )}
                  </div>

                  {(spConversion.running || spConversion.total > 0) && (
                    <div className="sp-conv-status">
                      <div className="sp-conv-bar">
                        <div
                          className="sp-conv-bar-fill"
                          style={{
                            width: `${
                              spConversion.total > 0
                                ? Math.round((spConversion.done / spConversion.total) * 100)
                                : 0
                            }%`
                          }}
                        />
                      </div>
                      <span className="set-row-sub">
                        {spConversion.total === 0
                          ? t('spConvertNoTracks')
                          : t('spConvertProgress')
                              .replace('{done}', String(spConversion.done))
                              .replace('{total}', String(spConversion.total))
                              .replace(
                                '{linked}',
                                String(spConversion.linked + spConversion.alreadyLinked)
                              )
                              .replace('{dl}', String(spConversion.downloaded))
                              .replace('{skipped}', String(spConversion.skipped.length))}
                      </span>
                      {spConversion.createdPlaylistId && spConversion.createdPlaylistName && (
                        <div className="sp-conv-pl-note">
                          <span>
                            {t('spConvertPlaylistCreated')}:{' '}
                            <strong>{spConversion.createdPlaylistName}</strong>
                          </span>
                          <button
                            type="button"
                            className="sync-btn ghost"
                            onClick={() => {
                              openPlaylist(spConversion.createdPlaylistId!)
                              close()
                            }}
                          >
                            {t('spConvertOpenPlaylist')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {spConversion.skipped.length > 0 && (
                    <div className="sp-conv-skipped">
                      <div className="alt-warn">
                        {t('spConvertSkippedTitle').replace(
                          '{n}',
                          String(spConversion.skipped.length)
                        )}
                      </div>
                      <div className="sp-conv-skipped-list">
                        {spConversion.skipped.map((tr) => (
                          <div key={tr.id} className="sp-conv-skipped-row">
                            <div className="sp-conv-skipped-meta">
                              <span className="sp-conv-skipped-title">{tr.title}</span>
                              <span className="sp-conv-skipped-sub">
                                {tr.artist || 'Unknown'}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="sync-btn ghost"
                              onClick={() => openAltSourcePicker(tr)}
                            >
                              {t('spConvertFindManual')}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {typeof window.api?.spImportPlaylist === 'function' && (
                    <div className="sp-conv-divider">
                      <span className="set-row-title">{t('spImportLinkTitle')}</span>
                      <span className="set-row-sub">{t('spImportLinkSub')}</span>
                      <div className="sp-conv-import-row">
                        <input
                          className="set-input"
                          style={{ flex: '1 1 220px' }}
                          placeholder={t('spImportLinkPlaceholder')}
                          value={spImportUrl}
                          onChange={(e) => {
                            setSpImportUrl(e.target.value)
                            setSpImportLinkMsg(null)
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleImportPublicPlaylist()
                          }}
                        />
                        <button
                          type="button"
                          className="sync-btn primary"
                          disabled={spImportingLink || !spImportUrl.trim()}
                          onClick={() => void handleImportPublicPlaylist()}
                        >
                          {spImportingLink ? t('importing') : t('spImportBtn')}
                        </button>
                      </div>
                      {spImportLinkMsg && (
                        <span
                          className="set-row-sub"
                          style={{ color: spImportLinkMsg.ok ? '#1db954' : '#ff6b81' }}
                        >
                          {spImportLinkMsg.text}
                        </span>
                      )}
                    </div>
                  )}

                  {allLinkedTracks.length > 0 && (
                    <div className="sp-conv-divider">
                      <span className="set-row-title">
                        {t('spLinksManageTitle').replace('{n}', String(allLinkedTracks.length))}
                      </span>
                      <div className="sp-conv-actions">
                        {(convScope === 'likes' || convScope.startsWith('local:')) &&
                          scopeLinkedTracks.length > 0 && (
                            <button
                              type="button"
                              className="sync-btn ghost"
                              disabled={spConversion.running}
                              onClick={() => {
                                if (convScope === 'likes') {
                                  void clearAltSources({ kind: 'likes' })
                                } else if (convScope.startsWith('local:')) {
                                  void clearAltSources({
                                    kind: 'playlist',
                                    playlistId: convScope.slice('local:'.length)
                                  })
                                }
                              }}
                            >
                              {t('spClearScopeLinks').replace(
                                '{n}',
                                String(scopeLinkedTracks.length)
                              )}
                            </button>
                          )}
                        <button
                          type="button"
                          className="sync-btn ghost"
                          disabled={spConversion.running}
                          onClick={() => {
                            if (!confirmClearAllLinks) {
                              setConfirmClearAllLinks(true)
                              setTimeout(() => setConfirmClearAllLinks(false), 3500)
                              return
                            }
                            setConfirmClearAllLinks(false)
                            setSelectedUnlinkIds(new Set())
                            void clearAltSources({ kind: 'all' })
                          }}
                        >
                          {(confirmClearAllLinks
                            ? t('spClearAllConfirm')
                            : t('spClearAllLinks')
                          ).replace('{n}', String(allLinkedTracks.length))}
                        </button>
                        <button
                          type="button"
                          className="sync-btn ghost"
                          onClick={() => setShowLinkedList((v) => !v)}
                        >
                          {showLinkedList
                            ? t('spHideLinkedTracks')
                            : t('spShowLinkedTracks').replace(
                                '{n}',
                                String(scopeLinkedTracks.length || allLinkedTracks.length)
                              )}
                        </button>
                      </div>

                      {showLinkedList && (
                        <div className="sp-conv-skipped">
                          {selectedUnlinkIds.size > 0 && (
                            <div className="sp-conv-actions">
                              <button
                                type="button"
                                className="sync-btn primary"
                                onClick={() => {
                                  const ids = [...selectedUnlinkIds]
                                  setSelectedUnlinkIds(new Set())
                                  void clearAltSources({ kind: 'trackIds', trackIds: ids })
                                }}
                              >
                                {t('spUnlinkSelected').replace(
                                  '{n}',
                                  String(selectedUnlinkIds.size)
                                )}
                              </button>
                            </div>
                          )}
                          <div className="sp-conv-skipped-list">
                            {(scopeLinkedTracks.length > 0
                              ? scopeLinkedTracks
                              : allLinkedTracks
                            ).map((tr) => {
                              const checked = selectedUnlinkIds.has(tr.id)
                              return (
                                <div key={tr.id} className="sp-conv-skipped-row">
                                  <label className="sp-conv-check-row">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) => {
                                        const next = new Set(selectedUnlinkIds)
                                        if (e.target.checked) next.add(tr.id)
                                        else next.delete(tr.id)
                                        setSelectedUnlinkIds(next)
                                      }}
                                    />
                                    <div className="sp-conv-skipped-meta">
                                      <span className="sp-conv-skipped-title">{tr.title}</span>
                                      <span className="sp-conv-skipped-sub">
                                        {tr.artist || 'Unknown'} → {tr.altSource?.providerId}:{' '}
                                        {tr.altSource?.title}
                                      </span>
                                    </div>
                                  </label>
                                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                                    <button
                                      type="button"
                                      className="sync-btn ghost"
                                      onClick={() => openAltSourcePicker(tr)}
                                    >
                                      {t('altChangeSource')}
                                    </button>
                                    <button
                                      type="button"
                                      className="sync-btn ghost"
                                      onClick={() =>
                                        void clearAltSources({
                                          kind: 'trackIds',
                                          trackIds: [tr.id]
                                        })
                                      }
                                    >
                                      {t('spUnlinkOne')}
                                    </button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Likes sync — only meaningful when a service is connected */}
          {(scAuth || ymAuth || spAuth) && (
            <section className="set-block" data-mcat="services">
              <div className="set-label">{t('mirrorLikes')}</div>
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('mirrorLikes')}</span>
                  <span className="set-row-sub">{t('mirrorLikesSub')}</span>
                </div>
                <Toggle checked={mirrorLikes} onChange={setMirrorLikes} />
              </div>
            </section>
          )}

          {/* Cross-platform likes sync — a file, because there is no server. Not
              gated on auth: the likes list can hold SoundCloud/Yandex tracks that
              were imported while signed in and are still there afterwards. */}
          <section className="set-block" data-mcat="services">
            <div className="set-label">{t('likesSync')}</div>
            <div className="set-row col">
              <span className="set-row-sub">{t('likesSyncSub')}</span>
              <div className="set-account">
                <button
                  className="sync-btn ghost"
                  disabled={fileSync !== 'idle'}
                  onClick={runFileExport}
                >
                  {fileSync === 'export' ? t('exporting') : t('likesSyncExport')}
                </button>
                <button
                  className="sync-btn ghost"
                  disabled={fileSync !== 'idle'}
                  onClick={runFileImport}
                >
                  {fileSync === 'import' ? t('importing') : t('likesSyncImport')}
                </button>
              </div>
              {fileSyncMsg && <span className="set-row-sub set-sync-msg">{fileSyncMsg}</span>}
            </div>
          </section>

          {/* Storage */}
          <section className="set-block" data-mcat="storage">
            <div className="set-label">{t('storage')}</div>
            <div className="set-row">
              <span className="set-row-title">{t('lyricsCache')}</span>
              <button
                className="sync-btn ghost"
                onClick={async () => {
                  await clearLyricsCache()
                  setLyricsCleared(true)
                  setTimeout(() => setLyricsCleared(false), 1500)
                }}
              >
                {lyricsCleared ? t('cleared') : t('clearBtn')}
              </button>
            </div>
            <div className="set-row">
              <span className="set-row-title">{t('mixesCache')}</span>
              <button
                className="sync-btn ghost"
                onClick={async () => {
                  await clearMixesCache()
                  setMixesCleared(true)
                  setTimeout(() => setMixesCleared(false), 1500)
                }}
              >
                {mixesCleared ? t('rebuilt') : t('rebuild')}
              </button>
            </div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('coverCacheScope')}</span>
                <span className="set-row-sub">{t('coverCacheScopeSub')}</span>
              </div>
              <div className="mix-toggle">
                <button
                  className={coverCacheScope === 'all' ? 'active' : ''}
                  onClick={() => setCoverCacheScope('all')}
                >
                  {t('coverCacheAll')}
                </button>
                <button
                  className={coverCacheScope === 'library' ? 'active' : ''}
                  onClick={() => setCoverCacheScope('library')}
                >
                  {t('coverCacheLibrary')}
                </button>
              </div>
            </div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('coverCache')}</span>
                <span className="set-row-sub">
                  {coverStats.count > 0
                    ? `${coverStats.count} · ${fmtSize(coverStats.bytes)}`
                    : t('coverCacheSub')}
                </span>
              </div>
              <button
                className="sync-btn ghost"
                disabled={coverStats.count === 0 && !coverCleared}
                onClick={async () => {
                  await clearCoverCache()
                  setCoverStats({ count: 0, bytes: 0 })
                  setCoverCleared(true)
                  setTimeout(() => setCoverCleared(false), 1500)
                }}
              >
                {coverCleared ? t('cleared') : t('clearBtn')}
              </button>
            </div>
            <div className="set-row">
              <div>
                <span className="set-row-title">{t('offlineCache')}</span>
                <span className="set-row-sub">
                  {offlineCount > 0
                    ? `${offlineCount} · ${fmtSize(offlineSize)}`
                    : t('offlineCacheSub')}
                </span>
              </div>
              <button className="sync-btn ghost" disabled={offlineCount === 0} onClick={clearOffline}>
                {t('clearBtn')}
              </button>
            </div>
          </section>

          {/* System — desktop only: an OS login item, a Chromium switch and a
              process relaunch have no phone counterpart, so the mobile bridge
              omits `relaunchApp` and this whole block disappears there. */}
          {typeof window.api?.relaunchApp === 'function' && (
            <section className="set-block" data-mcat="storage">
              <div className="set-label">{t('system')}</div>
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('launchStartup')}</span>
                  <span className="set-row-sub">{t('launchSub')}</span>
                </div>
                <Toggle checked={launchAtStartup} onChange={setLaunchAtStartup} />
              </div>
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('hwAccel')}</span>
                  <span className="set-row-sub">{t('hwAccelSub')}</span>
                </div>
                <Toggle
                  checked={hwAccel}
                  onChange={(v) => {
                    setHwAccel(v)
                    setHwChanged(true)
                  }}
                />
              </div>
              {hwChanged && (
                <div className="set-row">
                  <span className="set-row-sub">{t('restartNeeded')}</span>
                  <button className="sync-btn primary" onClick={() => window.api.relaunchApp()}>
                    {t('restartNow')}
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Smart traffic routing — desktop proxy bypass + TUN split-tunnel helper */}
          <section className="set-block" data-mcat="routing">
            <div className="set-label">{t('smartRoutingTitle')}</div>
            {hasRouting && (
              <>
                <div className="set-row">
                  <div>
                    <span className="set-row-title">{t('yandexDirectTitle')}</span>
                    <span className="set-row-sub">{t('yandexDirectSub')}</span>
                  </div>
                  <Toggle
                    checked={yandexDirect}
                    onChange={(v) => saveRouting(v, foreignProxy)}
                  />
                </div>
                <div className="set-row col">
                  <div>
                    <span className="set-row-title">{t('foreignProxyTitle')}</span>
                    <span className="set-row-sub">{t('foreignProxySub')}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, width: '100%', flexWrap: 'wrap' }}>
                    <input
                      className="set-input"
                      style={{ flex: '1 1 220px' }}
                      placeholder="socks5://127.0.0.1:10808"
                      value={foreignProxy}
                      onChange={(e) => setForeignProxy(e.target.value)}
                    />
                    <button
                      className="sync-btn primary"
                      onClick={() => saveRouting(yandexDirect, foreignProxy)}
                    >
                      {routingSaved ? t('routingSaved') : t('routingApply')}
                    </button>
                    {foreignProxy && (
                      <button
                        className="sync-btn ghost"
                        onClick={() => saveRouting(yandexDirect, '')}
                      >
                        {t('routingReset')}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
            <div className="set-row col">
              <span className="set-row-sub">{t('routingTunNote')}</span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="sync-btn ghost" onClick={copySplitDomains}>
                  {domainsCopied ? t('copiedYandexDomains') : t('copyYandexDomains')}
                </button>
              </div>
            </div>
          </section>

          {/* Hotkeys — desktop only (global shortcuts + mouse side-buttons). */}
          {typeof window.api?.setGlobalHotkeys === 'function' && (
            <section className="set-block" data-mcat="hotkeys">
              <div className="set-label">{t('hotkeys')}</div>
              <div className="set-row col">
                <span className="set-row-sub">{t('hotkeysSub')}</span>
              </div>
              <HotkeysSettings />
            </section>
          )}

          {/* Discord RPC — desktop only (the presence handshake lives in the
              Electron main process); `hasDiscord` is false on the phone build. */}
          {hasDiscord && (
            <section className="set-block" data-mcat="discord">
              <div className="set-label">{t('discord')}</div>
              <div className="set-row">
                <div>
                  <span className="set-row-title">{t('discordRpc')}</span>
                  <span className="set-row-sub">{t('discordSub')}</span>
                </div>
                <Toggle
                  checked={discordEnabled}
                  onChange={(v) => applyDiscord(v, discordAppId)}
                />
              </div>
              {discordEnabled && (
                <div className="set-row col">
                  <span className="set-row-title">{t('discordAppId')}</span>
                  <input
                    className="set-input"
                    placeholder="000000000000000000"
                    value={discordAppId}
                    onChange={(e) => setDiscordAppId(e.target.value.replace(/[^0-9]/g, ''))}
                    onBlur={() => applyDiscord(discordEnabled, discordAppId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') applyDiscord(discordEnabled, discordAppId)
                    }}
                  />
                  <span className="set-row-sub">{t('discordAppIdHint')}</span>
                </div>
              )}
            </section>
          )}

          <section className="set-block" data-mcat="about">
            <div className="set-label">{t('about')}</div>
            <p className="set-hint">{t('aboutText')}</p>
            <p className="set-devs">
              {t('developers')}: <strong>icountedtheblink</strong> &amp; <strong>Claude</strong>
            </p>
          </section>
    </>
  )

  if (isPhoneShell) {
    return (
      <div className="mset-page" data-mcat={mobileCat ?? 'root'}>
        {mobileCat === null ? (
          <div className="mset-scroll">
            <div className="mset-aurora" aria-hidden="true" />

            <header className="mset-head">
              <div>
                <h1 className="mset-title">{t('settings')}</h1>
                <p className="mset-sub">
                  {ru ? 'Настрой Latency под себя' : 'Customize Latency to your taste'}
                </p>
              </div>
              <button
                type="button"
                className="mset-info-btn"
                onClick={() => setMobileCat('about')}
                aria-label={t('about')}
                title={t('about')}
              >
                <span>i</span>
              </button>
            </header>

            <button
              type="button"
              className="mset-hero-card"
              onClick={() => setMobileCat('about')}
            >
              <div className="mset-hero-logo">
                <Logo size={34} />
              </div>
              <div className="mset-hero-meta">
                <span className="mset-hero-name">Latency</span>
                <span className="mset-hero-ver">
                  {ru ? 'Версия 1.9.0' : 'Version 1.9.0'}
                </span>
              </div>
              <ChevronRightIcon size={18} />
            </button>

            <div className="mset-group-label">{ru ? 'Основные' : 'General'}</div>
            <div className="mset-group">
              <button
                type="button"
                className="mset-item"
                onClick={() => setMobileCat('appearance')}
              >
                <span className="mset-item-ic">
                  <span
                    className="mset-swatch-dot"
                    style={{
                      background: `linear-gradient(135deg, ${activeThemeColor}, #8b5cff)`
                    }}
                  />
                </span>
                <span className="mset-item-text">
                  <strong>{t('appearance')}</strong>
                  <small>
                    {ru ? 'Темы, цвета, фон и масштаб' : 'Themes, colors, backdrop & scale'}
                  </small>
                </span>
                <span
                  className="mset-preview-pill"
                  style={{
                    background: `linear-gradient(135deg, ${activeThemeColor}, #3aa0ff)`
                  }}
                />
                <ChevronRightIcon size={16} />
              </button>

              <button
                type="button"
                className="mset-item"
                onClick={() => setMobileCat('playback')}
              >
                <span className="mset-item-ic">
                  <PlayIcon size={17} />
                </span>
                <span className="mset-item-text">
                  <strong>{t('playback')}</strong>
                  <small>
                    {ru
                      ? 'Звук, нормализация, кроссфейд и текст'
                      : 'Audio, normalizer, crossfade & lyrics'}
                  </small>
                </span>
                <ChevronRightIcon size={16} />
              </button>

              <button
                type="button"
                className="mset-item"
                onClick={() => setMobileCat('storage')}
              >
                <span className="mset-item-ic">
                  <FolderIcon size={17} />
                </span>
                <span className="mset-item-text">
                  <strong>{t('storage')}</strong>
                  <small>
                    {ru ? 'Скачанные треки, обложки и кэш' : 'Offline tracks, covers & cache'}
                  </small>
                </span>
                {offlineCount > 0 && <span className="mset-val-pill">{offlineCount}</span>}
                <ChevronRightIcon size={16} />
              </button>
            </div>

            <div className="mset-group-label">{ru ? 'Источники' : 'Sources'}</div>
            <div className="mset-group">
              <button
                type="button"
                className="mset-item"
                onClick={() => setMobileCat('services')}
              >
                <span className="mset-item-ic">
                  <EqualizerIcon size={17} />
                </span>
                <span className="mset-item-text">
                  <strong>{ru ? 'Музыкальные сервисы' : 'Music services'}</strong>
                  <small>
                    {connectedSvcs > 0
                      ? ru
                        ? `Подключено: ${connectedSvcs}`
                        : `Connected: ${connectedSvcs}`
                      : 'Spotify, Yandex, YouTube Music, SoundCloud'}
                  </small>
                </span>
                <span className="mset-svc-dots" aria-hidden="true">
                  <RealSpotifyIcon size={15} />
                  <RealYouTubeMusicIcon size={15} />
                  <RealYandexMusicIcon size={15} />
                  <RealSoundCloudIcon size={15} />
                </span>
                <ChevronRightIcon size={16} />
              </button>
            </div>

            <div className="mset-group-label">{ru ? 'Дополнительно' : 'More'}</div>
            <div className="mset-group">
              <button
                type="button"
                className="mset-item"
                onClick={() => setMobileCat('appearance')}
              >
                <span className="mset-item-ic">
                  <ClockIcon size={17} />
                </span>
                <span className="mset-item-text">
                  <strong>{t('graphics')}</strong>
                  <small>
                    {ru ? 'FPS, эффекты и визуализация' : 'FPS, visual effects & sliders'}
                  </small>
                </span>
                <span className="mset-val-pill accent">{gfxBadgeLabel}</span>
                <ChevronRightIcon size={16} />
              </button>

              <button
                type="button"
                className="mset-item"
                onClick={() => setMobileCat('routing')}
              >
                <span className="mset-item-ic">
                  <DevicesIcon size={17} />
                </span>
                <span className="mset-item-text">
                  <strong>{t('smartRoutingTitle')}</strong>
                  <small>
                    {ru ? 'Маршрутизация и прокси' : 'Routing & network rules'}
                  </small>
                </span>
                <ChevronRightIcon size={16} />
              </button>

              <div className="mset-item is-static">
                <span className="mset-item-ic">
                  <LyricsIcon size={17} />
                </span>
                <span className="mset-item-text">
                  <strong>{t('language')}</strong>
                  <small>{lang === 'ru' ? 'Русский' : 'English'}</small>
                </span>
                <div className="mix-toggle mset-lang-seg">
                  <button
                    type="button"
                    className={lang === 'ru' ? 'active' : ''}
                    onClick={() => setLang('ru')}
                  >
                    RU
                  </button>
                  <button
                    type="button"
                    className={lang === 'en' ? 'active' : ''}
                    onClick={() => setLang('en')}
                  >
                    EN
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="mset-detail">
            <div className="mset-detail-bar">
              <button
                type="button"
                className="m-glass-circle-btn"
                onClick={() => setMobileCat(null)}
                aria-label={t('back')}
              >
                <BackIcon size={19} />
              </button>
              <h2 className="mset-detail-title">{mobileCatTitles[mobileCat]}</h2>
            </div>

            <div className="mset-scroll detail-body">
              <div className="modal-body mset-sections">{settingsSections}</div>
            </div>
          </div>
        )}
      </div>
    )
  }

  if (skin === 'liquid') {
    const liquidNavItems: {
      id: typeof liquidCat
      label: string
      badge?: string
      icons?: JSX.Element
    }[] = [
      { id: 'appearance', label: t('appearance'), badge: gfxBadgeLabel },
      { id: 'playback', label: t('playback') },
      {
        id: 'services',
        label: ru ? 'Сервисы' : 'Services',
        icons: (
          <span className="lset-svc-dots" aria-hidden="true">
            <RealSpotifyIcon size={13} />
            <RealYouTubeMusicIcon size={13} />
            <RealYandexMusicIcon size={13} />
            <RealSoundCloudIcon size={13} />
          </span>
        )
      },
      { id: 'storage', label: t('storage'), badge: offlineCount > 0 ? String(offlineCount) : undefined },
      ...(hasRouting ? [{ id: 'routing' as const, label: t('smartRoutingTitle') }] : []),
      ...(typeof window.api?.setGlobalHotkeys === 'function'
        ? [{ id: 'hotkeys' as const, label: t('hotkeys') }]
        : []),
      ...(hasDiscord ? [{ id: 'discord' as const, label: t('discord') }] : []),
      { id: 'about', label: t('about') },
      { id: 'all', label: ru ? 'Все разделы' : 'All settings' }
    ]

    return (
      <div className={`modal-backdrop ${closing ? 'closing' : ''}`} onMouseDown={close}>
        <div className="modal settings-modal lset-modal" onMouseDown={(e) => e.stopPropagation()}>
          <aside className="lset-sidebar">
            <div className="lset-brand">
              <div className="lset-brand-logo">
                <Logo size={26} />
              </div>
              <div className="lset-brand-meta">
                <strong>Latency</strong>
                <span>{ru ? 'Версия 1.9.0 · Liquid' : 'Version 1.9.0 · Liquid'}</span>
              </div>
            </div>

            <div className="lset-nav" role="tablist" aria-orientation="vertical">
              {liquidNavItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={liquidCat === item.id}
                  className={`lset-nav-item ${liquidCat === item.id ? 'active' : ''}`}
                  onClick={() => {
                    setLiquidCat(item.id)
                    if (bodyRef.current) bodyRef.current.scrollTop = 0
                  }}
                >
                  <span className="lset-nav-label">{item.label}</span>
                  {item.icons}
                  {item.badge && <span className="lset-nav-badge">{item.badge}</span>}
                </button>
              ))}
            </div>
          </aside>

          <div className="lset-main">
            <div className="modal-head lset-head">
              <h2>
                {liquidNavItems.find((x) => x.id === liquidCat)?.label ?? t('settings')}
              </h2>
              <button className="icon-btn" onClick={close} title="Close">
                <CloseIcon size={18} />
              </button>
            </div>

            <div
              className="modal-body lset-body"
              data-lcat={liquidCat}
              ref={bodyRef}
              onMouseDown={grabScroll}
            >
              {settingsSections}
            </div>
            <OverlayScrollbar scrollRef={bodyRef} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={`modal-backdrop ${closing ? 'closing' : ''}`} onMouseDown={close}>
      <div className="modal settings-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{t('settings')}</h2>
          <button className="icon-btn" onClick={close} title="Close">
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="modal-body" ref={bodyRef} onMouseDown={grabScroll}>
          {settingsSections}
        </div>
        <OverlayScrollbar scrollRef={bodyRef} />
      </div>
    </div>
  )
}
