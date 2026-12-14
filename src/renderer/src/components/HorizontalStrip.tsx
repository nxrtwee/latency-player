import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeftIcon, ChevronRightIcon } from './Icons'

/**
 * Single-row horizontal strip for Home sections (Mixes, Jump back in).
 * Converts vertical mouse-wheel scrolling over the strip into horizontal
 * scrolling and provides miniature prev/next arrow buttons when overflowing.
 */
export function HorizontalStrip({
  title,
  headerExtra,
  className,
  children,
  itemCount
}: {
  title: string
  headerExtra?: ReactNode
  className: string
  children: ReactNode
  itemCount: number
}): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(false)

  const syncButtons = useCallback(() => {
    const el = rowRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    setCanPrev(el.scrollLeft > 4)
    setCanNext(maxScroll > 4 && el.scrollLeft < maxScroll - 4)
  }, [])

  useEffect(() => {
    syncButtons()
    const el = rowRef.current
    if (!el) return
    const ro = new ResizeObserver(syncButtons)
    ro.observe(el)
    return () => ro.disconnect()
  }, [syncButtons, itemCount])

  useEffect(() => {
    const el = rowRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (el.scrollWidth <= el.clientWidth + 2) return
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
        const atStart = el.scrollLeft <= 1 && e.deltaY < 0
        const atEnd = el.scrollLeft >= el.scrollWidth - el.clientWidth - 1 && e.deltaY > 0
        if (atStart || atEnd) return
        e.preventDefault()
        el.scrollBy({ left: e.deltaY, behavior: 'auto' })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const step = (dir: -1 | 1): void => {
    const el = rowRef.current
    if (!el) return
    const amount = Math.max(220, Math.round(el.clientWidth * 0.72))
    el.scrollBy({ left: dir * amount, behavior: 'smooth' })
  }

  return (
    <div className="home-section">
      <div className="home-h2-row">
        <h2 className="home-h2">{title}</h2>
        {headerExtra}
        {(canPrev || canNext) && (
          <div className="home-strip-nav">
            <button
              type="button"
              className="strip-nav-btn"
              disabled={!canPrev}
              onClick={() => step(-1)}
              aria-label="Scroll left"
            >
              <ChevronLeftIcon size={14} />
            </button>
            <button
              type="button"
              className="strip-nav-btn"
              disabled={!canNext}
              onClick={() => step(1)}
              aria-label="Scroll right"
            >
              <ChevronRightIcon size={14} />
            </button>
          </div>
        )}
      </div>
      <div ref={rowRef} className={`${className} home-strip`} onScroll={syncButtons}>
        {children}
      </div>
    </div>
  )
}
