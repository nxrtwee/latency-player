import { usePlayer } from '../store'
import { useT } from '../i18n'
import { formatTotal } from '../util'
import { PlayIcon, ShuffleIcon, ClockIcon, RadioIcon, DownloadIcon, CheckIcon } from './Icons'
import { TrackRow } from './TrackRow'
import { ProviderBadge } from './ProviderBadge'
import { MobileCollectionHero } from './MobileCollectionHero'
import { isMobileShell, useMobileChrome } from '../mobileChrome'
import { handleCoverError, useCachedCoverUrl } from '../cover'
import type { Album, Artist } from '@shared/types'

function ArtistAlbumCard({
  album,
  artistName,
  onOpen
}: {
  album: Album
  artistName: string
  onOpen: (al: Album) => void
}): JSX.Element {
  const coverSrc = useCachedCoverUrl(album.cover)
  return (
    <button className="album-card" onClick={() => onOpen(album)} title={album.title}>
      <div className="album-cover">
        {coverSrc ? (
          <img
            key={album.cover}
            src={coverSrc}
            alt=""
            onError={(e) =>
              handleCoverError(e, {
                kind: 'album',
                title: album.title,
                artist: artistName,
                provider: album.provider
              })
            }
          />
        ) : (
          <span>♪</span>
        )}
      </div>
      <span className="album-title">{album.title}</span>
      {album.year != null && <span className="album-year">{album.year}</span>}
    </button>
  )
}

function SimilarArtistCard({
  artist,
  onOpen
}: {
  artist: Artist
  onOpen: (a: Artist) => void
}): JSX.Element {
  const avatarSrc = useCachedCoverUrl(artist.avatar)
  return (
    <button className="similar-card" onClick={() => onOpen(artist)} title={artist.name}>
      <div className="similar-av">
        {avatarSrc ? (
          <img
            key={artist.avatar}
            src={avatarSrc}
            alt=""
            onError={(e) =>
              handleCoverError(e, {
                kind: 'artist',
                name: artist.name,
                provider: artist.provider
              })
            }
          />
        ) : (
          <span>{artist.name[0] ?? '?'}</span>
        )}
      </div>
      <span className="similar-name">{artist.name}</span>
    </button>
  )
}

function compact(n?: number): string {
  if (n == null) return ''
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

export function ArtistPage(): JSX.Element {
  const t = useT()
  const artist = usePlayer((s) => s.selectedArtist)
  const tracks = usePlayer((s) => s.artistTracks)
  const similar = usePlayer((s) => s.artistSimilar)
  const albums = usePlayer((s) => s.artistAlbums)
  const loading = usePlayer((s) => s.artistLoading)
  const playQueue = usePlayer((s) => s.playQueue)
  const openArtist = usePlayer((s) => s.openArtist)
  const openAlbum = usePlayer((s) => s.openAlbum)
  const shuffle = usePlayer((s) => s.shuffle)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)
  const startArtistRadioById = usePlayer((s) => s.startArtistRadioById)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const downloadAll = usePlayer((s) => s.downloadAll)
  const downloading = usePlayer((s) => s.downloading)
  const offlineIds = usePlayer((s) => s.offlineIds)
  const skin = usePlayer((s) => s.skin)
  const phone = isMobileShell()

  function play(index: number): void {
    playQueue(tracks, index)
  }
  function shufflePlay(): void {
    if (!tracks.length) return
    if (!shuffle) toggleShuffle()
    play(Math.floor(Math.random() * tracks.length))
  }

  const dlBusy = tracks.some((tr) => downloading.includes(tr.id))
  const dlPending = tracks.filter((tr) => tr.providerId !== 'local' && !offlineIds.includes(tr.id))
  const allSaved = tracks.length > 0 && dlPending.length === 0

  useMobileChrome(phone && Boolean(artist), {
    showBack: true,
    onShuffle: artist && tracks.length ? shufflePlay : undefined,
    shuffleDisabled: !tracks.length,
    playlistMode: 'menu',
    playlistDisabled: !tracks.length,
    listTracks: tracks
  })

  if (!artist) return <section className="tracklist" />

  const totalSec = tracks.reduce((s, t) => s + (t.durationSec ?? 0), 0)
  // SoundCloud reports followers; Yandex/YouTube/Spotify report monthly listeners.
  const isYm = artist.provider === 'yandex'
  const isYt = artist.provider === 'youtube'
  const isSp = artist.provider === 'spotify'
  const statVal = isYm
    ? artist.monthlyListeners
    : isYt || isSp
      ? artist.monthlyListeners ?? artist.followers
      : artist.followers
  const statText = compact(statVal)
  const statLabel =
    isYm || ((isYt || isSp) && artist.monthlyListeners != null) ? t('listeners') : t('followers')
  // Per-track play counts (SoundCloud and YT Music expose them).
  const hasPlays = tracks.some((tr) => tr.playCount != null)
  const heroAvatarSrc = useCachedCoverUrl(artist.avatar)
  const metaSubtitle = [
    statText ? `${statText} ${statLabel}` : null,
    `${tracks.length} ${t('tracks')}`
  ]
    .filter(Boolean)
    .join(' • ')

  return (
    <section className={`tracklist artist${phone ? ' mcol-page' : ''}`}>
      {phone ? (
        <MobileCollectionHero
          cover={artist.avatar}
          eyebrow={
            <>
              <ProviderBadge provider={artist.provider} size={14} />
              <span>{t('artist')}</span>
            </>
          }
          title={artist.name}
          subtitle={metaSubtitle}
          badgeIcon={
            dlBusy ? (
              <span className="btn-spin" />
            ) : allSaved ? (
              <CheckIcon size={19} />
            ) : (
              <DownloadIcon size={19} />
            )
          }
          onBadgeClick={() => {
            if (!dlBusy && !allSaved && tracks.length) downloadAll(tracks)
          }}
          extraActions={
            ((isYm && ymAuth) || isYt) ? (
              <button
                type="button"
                className="lib-pill-btn"
                title={isYm ? t('waveByArtist') : t('stationFromArtist')}
                onClick={() => void startArtistRadioById(artist.id, artist.provider, artist.name)}
              >
                <RadioIcon size={14} />
                <span>{isYm ? t('waveByArtist') : t('stationFromArtist')}</span>
              </button>
            ) : undefined
          }
          onPlay={() => play(0)}
          playDisabled={!tracks.length}
          playLabel={t('play')}
        />
      ) : (
        <>
          <div className="ph-aurora" />
          {skin === 'liquid' && (
            <div className="liq-hero-backdrop" aria-hidden="true">
              {heroAvatarSrc && <img key={heroAvatarSrc} src={heroAvatarSrc} alt="" />}
              <div className="liq-hero-scrim" />
            </div>
          )}

          <header className="ph artist-head">
            <div className="artist-avatar">
              {heroAvatarSrc ? (
                <img
                  key={artist.avatar}
                  src={heroAvatarSrc}
                  alt=""
                  onError={(e) =>
                    handleCoverError(e, {
                      kind: 'artist',
                      name: artist.name,
                      provider: artist.provider
                    })
                  }
                />
              ) : (
                <span>{artist.name[0] ?? '?'}</span>
              )}
            </div>
            <div className="ph-info">
              <span className="ph-label">
                <ProviderBadge provider={artist.provider} size={15} />
                <span>{t('artist')}</span>
              </span>
              <h1 className="ph-title">{artist.name}</h1>
              <div className="ph-meta">
                {statText && (
                  <>
                    <span>
                      {statText} {statLabel}
                    </span>
                    <span className="dot">•</span>
                  </>
                )}
                <span>
                  {tracks.length} {t('tracks')}
                </span>
                {totalSec > 0 && (
                  <>
                    {/* Marked so the phone can drop it: "3 ч 12 мин" of catalogue is
                        trivia, and in a 225px column it cost the follower count its
                        line (portrait.css §9). */}
                    <span className="dot ph-dur">•</span>
                    <span className="ph-dur">{formatTotal(totalSec)}</span>
                  </>
                )}
              </div>
              <div className="ph-actions">
                <button className="btn-play" onClick={() => play(0)} disabled={!tracks.length}>
                  <PlayIcon size={18} />
                  <span>{t('play')}</span>
                </button>
                <button
                  className="btn-round"
                  title="Shuffle"
                  onClick={shufflePlay}
                  disabled={!tracks.length}
                >
                  <ShuffleIcon size={18} />
                </button>
                {((isYm && ymAuth) || isYt) && (
                  <button
                    className="btn-round"
                    title={isYm ? t('waveByArtist') : t('stationFromArtist')}
                    onClick={() => void startArtistRadioById(artist.id, artist.provider, artist.name)}
                  >
                    <RadioIcon size={18} />
                  </button>
                )}
              </div>
            </div>
          </header>
        </>
      )}

      {loading ? (
        <div className="empty">{t('loadingTracks')}</div>
      ) : tracks.length === 0 ? (
        <div className="empty">{t('noArtistTracks')}</div>
      ) : (
        <>
          <div className={`tl-head ${hasPlays ? 'with-plays' : ''}`}>
            <span className="c-index">#</span>
            <span className="c-title">{t('title')}</span>
            <span className="c-artist">{t('artist')}</span>
            <span className="c-like" />
            {hasPlays && <span className="c-plays" />}
            <span className="c-time">
              <ClockIcon size={15} />
            </span>
            <span className="c-more" />
          </div>
          <div className="rows">
            {tracks.map((track, i) => (
              <TrackRow
                key={`${track.id}-${i}`}
                track={track}
                index={i}
                onPlay={play}
                plays={hasPlays ? track.playCount ?? 0 : undefined}
              />
            ))}
          </div>
        </>
      )}

      {albums.length > 0 && (
        <div className="similar">
          <h2 className="home-h2">{t('albums')}</h2>
          <div className="similar-row">
            {albums.map((al) => (
              <ArtistAlbumCard
                key={`${al.provider}-${al.id}`}
                album={al}
                artistName={artist.name}
                onOpen={openAlbum}
              />
            ))}
          </div>
        </div>
      )}

      {similar.length > 0 && (
        <div className="similar">
          <h2 className="home-h2">{t('similarArtists')}</h2>
          <div className="similar-row">
            {similar.map((a) => (
              <SimilarArtistCard key={a.id} artist={a} onOpen={openArtist} />
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
