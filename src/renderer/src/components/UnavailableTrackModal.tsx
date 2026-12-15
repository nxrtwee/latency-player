import { useEffect, useState } from 'react'
import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTime } from '../util'
import { CloseIcon, PlayIcon, SearchIcon, CheckIcon } from './Icons'
import { ProviderBadge } from './ProviderBadge'
import { handleCoverError, useCover } from '../cover'
import type { ProviderId, Track } from '@shared/types'

type PickerSource = 'soundcloud' | 'youtube' | 'yandex' | 'local'

const SOURCE_LABELS: Record<PickerSource, string> = {
  soundcloud: 'SoundCloud',
  youtube: 'YouTube Music',
  yandex: 'Яндекс Музыка',
  local: 'Local'
}

export function UnavailableTrackModal(): JSX.Element | null {
  const t = useT()
  const track = usePlayer((s) => s.altSourcePickerTrack)
  const openAltSourcePicker = usePlayer((s) => s.openAltSourcePicker)
  const setTrackAltSource = usePlayer((s) => s.setTrackAltSource)
  const playQueue = usePlayer((s) => s.playQueue)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const localTracks = usePlayer((s) => s.tracks)

  const [src, setSrc] = useState<PickerSource>('soundcloud')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Track[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const cover = useCover(track ?? { id: '', providerId: 'spotify', uri: '', title: '' })

  useEffect(() => {
    if (!track) return
    const primaryArtist = track.artists?.[0]?.name || track.artist || ''
    const cleanTitle = track.title
      .replace(/\((?:feat\.?|ft\.?|with)\s[^)]*\)/gi, '')
      .replace(/\[(?:feat\.?|ft\.?|with)\s[^\]]*\]/gi, '')
      .trim()
    const defaultQ = [primaryArtist, cleanTitle || track.title].filter(Boolean).join(' ').trim()
    setQuery(defaultQ)
    setSrc((track.altSource?.providerId as PickerSource) || 'soundcloud')
    setResults([])
    setErr(null)
  }, [track?.id])

  useEffect(() => {
    if (!track) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') openAltSourcePicker(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [track, openAltSourcePicker])

  async function runSearch(sourceToUse = src, qToUse = query): Promise<void> {
    const q = qToUse.trim()
    if (!q) {
      setResults([])
      return
    }
    setLoading(true)
    setErr(null)
    try {
      let items: Track[] = []
      if (sourceToUse === 'soundcloud') {
        items = await window.api.scSearch(q)
      } else if (sourceToUse === 'youtube') {
        items = await window.api.ytmSearch(q)
      } else if (sourceToUse === 'yandex') {
        items = await window.api.ymSearch(q)
      } else if (sourceToUse === 'local') {
        const lq = q.toLowerCase()
        items = localTracks.filter(
          (tr) =>
            tr.title.toLowerCase().includes(lq) ||
            (tr.artist || '').toLowerCase().includes(lq)
        )
      }
      setResults(items.slice(0, 25))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setResults([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!track) return
    const primaryArtist = track.artists?.[0]?.name || track.artist || ''
    const cleanTitle = track.title
      .replace(/\((?:feat\.?|ft\.?|with)\s[^)]*\)/gi, '')
      .replace(/\[(?:feat\.?|ft\.?|with)\s[^\]]*\]/gi, '')
      .trim()
    const defaultQ = [primaryArtist, cleanTitle || track.title].filter(Boolean).join(' ').trim()
    if (defaultQ) void runSearch(src, defaultQ)
  }, [track?.id, src])

  if (!track) return null

  const chooseReplacement = async (cand: Track, playNow: boolean): Promise<void> => {
    const updated: Track = { ...track, altSource: cand }
    await setTrackAltSource(track, cand)
    if (playNow) {
      playQueue([updated], 0)
    }
  }

  const clearReplacement = async (): Promise<void> => {
    await setTrackAltSource(track, null)
  }

  return (
    <div className="modal-backdrop alt-backdrop" onMouseDown={() => openAltSourcePicker(null)}>
      <div className="modal alt-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="alt-modal-head">
          <div className="alt-orig">
            <div className="alt-orig-art">
              {cover ? (
                <img src={cover} alt="" onError={(e) => handleCoverError(e, track)} />
              ) : (
                <span>♫</span>
              )}
              <ProviderBadge provider={track.providerId} size={12} className="on-thumb" />
            </div>
            <div className="alt-orig-meta">
              <div className="alt-orig-kicker">
                {track.altSource ? t('altLinkedHeader') : t('unavailHeader')}
              </div>
              <div className="alt-orig-title">{track.title}</div>
              <div className="alt-orig-sub">
                {track.artist || 'Unknown'}
                {track.durationSec ? ` · ${formatTime(track.durationSec)}` : ''}
              </div>
              {track.altSource && (
                <div className="alt-current">
                  <ProviderBadge provider={track.altSource.providerId} size={12} />
                  <span>
                    {SOURCE_LABELS[track.altSource.providerId as PickerSource] ||
                      track.altSource.providerId}
                    : {track.altSource.artist ? `${track.altSource.artist} — ` : ''}
                    {track.altSource.title}
                  </span>
                </div>
              )}
            </div>
          </div>
          <button
            className="icon-btn"
            title="Close"
            onClick={() => openAltSourcePicker(null)}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="alt-sources">
          {(['soundcloud', 'youtube', 'yandex', 'local'] as PickerSource[]).map((s) => (
            <button
              key={s}
              className={`alt-src-btn ${src === s ? 'active' : ''}`}
              onClick={() => setSrc(s)}
            >
              <ProviderBadge provider={s as ProviderId} size={14} />
              <span>{s === 'local' ? t('localFiles') : SOURCE_LABELS[s]}</span>
            </button>
          ))}
        </div>

        {src === 'yandex' && !ymAuth && (
          <div className="alt-warn">{t('altYandexPreviewWarn')}</div>
        )}

        <form
          className="alt-search-form"
          onSubmit={(e) => {
            e.preventDefault()
            void runSearch(src, query)
          }}
        >
          <SearchIcon size={16} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('altSearchPlaceholder')}
            autoFocus
          />
          <button type="submit" className="alt-primary-btn" disabled={loading}>
            {t('searchBtn')}
          </button>
          {track.altSource && (
            <button
              type="button"
              className="alt-sec-btn"
              onClick={() => void clearReplacement()}
            >
              {t('altReset')}
            </button>
          )}
        </form>

        <div className="alt-results">
          {loading ? (
            <div className="alt-empty">{t('searching').replace('{p}', SOURCE_LABELS[src])}</div>
          ) : err ? (
            <div className="alt-empty">{err}</div>
          ) : results.length === 0 ? (
            <div className="alt-empty">{t('altNoResults')}</div>
          ) : (
            results.map((cand) => {
              const isSelected = track.altSource?.id === cand.id
              return (
                <div
                  key={`${cand.providerId}-${cand.id}`}
                  className={`alt-row ${isSelected ? 'selected' : ''}`}
                >
                  <div className="alt-row-cover">
                    {cand.artwork ? (
                      <img src={cand.artwork} alt="" onError={(e) => handleCoverError(e, cand)} />
                    ) : (
                      <span>♫</span>
                    )}
                    <ProviderBadge provider={cand.providerId} size={10} className="on-thumb" />
                  </div>
                  <div className="alt-row-info">
                    <div className="alt-row-title">{cand.title}</div>
                    <div className="alt-row-sub">
                      {cand.artist || 'Unknown'}
                      {cand.durationSec ? ` · ${formatTime(cand.durationSec)}` : ''}
                    </div>
                  </div>
                  <div className="alt-row-actions">
                    <button
                      className="alt-sec-btn"
                      title={t('altChooseAndSave')}
                      onClick={() => void chooseReplacement(cand, false)}
                    >
                      {isSelected ? <CheckIcon size={14} /> : null}
                      <span>{isSelected ? t('altLinkedBtn') : t('altChooseBtn')}</span>
                    </button>
                    <button
                      className="alt-primary-btn"
                      title={t('altChooseAndPlay')}
                      onClick={() => void chooseReplacement(cand, true)}
                    >
                      <PlayIcon size={13} />
                      <span>{t('play')}</span>
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
