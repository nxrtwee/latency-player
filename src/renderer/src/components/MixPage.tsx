import { useMemo, useState } from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTotal } from '../util'
import { PlayIcon, ShuffleIcon, ClockIcon, RadioIcon, SearchIcon } from './Icons'
import { TrackRow } from './TrackRow'
import { MobileCollectionHero } from './MobileCollectionHero'
import { isMobileShell, useMobileChrome } from '../mobileChrome'

export function MixPage(): JSX.Element {
  const t = useT()
  const mix = usePlayer((s) => s.selectedMix)
  const playQueue = usePlayer((s) => s.playQueue)
  const shuffle = usePlayer((s) => s.shuffle)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const downloadAll = usePlayer((s) => s.downloadAll)
  const downloading = usePlayer((s) => s.downloading)
  const offlineIds = usePlayer((s) => s.offlineIds)
  const [textQuery, setTextQuery] = useState('')

  const phone = isMobileShell()
  const skin = usePlayer((s) => s.skin)
  const rawTracks = mix?.tracks ?? []
  const tracks = useMemo(() => {
    if (!phone && skin !== 'liquid') return rawTracks
    const q = textQuery.trim().toLowerCase()
    if (!q) return rawTracks
    return rawTracks.filter(
      (tr) =>
        tr.title.toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q)
    )
  }, [phone, skin, rawTracks, textQuery])

  const dlBusy = rawTracks.some((tr) => downloading.includes(tr.id))
  const dlPending = rawTracks.filter((tr) => tr.providerId !== 'local' && !offlineIds.includes(tr.id))
  const allSaved = rawTracks.length > 0 && dlPending.length === 0

  function play(index: number): void {
    playQueue(tracks, index)
  }
  function shufflePlay(): void {
    if (!tracks.length) return
    if (!shuffle) toggleShuffle()
    play(Math.floor(Math.random() * tracks.length))
  }

  useMobileChrome(phone && Boolean(mix), {
    showBack: true,
    shuffleDisabled: !tracks.length,
    onShuffle: shufflePlay,
    downloadMode: 'download',
    downloadState: dlBusy ? 'busy' : allSaved ? 'done' : 'idle',
    downloadDisabled: !rawTracks.length || dlBusy || allSaved,
    onDownload: () => downloadAll(rawTracks),
    playlistMode: 'menu',
    playlistDisabled: !rawTracks.length,
    listTracks: rawTracks,
    filterValue: textQuery,
    filterPlaceholder: t('filterTracks'),
    onFilterChange: setTextQuery
  })

  if (!mix) return <section className="tracklist" />

  const totalSec = tracks.reduce((s, tr) => s + (tr.durationSec ?? 0), 0)
  const heroCover = mix.cover || rawTracks.find((tr) => tr.artwork)?.artwork

  return (
    <section className={`tracklist mix ${phone ? 'mcol-page' : ''}`}>
      {phone ? (
        <MobileCollectionHero
          cover={heroCover}
          eyebrow={t('dailyMix')}
          title={mix.title}
          subtitle={
            <>
              <span>
                {tracks.length} {t('tracks')}
              </span>
              {totalSec > 0 && (
                <>
                  <span className="dot">•</span>
                  <span>{formatTotal(totalSec)}</span>
                </>
              )}
            </>
          }
          badgeIcon={<RadioIcon size={18} />}
          onPlay={() => play(0)}
          playDisabled={!tracks.length}
          filter={
            rawTracks.length > 0
              ? {
                  value: textQuery,
                  placeholder: t('filterTracks'),
                  onChange: setTextQuery
                }
              : undefined
          }
        />
      ) : (
        <>
          <div className="ph-aurora" />
          {skin === 'liquid' && (
            <div className="liq-hero-backdrop" aria-hidden="true">
              {heroCover && <img key={heroCover} src={heroCover} alt="" />}
              <div className="liq-hero-scrim" />
            </div>
          )}

          <header className="ph">
            <div className="ph-cover mix-cover">
              {mix.cover ? <img src={mix.cover} alt="" /> : <span className="ph-cover-glyph">♪</span>}
            </div>
            <div className="ph-info">
              <span className="ph-label">{t('dailyMix')}</span>
              <h1 className="ph-title">{mix.title}</h1>
              <div className="ph-meta">
                <span>
                  {tracks.length} {t('tracks')}
                </span>
                {totalSec > 0 && (
                  <>
                    <span className="dot">•</span>
                    <span>{formatTotal(totalSec)}</span>
                  </>
                )}
              </div>
              <p className="ph-desc">{mix.subtitle}</p>
              <div className="ph-actions">
                <button className="btn-play" onClick={() => play(0)} disabled={!tracks.length}>
                  <PlayIcon size={18} />
                  <span>{t('play')}</span>
                </button>
                <button className="btn-round" title="Shuffle" onClick={shufflePlay} disabled={!tracks.length}>
                  <ShuffleIcon size={18} />
                </button>
              </div>
            </div>
          </header>
          {skin === 'liquid' && rawTracks.length > 0 && (
            <div className="tl-toolbar">
              <div className="search-box">
                <SearchIcon size={16} />
                <input
                  className="search"
                  placeholder={t('filterTracks')}
                  value={textQuery}
                  onChange={(e) => setTextQuery(e.target.value)}
                />
              </div>
            </div>
          )}
        </>
      )}

      <div className="tl-head">
        <span className="c-index">#</span>
        <span className="c-title">{t('title')}</span>
        <span className="c-artist">{t('artist')}</span>
        <span className="c-like" />
        <span className="c-time">
          <ClockIcon size={15} />
        </span>
        <span className="c-more" />
      </div>
      <div className="rows">
        {tracks.map((track, i) => (
          <TrackRow key={`${track.id}-${i}`} track={track} index={i} onPlay={play} />
        ))}
      </div>
    </section>
  )
}
