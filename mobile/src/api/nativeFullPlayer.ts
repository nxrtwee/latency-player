import { hasNativeIOSBridge, onNativeGlobal, postNativeMessage } from './nativeAudio'

export type NativeFullPlayerActionId =
  | 'close'
  | 'shuffle'
  | 'repeat'
  | 'prev'
  | 'play'
  | 'next'
  | 'like'
  | 'more'
  | 'source'

export interface NativeRect {
  x: number
  y: number
  width: number
  height: number
}

export interface NativeFullPlayerState {
  visible: boolean
  transportVisible: boolean
  playing: boolean
  liked: boolean
  shuffle: boolean
  repeat: 'off' | 'all' | 'one'
  sourceProvider: string
  sourceLabel: string
  sourceName: string
  accentHex: string
  frames?: {
    close?: NativeRect
    topPill?: NativeRect
    transport?: NativeRect
    like?: NativeRect
    more?: NativeRect
    source?: NativeRect
  }
}

export function isNativeIOSFullPlayerSupported(): boolean {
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

export function syncNativeFullPlayer(state: NativeFullPlayerState): void {
  if (!isNativeIOSFullPlayerSupported()) return
  postNativeMessage({
    action: 'setFullPlayerState',
    ...state
  })
}

export function onNativeFullPlayerAction(cb: (act: NativeFullPlayerActionId) => void): () => void {
  return onNativeGlobal('fullPlayerAction', (evt) => {
    const act = evt?.act as NativeFullPlayerActionId | undefined
    if (
      act === 'close' ||
      act === 'shuffle' ||
      act === 'repeat' ||
      act === 'prev' ||
      act === 'play' ||
      act === 'next' ||
      act === 'like' ||
      act === 'more' ||
      act === 'source'
    ) {
      cb(act)
    }
  })
}
