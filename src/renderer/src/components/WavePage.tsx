import { usePlayer } from '../store'
import { useT } from '../i18n'
import { isMobileShell, useMobileChrome } from '../mobileChrome'
import { PlayIcon, ShuffleIcon, RefreshIcon, YandexMusicIcon } from './Icons'

/**
 * "My Wave" — Yandex's endless personal radio. It's a stream, not a tracklist
 * (only a handful of tracks are ever queued ahead), so this is a branded hero
 * rather than a list: a big animated disc, blurb, and a play button. Playback
 * runs through playMyWave so the queue keeps refilling itself near the end.
 */
export function WavePage(): JSX.Element {
  const t = useT()
  const myWave = usePlayer((s) => s.myWave)
  const playMyWave = usePlayer((s) => s.playMyWave)
  const playWaveTrack = usePlayer((s) => s.playWaveTrack)
  const loadMyWave = usePlayer((s) => s.loadMyWave)
  const shuffle = usePlayer((s) => s.shuffle)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const skin = usePlayer((s) => s.skin)

  const tracks = myWave?.tracks ?? []
  const upcoming = tracks.slice(0, 3)

  // nextgen: a constellation of the upcoming covers (each with the artist's
  // initial as a little avatar) orbiting the central logo. Click a cover to play.
  const orbit = skin === 'nextgen' || skin === 'liquid' ? tracks.slice(0, 8) : []

  function shufflePlay(): void {
    if (!tracks.length) return
    if (!shuffle) toggleShuffle()
    playMyWave(Math.floor(Math.random() * tracks.length))
  }

  useMobileChrome(isMobileShell(), {
    showBack: true,
    shuffleDisabled: !tracks.length,
    onShuffle: shufflePlay
  })

  return (
    <section className="tracklist wave">
      <div className="ph-aurora wave-aurora" />

      <div className="wave-hero">
        <div className={`wave-disc ${orbit.length ? 'has-orbit' : ''}`}>
          <span className="wave-ring r1" />
          <span className="wave-ring r2" />
          <span className="wave-ring r3" />
          {orbit.length > 0 && (
            <div className="wave-orbit" aria-hidden="true">
              {orbit.map((tr, i) => {
                const ang = (i / orbit.length) * 2 * Math.PI - Math.PI / 2
                const r = 156
                const x = Math.cos(ang) * r
                const y = Math.sin(ang) * r
                return (
                  <button
                    key={`${tr.id}-${i}`}
                    className="wave-orb"
                    style={{
                      transform: `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`,
                      animationDelay: `${(i * 0.06).toFixed(2)}s`
                    }}
                    onClick={() => playWaveTrack(i)}
                    title={`${tr.title}${tr.artist ? ` — ${tr.artist}` : ''}`}
                  >
                    <span className="wave-orb-cover">
                      {tr.artwork ? <img src={tr.artwork} alt="" /> : <span>♫</span>}
                    </span>
                    <span className="wave-orb-av">{(tr.artist || '♪')[0]?.toUpperCase()}</span>
                  </button>
                )
              })}
            </div>
          )}
          <span className="wave-disc-core">
            <YandexMusicIcon size={64} />
          </span>
        </div>

        <span className="ph-label wave-label">{t('yandexMusic')}</span>
        <h1 className="wave-title">{t('myWave')}</h1>
        <p className="wave-headline">{t('myWaveHeadline')}</p>
        <p className="wave-blurb">{t('myWaveBlurb')}</p>

        <div className="wave-chips">
          <span className="wave-chip">{t('waveTagMood')}</span>
          <span className="wave-chip">{t('waveTagCharacter')}</span>
          <span className="wave-chip">{t('waveTagLanguage')}</span>
        </div>

        <div className="wave-actions">
          <button className="btn-play wave-play" onClick={() => playMyWave(0)} disabled={!tracks.length}>
            <PlayIcon size={20} />
            <span>{t('playWave')}</span>
          </button>
          <button className="btn-round" title="Shuffle" onClick={shufflePlay} disabled={!tracks.length}>
            <ShuffleIcon size={18} />
          </button>
          <button className="btn-round" title="Refresh" onClick={() => loadMyWave()}>
            <RefreshIcon size={18} />
          </button>
        </div>

        {upcoming.length > 0 && (
          <div className="wave-upnext">
            <span className="wave-upnext-label">{t('waveNowPlaying')}</span>
            {upcoming.map((tr, i) => (
              <span key={`${tr.id}-${i}`} className="wave-upnext-item">
                {tr.title}
                {tr.artist ? ` — ${tr.artist}` : ''}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
