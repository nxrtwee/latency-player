import { contextBridge, ipcRenderer } from 'electron'
import type { Album, Artist, LibraryState, Playlist, Track } from '../shared/types'

const api = {
  getLibrary: (): Promise<LibraryState> => ipcRenderer.invoke('library:get'),
  rescan: (): Promise<LibraryState> => ipcRenderer.invoke('library:rescan'),
  addFolder: (): Promise<LibraryState> => ipcRenderer.invoke('library:addFolder'),
  removeFolder: (folder: string): Promise<LibraryState> =>
    ipcRenderer.invoke('library:removeFolder', folder),

  scSearch: (query: string): Promise<Track[]> => ipcRenderer.invoke('sc:search', query),
  scSearchUsers: (query: string): Promise<Artist[]> => ipcRenderer.invoke('sc:searchUsers', query),
  scUser: (userId: string): Promise<Artist | null> => ipcRenderer.invoke('sc:user', userId),
  scTrackArtist: (trackId: string): Promise<Artist | null> =>
    ipcRenderer.invoke('sc:trackArtist', trackId),
  scUserTracks: (userId: string): Promise<Track[]> => ipcRenderer.invoke('sc:userTracks', userId),
  scUserAlbums: (userId: string): Promise<Album[]> => ipcRenderer.invoke('sc:userAlbums', userId),
  scAlbumTracks: (albumId: string): Promise<Track[]> =>
    ipcRenderer.invoke('sc:albumTracks', albumId),
  scSearchAlbums: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('sc:searchAlbums', query),
  scSearchPlaylists: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('sc:searchPlaylists', query),
  scRelated: (trackId: string): Promise<Track[]> => ipcRenderer.invoke('sc:related', trackId),
  scRelatedArtists: (trackId: string): Promise<Artist[]> =>
    ipcRenderer.invoke('sc:relatedArtists', trackId),
  scComments: (
    trackId: string
  ): Promise<{ timeSec: number; body: string; user: string; avatar?: string }[]> =>
    ipcRenderer.invoke('sc:comments', trackId),
  scLogin: (): Promise<Artist | null> => ipcRenderer.invoke('sc:login'),
  scLoginWithToken: (token: string): Promise<Artist | null> =>
    ipcRenderer.invoke('sc:loginWithToken', token),
  scOpenBrowserSignin: (): Promise<void> => ipcRenderer.invoke('sc:openBrowserSignin'),
  scLogout: (): Promise<void> => ipcRenderer.invoke('sc:logout'),
  scMe: (): Promise<Artist | null> => ipcRenderer.invoke('sc:me'),
  scIsAuthed: (): Promise<boolean> => ipcRenderer.invoke('sc:isAuthed'),
  scReachable: (): Promise<boolean> => ipcRenderer.invoke('sc:reachable'),
  scMyLikes: (): Promise<Track[]> => ipcRenderer.invoke('sc:myLikes'),
  scPersonalMixes: (): Promise<{ title: string; subtitle?: string; cover?: string; tracks: Track[] }[]> =>
    ipcRenderer.invoke('sc:personalMixes'),
  scResolveStream: (transcodingUrl: string): Promise<string> =>
    ipcRenderer.invoke('sc:resolveStream', transcodingUrl),

  ymSearch: (query: string): Promise<Track[]> => ipcRenderer.invoke('ym:search', query),
  ymSearchArtists: (query: string): Promise<Artist[]> =>
    ipcRenderer.invoke('ym:searchArtists', query),
  ymArtist: (artistId: string): Promise<Artist | null> =>
    ipcRenderer.invoke('ym:artist', artistId),
  ymTrackArtist: (trackId: string): Promise<Artist | null> =>
    ipcRenderer.invoke('ym:trackArtist', trackId),
  ymArtistTracks: (artistId: string): Promise<Track[]> =>
    ipcRenderer.invoke('ym:artistTracks', artistId),
  ymSimilarArtists: (artistId: string): Promise<Artist[]> =>
    ipcRenderer.invoke('ym:similarArtists', artistId),
  ymArtistAlbums: (artistId: string): Promise<Album[]> =>
    ipcRenderer.invoke('ym:artistAlbums', artistId),
  ymAlbumTracks: (albumId: string): Promise<Track[]> =>
    ipcRenderer.invoke('ym:albumTracks', albumId),
  ymSearchAlbums: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('ym:searchAlbums', query),
  ymSearchPlaylists: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('ym:searchPlaylists', query),
  ymPlaylistTracks: (playlistId: string): Promise<Track[]> =>
    ipcRenderer.invoke('ym:playlistTracks', playlistId),
  ymLogin: (): Promise<Artist | null> => ipcRenderer.invoke('ym:login'),
  ymLogout: (): Promise<void> => ipcRenderer.invoke('ym:logout'),
  ymMe: (): Promise<Artist | null> => ipcRenderer.invoke('ym:me'),
  ymIsAuthed: (): Promise<boolean> => ipcRenderer.invoke('ym:isAuthed'),
  ymReachable: (): Promise<boolean> => ipcRenderer.invoke('ym:reachable'),
  ymResolveStream: (trackId: string): Promise<string> =>
    ipcRenderer.invoke('ym:resolveStream', trackId),
  ymMyLikes: (): Promise<Track[]> => ipcRenderer.invoke('ym:myLikes'),
  ymMyWave: (queueId?: string): Promise<{ cover?: string; tracks: Track[] }> =>
    ipcRenderer.invoke('ym:myWave', queueId),
  ymStationWave: (
    stationId: string,
    queueId?: string
  ): Promise<{ cover?: string; tracks: Track[] }> =>
    ipcRenderer.invoke('ym:stationWave', stationId, queueId),
  ymArtistWave: (
    artistId: string,
    queueId?: string
  ): Promise<{ cover?: string; tracks: Track[] }> =>
    ipcRenderer.invoke('ym:artistWave', artistId, queueId),
  ymTrackWave: (
    trackId: string,
    queueId?: string
  ): Promise<{ cover?: string; tracks: Track[] }> =>
    ipcRenderer.invoke('ym:trackWave', trackId, queueId),
  ymWaveFeedback: (
    stationId: string,
    type: 'trackStarted' | 'trackFinished',
    trackId: string,
    seconds?: number
  ): Promise<void> => ipcRenderer.invoke('ym:waveFeedback', stationId, type, trackId, seconds),

  ytmSearch: (query: string): Promise<Track[]> => ipcRenderer.invoke('ytm:search', query),
  ytmSearchArtists: (query: string): Promise<Artist[]> =>
    ipcRenderer.invoke('ytm:searchArtists', query),
  ytmSearchAlbums: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('ytm:searchAlbums', query),
  ytmSearchPlaylists: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('ytm:searchPlaylists', query),
  ytmArtist: (artistId: string): Promise<Artist | null> =>
    ipcRenderer.invoke('ytm:artist', artistId),
  ytmTrackArtist: (videoId: string): Promise<Artist | null> =>
    ipcRenderer.invoke('ytm:trackArtist', videoId),
  ytmArtistTracks: (artistId: string): Promise<Track[]> =>
    ipcRenderer.invoke('ytm:artistTracks', artistId),
  ytmSimilarArtists: (artistId: string): Promise<Artist[]> =>
    ipcRenderer.invoke('ytm:similarArtists', artistId),
  ytmArtistAlbums: (artistId: string): Promise<Album[]> =>
    ipcRenderer.invoke('ytm:artistAlbums', artistId),
  ytmAlbumTracks: (albumId: string): Promise<Track[]> =>
    ipcRenderer.invoke('ytm:albumTracks', albumId),
  ytmRelated: (videoId: string): Promise<Track[]> => ipcRenderer.invoke('ytm:related', videoId),
  ytmArtistRadio: (artistId: string): Promise<Track[]> =>
    ipcRenderer.invoke('ytm:artistRadio', artistId),
  ytmReachable: (): Promise<boolean> => ipcRenderer.invoke('ytm:reachable'),
  ytmResolveStream: (videoId: string): Promise<{ url: string; loudnessLufs?: number }> =>
    ipcRenderer.invoke('ytm:resolveStream', videoId),
  ytmLogin: (): Promise<Artist | null> => ipcRenderer.invoke('ytm:login'),
  ytmLogout: (): Promise<void> => ipcRenderer.invoke('ytm:logout'),
  ytmMe: (): Promise<Artist | null> => ipcRenderer.invoke('ytm:me'),
  ytmIsAuthed: (): Promise<boolean> => ipcRenderer.invoke('ytm:isAuthed'),
  ytmWebPlayTrack: (videoId: string, sessionId: number, initialVolume?: number): Promise<void> =>
    ipcRenderer.invoke('ytm:webPlayTrack', videoId, sessionId, initialVolume),
  ytmWebPlay: (sessionId: number): Promise<void> => ipcRenderer.invoke('ytm:webPlay', sessionId),
  ytmWebPause: (sessionId: number): Promise<void> => ipcRenderer.invoke('ytm:webPause', sessionId),
  ytmWebSeek: (sessionId: number, sec: number): Promise<void> =>
    ipcRenderer.invoke('ytm:webSeek', sessionId, sec),
  ytmWebSetVolume: (sessionId: number, vol: number): Promise<void> =>
    ipcRenderer.invoke('ytm:webSetVolume', sessionId, vol),
  ytmWebSetSpeed: (speed: number): Promise<void> => ipcRenderer.invoke('ytm:webSetSpeed', speed),
  ytmWebStop: (sessionId?: number): Promise<void> => ipcRenderer.invoke('ytm:webStop', sessionId),
  ytmWebSetEq: (gains: number[], enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('ytm:webSetEq', gains, enabled),
  onYtmLevels: (cb: (bins: number[]) => void): (() => void) => {
    const listener = (_e: unknown, bins: number[]): void => cb(bins)
    ipcRenderer.on('ytm:levels', listener)
    return () => ipcRenderer.removeListener('ytm:levels', listener)
  },
  ytmShowPlayerWindow: (url?: string): Promise<void> =>
    ipcRenderer.invoke('ytm:showPlayerWindow', url),
  spSearch: (query: string): Promise<Track[]> => ipcRenderer.invoke('sp:search', query),
  spSearchArtists: (query: string): Promise<Artist[]> =>
    ipcRenderer.invoke('sp:searchArtists', query),
  spSearchAlbums: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('sp:searchAlbums', query),
  spSearchPlaylists: (query: string): Promise<Album[]> =>
    ipcRenderer.invoke('sp:searchPlaylists', query),
  spArtist: (artistId: string): Promise<Artist | null> => ipcRenderer.invoke('sp:artist', artistId),
  spTrackArtist: (trackId: string): Promise<Artist | null> =>
    ipcRenderer.invoke('sp:trackArtist', trackId),
  spArtistTracks: (artistId: string): Promise<Track[]> =>
    ipcRenderer.invoke('sp:artistTracks', artistId),
  spSimilarArtists: (artistId: string): Promise<Artist[]> =>
    ipcRenderer.invoke('sp:similarArtists', artistId),
  spArtistAlbums: (artistId: string): Promise<Album[]> =>
    ipcRenderer.invoke('sp:artistAlbums', artistId),
  spAlbumTracks: (albumId: string, kind?: 'album' | 'playlist'): Promise<Track[]> =>
    ipcRenderer.invoke('sp:albumTracks', albumId, kind),
  spReachable: (): Promise<boolean> => ipcRenderer.invoke('sp:reachable'),
  spLogin: (): Promise<Artist | null> => ipcRenderer.invoke('sp:login'),
  spLogout: (): Promise<void> => ipcRenderer.invoke('sp:logout'),
  spMe: (): Promise<Artist | null> => ipcRenderer.invoke('sp:me'),
  spIsAuthed: (): Promise<boolean> => ipcRenderer.invoke('sp:isAuthed'),
  spMyLikes: (): Promise<Track[]> => ipcRenderer.invoke('sp:myLikes'),
  spMyPlaylists: (): Promise<Album[]> => ipcRenderer.invoke('sp:myPlaylists'),
  spImportPlaylist: (
    urlOrId: string
  ): Promise<{ id: string; title: string; cover?: string; tracks: Track[] } | null> =>
    ipcRenderer.invoke('sp:importPlaylist', urlOrId),
  spSetLike: (trackId: string, liked: boolean): Promise<boolean> =>
    ipcRenderer.invoke('sp:setLike', trackId, liked),
  spWebPlayTrack: (trackId: string, sessionId: number, initialVolume?: number): Promise<void> =>
    ipcRenderer.invoke('sp:webPlayTrack', trackId, sessionId, initialVolume),
  spWebPlay: (sessionId: number): Promise<void> => ipcRenderer.invoke('sp:webPlay', sessionId),
  spWebPause: (sessionId: number): Promise<void> => ipcRenderer.invoke('sp:webPause', sessionId),
  spWebSeek: (sessionId: number, sec: number): Promise<void> =>
    ipcRenderer.invoke('sp:webSeek', sessionId, sec),
  spWebSetVolume: (sessionId: number, vol: number): Promise<void> =>
    ipcRenderer.invoke('sp:webSetVolume', sessionId, vol),
  spWebSetSpeed: (speed: number): Promise<void> => ipcRenderer.invoke('sp:webSetSpeed', speed),
  spWebStop: (sessionId?: number): Promise<void> => ipcRenderer.invoke('sp:webStop', sessionId),
  onYtmPlayerEvent: (
    cb: (ev: {
      sessionId: number
      type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
      timeSec?: number
      durationSec?: number
      playing?: boolean
      error?: string
      loudnessLufs?: number
    }) => void
  ): (() => void) => {
    const listener = (
      _e: unknown,
      ev: {
        sessionId: number
        type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
        timeSec?: number
        durationSec?: number
        playing?: boolean
        error?: string
        loudnessLufs?: number
      }
    ): void => cb(ev)
    ipcRenderer.on('ytm:playerEvent', listener)
    return () => ipcRenderer.removeListener('ytm:playerEvent', listener)
  },
  onSpPlayerEvent: (
    cb: (ev: {
      sessionId: number
      type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
      timeSec?: number
      durationSec?: number
      playing?: boolean
      error?: string
      unavailable?: boolean
    }) => void
  ): (() => void) => {
    const listener = (
      _e: unknown,
      ev: {
        sessionId: number
        type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
        timeSec?: number
        durationSec?: number
        playing?: boolean
        error?: string
        unavailable?: boolean
      }
    ): void => cb(ev)
    ipcRenderer.on('sp:playerEvent', listener)
    return () => ipcRenderer.removeListener('sp:playerEvent', listener)
  },
  verifyGenius: (targetUrl?: string): Promise<boolean> =>
    ipcRenderer.invoke('lyrics:verifyGenius', targetUrl),
  spResolveCrossSource: (
    track: Track,
    mode: import('../shared/types').SpotifyStreamSource
  ): Promise<Track | null> => ipcRenderer.invoke('sp:resolveCrossSource', track, mode),
  resolveCoverFallback: (
    req: import('../shared/types').CoverFallbackRequest
  ): Promise<string | null> => ipcRenderer.invoke('covers:resolveFallback', req),

  getLikes: (): Promise<Track[]> => ipcRenderer.invoke('likes:get'),
  toggleLike: (track: Track): Promise<Track[]> => ipcRenderer.invoke('likes:toggle', track),
  addManyLikes: (tracks: Track[]): Promise<Track[]> =>
    ipcRenderer.invoke('likes:addMany', tracks),
  // Order-replacing write — the import half of the cross-platform likes sync
  // (shared/sync.ts) needs to reproduce the exporting device's exact order.
  setLikes: (tracks: Track[]): Promise<Track[]> => ipcRenderer.invoke('likes:setAll', tracks),
  refreshLikesAvailability: (tracks: Track[]): Promise<Track[]> =>
    ipcRenderer.invoke('likes:refreshAvailability', tracks),
  updateTrackMeta: (
    track: Track
  ): Promise<{ likes: Track[]; playlists: Playlist[] }> =>
    ipcRenderer.invoke('track:updateMeta', track),
  clearAltSources: (
    scope:
      | { kind: 'all' }
      | { kind: 'likes' }
      | { kind: 'playlist'; playlistId: string }
      | { kind: 'trackIds'; trackIds: string[] }
  ): Promise<{ likes: Track[]; playlists: Playlist[] }> =>
    ipcRenderer.invoke('tracks:clearAltSource', scope),
  removeProviderLikes: (providerId: Track['providerId']): Promise<Track[]> =>
    ipcRenderer.invoke('likes:removeProvider', providerId),
  scSetLike: (id: string, liked: boolean): Promise<boolean> =>
    ipcRenderer.invoke('sc:setLike', id, liked),
  ymSetLike: (id: string, liked: boolean): Promise<boolean> =>
    ipcRenderer.invoke('ym:setLike', id, liked),

  // window controls (frameless)
  windowMinimize: (): void => ipcRenderer.send('window:minimize'),
  windowToggleMaximize: (): void => ipcRenderer.send('window:toggleMaximize'),
  windowMaximize: (): void => ipcRenderer.send('window:maximize'),
  windowClose: (): void => ipcRenderer.send('window:close'),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),
  getWindowZoom: (): Promise<number> => ipcRenderer.invoke('window:getZoom'),
  setAutoWindowScale: (mode: 'auto' | '100' | '90' | '85' | '80' | '75'): Promise<void> =>
    ipcRenderer.invoke('window:setAutoScale', mode),
  getRoutingConfig: (): Promise<{ yandexDirectRouting: boolean; foreignProxy: string }> =>
    ipcRenderer.invoke('routing:getConfig'),
  setRoutingConfig: (patch: {
    yandexDirectRouting?: boolean
    foreignProxy?: string
  }): Promise<{ yandexDirectRouting: boolean; foreignProxy: string }> =>
    ipcRenderer.invoke('routing:setConfig', patch),
  pickBackground: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickImage'),
  pickVideo: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickVideo'),
  // Text-file transport for the likes sync file. `saveJsonFile` resolves to the
  // path it wrote (null = the user cancelled the dialog); `openJsonFile` hands
  // back the file's name + contents for shared/sync.ts to parse.
  saveJsonFile: (suggestedName: string, text: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:saveJson', suggestedName, text),
  openJsonFile: (): Promise<{ name: string; text: string } | null> =>
    ipcRenderer.invoke('dialog:openJson'),
  onWindowMaximized: (cb: (maximized: boolean) => void): (() => void) => {
    const listener = (_e: unknown, maximized: boolean): void => cb(maximized)
    ipcRenderer.on('window:maximized', listener)
    return () => ipcRenderer.removeListener('window:maximized', listener)
  },
  onWindowZoom: (cb: (zoom: number) => void): (() => void) => {
    const listener = (_e: unknown, zoom: number): void => cb(zoom)
    ipcRenderer.on('window:zoom', listener)
    return () => ipcRenderer.removeListener('window:zoom', listener)
  },

  getLyrics: (
    title: string,
    artist: string,
    durationSec?: number,
    useGenius?: boolean,
    force?: boolean
  ): Promise<{
    source: string
    synced: boolean
    manual?: boolean
    lines: { timeSec: number; text: string }[]
    plain: string | null
  } | null> => ipcRenderer.invoke('lyrics:get', title, artist, durationSec, useGenius, force),
  searchLyricsCandidates: (
    title: string,
    artist: string,
    durationSec?: number,
    allowTitleFallback?: boolean
  ): Promise<{
    candidates: Array<{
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
    }>
    isFallbackTitleOnly: boolean
  }> => ipcRenderer.invoke('lyrics:searchCandidates', title, artist, durationSec, allowTitleFallback),
  applyLyricsCandidate: (
    title: string,
    artist: string,
    durationSec: number | undefined,
    candidate: {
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
  ): Promise<{
    source: string
    synced: boolean
    manual?: boolean
    lines: { timeSec: number; text: string }[]
    plain: string | null
    trackName?: string
    artistName?: string
  }> => ipcRenderer.invoke('lyrics:applyCandidate', title, artist, durationSec, candidate),
  applyLyricsUrl: (
    title: string,
    artist: string,
    durationSec: number | undefined,
    url: string
  ): Promise<
    | {
        ok: true
        result: {
          source: string
          synced: boolean
          manual?: boolean
          lines: { timeSec: number; text: string }[]
          plain: string | null
          trackName?: string
          artistName?: string
        }
      }
    | { ok: false; reason: 'invalid_url' | 'cloudflare_blocked' | 'not_found' | 'fetch_failed' }
  > => ipcRenderer.invoke('lyrics:fromUrl', title, artist, durationSec, url),
  clearLyricsCache: (): Promise<void> => ipcRenderer.invoke('lyrics:clearCache'),
  searchByLyrics: (
    query: string
  ): Promise<
    { title: string; artist: string; thumbnail?: string; snippet?: string; url: string }[]
  > => ipcRenderer.invoke('lyrics:search', query),
  getLaunchAtStartup: (): Promise<boolean> => ipcRenderer.invoke('settings:getLaunchAtStartup'),
  setLaunchAtStartup: (enable: boolean): Promise<void> =>
    ipcRenderer.invoke('settings:setLaunchAtStartup', enable),
  getHardwareAcceleration: (): Promise<boolean> =>
    ipcRenderer.invoke('settings:getHardwareAcceleration'),
  setHardwareAcceleration: (enable: boolean): Promise<void> =>
    ipcRenderer.invoke('settings:setHardwareAcceleration', enable),
  relaunchApp: (): Promise<void> => ipcRenderer.invoke('app:relaunch'),
  hasManualSync: (title: string, artist: string, durationSec?: number): Promise<boolean> =>
    ipcRenderer.invoke('lyrics:hasManual', title, artist, durationSec),
  saveManualSync: (
    title: string,
    artist: string,
    durationSec: number | undefined,
    lines: { timeSec: number; text: string }[]
  ): Promise<void> => ipcRenderer.invoke('lyrics:saveManual', title, artist, durationSec, lines),
  deleteManualSync: (title: string, artist: string, durationSec?: number): Promise<void> =>
    ipcRenderer.invoke('lyrics:deleteManual', title, artist, durationSec),

  offlineList: (): Promise<string[]> => ipcRenderer.invoke('offline:list'),
  offlineTracks: (): Promise<Track[]> => ipcRenderer.invoke('offline:tracks'),
  offlineDownload: (track: Track): Promise<Track | null> =>
    ipcRenderer.invoke('offline:download', track),
  offlineRemove: (trackId: string): Promise<void> => ipcRenderer.invoke('offline:remove', trackId),
  offlineClear: (): Promise<void> => ipcRenderer.invoke('offline:clear'),
  offlineSize: (): Promise<number> => ipcRenderer.invoke('offline:size'),
  offlineLocalUrl: (trackId: string): Promise<string | null> =>
    ipcRenderer.invoke('offline:localUrl', trackId),

  discordGetConfig: (): Promise<{ enabled: boolean; clientId: string }> =>
    ipcRenderer.invoke('discord:getConfig'),
  discordSetConfig: (enabled: boolean, clientId: string): Promise<void> =>
    ipcRenderer.invoke('discord:setConfig', enabled, clientId),
  discordUpdate: (
    activity: {
      title: string
      artist?: string
      album?: string
      artwork?: string
      startedAt?: number
      playing: boolean
    } | null
  ): void => ipcRenderer.send('discord:update', activity),

  nowPlayingUpdate: (
    np: {
      title: string
      artist?: string
      album?: string
      artwork?: string
      positionSec: number
      durationSec: number
      playing: boolean
      playbackRate?: number
    } | null
  ): void => ipcRenderer.send('nowplaying:update', np),

  getPlaylists: (): Promise<Playlist[]> => ipcRenderer.invoke('playlists:get'),
  createPlaylist: (
    name: string,
    originProvider?: Track['providerId'],
    cover?: string
  ): Promise<Playlist[]> => ipcRenderer.invoke('playlists:create', name, originProvider, cover),
  renamePlaylist: (id: string, name: string): Promise<Playlist[]> =>
    ipcRenderer.invoke('playlists:rename', id, name),
  removePlaylist: (id: string): Promise<Playlist[]> => ipcRenderer.invoke('playlists:remove', id),
  addToPlaylist: (id: string, track: Track): Promise<Playlist[]> =>
    ipcRenderer.invoke('playlists:addTrack', id, track),
  addTracksToPlaylist: (id: string, tracks: Track[]): Promise<Playlist[]> =>
    ipcRenderer.invoke('playlists:addTracks', id, tracks),
  removeFromPlaylist: (id: string, trackId: string): Promise<Playlist[]> =>
    ipcRenderer.invoke('playlists:removeTrack', id, trackId),

  // Client hotkeys: push the keyboard combos (as Electron accelerators) to the
  // main process for global (background) registration; receive triggers back
  // when a global shortcut fires while the window is not focused.
  setGlobalHotkeys: (list: { accel: string; id: string }[]): Promise<void> =>
    ipcRenderer.invoke('hotkeys:register', list),
  onHotkeyTrigger: (cb: (id: string) => void): (() => void) => {
    const listener = (_e: unknown, id: string): void => cb(id)
    ipcRenderer.on('hotkey:trigger', listener)
    return () => ipcRenderer.removeListener('hotkey:trigger', listener)
  },
  onSmtcAction: (
    cb: (
      action:
        | 'play'
        | 'pause'
        | 'nexttrack'
        | 'previoustrack'
        | 'seekto'
        | 'seekbackward'
        | 'seekforward',
      arg?: number
    ) => void
  ): (() => void) => {
    const listener = (_e: unknown, action: any, arg?: number): void => cb(action, arg)
    ipcRenderer.on('smtc:action', listener)
    return () => ipcRenderer.removeListener('smtc:action', listener)
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
