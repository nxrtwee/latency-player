import { onNativeGlobal, postNativeMessage } from './nativeAudio'
import { isNativeIOSTabBarSupported } from './nativeTabBar'

export type MiniPlayerAction = 'expand' | 'togglePlay' | 'prev' | 'next' | 'toggleLike'

export interface NativeMiniPlayerState {
  visible: boolean
  hasTrack: boolean
  trackId: string
  title: string
  artist: string
  artwork?: string
  liked: boolean
  playing: boolean
  progress: number // 0..1
  accentHex: string
  emptyLabel: string
  frame?: { left: number; right: number; bottom: number; height: number }
}

export function isNativeIOSMiniPlayerSupported(): boolean {
  return isNativeIOSTabBarSupported()
}

export function syncNativeMiniPlayer(state: NativeMiniPlayerState): void {
  if (!isNativeIOSMiniPlayerSupported()) return
  postNativeMessage({
    action: 'setMiniPlayerState',
    visible: state.visible,
    hasTrack: state.hasTrack,
    trackId: state.trackId,
    title: state.title,
    artist: state.artist,
    artwork: state.artwork ?? '',
    liked: state.liked,
    playing: state.playing,
    progress: state.progress,
    accentHex: state.accentHex,
    emptyLabel: state.emptyLabel,
    frame: state.frame
  })
}

export function onNativeMiniPlayerAction(cb: (action: MiniPlayerAction) => void): () => void {
  return onNativeGlobal('miniPlayerAction', (evt) => {
    const act = evt?.act as MiniPlayerAction | undefined
    if (
      act === 'expand' ||
      act === 'togglePlay' ||
      act === 'prev' ||
      act === 'next' ||
      act === 'toggleLike'
    ) {
      cb(act)
    }
  })
}
