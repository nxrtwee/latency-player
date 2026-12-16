import { usePlayer } from '@renderer/store'
import { useT } from '@renderer/i18n'
import { Logo } from '@renderer/components/Logo'
import { BackButton } from '@renderer/components/BackButton'
import {
  SearchIcon,
  ActivityIcon,
  CommentIcon,
  DownloadIcon,
  YandexMusicIcon
} from '@renderer/components/Icons'

/**
 * "Library" — the drawer opener. Books on a shelf, deliberately NOT a hamburger:
 * the drawer holds lists — playlists, daily mixes, recent artists, source pages.
 */
function LibraryIcon(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M3.2 3.5v11M7.2 3.5v11M11.4 4.1l3.4 10.4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Profile glyph — shown when the user has not set a custom/SC avatar. */
function UserIcon(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <circle cx="10" cy="6.6" r="3.3" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M3.6 17c0-3.3 2.9-5.2 6.4-5.2s6.4 1.9 6.4 5.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * Phone-only chrome: the first (non-scrolling) child of `main.content`.
 *
 * Carries the brand mark + current-page title and the top action rail.
 * Settings moved to the bottom capsule; Profile sits in the top-right slot.
 */
export function TopBar({ onMenu }: { onMenu: () => void }): JSX.Element {
  const t = useT()
  const source = usePlayer((s) => s.source)
  const setSource = usePlayer((s) => s.setSource)
  const playlists = usePlayer((s) => s.playlists)
  const selectedPlaylistId = usePlayer((s) => s.selectedPlaylistId)
  const artistName = usePlayer((s) => s.selectedArtist?.name)
  const albumTitle = usePlayer((s) => s.selectedAlbum?.title)
  const mixTitle = usePlayer((s) => s.selectedMix?.title)
  const infoService = usePlayer((s) => s.infoService)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const scAuth = usePlayer((s) => s.scAuth)
  const profileAvatar = usePlayer((s) => s.profileAvatar)
  const avPosX = usePlayer((s) => s.avPosX)
  const avPosY = usePlayer((s) => s.avPosY)
  const avZoom = usePlayer((s) => s.avZoom)
  const avatar = profileAvatar || scAuth?.avatar

  const title =
    source === 'home'
      ? 'Latency'
      : source === 'explore'
        ? t('explore')
        : source === 'library'
          ? t('library')
          : source === 'activity'
            ? t('activity')
            : source === 'comments'
              ? t('commentsSidebar')
              : source === 'likes'
                ? t('yourLikes')
                : source === 'recent'
                  ? t('recentlyPlayed')
                  : source === 'local'
                    ? t('localFiles')
                    : source === 'offline'
                      ? t('downloaded')
                      : source === 'wave'
                        ? t('myWave')
                        : source === 'profile'
                          ? t('profile')
                          : source === 'artist'
                            ? artistName || t('artist')
                            : source === 'album'
                              ? albumTitle || t('album')
                              : source === 'mix'
                                ? mixTitle || t('madeForYou')
                                : source === 'info'
                                  ? infoService === 'yandex'
                                    ? t('yandexMusic')
                                    : 'SoundCloud'
                                  : source === 'playlist'
                                    ? playlists.find((p) => p.id === selectedPlaylistId)?.name ||
                                      t('playlists')
                                    : 'Latency'

  return (
    <div className="m-topbar">
      <div className="m-tb-brand">
        <span className="m-tb-logo">
          <Logo size={22} />
        </span>
        <span className="m-tb-title">{title}</span>
      </div>
      <div className="m-tb-rail">
        <BackButton className="m-tb-btn" />
        <button
          className={`m-tb-btn ${source === 'activity' ? 'active' : ''}`}
          onClick={() => setSource('activity')}
          aria-label={t('activity')}
        >
          <ActivityIcon size={17} />
        </button>
        <button
          className={`m-tb-btn ${source === 'comments' ? 'active' : ''}`}
          onClick={() => setSource('comments')}
          aria-label={t('commentsSidebar')}
        >
          <CommentIcon size={17} />
        </button>
        <button
          className={`m-tb-btn ${source === 'offline' ? 'active' : ''}`}
          onClick={() => setSource('offline')}
          aria-label={t('downloaded')}
        >
          <DownloadIcon size={17} />
        </button>
        {ymAuth && (
          <button
            className={`m-tb-btn ${source === 'wave' ? 'active' : ''}`}
            onClick={() => setSource('wave')}
            aria-label={t('myWave')}
          >
            <YandexMusicIcon size={17} />
          </button>
        )}
        <button
          className={`m-tb-btn ${source === 'explore' ? 'active' : ''}`}
          onClick={() => setSource('explore')}
          aria-label={t('search')}
        >
          <SearchIcon size={17} />
        </button>
        <button className="m-tb-btn" onClick={onMenu} aria-label={t('playlists')}>
          <LibraryIcon />
        </button>
        <button
          className={`m-tb-btn m-tb-profile ${source === 'profile' ? 'active' : ''}`}
          onClick={() => setSource('profile')}
          aria-label={t('profile')}
        >
          {avatar ? (
            <img
              src={avatar}
              alt=""
              className="m-tb-av"
              style={{
                objectPosition: `${avPosX}% ${avPosY}%`,
                transformOrigin: `${avPosX}% ${avPosY}%`,
                transform: `scale(${avZoom})`
              }}
            />
          ) : (
            <UserIcon />
          )}
        </button>
      </div>
    </div>
  )
}
