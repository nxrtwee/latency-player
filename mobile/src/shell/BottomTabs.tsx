import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import { HomeIcon, CompassIcon, SettingsIcon } from '@renderer/components/Icons'
import { SidebarLibraryIcon } from '@renderer/components/LibraryIcons'
import {
  isNativeIOSTabBarSupported,
  onNativeTabSelected,
  syncNativeTabBar,
  type CapsuleTabId
} from '../api/nativeTabBar'

const THEME_HEX: Record<string, string> = {
  crimson: '#ff2e54',
  purple: '#8b5cff',
  blue: '#3aa0ff',
  pink: '#ff48d0'
}

export interface BottomTabsProps {
  chromeHidden?: boolean
}

/**
 * Four-tab floating capsule bar (`Home` / `Library` / `Search` / `Settings`).
 *
 * - On native iOS: delegates to `NativeCapsuleTabBar` in `AppDelegate.swift`
 *   (iOS 26+ `UIGlassEffect` + `UIGlassContainerEffect` interactive Liquid Glass;
 *   iOS <26 clean translucent `UIBlurEffect` capsule).
 * - On Android & web preview: renders a DIY liquid glass capsule with a
 *   spring-morphed refractive droplet indicator and touch-drag support.
 */
export function BottomTabs({ chromeHidden = false }: BottomTabsProps): JSX.Element {
  const t = useT()
  const source = usePlayer((s) => s.source)
  const setSource = usePlayer((s) => s.setSource)
  const settingsOpen = usePlayer((s) => s.settingsOpen)
  const setSettingsOpen = usePlayer((s) => s.setSettingsOpen)
  const theme = usePlayer((s) => s.theme)
  const customAccent = usePlayer((s) => s.customAccent)
  const dynamicAccent = usePlayer((s) => s.dynamicAccent)
  const uiScale = usePlayer((s) => s.uiScale)
  const lang = usePlayer((s) => s.lang)

  const nativeIOS = isNativeIOSTabBarSupported()
  const slotRef = useRef<HTMLElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const glassFilterId = useId().replace(/:/g, '')

  const tabs = useMemo(
    () =>
      [
        { id: 'home' as const, label: t('home'), icon: <HomeIcon size={21} /> },
        { id: 'library' as const, label: t('library'), icon: <SidebarLibraryIcon size={21} /> },
        { id: 'explore' as const, label: t('search'), icon: <CompassIcon size={21} /> },
        { id: 'settings' as const, label: t('settings'), icon: <SettingsIcon size={21} /> }
      ] as const,
    [t]
  )

  const activeTab: CapsuleTabId | null = settingsOpen
    ? 'settings'
    : source === 'home' || source === 'library' || source === 'explore'
      ? source
      : null

  const activeIndex = activeTab ? tabs.findIndex((x) => x.id === activeTab) : -1
  const accentHex =
    theme === 'dynamic' ? dynamicAccent : theme === 'custom' ? customAccent : THEME_HEX[theme] || '#ff2e54'

  const activateTab = (id: CapsuleTabId): void => {
    if (id === 'settings') {
      setSettingsOpen(true)
    } else {
      if (usePlayer.getState().settingsOpen) setSettingsOpen(false)
      setSource(id)
    }
  }

  // Native iOS tab bar event subscription
  useEffect(() => {
    if (!nativeIOS) return
    return onNativeTabSelected((tab) => {
      activateTab(tab)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeIOS])

  // Sync state & UIKit-point frame to native iOS capsule tab bar
  useEffect(() => {
    if (!nativeIOS) return
    const send = (): void => {
      const scale = Math.min(130, Math.max(80, uiScale || 100)) / 100
      let frame: { left: number; right: number; bottom: number; height: number } | undefined
      const el = slotRef.current
      if (el) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) {
          const vw = window.innerWidth || r.right + r.left
          const vh = window.innerHeight || r.bottom
          frame = {
            left: Math.round(r.left * scale * 10) / 10,
            right: Math.round(Math.max(8, (vw - r.right) * scale) * 10) / 10,
            bottom: Math.round(Math.max(6, (vh - r.bottom) * scale) * 10) / 10,
            height: Math.round(r.height * scale * 10) / 10
          }
        }
      }
      syncNativeTabBar({
        activeTab,
        visible: !chromeHidden,
        accentHex,
        labels: {
          home: t('home'),
          library: t('library'),
          explore: t('search'),
          settings: t('settings')
        },
        frame
      })
    }
    const raf = requestAnimationFrame(send)
    return () => cancelAnimationFrame(raf)
  }, [nativeIOS, activeTab, chromeHidden, accentHex, uiScale, lang, t])

  // DIY liquid glass morphing pulse on tab switch (Android & web)
  const [morphing, setMorphing] = useState(false)
  const prevIdxRef = useRef(activeIndex)
  useEffect(() => {
    if (nativeIOS) return
    if (prevIdxRef.current !== activeIndex && activeIndex >= 0) {
      prevIdxRef.current = activeIndex
      setMorphing(true)
      const timer = setTimeout(() => setMorphing(false), 420)
      return () => clearTimeout(timer)
    }
    prevIdxRef.current = activeIndex
    return undefined
  }, [activeIndex, nativeIOS])

  // Touch-drag sliding across the DIY capsule (Android & web)
  const [dragRatio, setDragRatio] = useState<number | null>(null)
  const dragMovedRef = useRef(false)
  const dragStartXRef = useRef(0)

  const handleTouchStart = (e: React.TouchEvent): void => {
    if (nativeIOS || !navRef.current || e.touches.length !== 1) return
    dragMovedRef.current = false
    dragStartXRef.current = e.touches[0].clientX
  }

  const handleTouchMove = (e: React.TouchEvent): void => {
    if (nativeIOS || !navRef.current || e.touches.length !== 1) return
    const x = e.touches[0].clientX
    if (!dragMovedRef.current && Math.abs(x - dragStartXRef.current) < 10) return
    dragMovedRef.current = true
    const rect = navRef.current.getBoundingClientRect()
    const innerW = Math.max(1, rect.width - 8)
    const rel = Math.max(0, Math.min(1, (x - rect.left - 4) / innerW))
    setDragRatio(rel * (tabs.length - 1))
  }

  const handleTouchEnd = (): void => {
    if (nativeIOS) return
    if (dragMovedRef.current && dragRatio !== null) {
      const idx = Math.max(0, Math.min(tabs.length - 1, Math.round(dragRatio)))
      const target = tabs[idx]
      if (target) activateTab(target.id)
    }
    setDragRatio(null)
    dragMovedRef.current = false
  }

  if (nativeIOS) {
    return <nav ref={slotRef} className="m-tabbar m-tabbar-capsule m-tabbar-slot" aria-hidden />
  }

  const pillIndex = dragRatio !== null ? dragRatio : activeIndex
  const showPill = pillIndex >= 0

  return (
    <nav
      ref={navRef}
      className={`m-tabbar m-tabbar-capsule ${dragRatio !== null ? 'dragging' : ''}`}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      {/* Subtle SVG refraction displacement map for DIY Liquid Glass on Android */}
      <svg className="m-glass-defs" aria-hidden>
        <defs>
          <filter id={glassFilterId} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.012 0.025"
              numOctaves="2"
              seed="7"
              result="noise"
            />
            <feGaussianBlur in="noise" stdDeviation="2.5" result="softNoise" />
            <feDisplacementMap
              in="SourceGraphic"
              in2="softNoise"
              scale="6"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>

      <div
        className="m-tabbar-refract"
        aria-hidden
        style={{ filter: `url(#${glassFilterId})` }}
      />

      {showPill && (
        <div
          className={`m-tab-pill ${morphing || dragRatio !== null ? 'morphing' : ''}`}
          aria-hidden
          style={{
            transform: `translate3d(${pillIndex * 100}%, 0, 0)`
          }}
        >
          <span className="m-tab-pill-glass" />
        </div>
      )}

      {tabs.map((tab, idx) => {
        const isActive =
          dragRatio !== null ? Math.round(dragRatio) === idx : activeTab === tab.id
        return (
          <button
            key={tab.id}
            className={`m-tab ${isActive ? 'active' : ''}`}
            onClick={() => activateTab(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
