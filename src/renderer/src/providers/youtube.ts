import type { Track } from '@shared/types'
import type { PlaybackCallbacks, PlaybackHandle, PlaybackProvider } from './types'
import { createWebBridgePlayback } from './webBridge'

/**
 * Plays YouTube Music tracks through the background `https://music.youtube.com/`
 * Chromium player (`ytmPlayer.ts`) so tracks stream reliably without requiring
 * Google OAuth or direct googlevideo URL extraction.
 */
export const youtubeProvider: PlaybackProvider = {
  id: 'youtube',
  name: 'YouTube Music',

  createPlayback(track: Track, cb: PlaybackCallbacks): PlaybackHandle {
    return createWebBridgePlayback(
      'YouTube Music',
      track.uri,
      {
        playTrack: window.api.ytmWebPlayTrack,
        play: window.api.ytmWebPlay,
        pause: window.api.ytmWebPause,
        seek: window.api.ytmWebSeek,
        setVolume: window.api.ytmWebSetVolume,
        setSpeed: window.api.ytmWebSetSpeed,
        stop: window.api.ytmWebStop,
        onEvent: window.api.onYtmPlayerEvent
      },
      cb
    )
  }
}
