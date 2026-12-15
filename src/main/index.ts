import { app, BrowserWindow, dialog, globalShortcut, ipcMain, protocol, net, screen } from 'electron'
import { join, basename } from 'path'
import { readFileSync, writeFileSync, promises as fsp } from 'fs'
import { pathToFileURL } from 'url'
import * as library from './library'
import * as soundcloud from './soundcloud'
import * as yandex from './yandex'
import * as ytmusic from './ytmusic'
import * as ytmPlayer from './ytmPlayer'
import * as spotify from './spotify'
import * as spPlayer from './spPlayer'
import * as likes from './likes'
import * as playlists from './playlists'
import * as lyrics from './lyrics'
import * as discord from './discord'
import * as nowplaying from './nowplaying'
import * as offline from './offline'
import * as crossSource from './crossSource'
import * as routing from './routing'
import type { CoverFallbackRequest, SpotifyStreamSource, Track } from '../shared/types'

// Branding: display name is "Latency", but pin userData to a stable path so the
// rename doesn't orphan existing data (likes, playlists, SoundCloud auth).
process.title = 'Latency'
app.setPath('userData', join(app.getPath('appData'), 'latency-player'))
app.setName('Latency')
// Identify the app to Windows so the system media overlay (SMTC) labels playback
// as "Latency" instead of "unknown application". Must match build.appId.
app.setAppUserModelId('com.latency.app')

// Small startup prefs file (read synchronously before the app is ready, which
// some Chromium switches require). Kept separate from the renderer's
// localStorage because those decisions must be made before any window exists.
type WindowScaleMode = 'auto' | '100' | '90' | '85' | '80' | '75'

const prefsPath = join(app.getPath('userData'), 'prefs.json')
function readPrefs(): {
  hwAccel?: boolean
  autoWindowScale?: boolean
  windowScaleMode?: WindowScaleMode
} {
  try {
    return JSON.parse(readFileSync(prefsPath, 'utf-8'))
  } catch {
    return {}
  }
}
function resolveScaleMode(p = readPrefs()): WindowScaleMode {
  if (
    p.windowScaleMode === 'auto' ||
    p.windowScaleMode === '100' ||
    p.windowScaleMode === '90' ||
    p.windowScaleMode === '85' ||
    p.windowScaleMode === '80' ||
    p.windowScaleMode === '75'
  ) {
    return p.windowScaleMode
  }
  return p.autoWindowScale === false ? '100' : 'auto'
}
function writePrefs(patch: {
  hwAccel?: boolean
  autoWindowScale?: boolean
  windowScaleMode?: WindowScaleMode
}): void {
  const next = { ...readPrefs(), ...patch }
  try {
    writeFileSync(prefsPath, JSON.stringify(next))
  } catch {
    /* ignore */
  }
}

function minSizeForScale(mode: WindowScaleMode): [number, number] {
  if (mode === '100') return [1280, 800]
  if (mode === 'auto') return [960, 580]
  const factor = Number(mode) / 100
  return [Math.max(840, Math.round(1280 * factor)), Math.max(520, Math.round(800 * factor))]
}

let currentWindowZoom = 1

function applyWindowScale(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  const mode = resolveScaleMode()
  let factor = 1
  if (mode === '100' || win.isMaximized() || win.isFullScreen()) {
    factor = 1
  } else if (mode !== 'auto') {
    factor = Number(mode) / 100
  } else {
    // Compare against the 1280x760 design baseline (not screen workArea) so
    // default/normal windowed sizes on 1080p monitors render at crisp 1.0.
    const [cw, ch] = win.getContentSize()
    const raw = Math.min(cw / 1280, ch / 760)
    factor = Math.max(0.5, Math.min(1, Math.round(raw * 100) / 100))
  }
  currentWindowZoom = factor
  win.webContents.setZoomFactor(factor)
  win.webContents.send('window:zoom', factor)
}
// Hardware acceleration: default on. If the user turned it off (Settings →
// needs restart), disable Chromium's GPU compositor before ready — this stops
// the GPU from being driven every frame (cuts load / keeps weak cards from
// revving to max clocks), at the cost of more CPU for software compositing.
if (readPrefs().hwAccel === false) app.disableHardwareAcceleration()

// The primary window, tracked so global-shortcut callbacks can target it even
// when it is not the focused window (the whole point of a global shortcut).
let mainWindow: BrowserWindow | null = null

// Dev-only: expose a CDP endpoint for screenshot/inspection tooling.
if (!app.isPackaged && process.env.LP_CDP) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.LP_CDP)
  app.commandLine.appendSwitch('remote-allow-origins', '*')
}

// Register our media scheme as privileged BEFORE the app is ready, so the
// renderer can fetch/stream local files through it with fetch + range support.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true }
  }
])

function createWindow(): void {
  const [minW, minH] = minSizeForScale(resolveScaleMode())
  const win = new BrowserWindow({
    width: 1500,
    height: 900,
    // Allow smaller windows when proportional/preset scaling is active so 1280px CSS still fits.
    minWidth: minW,
    minHeight: minH,
    title: 'Latency',
    // Windows: multi-size .ico so the taskbar / Alt-Tab gets a crisp 16/24/32 px
    // bitmap instead of badly downscaling the 1030px PNG (see build/make-ico.cjs).
    // Linux: .ico isn't a valid window icon — feed the PNG directly. (macOS ignores
    // this and uses the bundle's .icns.)
    icon: join(__dirname, process.platform === 'linux' ? '../../build/icon.png' : '../../build/icon.ico'),
    backgroundColor: '#080b0a',
    autoHideMenuBar: true,
    frame: false, // custom title bar / window controls in the renderer
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  const sendMaximized = (): void =>
    win.webContents.send('window:maximized', win.isMaximized())
  const syncScale = (): void => applyWindowScale(win)

  win.on('maximize', () => {
    sendMaximized()
    syncScale()
  })
  win.on('unmaximize', () => {
    sendMaximized()
    syncScale()
  })
  win.on('enter-full-screen', syncScale)
  win.on('leave-full-screen', syncScale)
  win.on('resize', syncScale)
  win.on('moved', syncScale)
  win.webContents.on('did-finish-load', syncScale)

  mainWindow = win
  applyWindowScale(win)
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    if (process.platform !== 'darwin') {
      shutdownBackground()
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.destroy()
      }
      app.quit()
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerMediaProtocol(): void {
  // Two forms, distinguished by host:
  //   media://local/C:/path/to/song.mp3        -> file:///C:/path/to/song.mp3
  //   media://remote/<encodeURIComponent(url)>  -> proxied https stream (SoundCloud CDN)
  // Both are CORS-cleaned so the renderer can route playback through a Web Audio
  // MediaElementSource (EQ + visualizer) without the browser silencing the output
  // as cross-origin. Bodies stream through as-is, so Range requests / seeking work.
  protocol.handle('media', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'ytm') {
      const videoId = decodeURIComponent(url.pathname.replace(/^\//, ''))
      return ytmusic.serveYtmMediaRequest(videoId, request.headers.get('range'))
    }
    let target: string
    let fetchHeaders: Headers
    let userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    if (url.host === 'remote') {
      // The full https URL is percent-encoded into the path.
      target = decodeURIComponent(url.pathname.replace(/^\//, ''))
      // Never forward Electron's Origin (file:// / 127.0.0.1) or Sec-Fetch-*
      // headers to external CDNs — Chromium net.fetch throws net::ERR_FAILED on
      // hosts like googlevideo.com when Origin: file:// is present.
      fetchHeaders = new Headers()
      for (const h of ['range', 'if-range', 'if-modified-since', 'if-none-match', 'accept']) {
        const val = request.headers.get(h)
        if (val) fetchHeaders.set(h, val)
      }
      // YouTube's googlevideo CDN rejects open-ended `bytes=0-` on some clients
      // with 403 and checks User-Agent against the `c=` client param.
      try {
        const u = new URL(target)
        if (u.hostname.endsWith('.googlevideo.com')) {
          const clientParam = u.searchParams.get('c')
          if (clientParam === 'IOS') userAgent = ytmusic.IOS_UA
          else if (clientParam === 'ANDROID_VR') userAgent = ytmusic.ANDROID_VR_UA
          const reqRange = fetchHeaders.get('range') || 'bytes=0-'
          const m = reqRange.match(/^bytes=(\d+)-(\d*)$/i)
          if (m && !m[2]) {
            const start = Number(m[1])
            const chunk = 1024 * 1024
            fetchHeaders.set('range', `bytes=${start}-${start + chunk - 1}`)
          }
        }
      } catch {
        /* ignore malformed target URL */
      }
      fetchHeaders.set('User-Agent', userAgent)
    } else {
      // POSIX paths need their leading slash. Only Windows drive paths use
      // the URL's leading slash as a separator rather than part of the path.
      const pathname = decodeURIComponent(url.pathname)
      const rawPath = process.platform === 'win32' ? pathname.replace(/^\//, '') : pathname
      target = pathToFileURL(rawPath).toString()
      fetchHeaders = request.headers
    }
    const cfg = routing.readRoutingConfig()
    const res =
      cfg.yandexDirectRouting && routing.isYandexUrl(target)
        ? await globalThis.fetch(target, { headers: fetchHeaders })
        : await net.fetch(target, { headers: fetchHeaders })
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Access-Control-Expose-Headers', '*')
    // Local files fetched via file:// often come back without a Content-Type;
    // set one from the extension so cached cover art decodes as an image.
    if (url.host !== 'remote' && !headers.has('Content-Type')) {
      const p = target.toLowerCase()
      if (p.endsWith('.jpg') || p.endsWith('.jpeg')) headers.set('Content-Type', 'image/jpeg')
      else if (p.endsWith('.png')) headers.set('Content-Type', 'image/png')
      else if (p.endsWith('.webp')) headers.set('Content-Type', 'image/webp')
      else if (p.endsWith('.mp3')) headers.set('Content-Type', 'audio/mpeg')
      else if (p.endsWith('.m4a') || p.endsWith('.mp4')) headers.set('Content-Type', 'audio/mp4')
      else if (p.endsWith('.ogg') || p.endsWith('.oga')) headers.set('Content-Type', 'audio/ogg')
      else if (p.endsWith('.webm')) headers.set('Content-Type', 'audio/webm')
      else if (p.endsWith('.flac')) headers.set('Content-Type', 'audio/flac')
      else if (p.endsWith('.wav')) headers.set('Content-Type', 'audio/wav')
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers
    })
  })
}

function registerIpc(): void {
  ipcMain.handle('library:get', () => library.getState())

  ipcMain.handle('library:rescan', () => library.rescan())

  ipcMain.handle('library:addFolder', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Add music folder',
      properties: ['openDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return library.getState()
    }
    return library.addFolder(result.filePaths[0])
  })

  ipcMain.handle('library:removeFolder', (_e, folder: string) => library.removeFolder(folder))

  ipcMain.handle('sc:search', (_e, query: string) => soundcloud.search(query))
  ipcMain.handle('sc:searchUsers', (_e, query: string) => soundcloud.searchUsers(query))
  ipcMain.handle('sc:searchAlbums', (_e, query: string) => soundcloud.searchAlbums(query))
  ipcMain.handle('sc:searchPlaylists', (_e, query: string) => soundcloud.searchPlaylists(query))
  ipcMain.handle('sc:user', (_e, userId: string) => soundcloud.getUser(userId))
  ipcMain.handle('sc:trackArtist', (_e, trackId: string) => soundcloud.getTrackArtist(trackId))
  ipcMain.handle('sc:userTracks', (_e, userId: string) => soundcloud.getUserTracks(userId))
  ipcMain.handle('sc:userAlbums', (_e, userId: string) => soundcloud.getUserAlbums(userId))
  ipcMain.handle('sc:albumTracks', (_e, albumId: string) => soundcloud.getAlbumTracks(albumId))
  ipcMain.handle('sc:related', (_e, trackId: string) => soundcloud.relatedTracks(trackId))
  ipcMain.handle('sc:relatedArtists', (_e, trackId: string) => soundcloud.relatedArtists(trackId))
  ipcMain.handle('sc:comments', (_e, trackId: string) => soundcloud.getComments(trackId))
  ipcMain.handle('sc:login', () => soundcloud.login())
  ipcMain.handle('sc:loginWithToken', (_e, token: string) => soundcloud.loginWithToken(token))
  ipcMain.handle('sc:openBrowserSignin', () => soundcloud.openBrowserSignin())
  ipcMain.handle('sc:logout', () => soundcloud.logout())
  ipcMain.handle('sc:me', () => soundcloud.getMe())
  ipcMain.handle('sc:isAuthed', () => soundcloud.isAuthed())
  ipcMain.handle('sc:reachable', () => soundcloud.reachable())
  ipcMain.handle('sc:myLikes', () => soundcloud.getMyLikes())
  ipcMain.handle('sc:personalMixes', () => soundcloud.getPersonalMixes())
  ipcMain.handle('sc:resolveStream', (_e, transcodingUrl: string) =>
    soundcloud.resolveStream(transcodingUrl)
  )

  ipcMain.handle('ym:search', (_e, query: string) => yandex.search(query))
  ipcMain.handle('ym:searchArtists', (_e, query: string) => yandex.searchArtists(query))
  ipcMain.handle('ym:searchAlbums', (_e, query: string) => yandex.searchAlbums(query))
  ipcMain.handle('ym:searchPlaylists', (_e, query: string) => yandex.searchPlaylists(query))
  ipcMain.handle('ym:playlistTracks', (_e, playlistId: string) =>
    yandex.getPlaylistTracks(playlistId)
  )
  ipcMain.handle('ym:artist', (_e, artistId: string) => yandex.getArtist(artistId))
  ipcMain.handle('ym:trackArtist', (_e, trackId: string) => yandex.getTrackArtist(trackId))
  ipcMain.handle('ym:artistTracks', (_e, artistId: string) => yandex.getArtistTracks(artistId))
  ipcMain.handle('ym:similarArtists', (_e, artistId: string) => yandex.getSimilarArtists(artistId))
  ipcMain.handle('ym:artistAlbums', (_e, artistId: string) => yandex.getArtistAlbums(artistId))
  ipcMain.handle('ym:albumTracks', (_e, albumId: string) => yandex.getAlbumTracks(albumId))
  ipcMain.handle('ym:login', () => yandex.login())
  ipcMain.handle('ym:logout', () => yandex.logout())
  ipcMain.handle('ym:me', () => yandex.getMe())
  ipcMain.handle('ym:isAuthed', () => yandex.isAuthed())
  ipcMain.handle('ym:reachable', () => yandex.reachable())
  ipcMain.handle('ym:resolveStream', (_e, trackId: string) => yandex.resolveStream(trackId))
  ipcMain.handle('ym:myLikes', () => yandex.getMyLikes())
  ipcMain.handle('ym:myWave', (_e, queueId?: string) => yandex.getMyWave(queueId))
  ipcMain.handle('ym:stationWave', (_e, stationId: string, queueId?: string) =>
    yandex.getStationTracks(stationId, queueId)
  )
  ipcMain.handle('ym:artistWave', (_e, artistId: string, queueId?: string) =>
    yandex.getArtistWave(artistId, queueId)
  )
  ipcMain.handle('ym:trackWave', (_e, trackId: string, queueId?: string) =>
    yandex.getTrackWave(trackId, queueId)
  )
  ipcMain.handle('ym:waveFeedback',
    (_e, stationId: string, type: 'trackStarted' | 'trackFinished', trackId: string, seconds?: number) =>
      yandex.waveTrackFeedback(stationId, type, trackId, seconds)
  )

  ipcMain.handle('ytm:search', (_e, query: string) => ytmusic.search(query))
  ipcMain.handle('ytm:searchArtists', (_e, query: string) => ytmusic.searchArtists(query))
  ipcMain.handle('ytm:searchAlbums', (_e, query: string) => ytmusic.searchAlbums(query))
  ipcMain.handle('ytm:searchPlaylists', (_e, query: string) => ytmusic.searchPlaylists(query))
  ipcMain.handle('ytm:artist', (_e, artistId: string) => ytmusic.getArtist(artistId))
  ipcMain.handle('ytm:trackArtist', (_e, videoId: string) => ytmusic.getTrackArtist(videoId))
  ipcMain.handle('ytm:artistTracks', (_e, artistId: string) => ytmusic.getArtistTracks(artistId))
  ipcMain.handle('ytm:similarArtists', (_e, artistId: string) => ytmusic.getSimilarArtists(artistId))
  ipcMain.handle('ytm:artistAlbums', (_e, artistId: string) => ytmusic.getArtistAlbums(artistId))
  ipcMain.handle('ytm:albumTracks', (_e, albumId: string) => ytmusic.getAlbumTracks(albumId))
  ipcMain.handle('ytm:related', (_e, videoId: string) => ytmusic.relatedTracks(videoId))
  ipcMain.handle('ytm:artistRadio', (_e, artistId: string) => ytmusic.getArtistRadio(artistId))
  ipcMain.handle('ytm:reachable', () => ytmusic.reachable())
  ipcMain.handle('ytm:resolveStream', (_e, videoId: string) => ytmusic.resolveStream(videoId))
  ipcMain.handle('ytm:login', () => ytmusic.login())
  ipcMain.handle('ytm:logout', () => ytmusic.logout())
  ipcMain.handle('ytm:me', () => ytmusic.getUserInfo())
  ipcMain.handle('ytm:isAuthed', () => ytmusic.hasAccount())
  ipcMain.handle('ytm:webPlayTrack', (_e, videoId: string, sessionId: number, initialVolume?: number) =>
    ytmPlayer.playTrack(videoId, sessionId, initialVolume)
  )
  ipcMain.handle('ytm:webPlay', (_e, sessionId: number) => ytmPlayer.play(sessionId))
  ipcMain.handle('ytm:webPause', (_e, sessionId: number) => ytmPlayer.pause(sessionId))
  ipcMain.handle('ytm:webSeek', (_e, sessionId: number, sec: number) =>
    ytmPlayer.seek(sessionId, sec)
  )
  ipcMain.handle('ytm:webSetVolume', (_e, sessionId: number, vol: number) =>
    ytmPlayer.setVolume(sessionId, vol)
  )
  ipcMain.handle('ytm:webSetSpeed', (_e, speed: number) => ytmPlayer.setSpeed(speed))
  ipcMain.handle('ytm:webStop', (_e, sessionId?: number) => ytmPlayer.stop(sessionId))
  ipcMain.handle('ytm:webSetEq', (_e, gains: number[], enabled: boolean) =>
    ytmPlayer.setEq(gains, enabled)
  )
  ipcMain.handle('ytm:showPlayerWindow', (_e, url?: string) => ytmPlayer.showWindow(url))

  ipcMain.handle('sp:search', (_e, query: string) => spotify.search(query))
  ipcMain.handle('sp:searchArtists', (_e, query: string) => spotify.searchArtists(query))
  ipcMain.handle('sp:searchAlbums', (_e, query: string) => spotify.searchAlbums(query))
  ipcMain.handle('sp:searchPlaylists', (_e, query: string) => spotify.searchPlaylists(query))
  ipcMain.handle('sp:artist', (_e, artistId: string) => spotify.artist(artistId))
  ipcMain.handle('sp:trackArtist', (_e, trackId: string) => spotify.trackArtist(trackId))
  ipcMain.handle('sp:artistTracks', (_e, artistId: string) => spotify.artistTracks(artistId))
  ipcMain.handle('sp:similarArtists', (_e, artistId: string) => spotify.similarArtists(artistId))
  ipcMain.handle('sp:artistAlbums', (_e, artistId: string) => spotify.artistAlbums(artistId))
  ipcMain.handle('sp:albumTracks', (_e, albumId: string, kind?: 'album' | 'playlist') =>
    spotify.albumTracks(albumId, kind)
  )
  ipcMain.handle('sp:reachable', () => spotify.reachable())
  ipcMain.handle('sp:login', async () => {
    spPlayer.resetSession()
    return spotify.login()
  })
  ipcMain.handle('sp:logout', async () => {
    spPlayer.resetSession()
    await spotify.logout()
  })
  ipcMain.handle('sp:me', () => spotify.me())
  ipcMain.handle('sp:isAuthed', () => spotify.isAuthed())
  ipcMain.handle('sp:myLikes', () => spotify.myLikes())
  ipcMain.handle('sp:myPlaylists', () => spotify.myPlaylists())
  ipcMain.handle('sp:importPlaylist', (_e, urlOrId: string) =>
    spotify.fetchPublicPlaylist(urlOrId)
  )
  ipcMain.handle('sp:setLike', (_e, trackId: string, liked: boolean) =>
    spotify.setLike(trackId, liked)
  )
  ipcMain.handle('sp:webPlayTrack', (_e, trackId: string, sessionId: number, initialVolume?: number) =>
    spPlayer.playTrack(trackId, sessionId, initialVolume)
  )
  ipcMain.handle('sp:webPlay', (_e, sessionId: number) => spPlayer.play(sessionId))
  ipcMain.handle('sp:webPause', (_e, sessionId: number) => spPlayer.pause(sessionId))
  ipcMain.handle('sp:webSeek', (_e, sessionId: number, sec: number) => spPlayer.seek(sessionId, sec))
  ipcMain.handle(
    'sp:resolveCrossSource',
    (_e, track: Track, mode: SpotifyStreamSource) =>
      crossSource.resolveSpotifyCrossSourceStreamTrack(track, mode)
  )
  ipcMain.handle('covers:resolveFallback', (_e, req: CoverFallbackRequest) =>
    crossSource.resolveCoverFallbackUrl(req)
  )
  ipcMain.handle('sp:webSetVolume', (_e, sessionId: number, vol: number) =>
    spPlayer.setVolume(sessionId, vol)
  )
  ipcMain.handle('sp:webSetSpeed', (_e, speed: number) => spPlayer.setSpeed(speed))
  ipcMain.handle('sp:webStop', (_e, sessionId?: number) => spPlayer.stop(sessionId))
  ipcMain.handle('lyrics:verifyGenius', (_e, targetUrl?: string) =>
    lyrics.verifyGeniusChallenge(targetUrl)
  )

  ipcMain.handle('likes:get', () => likes.getLikes())
  ipcMain.handle('likes:toggle', (_e, track: Track) => likes.toggle(track))
  ipcMain.handle('likes:addMany', (_e, tracks: Track[]) => likes.addMany(tracks))
  ipcMain.handle('likes:setAll', (_e, tracks: Track[]) => likes.setAll(tracks))
  ipcMain.handle('likes:refreshAvailability', (_e, tracks: Track[]) =>
    likes.refreshAvailability(tracks)
  )
  ipcMain.handle('track:updateMeta', async (_e, track: Track) => {
    const [nextLikes, nextPlaylists] = await Promise.all([
      likes.updateTrack(track),
      playlists.updateTrack(track)
    ])
    return { likes: nextLikes, playlists: nextPlaylists }
  })
  ipcMain.handle(
    'tracks:clearAltSource',
    async (
      _e,
      scope:
        | { kind: 'all' }
        | { kind: 'likes' }
        | { kind: 'playlist'; playlistId: string }
        | { kind: 'trackIds'; trackIds: string[] }
    ) => {
      if (scope.kind === 'all') {
        const [nextLikes, nextPlaylists] = await Promise.all([
          likes.clearAltSources(),
          playlists.clearAltSources({ kind: 'all' })
        ])
        return { likes: nextLikes, playlists: nextPlaylists }
      }
      if (scope.kind === 'likes') {
        const nextLikes = await likes.clearAltSources()
        return { likes: nextLikes, playlists: playlists.getAll() }
      }
      if (scope.kind === 'playlist') {
        const nextPlaylists = await playlists.clearAltSources({
          kind: 'playlist',
          playlistId: scope.playlistId
        })
        return { likes: likes.getLikes(), playlists: nextPlaylists }
      }
      const ids = new Set(scope.trackIds)
      const [nextLikes, nextPlaylists] = await Promise.all([
        likes.clearAltSources(ids),
        playlists.clearAltSources({ kind: 'trackIds', ids })
      ])
      return { likes: nextLikes, playlists: nextPlaylists }
    }
  )
  ipcMain.handle('likes:removeProvider', (_e, providerId: Track['providerId']) =>
    likes.removeByProvider(providerId)
  )

  // Mirror a like/unlike out to the track's own service (opt-in; renderer gates
  // on the mirrorLikes toggle + auth). Returns whether the service confirmed it.
  ipcMain.handle('sc:setLike', (_e, id: string, liked: boolean) => soundcloud.setLike(id, liked))
  ipcMain.handle('ym:setLike', (_e, id: string, liked: boolean) => yandex.setLike(id, liked))

  ipcMain.on('window:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize())
  ipcMain.on('window:toggleMaximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  // Maximize only (idempotent — no-op if already maximized). Used when karaoke
  // opens: it wants the whole window, but never OS fullscreen.
  ipcMain.on('window:maximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (win && !win.isMaximized()) win.maximize()
  })
  ipcMain.on('window:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close())
  ipcMain.handle('window:isMaximized', (e) =>
    BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false
  )
  ipcMain.handle('window:getZoom', () => currentWindowZoom)
  ipcMain.handle('window:setAutoScale', (_e, modeOrEnable: WindowScaleMode | boolean) => {
    const mode: WindowScaleMode =
      modeOrEnable === true
        ? 'auto'
        : modeOrEnable === false
          ? '100'
          : modeOrEnable
    writePrefs({ windowScaleMode: mode, autoWindowScale: mode !== '100' })
    if (!mainWindow || mainWindow.isDestroyed()) return
    const [mw, mh] = minSizeForScale(mode)
    mainWindow.setMinimumSize(mw, mh)
    applyWindowScale(mainWindow)
  })

  ipcMain.handle('settings:getLaunchAtStartup', () => app.getLoginItemSettings().openAtLogin)
  ipcMain.handle('settings:setLaunchAtStartup', (_e, enable: boolean) => {
    app.setLoginItemSettings({ openAtLogin: enable })
  })

  ipcMain.handle('settings:getHardwareAcceleration', () => readPrefs().hwAccel !== false)
  ipcMain.handle('settings:setHardwareAcceleration', (_e, enable: boolean) => {
    writePrefs({ hwAccel: enable })
  })
  ipcMain.handle('routing:getConfig', () => routing.readRoutingConfig())
  ipcMain.handle(
    'routing:setConfig',
    async (_e, patch: Partial<routing.RoutingConfig>): Promise<routing.RoutingConfig> => {
      const prev = routing.readRoutingConfig()
      const next = routing.writeRoutingConfig(patch)
      await routing.applyElectronProxyRouting()
      if (prev.foreignProxy !== next.foreignProxy || prev.yandexDirectRouting !== next.yandexDirectRouting) {
        spPlayer.dispose()
      }
      return next
    }
  )
  ipcMain.handle('app:relaunch', () => {
    app.relaunch()
    app.exit(0)
  })
  ipcMain.handle('lyrics:clearCache', () => lyrics.clearCache())
  ipcMain.handle('lyrics:search', (_e, query: string) => lyrics.searchByLyrics(query))

  ipcMain.handle('dialog:pickImage', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Choose background image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    const fileUrl = pathToFileURL(r.filePaths[0])
    return 'media://local/' + fileUrl.pathname.replace(/^\//, '')
  })

  ipcMain.handle('dialog:pickVideo', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Choose background video',
      properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'webm', 'mov', 'mkv', 'm4v'] }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    const fileUrl = pathToFileURL(r.filePaths[0])
    return 'media://local/' + fileUrl.pathname.replace(/^\//, '')
  })

  // --- plain-text (JSON) file dialogs ------------------------------------------
  // The transport for the cross-platform likes sync (shared/sync.ts). Kept
  // generic — "hand me a filename and a string" / "hand me back a string" — so
  // the renderer owns the format and the main process owns only the disk.
  ipcMain.handle('dialog:saveJson', async (e, suggestedName: string, text: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: 'Export liked tracks',
      defaultPath: join(app.getPath('downloads'), suggestedName),
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    await fsp.writeFile(r.filePath, text, 'utf-8')
    return r.filePath
  })

  ipcMain.handle('dialog:openJson', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: 'Import liked tracks',
      properties: ['openFile' as const],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    const text = await fsp.readFile(r.filePaths[0], 'utf-8')
    return { name: basename(r.filePaths[0]), text }
  })

  ipcMain.handle(
    'lyrics:get',
    (_e, title: string, artist: string, durationSec?: number, useGenius?: boolean, force?: boolean) =>
      lyrics.fetchLyrics(title, artist, durationSec, useGenius, force)
  )
  ipcMain.handle(
    'lyrics:hasManual',
    (_e, title: string, artist: string, durationSec?: number) =>
      lyrics.hasManualSync(title, artist, durationSec)
  )
  ipcMain.handle(
    'lyrics:saveManual',
    (_e, title: string, artist: string, durationSec: number | undefined, lines) =>
      lyrics.saveManualSync(title, artist, durationSec, lines)
  )
  ipcMain.handle(
    'lyrics:deleteManual',
    (_e, title: string, artist: string, durationSec?: number) =>
      lyrics.deleteManualSync(title, artist, durationSec)
  )
  ipcMain.handle(
    'lyrics:searchCandidates',
    (_e, title: string, artist: string, durationSec?: number, allowTitleFallback?: boolean) =>
      lyrics.searchLyricsCandidates(title, artist, durationSec, allowTitleFallback)
  )
  ipcMain.handle(
    'lyrics:applyCandidate',
    (
      _e,
      title: string,
      artist: string,
      durationSec: number | undefined,
      candidate: lyrics.LyricsCandidate
    ) => lyrics.applyLyricsCandidate(title, artist, durationSec, candidate)
  )
  ipcMain.handle(
    'lyrics:fromUrl',
    (_e, title: string, artist: string, durationSec: number | undefined, url: string) =>
      lyrics.applyLyricsFromUrl(title, artist, durationSec, url)
  )

  ipcMain.handle('offline:list', () => offline.listIds())
  ipcMain.handle('offline:tracks', () => offline.listTracks())
  ipcMain.handle('offline:download', (_e, track: Track) => offline.download(track))
  ipcMain.handle('offline:remove', (_e, trackId: string) => offline.remove(trackId))
  ipcMain.handle('offline:clear', () => offline.clear())
  ipcMain.handle('offline:size', () => offline.totalSize())
  ipcMain.handle('offline:localUrl', (_e, trackId: string) => offline.localUrl(trackId))

  ipcMain.handle('discord:getConfig', () => discord.getConfig())
  ipcMain.handle('discord:setConfig', (_e, enabled: boolean, clientId: string) =>
    discord.setConfig(enabled, clientId)
  )
  ipcMain.on('discord:update', (_e, activity: discord.DiscordActivity | null) =>
    discord.update(activity)
  )
  ipcMain.on('nowplaying:update', (_e, np: nowplaying.NowPlaying | null) => {
    nowplaying.update(np)
    ytmPlayer.setMirrorMetadata(np)
    spPlayer.setMirrorMetadata(np)
  })

  ipcMain.handle('playlists:get', () => playlists.getAll())
  ipcMain.handle(
    'playlists:create',
    (_e, name: string, originProvider?: Track['providerId'], cover?: string) =>
      playlists.create(name, originProvider, cover)
  )
  ipcMain.handle('playlists:rename', (_e, id: string, name: string) => playlists.rename(id, name))
  ipcMain.handle('playlists:remove', (_e, id: string) => playlists.remove(id))
  ipcMain.handle('playlists:addTrack', (_e, id: string, track: Track) =>
    playlists.addTrack(id, track)
  )
  ipcMain.handle('playlists:addTracks', (_e, id: string, tracks: Track[]) =>
    playlists.addTracks(id, tracks)
  )
  ipcMain.handle('playlists:removeTrack', (_e, id: string, trackId: string) =>
    playlists.removeTrack(id, trackId)
  )

  // Client hotkeys — register the renderer's keyboard combos as OS-global
  // shortcuts so they fire even when the window is unfocused. To avoid a
  // double-trigger (the renderer's own DOM keydown ALSO fires when focused), the
  // global callback forwards to the renderer ONLY when the window is not focused;
  // the focused case is handled entirely in the renderer. Mouse-button binds are
  // never sent here (globalShortcut is keyboard-only).
  ipcMain.handle('hotkeys:register', (_e, list: { accel: string; id: string }[]) => {
    globalShortcut.unregisterAll()
    for (const { accel, id } of list) {
      try {
        globalShortcut.register(accel, () => {
          // Always forward — globalShortcut intercepts the accelerator system-wide,
          // so the focused renderer never sees these keydowns. The DOM listener
          // skips accelerator combos to avoid double-firing (see App.tsx dispatch).
          mainWindow?.webContents.send('hotkey:trigger', id)
        })
      } catch {
        // Accelerator already owned by another app / invalid — skip it; the bind
        // still works in-app via the renderer's DOM listener.
      }
    }
  })
}

app.whenReady().then(async () => {
  await routing.applyElectronProxyRouting()
  registerMediaProtocol()
  registerIpc()
  await library.loadState()
  await soundcloud.init()
  await yandex.init()
  await likes.init()
  await playlists.init()
  await discord.init()
  await offline.init()
  ytmPlayer.setEventSink((ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ytm:playerEvent', ev)
    }
  })
  ytmPlayer.setLevelsSink((bins) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ytm:levels', bins)
    }
  })
  ytmPlayer.setSmtcSink((action, arg) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('smtc:action', action, arg)
    }
  })
  spPlayer.setEventSink((ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sp:playerEvent', ev)
    }
  })
  spPlayer.setSmtcSink((action, arg) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('smtc:action', action, arg)
    }
  })
  createWindow()
  // Silently pre-warm background web players after initial paint
  setTimeout(() => ytmPlayer.warmup(), 2500)
  setTimeout(() => spPlayer.warmup(), 4200)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

function shutdownBackground(): void {
  globalShortcut.unregisterAll()
  ytmPlayer.dispose()
  ytmusic.dispose()
  spPlayer.dispose()
  spotify.dispose()
  lyrics.dispose()
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    shutdownBackground()
    app.quit()
  }
})

app.on('before-quit', () => {
  shutdownBackground()
})

app.on('will-quit', () => {
  shutdownBackground()
})
