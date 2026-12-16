import { hasNativeIOSBridge, onNativeGlobal, postNativeMessage } from './nativeAudio'

export type CapsuleTabId = 'home' | 'library' | 'explore' | 'settings'

export interface NativeTabBarState {
  activeTab: CapsuleTabId | null
  visible: boolean
  accentHex: string
  labels: Record<CapsuleTabId, string>
  frame?: { left: number; right: number; bottom: number; height: number }
}

/**
 * True when running inside the native iOS Capacitor shell with AppDelegate's
 * NativeCapsuleTabBar bridge available.
 */
export function isNativeIOSTabBarSupported(): boolean {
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

export function syncNativeTabBar(state: NativeTabBarState): void {
  if (!isNativeIOSTabBarSupported()) return
  postNativeMessage({
    action: 'setTabBarState',
    activeTab: state.activeTab ?? '',
    visible: state.visible,
    accentHex: state.accentHex,
    labels: state.labels,
    frame: state.frame
  })
}

export function onNativeTabSelected(cb: (tab: CapsuleTabId) => void): () => void {
  return onNativeGlobal('tabSelected', (evt) => {
    const id = evt?.tab as CapsuleTabId | undefined
    if (id === 'home' || id === 'library' || id === 'explore' || id === 'settings') {
      cb(id)
    }
  })
}
