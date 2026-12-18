import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePlayer } from '../store'
import { MoreIcon, RadioIcon, SearchIcon, CloseIcon, CheckIcon, PlusIcon } from './Icons'
import { useT } from '../i18n'
import { isMobileShell, useMobileOverlay } from '../mobileChrome'
import { useCover } from '../cover'
import type { Track } from '@shared/types'

/** Per-row "add to playlist" button with a popover that toggles membership. */
export function PlaylistMenu({ track }: { track: Track }): JSX.Element {
  const t = useT()
  const playlists = usePlayer((s) => s.playlists)
  const addToPlaylist = usePlayer((s) => s.addToPlaylist)
  const removeFromPlaylist = usePlayer((s) => s.removeFromPlaylist)
  const createPlaylist = usePlayer((s) => s.createPlaylist)
  const startTrackRadio = usePlayer((s) => s.startTrackRadio)
  const startArtistRadio = usePlayer((s) => s.startArtistRadio)
  const ymAuth = usePlayer((s) => s.ymAuth)
  const openAltSourcePicker = usePlayer((s) => s.openAltSourcePicker)

  // Seeded radio: Yandex rotor stations (needs a signed-in account), or a
  // SoundCloud / YouTube Music related-seeded autopilot station.
  const canTrackRadio =
    (track.providerId === 'yandex' && !!ymAuth) ||
    track.providerId === 'soundcloud' ||
    track.providerId === 'youtube'
  const canArtistRadio =
    (track.providerId === 'yandex' && !!ymAuth && !!track.artistId) ||
    track.providerId === 'soundcloud' ||
    track.providerId === 'youtube'

  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const phone = isMobileShell()
  const cover = useCover(track)

  useMobileOverlay(phone && open)

  useEffect(() => {
    if (!open || phone) return
    function onDoc(e: MouseEvent): void {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open, phone])

  function toggle(playlistId: string, has: boolean): void {
    if (has) removeFromPlaylist(playlistId, track.id)
    else addToPlaylist(playlistId, track)
  }

  async function createAndAdd(): Promise<void> {
    const n = name.trim()
    if (!n) return
    const pl = await createPlaylist(n)
    await addToPlaylist(pl.id, track)
    setName('')
    setOpen(false)
  }

  return (
    <div className="pl-menu" ref={ref}>
      <button
        className="row-add"
        title="Add to playlist"
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
      >
        <MoreIcon size={18} />
      </button>

      {open &&
        (phone
          ? createPortal(
              <div
                className="mlist-sheet-backdrop"
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(false)
                }}
              >
                <div className="mlist-sheet" onClick={(e) => e.stopPropagation()}>
                  <div className="mlist-sheet-head mtrack-sheet-head">
                    <div className="mtrack-sheet-info">
                      <div className="mtrack-sheet-art">
                        {cover ? <img src={cover} alt="" /> : <span>♫</span>}
                      </div>
                      <div className="mtrack-sheet-text">
                        <strong>{track.title}</strong>
                        <small>{track.artist || 'Unknown artist'}</small>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="mlist-sheet-close"
                      onClick={() => setOpen(false)}
                      aria-label={t('close')}
                    >
                      <CloseIcon size={18} />
                    </button>
                  </div>

                  {(canTrackRadio ||
                    canArtistRadio ||
                    track.unavailable ||
                    track.altSource ||
                    track.providerId === 'spotify') && (
                    <div className="mlist-sheet-actions">
                      {(track.unavailable || track.altSource || track.providerId === 'spotify') && (
                        <button
                          type="button"
                          className="mlist-sheet-row"
                          onClick={() => {
                            openAltSourcePicker(track)
                            setOpen(false)
                          }}
                        >
                          <SearchIcon size={16} />
                          <span>
                            {track.altSource ? t('altChangeSource') : t('altFindSource')}
                          </span>
                        </button>
                      )}
                      {canTrackRadio && (
                        <button
                          type="button"
                          className="mlist-sheet-row"
                          onClick={() => {
                            void startTrackRadio(track)
                            setOpen(false)
                          }}
                        >
                          <RadioIcon size={16} />
                          <span>
                            {track.providerId === 'yandex'
                              ? t('waveByTrack')
                              : t('stationFromTrack')}
                          </span>
                        </button>
                      )}
                      {canArtistRadio && (
                        <button
                          type="button"
                          className="mlist-sheet-row"
                          onClick={() => {
                            void startArtistRadio(track)
                            setOpen(false)
                          }}
                        >
                          <RadioIcon size={16} />
                          <span>
                            {track.providerId === 'yandex'
                              ? t('waveByArtist')
                              : t('stationFromArtist')}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  <div className="mlist-sheet-subhead">{t('addToPlaylist')}</div>
                  <div className="mlist-sheet-list">
                    {playlists.length === 0 && (
                      <div className="mlist-sheet-empty">{t('noPlaylistsYet')}</div>
                    )}
                    {playlists.map((pl) => {
                      const has = pl.tracks.some((x) => x.id === track.id)
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          className={`mlist-sheet-row ${has ? 'is-checked' : ''}`}
                          onClick={() => toggle(pl.id, has)}
                        >
                          <span className={`mpl-check ${has ? 'on' : ''}`}>
                            {has ? <CheckIcon size={13} /> : <PlusIcon size={13} />}
                          </span>
                          <span className="mlist-sheet-pl-name">{pl.name}</span>
                          <small>{pl.tracks.length}</small>
                        </button>
                      )
                    })}
                  </div>

                  <div className="mlist-sheet-create">
                    <input
                      type="text"
                      placeholder={t('newPlaylistPh')}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void createAndAdd()
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => void createAndAdd()}
                      disabled={!name.trim()}
                    >
                      {t('add')}
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )
          : (
              <div className="pl-popover" onClick={(e) => e.stopPropagation()}>
                {(canTrackRadio || canArtistRadio || track.unavailable || track.altSource || track.providerId === 'spotify') && (
                  <div className="pl-radio">
                    {(track.unavailable || track.altSource || track.providerId === 'spotify') && (
                      <button
                        className="pl-radio-btn"
                        onClick={() => {
                          openAltSourcePicker(track)
                          setOpen(false)
                        }}
                      >
                        <SearchIcon size={15} />
                        <span>{track.altSource ? t('altChangeSource') : t('altFindSource')}</span>
                      </button>
                    )}
                    {canTrackRadio && (
                      <button
                        className="pl-radio-btn"
                        onClick={() => {
                          void startTrackRadio(track)
                          setOpen(false)
                        }}
                      >
                        <RadioIcon size={15} />
                        <span>{track.providerId === 'yandex' ? t('waveByTrack') : t('stationFromTrack')}</span>
                      </button>
                    )}
                    {canArtistRadio && (
                      <button
                        className="pl-radio-btn"
                        onClick={() => {
                          void startArtistRadio(track)
                          setOpen(false)
                        }}
                      >
                        <RadioIcon size={15} />
                        <span>{track.providerId === 'yandex' ? t('waveByArtist') : t('stationFromArtist')}</span>
                      </button>
                    )}
                  </div>
                )}
                <div className="pl-popover-head">Add to playlist</div>
                <div className="pl-popover-list">
                  {playlists.length === 0 && <div className="pl-empty">No playlists yet</div>}
                  {playlists.map((pl) => {
                    const has = pl.tracks.some((t) => t.id === track.id)
                    return (
                      <button key={pl.id} className="pl-option" onClick={() => toggle(pl.id, has)}>
                        <span className={`pl-check ${has ? 'on' : ''}`}>{has ? '✓' : ''}</span>
                        <span className="pl-option-name">{pl.name}</span>
                      </button>
                    )
                  })}
                </div>
                <div className="pl-create">
                  <input
                    placeholder="New playlist…"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') createAndAdd()
                    }}
                  />
                  <button onClick={createAndAdd} disabled={!name.trim()}>
                    Add
                  </button>
                </div>
              </div>
            ))}
    </div>
  )
}
