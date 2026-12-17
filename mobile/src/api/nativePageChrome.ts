import { hasNativeIOSBridge, onNativeGlobal, postNativeMessage } from './nativeAudio'

export type NativePageActionId = 'back' | 'shuffle' | 'download' | 'playlist'

export interface NativePageChromeState {
  visible: boolean
  showBack: boolean
  showShuffle: boolean
  shuffleDisabled: boolean
  downloadMode: 'download' | 'add' | 'none'
  downloadState: 'idle' | 'busy' | 'done'
  downloadDisabled: boolean
  playlistMode: 'menu' | 'save' | 'none'
  playlistSaved: boolean
  playlistBusy: boolean
  playlistDisabled: boolean
  accentHex: string
}

export interface NativeFilterBarState {
  visible: boolean
  value: string
  placeholder: string
  alpha: number
  frame?: { x: number; y: number; width: number; height: number }
}

export function isNativeIOSPageChromeSupported(): boolean {
  try {
    const cap = (
      window as unknown as {
        Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string }
      }
    ).Capacitor
    return Boolean(cap?.isNativePlatform?.() && cap?.getPlatform?.() === 'ios' && hasNativeIOSBridge())
  } catch {
    return false
  }
}

export function syncNativePageChrome(state: NativePageChromeState): void {
  if (!isNativeIOSPageChromeSupported()) return
  postNativeMessage({
    action: 'setPageChromeState',
    ...state
  })
}

export function syncNativeFilterBar(state: NativeFilterBarState): void {
  if (!isNativeIOSPageChromeSupported()) return
  postNativeMessage({
    action: 'setFilterBarState',
    ...state
  })
}

export function onNativePageChromeAction(cb: (act: NativePageActionId) => void): () => void {
  return onNativeGlobal('pageChromeAction', (evt) => {
    const act = evt?.act as NativePageActionId | undefined
    if (act === 'back' || act === 'shuffle' || act === 'download' || act === 'playlist') {
      cb(act)
    }
  })
}

export function onNativeFilterTextChanged(cb: (text: string) => void): () => void {
  return onNativeGlobal('filterTextChanged', (evt) => {
    if (typeof evt?.text === 'string') cb(evt.text)
  })
}
