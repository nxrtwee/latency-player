import { usePlayer } from './store'

type Lang = 'en' | 'ru'

// UI chrome strings. Brand/product names (Latency, SoundCloud, Spotify,
// YouTube Music, Genius, LRCLIB) are intentionally not translated.
const dict: Record<string, { en: string; ru: string }> = {
  // sidebar sections
  discover: { en: 'Discover', ru: 'Обзор' },
  yourMusic: { en: 'Your Music', ru: 'Моя музыка' },
  sources: { en: 'Sources', ru: 'Источники' },
  madeForYou: { en: 'Made For You', ru: 'Для вас' },
  recentArtists: { en: 'Recent Artists', ru: 'Недавние артисты' },
  profile: { en: 'Profile', ru: 'Профиль' },
  guest: { en: 'Guest', ru: 'Гость' },
  // phone chrome only (mobile/src/shell/*) — the desktop has no drawer to open
  menu: { en: 'Menu', ru: 'Меню' },
  // short tab-bar label; the sidebar's own 'yourLikes' is too long for 1/5 of a
  // phone's width
  likesTab: { en: 'Liked', ru: 'Любимое' },
  // phone sign-in sheet (mobile/src/shell/TokenSheet.tsx). Desktop signs in
  // through an Electron OAuth window; a phone has no such window, so the user
  // pastes a web-session token instead. Lives here (not in a mobile-only dict)
  // because the sheet reuses the shared `t()`.
  pasteTokenSc: { en: 'Connect SoundCloud', ru: 'Подключить SoundCloud' },
  pasteTokenYm: { en: 'Connect Yandex Music', ru: 'Подключить Яндекс Музыку' },
  connect: { en: 'Connect', ru: 'Подключить' },
  scTokenHint: {
    en: 'Sign in at soundcloud.com, open DevTools → Network → any api-v2 request → copy the Authorization (OAuth …) header and paste it here. On-device auto sign-in comes later.',
    ru: 'Войди на soundcloud.com, открой DevTools → Network → любой запрос к api-v2 → скопируй заголовок Authorization (OAuth …) и вставь сюда. На устройстве авто-вход появится позже.'
  },
  scViaBrowserBtn: { en: 'Browser / token', ru: 'Через браузер / токен' },
  scOpenBrowser: { en: 'Open soundcloud.com/signin', ru: 'Открыть soundcloud.com/signin' },
  scBrowserHint: {
    en: 'If SoundCloud blocks the built-in window, sign in using your browser, copy the oauth_token cookie (DevTools → Application → Cookies) or Authorization OAuth header, and paste it below:',
    ru: 'Если SoundCloud блокирует встроенное окно — войдите в браузере, скопируйте cookie oauth_token (DevTools → Application → Cookies) или заголовок Authorization OAuth и вставьте ниже:'
  },
  ymTokenHint: {
    en: 'Open the Yandex sign-in page, log in, then copy the address bar URL (it contains access_token) and paste it here. The bare token works too. On-device auto sign-in comes later.',
    ru: 'Откройте страницу входа Яндекса, авторизуйтесь, затем скопируйте адрес из строки браузера (он содержит access_token) и вставьте сюда. Можно вставить и сам токен. Авто-вход на устройстве появится позже.'
  },
  ymGetToken: { en: 'Open Yandex sign-in page', ru: 'Открыть страницу входа Яндекса' },
  tokenBad: {
    en: 'Token didn’t work. Check it and retry.',
    ru: 'Токен не подошёл. Проверь и попробуй снова.'
  },
  viewProfile: { en: 'View profile', ru: 'Открыть профиль' },
  changePhoto: { en: 'Change photo', ru: 'Сменить фото' },
  removePhoto: { en: 'Remove photo', ru: 'Убрать фото' },
  yourName: { en: 'Your name', ru: 'Ваше имя' },
  editName: { en: 'Edit name', ru: 'Изменить имя' },
  seeAll: { en: 'See all', ru: 'Все' },
  plays: { en: 'plays', ru: 'прослушиваний' },
  rating: { en: 'rating', ru: 'оценка' },
  frameAvatar: { en: 'Frame avatar', ru: 'Кадрирование аватара' },
  account: { en: 'Account', ru: 'Аккаунт' },
  connectedAs: { en: 'Connected as', ru: 'Подключён как' },
  notConnected: { en: 'Not connected', ru: 'Не подключён' },
  localProfile: { en: 'Local profile', ru: 'Локальный профиль' },
  scAccountDesc: {
    en: 'Connect SoundCloud for personal mixes, likes and your real profile.',
    ru: 'Подключите SoundCloud для персональных миксов, лайков и реального профиля.'
  },
  useScIdentity: { en: 'Use SoundCloud name & photo', ru: 'Имя и фото из SoundCloud' },
  playlists: { en: 'Playlists', ru: 'Плейлисты' },
  // nav
  home: { en: 'Home', ru: 'Главная' },
  explore: { en: 'Explore', ru: 'Поиск' },
  activity: { en: 'Activity', ru: 'Активность' },
  yourLikes: { en: 'Your Likes', ru: 'Любимое' },
  recentlyPlayed: { en: 'Recently Played', ru: 'Недавнее' },
  localFiles: { en: 'Local Files', ru: 'Локальные файлы' },
  downloaded: { en: 'Downloaded', ru: 'Скачанное' },
  downloadedDesc: { en: 'Tracks saved for offline playback.', ru: 'Треки, сохранённые для офлайна.' },
  emptyOffline: {
    en: 'No downloads yet. Tap the ↓ on any SoundCloud track.',
    ru: 'Пока ничего не скачано. Нажмите ↓ на треке SoundCloud.'
  },
  settings: { en: 'Settings', ru: 'Настройки' },
  newPlaylist: { en: 'New playlist', ru: 'Новый плейлист' },
  noPlaylists: { en: 'No playlists yet', ru: 'Пока нет плейлистов' },
  folders: { en: 'Folders', ru: 'Папки' },
  addMusicFolder: { en: 'Add music folder', ru: 'Добавить папку' },
  noFolders: { en: 'No folders yet', ru: 'Папок пока нет' },
  // touch build: a phone has no folders to watch, only files the user picks
  importTracks: { en: 'Import tracks', ru: 'Импортировать треки' },
  forgetImported: { en: 'Forget imported tracks', ru: 'Удалить импортированные' },
  // page meta
  playlist: { en: 'Playlist', ru: 'Плейлист' },
  history: { en: 'History', ru: 'История' },
  library: { en: 'Library', ru: 'Библиотека' },
  source: { en: 'Source', ru: 'Источник' },
  artist: { en: 'Artist', ru: 'Артист' },
  mix: { en: 'Mix', ru: 'Микс' },
  likesDesc: { en: 'All the music you love in one place.', ru: 'Вся любимая музыка в одном месте.' },
  recentDesc: { en: 'Your latest listens.', ru: 'Последние прослушивания.' },
  localDesc: { en: 'Music from your folders.', ru: 'Музыка из ваших папок.' },
  tracks: { en: 'tracks', ru: 'треков' },
  // table
  title: { en: 'Title', ru: 'Название' },
  // common
  play: { en: 'Play', ru: 'Слушать' },
  pause: { en: 'Pause', ru: 'Пауза' },
  openFullscreen: { en: 'Open player', ru: 'Открыть плеер' },
  listened: { en: 'listened', ru: 'прослушано' },
  greetNight: { en: 'Good night', ru: 'Доброй ночи' },
  greetMorning: { en: 'Good morning', ru: 'Доброе утро' },
  greetAfternoon: { en: 'Good afternoon', ru: 'Добрый день' },
  greetEvening: { en: 'Good evening', ru: 'Добрый вечер' },
  // tracklist actions
  downloadAll: { en: 'Download all', ru: 'Скачать всё' },
  downloadingAll: { en: 'Downloading…', ru: 'Скачивание…' },
  moreActions: { en: 'More', ru: 'Ещё' },
  addAllToQueue: { en: 'Add all to queue', ru: 'Добавить всё в очередь' },
  addAllToPlaylist: { en: 'Add all to playlist', ru: 'Добавить всё в плейлист' },
  addToPlaylist: { en: 'Add to playlist', ru: 'Добавить в плейлист' },
  noPlaylistsYet: { en: 'No playlists yet', ru: 'Пока нет плейлистов' },
  newPlaylistPh: { en: 'New playlist…', ru: 'Новый плейлист…' },
  add: { en: 'Add', ru: 'Добавить' },
  back: { en: 'Back', ru: 'Назад' },
  // empty / loading
  emptyLikes: { en: 'No liked tracks yet. Tap the heart on any track.', ru: 'Пока нет лайков. Нажмите сердечко на треке.' },
  emptyRecent: { en: 'Nothing played yet.', ru: 'Пока ничего не играли.' },
  emptyPlaylist: { en: 'This playlist is empty. Add tracks with the ··· menu.', ru: 'Плейлист пуст. Добавьте треки через меню ···.' },
  emptyLocal: { en: 'Add a music folder to get started.', ru: 'Добавьте папку с музыкой, чтобы начать.' },
  // touch build: files are imported one by one, there are no folders to scan
  emptyLocalTouch: {
    en: 'Import tracks from your device to get started.',
    ru: 'Импортируйте треки с устройства, чтобы начать.'
  },
  localDescTouch: { en: 'Tracks you imported.', ru: 'Треки, импортированные с устройства.' },
  scanning: { en: 'Scanning…', ru: 'Сканирование…' },
  filterTracks: { en: 'Filter these tracks…', ru: 'Фильтр по трекам…' },
  // explore
  exploreSub: { en: 'Search millions of tracks and stream them instantly.', ru: 'Ищите миллионы треков и слушайте сразу.' },
  explorePlaceholder: { en: 'What do you want to listen to?', ru: 'Что хотите послушать?' },
  search: { en: 'Search', ru: 'Искать' },
  searchPlaceholder: { en: 'Search tracks, artists…', ru: 'Треки, артисты…' },
  profiles: { en: 'Profiles', ru: 'Профили' },
  searching: { en: 'Searching {p}…', ru: 'Поиск в {p}…' },
  // search modes (Explore tab)
  searchModeTracks: { en: 'Tracks', ru: 'Треки' },
  searchModeLyrics: { en: 'By lyrics', ru: 'По строчке' },
  // smart source availability
  sourceAuto: { en: 'Auto', ru: 'Авто' },
  sourceAutoOnHint: {
    en: 'Auto: the app picks a reachable source. Click to choose manually.',
    ru: 'Авто: плеер сам выбирает доступный источник. Нажмите, чтобы выбрать вручную.'
  },
  sourceAutoOffHint: {
    en: 'Manual source. Click to let the app choose automatically.',
    ru: 'Ручной выбор источника. Нажмите, чтобы плеер выбирал сам.'
  },
  sourceUnreachable: {
    en: 'Unreachable from your network (VPN may be required)',
    ru: 'Недоступен из вашей сети (может понадобиться VPN)'
  },
  smartSourceTitle: { en: 'Smart source', ru: 'Умный выбор источника' },
  smartSourceSub: {
    en: 'Automatically search & play from whichever source is reachable',
    ru: 'Автоматически искать и играть из доступного источника'
  },
  lyricsPlaceholder: { en: 'Type a line from the song…', ru: 'Введите строчку из песни…' },
  lyricSearchHint: {
    en: 'Remember a line? Type it and we’ll find the track.',
    ru: 'Помните строчку? Введите её — и мы найдём трек.'
  },
  nothingFound: { en: 'Nothing found', ru: 'Ничего не найдено' },
  openingTrack: { en: 'Finding on {p}…', ru: 'Ищем на {p}…' },
  // autopilot
  autopilot: { en: 'Autopilot', ru: 'Автоплей' },
  autopilotOn: { en: 'Autopilot: on — related tracks keep playing', ru: 'Автоплей включён — похожие треки продолжат играть' },
  autopilotOff: { en: 'Autopilot: off', ru: 'Автоплей выключен' },
  autopilotFinding: { en: 'Autopilot: finding similar tracks…', ru: 'Автоплей: ищем похожие треки…' },
  // comments
  comments: { en: 'Comments', ru: 'Комментарии' },
  commentsSidebar: { en: 'Comments', ru: 'Комментарии' },
  commentsLoading: { en: 'Loading comments…', ru: 'Загрузка комментариев…' },
  noComments: { en: 'No comments on this track.', ru: 'У этого трека нет комментариев.' },
  commentsScOnly: {
    en: 'Comments are available for SoundCloud tracks.',
    ru: 'Комментарии доступны для треков SoundCloud.'
  },
  commentsScOnlySub: {
    en: 'Play a SoundCloud track to see timed comments scroll along with it.',
    ru: 'Включите трек из SoundCloud — комментарии поедут по таймкодам вместе с ним.'
  },
  commentsFindSub: {
    en: 'But you can find this track on SoundCloud and borrow its comments here.',
    ru: 'Но вы можете найти этот трек на SoundCloud и использовать его комментарии для просмотра.'
  },
  commentsSearching: { en: 'Searching SoundCloud…', ru: 'Ищем на SoundCloud…' },
  commentsNoMatches: {
    en: 'Nothing found on SoundCloud for this track.',
    ru: 'На SoundCloud ничего не нашлось для этого трека.'
  },
  commentsUseThis: {
    en: 'Use this track’s comments',
    ru: 'Использовать комментарии этого трека'
  },
  commentsResetLink: { en: 'Reset link', ru: 'Сбросить привязку' },
  noCommentsSub: {
    en: 'Be the first wave — nobody has dropped a comment here yet.',
    ru: 'Здесь пока тихо — ни одного комментария по таймкодам.'
  },
  // equalizer
  equalizer: { en: 'Equalizer', ru: 'Эквалайзер' },
  eqEnabled: { en: 'Enabled', ru: 'Включён' },
  eqPreset: { en: 'Preset', ru: 'Пресет' },
  eqReset: { en: 'Reset', ru: 'Сброс' },
  eqLocalOnly: {
    en: 'Works for both local files and SoundCloud streams.',
    ru: 'Работает и для локальных файлов, и для потоков SoundCloud.'
  },
  // Phone wording: iOS filters every source in the native audio tap, Android only
  // the ones Web Audio may touch (local, downloads, SoundCloud).
  eqMobileScope: {
    en: 'Works for local files, downloads and SoundCloud streams. Yandex streams: iOS only.',
    ru: 'Работает для локальных файлов, скачанных треков и потоков SoundCloud. Поток Яндекс Музыки — только на iOS.'
  },
  eqRowSub: { en: 'Ten bands and presets', ru: '10 полос и пресеты' },
  eqOpenBtn: { en: 'Open', ru: 'Открыть' },
  eqFlat: { en: 'Flat', ru: 'Ровный' },
  eqBassBoost: { en: 'Bass Boost', ru: 'Усиление баса' },
  eqTrebleBoost: { en: 'Treble Boost', ru: 'Усиление верхов' },
  eqVocal: { en: 'Vocal', ru: 'Вокал' },
  eqElectronic: { en: 'Electronic', ru: 'Электроника' },
  eqRock: { en: 'Rock', ru: 'Рок' },
  eqLoudness: { en: 'Loudness', ru: 'Громкость' },
  // right panel
  nowPlaying: { en: 'Now Playing', ru: 'Сейчас играет' },
  collapsePanel: { en: 'Collapse panel', ru: 'Свернуть панель' },
  changeCover: { en: 'Change cover', ru: 'Сменить обложку' },
  resetCover: { en: 'Reset to default cover', ru: 'Сбросить обложку' },
  playerBarWidth: { en: 'Player bar width', ru: 'Ширина плеера' },
  playerBarWidthSub: {
    en: 'Width of the floating player bar (nextgen).',
    ru: 'Ширина плавающей полосы плеера (nextgen).'
  },
  playerBarHeight: { en: 'Player bar height', ru: 'Высота плеера' },
  playerBarHeightSub: {
    en: 'Shrink the floating bar; the visualizer becomes a slim progress bar when low (nextgen).',
    ru: 'Уменьшает плавающую полосу; на малой высоте визуализатор становится тонким прогресс-баром (nextgen).'
  },
  trackBackground: { en: 'Track background', ru: 'Фон трека' },
  kbgImage: { en: 'Image…', ru: 'Изображение…' },
  kbgVideoFile: { en: 'Video file…', ru: 'Видео-файл…' },
  kbgLinkPh: { en: 'Video URL or YouTube…', ru: 'Ссылка на видео или YouTube…' },
  kbgReset: { en: 'Remove track background', ru: 'Убрать фон трека' },
  kbgResetAll: { en: 'Remove background from all tracks', ru: 'Убрать фон со всех треков' },
  kbgScope: { en: 'Where to apply the background?', ru: 'Где применить фон?' },
  kbgScopeTrack: { en: 'This track', ru: 'Только этот трек' },
  kbgScopeAll: { en: 'All tracks', ru: 'На всех треках' },
  nextInQueue: { en: 'Next in Queue', ru: 'Очередь' },
  clear: { en: 'Clear', ru: 'Очистить' },
  queueEmpty: { en: 'Queue is empty', ru: 'Очередь пуста' },
  filterQueue: { en: 'Filter queue…', ru: 'Фильтр очереди…' },
  removeFromQueue: { en: 'Remove from queue', ru: 'Убрать из очереди' },
  noQueueMatch: { en: 'No matching tracks', ru: 'Ничего не найдено' },
  nothingPlaying: { en: 'Nothing playing', ru: 'Ничего не играет' },
  // home
  welcome: { en: 'Welcome', ru: 'Добро пожаловать' },
  thisIs: { en: 'This is', ru: 'Это' },
  welcomeBlurb: {
    en: 'One player for everything you listen to — your local library and SoundCloud streaming side by side. Like tracks, build playlists, and pick up right where you left off.',
    ru: 'Один плеер для всего: локальная библиотека и стриминг SoundCloud рядом. Лайкайте треки, собирайте плейлисты и продолжайте с того же места.'
  },
  whatListen: { en: 'What do you want to', ru: 'Что хотите' },
  listen: { en: 'listen', ru: 'послушать' },
  jumpBackIn: { en: 'Jump back in', ru: 'Вернуться к' },
  mostPlayed: { en: 'Most Played', ru: 'Часто слушаемые' },
  yourPlaylists: { en: 'Your playlists', ru: 'Ваши плейлисты' },
  yourMixes: { en: 'Your Mixes', ru: 'Ваши миксы' },
  refreshedDaily: { en: 'refreshed daily · from your likes', ru: 'обновляется ежедневно · по лайкам' },
  realMixes: { en: 'real mixes from your SoundCloud', ru: 'настоящие миксы из SoundCloud' },
  fromScLikes: { en: 'from your SoundCloud likes', ru: 'по вашим лайкам SoundCloud' },
  signOut: { en: 'Sign out', ru: 'Выйти' },
  signInSc: { en: 'Sign in with SoundCloud', ru: 'Войти через SoundCloud' },
  signInYm: { en: 'Sign in with Yandex', ru: 'Войти через Яндекс' },
  signInYtm: { en: 'Sign in with Google', ru: 'Войти через Google' },
  yandexMusic: { en: 'Yandex Music', ru: 'Яндекс Музыка' },
  myWave: { en: 'My Wave', ru: 'Моя волна' },
  personalWave: { en: 'Your Personal Wave', ru: 'Персональная волна' },
  waveFlowLead: { en: 'Let the\nmusic', ru: 'Включи\nсвой' },
  waveFlowAccent: { en: 'flow', ru: 'поток' },
  poweredByPrefix: { en: 'Powered by', ru: 'Источник:' },
  allServices: { en: 'All services', ru: 'Все сервисы' },
  myWaveSub: { en: 'Personal radio · Yandex Music', ru: 'Персональная волна · Яндекс Музыка' },
  myWaveHeadline: {
    en: 'An endless wave, tuned to you',
    ru: 'Бесконечная волна под ваш вкус'
  },
  myWaveBlurb: {
    en: 'My Wave is a personal stream from Yandex Music that never stops — it learns from what you play and keeps the music flowing on its own, picking the next track for you. Press play and just listen; the wave refills itself as it goes.',
    ru: 'Моя волна — персональный поток из Яндекс Музыки, который не заканчивается: он подстраивается под то, что вы слушаете, и сам продолжает играть, подбирая следующий трек. Нажмите «Слушать» и просто слушайте — волна пополняется на ходу.'
  },
  playWave: { en: 'Listen', ru: 'Слушать' },
  waveByTrack: { en: 'My Wave from this track', ru: 'Моя волна по треку' },
  waveByArtist: { en: 'My Wave from this artist', ru: 'Моя волна по артисту' },
  stationFromTrack: { en: 'Station from this track', ru: 'Станция от трека' },
  stationFromArtist: { en: 'Station from this artist', ru: 'Станция от артиста' },
  // settings — sound
  soundSection: { en: 'Sound', ru: 'Звук' },
  normalizeVolume: { en: 'Volume leveling', ru: 'Выравнивание громкости' },
  normalizeVolumeHint: {
    en: 'Matches loudness between tracks and evens it out inside one — quiet passages come up instead of staying quiet. Works on every source.',
    ru: 'Подтягивает громкость между треками и внутри трека — тихие места поднимаются, а не остаются тихими. Работает для всех источников.'
  },
  levelerStrength: { en: 'Leveling strength', ru: 'Сила выравнивания' },
  levelerStrengthHint: {
    en: 'How hard quiet and loud parts are pulled together. Stronger is more even and less dynamic.',
    ru: 'Насколько сильно тихие и громкие места сводятся к одному уровню. Сильнее — ровнее, но меньше динамики.'
  },
  levelerLight: { en: 'Light', ru: 'Лёгкое' },
  levelerMedium: { en: 'Medium', ru: 'Среднее' },
  levelerStrong: { en: 'Strong', ru: 'Сильное' },
  trebleBoost: { en: 'Treble lift', ru: 'Усиление верхов' },
  trebleBoostHint: {
    en: 'An equalizer preset on top of your own bands: with the top end lifted, the moment leveling brings a quiet passage up stops being audible.',
    ru: 'Пресет эквалайзера поверх ваших полос: с поднятыми верхами момент, когда выравнивание вытягивает тихий участок, перестаёт быть слышен.'
  },
  // personal radio
  personalRadio: { en: 'Personal radio', ru: 'Персональное радио' },
  personalRadioSub: {
    en: 'Endless, built from your likes — across every service',
    ru: 'Бесконечное, из ваших лайков — по всем сервисам'
  },
  radioSetupTitle: {
    en: "Let's set up your personal radio",
    ru: 'Давайте настроим ваше персональное радио'
  },
  radioSetupIntro: {
    en: 'It starts from tracks you like and keeps going outward: similar tracks, and more from those artists.',
    ru: 'Оно стартует с треков, которые вам нравятся, и расходится дальше: похожие треки и другое у этих артистов.'
  },
  radioSeedQuestion: { en: 'What should it be based on?', ru: 'На чём его построить?' },
  radioSeedLast10: { en: 'Last 10 liked', ru: 'Последние 10 любимых' },
  radioSeedLast50: { en: 'Last 50 liked', ru: 'Последние 50 любимых' },
  radioSeedAll: { en: 'All liked tracks', ru: 'Все любимые треки' },
  radioSeedManual: { en: 'Pick tracks / artists', ru: 'Выбрать треки/артистов' },
  radioSourceQuestion: { en: 'Where should it look for tracks?', ru: 'Где искать треки?' },
  radioSourceAll: { en: 'Everywhere', ru: 'Везде' },
  radioPickHint: {
    en: 'Pick a few. The radio also looks for their artists, not only these exact tracks.',
    ru: 'Отметьте несколько. Радио ищет и по их артистам, не только эти треки.'
  },
  radioPickSearch: { en: 'Search your likes…', ru: 'Поиск по лайкам…' },
  radioSelected: { en: 'selected', ru: 'выбрано' },
  radioStart: { en: 'Start radio', ru: 'Включить радио' },
  radioSave: { en: 'Save', ru: 'Сохранить' },
  cancel: { en: 'Cancel', ru: 'Отмена' },
  radioNeedLikes: {
    en: 'Like a few tracks first — the radio is built out of them.',
    ru: 'Сначала лайкните несколько треков — радио строится из них.'
  },
  radioReconfigure: { en: 'Reconfigure', ru: 'Перенастроить' },
  radioPlaying: { en: 'On air', ru: 'В эфире' },
  radioSetupTitleShort: { en: 'Yours', ru: 'Ваше' },
  crossfade: { en: 'Crossfade', ru: 'Кроссфейд' },
  crossfadeHint: {
    en: 'Smoothly blend the end of one track into the next.',
    ru: 'Плавно перетекает из одного трека в следующий.'
  },
  seconds: { en: 'sec', ru: 'сек' },
  off: { en: 'Off', ru: 'Выкл' },
  waveTagMood: { en: 'By mood', ru: 'По настроению' },
  waveTagCharacter: { en: 'By character', ru: 'По характеру' },
  waveTagLanguage: { en: 'By language', ru: 'По языку' },
  waveNowPlaying: { en: 'In the wave now', ru: 'Сейчас в волне' },
  ymAccount: { en: 'Yandex Music account', ru: 'Аккаунт Яндекс Музыки' },
  ymPlusHint: {
    en: 'Works without a VPN in Russia. Without signing in, tracks play 30-second previews; after you sign in with your Yandex account they play in full (subject to your Yandex Plus).',
    ru: 'Работает без VPN в России. Без входа треки играют 30-секундные превью; после входа своим аккаунтом Яндекс — целиком (в рамках вашей подписки Яндекс Плюс).'
  },
  ytmAccount: { en: 'YouTube Music account', ru: 'Аккаунт YouTube Music' },
  ytmHint: {
    en: 'YouTube Music streams via the built-in background player without sign-in. Open the player window if you want to confirm consent/captcha or sign in directly on music.youtube.com.',
    ru: 'YouTube Music играет через встроенный фоновый плеер без входа. Откройте окно плеера, если нужно подтвердить согласие/капчу или войти прямо на music.youtube.com.'
  },
  ytmOpenWindow: {
    en: 'Open YouTube Music window',
    ru: 'Открыть окно YouTube Music'
  },
  connecting: { en: 'Connecting…', ru: 'Подключение…' },
  importLikes: { en: 'Import likes', ru: 'Импортировать лайки' },
  importing: { en: 'Importing…', ru: 'Импорт…' },
  imported: { en: 'Imported', ru: 'Импортировано' },
  importedNone: { en: 'Nothing new to import', ru: 'Нет новых для импорта' },
  removeImported: { en: 'Remove imported', ru: 'Убрать импортированные' },
  removing: { en: 'Removing…', ru: 'Удаление…' },
  removed: { en: 'Removed', ru: 'Удалено' },
  exportLikes: { en: 'Export likes', ru: 'Экспортировать лайки' },
  exporting: { en: 'Exporting…', ru: 'Экспорт…' },
  exported: { en: 'Exported', ru: 'Экспортировано' },
  mirrorLikes: { en: 'Mirror likes to services', ru: 'Зеркалировать лайки в сервисы' },
  mirrorLikesSub: {
    en: 'Liking a track in the player also likes it on its own service (SoundCloud → SoundCloud, Yandex → Yandex, Spotify → Spotify). Unliking removes it there too. Changes your real account.',
    ru: 'Лайк трека в плеере ставит лайк и на его сервисе (SoundCloud → SoundCloud, Yandex → Yandex, Spotify → Spotify). Снятие лайка убирает его и там. Меняет ваш реальный аккаунт.'
  },
  removedNone: { en: 'Nothing to remove', ru: 'Нечего убирать' },
  // cross-platform likes sync (a JSON file — see shared/sync.ts)
  likesSync: { en: 'Sync likes between devices', ru: 'Синхронизация лайков между устройствами' },
  likesSyncSub: {
    en: 'Latency has no server, so a file does the job: export your liked tracks — with their exact order — and load that file on the other device. Streaming tracks travel; local files stay behind.',
    ru: 'Сервера у Latency нет, поэтому переносит файл: выгрузите любимые треки вместе с их порядком и загрузите этот файл на другом устройстве. Стриминговые треки едут; локальные файлы остаются.'
  },
  likesSyncExport: { en: 'Export to file', ru: 'Выгрузить в файл' },
  likesSyncImport: { en: 'Load from file', ru: 'Загрузить из файла' },
  likesSyncExported: { en: 'Exported', ru: 'Выгружено' },
  likesSyncSkipped: { en: 'local skipped', ru: 'локальных пропущено' },
  likesSyncNothing: { en: 'No transferable likes yet', ru: 'Пока нечего переносить' },
  likesSyncAdded: { en: 'Added', ru: 'Добавлено' },
  likesSyncOrdered: { en: 'order applied', ru: 'порядок применён' },
  likesSyncNotBundle: {
    en: 'Not a Latency likes file',
    ru: 'Это не файл лайков Latency'
  },
  likesSyncTooNew: {
    en: 'Made by a newer version — update the app',
    ru: 'Создан более новой версией — обновите приложение'
  },
  likesSyncEmpty: { en: 'The file has no transferable tracks', ru: 'В файле нет переносимых треков' },
  likesSyncFailed: { en: "Couldn't read the file", ru: 'Не удалось прочитать файл' },
  wantRealMixes: { en: 'Want real, accurate mixes?', ru: 'Хотите настоящие точные миксы?' },
  promoSub: {
    en: 'These mixes are auto-generated and can be a bit off. Sign in with SoundCloud to get your real personalized mixes.',
    ru: 'Эти миксы сгенерированы автоматически и могут быть неточными. Войдите через SoundCloud, чтобы получить настоящие персональные миксы.'
  },
  // settings
  appearance: { en: 'Appearance', ru: 'Оформление' },
  skin: { en: 'Interface skin', ru: 'Стиль интерфейса' },
  collapseSidebar: { en: 'Collapse sidebar', ru: 'Свернуть панель' },
  expandSidebar: { en: 'Expand sidebar', ru: 'Развернуть панель' },
  skinSub: {
    en: 'oldgen — classic · nextgen — cinematic · liquid — liquid glass',
    ru: 'oldgen — классика · nextgen — кино · liquid — жидкое стекло'
  },
  visual: { en: 'Visual', ru: 'Визуал' },
  visualSub: {
    en: 'Default — standard look · Universal — bento home + collapsed-sidebar counters',
    ru: 'Default — обычный вид · Universal — bento-главная + счётчики в свёрнутой панели'
  },
  visualDefault: { en: 'Default', ru: 'Default' },
  visualUniversal: { en: 'Universal', ru: 'Universal' },
  borderlessTitle: { en: 'Borderless surfaces', ru: 'Подложки без рамок' },
  borderlessSub: {
    en: 'Removes borders from all panels, cards and controls for soft layered backings',
    ru: 'Убирает границы у всех рамок, превращая элементы в мягкие подложки'
  },
  graphics: { en: 'Graphics preset', ru: 'Пресет графики' },
  graphicsSub: {
    en: 'Lower GPU load — Standard keeps the current look',
    ru: 'Снизить нагрузку на GPU — Стандартный сохраняет текущий вид'
  },
  gfxStandard: { en: 'Standard', ru: 'Стандартный' },
  gfxBalanced: { en: 'Balanced', ru: 'Сбалансированный' },
  gfxOptimized: { en: 'Optimized', ru: 'Оптимизированный' },
  gfxPerformance: { en: 'Performance', ru: 'Производительный' },
  fpsLimit: { en: 'Animation FPS limit', ru: 'Ограничение FPS анимаций' },
  fpsLimitSub: {
    en: 'Caps the visualizer frame rate — lower eases GPU/CPU (∞ = uncapped)',
    ru: 'Ограничивает частоту кадров визуализатора — ниже = меньше нагрузка (∞ = без лимита)'
  },
  uiScale: { en: 'Interface scale', ru: 'Масштаб интерфейса' },
  uiScaleSub: {
    en: 'Resizes the whole interface — smaller fits more on screen',
    ru: 'Меняет размер всего интерфейса — меньше = больше влезает на экран'
  },
  autoWindowScale: { en: 'Windowed scale', ru: 'Масштаб в оконном режиме' },
  autoWindowScaleSub: {
    en: 'Fullscreen is always 100%. Pick Auto (proportional) or a crisp fixed preset for windowed mode (100% disables downscaling on Full HD).',
    ru: 'Полный экран всегда 100%. Выберите Авто или фиксированный пресет для окна (100% убирает замыливание на Full HD).'
  },
  scaleAuto: { en: 'Auto', ru: 'Авто' },
  theme: { en: 'Theme', ru: 'Тема' },
  themeDynamic: { en: 'From cover', ru: 'С обложки' },
  customColor: { en: 'Custom', ru: 'Свой цвет' },
  disableVisualizersTitle: { en: 'Disable audio visualizers', ru: 'Отключить визуализаторы' },
  disableVisualizersSub: {
    en: 'Show a standard progress bar instead of waveforms',
    ru: 'Обычная шкала прогресса вместо волновых визуализаторов'
  },
  language: { en: 'Language', ru: 'Язык' },
  compactMode: { en: 'Compact mode', ru: 'Компактный режим' },
  compactSub: { en: 'Tighter rows and spacing', ru: 'Плотнее строки и отступы' },
  customBackground: { en: 'Custom background', ru: 'Свой фон' },
  chooseImage: { en: 'Choose image…', ru: 'Выбрать изображение…' },
  changeImage: { en: 'Change image…', ru: 'Сменить изображение…' },
  chooseVideo: { en: 'Choose video…', ru: 'Выбрать видео…' },
  changeVideo: { en: 'Change video…', ru: 'Сменить видео…' },
  adjustFraming: { en: 'Adjust framing…', ru: 'Кадрировать…' },
  frameBackground: { en: 'Frame background', ru: 'Кадрирование фона' },
  frameHint: { en: 'Drag to reposition · scroll or slider to zoom', ru: 'Тяните, чтобы сместить · колесо или ползунок для зума' },
  frameHintTouch: {
    en: 'Drag to reposition · pinch or slider to zoom',
    ru: 'Тяните, чтобы сместить · щипок или ползунок для зума'
  },
  zoom: { en: 'Zoom', ru: 'Масштаб' },
  reset: { en: 'Reset', ru: 'Сброс' },
  done: { en: 'Done', ru: 'Готово' },
  changeBackground: { en: 'Change background', ru: 'Сменить фон' },
  backgroundScope: { en: 'Apply background to', ru: 'Где применять фон' },
  scopeGlobal: { en: 'Everywhere', ru: 'Везде' },
  scopeInterface: { en: 'Interface', ru: 'Интерфейс' },
  scopeFullscreen: { en: 'Fullscreen', ru: 'Полноэкранный' },
  remove: { en: 'Remove', ru: 'Убрать' },
  playback: { en: 'Playback', ru: 'Воспроизведение' },
  resumeSession: { en: 'Resume last session', ru: 'Возобновлять сессию' },
  resumeSub: { en: 'Restore the queue on startup', ru: 'Восстанавливать очередь при запуске' },
  lyrics: { en: 'Lyrics', ru: 'Тексты' },
  geniusFallback: { en: 'Genius fallback', ru: 'Запасной Genius' },
  geniusSub: { en: 'Fetch plain lyrics from Genius when LRCLIB has none', ru: 'Брать текст из Genius, если нет в LRCLIB' },
  karaokeCrumble: { en: 'Crumbling letters', ru: 'Осыпающиеся буквы' },
  karaokeCrumbleSub: { en: 'Letters tip and fall away as each karaoke line is sung', ru: 'Буквы наклоняются и осыпаются, пока строка караоке поётся' },
  textSize: { en: 'Text size', ru: 'Размер текста' },
  scAccount: { en: 'SoundCloud account', ru: 'Аккаунт SoundCloud' },
  storage: { en: 'Storage', ru: 'Хранилище' },
  lyricsCache: { en: 'Lyrics cache', ru: 'Кэш текстов' },
  mixesCache: { en: 'Mixes cache', ru: 'Кэш миксов' },
  coverCache: { en: 'Cover cache', ru: 'Кэш обложек' },
  coverCacheSub: {
    en: 'Caches artwork for tracks, playlists and artists locally.',
    ru: 'Кэширует обложки треков, плейлистов и артистов локально.'
  },
  coverCacheScope: { en: 'Cache artwork from', ru: 'Кэшировать обложки' },
  coverCacheScopeSub: {
    en: 'Everywhere or only tracks & playlists in your library.',
    ru: 'Везде (включая поиск и артистов) или только в медиатеке.'
  },
  coverCacheAll: { en: 'Everywhere', ru: 'Везде' },
  coverCacheLibrary: { en: 'My library only', ru: 'Только медиатека' },
  offlineCache: { en: 'Offline tracks', ru: 'Офлайн-треки' },
  offlineCacheSub: {
    en: 'Downloaded SoundCloud tracks play without internet.',
    ru: 'Скачанные треки SoundCloud играют без интернета.'
  },
  clearBtn: { en: 'Clear', ru: 'Очистить' },
  cleared: { en: 'Cleared', ru: 'Очищено' },
  rebuild: { en: 'Rebuild', ru: 'Пересобрать' },
  rebuilt: { en: 'Rebuilt', ru: 'Готово' },
  system: { en: 'System', ru: 'Система' },
  discord: { en: 'Discord', ru: 'Discord' },
  discordRpc: { en: 'Rich Presence', ru: 'Rich Presence' },
  discordSub: {
    en: 'Show what you’re listening to on your Discord profile.',
    ru: 'Показывать, что вы слушаете, в профиле Discord.'
  },
  discordAppId: { en: 'Application ID', ru: 'Application ID' },
  discordAppIdHint: {
    en: 'Create an app at discord.com/developers, then paste its Application ID here.',
    ru: 'Создайте приложение на discord.com/developers и вставьте его Application ID сюда.'
  },
  launchStartup: { en: 'Launch at startup', ru: 'Запуск при старте системы' },
  launchSub: { en: 'Open Latency when you sign in to Windows', ru: 'Открывать Latency при входе в Windows' },
  hwAccel: { en: 'Hardware acceleration (GPU)', ru: 'Аппаратное ускорение (GPU)' },
  hwAccelSub: {
    en: 'Turn off if your GPU runs hot or loud — moves rendering to the CPU. Needs a restart.',
    ru: 'Выключите, если видеокарта греется или шумит — рендеринг уйдёт на CPU. Нужен перезапуск.'
  },
  restartNeeded: { en: 'Restart to apply the change.', ru: 'Перезапустите, чтобы применить.' },
  restartNow: { en: 'Restart now', ru: 'Перезапустить' },
  about: { en: 'About', ru: 'О приложении' },
  aboutText: {
    en: 'Latency is an advanced media player with visuals on par with the popular ones — written in pure vibecoding, so keep that in mind if you hit bugs or rough edges.',
    ru: 'Latency — это продвинутый медиаплеер с визуалом не уступающим популярным плеерам, написанный чистым вайбкодингом, так что если будут баги и недочёты — имейте это в виду.'
  },
  developers: { en: 'Developers', ru: 'Разработчики' },
  // activity
  yourStats: { en: 'Your stats', ru: 'Статистика' },
  tracksPlayed: { en: 'tracks played', ru: 'треков сыграно' },
  listeningTime: { en: 'listening time', ru: 'время прослушивания' },
  likedTracks: { en: 'liked tracks', ru: 'лайков' },
  topArtist: { en: 'top artist', ru: 'топ-артист' },
  recentActivity: { en: 'Recent activity', ru: 'Недавняя активность' },
  noActivity: { en: 'No activity yet — play something to get started.', ru: 'Активности пока нет — включите что-нибудь.' },
  played: { en: 'played', ru: 'сыграл' },
  sourcesLabel: { en: 'Sources', ru: 'Источники' },
  local: { en: 'local', ru: 'локальные' },
  // artist / mix
  followers: { en: 'followers', ru: 'подписчиков' },
  listeners: { en: 'monthly listeners', ru: 'слушателей в месяц' },
  similarArtists: { en: 'Fans also like', ru: 'Похожие артисты' },
  albums: { en: 'Albums', ru: 'Альбомы' },
  album: { en: 'Album', ru: 'Альбом' },
  albumsAndPlaylists: { en: 'Albums & playlists', ru: 'Альбомы и плейлисты' },
  searchAlbumsTitle: { en: 'Albums in search', ru: 'Альбомы в поиске' },
  searchAlbumsSub: { en: 'Show artist albums in search results', ru: 'Показывать альбомы артистов в поиске' },
  searchPlaylistsTitle: { en: 'Playlists in search', ru: 'Плейлисты в поиске' },
  searchPlaylistsSub: {
    en: 'Show editorial/user playlists in search results',
    ru: 'Показывать плейлисты (подборки) в поиске'
  },
  homeMixesTitle: { en: 'SoundCloud mixes on home', ru: 'Миксы SoundCloud на главной' },
  homeMixesSub: {
    en: 'Show the "Your Mixes" section on the home page',
    ru: 'Показывать секцию «Ваши миксы» на домашней'
  },
  sidebarMixesTitle: { en: '"Made for you" in sidebar', ru: '«Для вас» в боковой панели' },
  sidebarMixesSub: {
    en: 'Show the mixes section in the left sidebar',
    ru: 'Показывать секцию миксов в левом сайдбаре'
  },
  sidebarArtistsTitle: { en: '"Recent artists" in sidebar', ru: '«Недавние артисты» в боковой панели' },
  sidebarArtistsSub: {
    en: 'Show the recent-artists section in the left sidebar',
    ru: 'Показывать секцию недавних артистов в левом сайдбаре'
  },
  myWaveBannerSub: {
    en: 'Endless personal radio from Yandex',
    ru: 'Бесконечное персональное радио Яндекса'
  },
  loadingTracks: { en: 'Loading tracks…', ru: 'Загрузка треков…' },
  noArtistTracks: { en: 'No tracks found for this artist.', ru: 'Треки артиста не найдены.' },
  dailyMix: { en: 'Daily mix · updates every day', ru: 'Ежедневный микс · обновляется каждый день' },
  // lyrics / fullscreen
  searchingLyrics: { en: 'Searching lyrics…', ru: 'Поиск текста…' },
  noLyrics: { en: 'No lyrics found for this track.', ru: 'Текст для этого трека не найден.' },
  checkedSources: { en: 'Checked LRCLIB & Genius', ru: 'Проверено в LRCLIB и Genius' },
  syncManually: { en: 'Sync manually', ru: 'Синхронизировать' },
  editSync: { en: 'Edit sync', ru: 'Изменить синхро' },
  resetLyrics: { en: 'Reset lyrics', ru: 'Сбросить текст' },
  removeManualSync: { en: 'Remove manual sync', ru: 'Убрать ручную синхронизацию' },
  manualSynced: { en: 'Manually synced', ru: 'Ручная синхронизация' },
  approxSync: { en: 'approximate sync', ru: 'примерная синхро' },
  plainLyricsNote: {
    en: 'Unsynced lyrics — tap “Sync manually” to time them',
    ru: 'Текст без синхронизации — нажмите «Синхронизировать», чтобы расставить тайминги'
  },
  lyricsFoundCandidates: {
    en: 'Found {n} lyric versions. Choose one:',
    ru: 'Найдено {n} вариантов текста. Выберите нужный:'
  },
  lyricsFoundFallback: {
    en: 'No artist matches. Found {n} tracks by title. Choose one:',
    ru: 'По артисту ничего не найдено. Найдено {n} треков по названию. Выберите нужный:'
  },
  lyricsSearchFallbackTitle: {
    en: 'Search by title only',
    ru: 'Искать только по названию'
  },
  lyricsChooseVersion: {
    en: 'Lyric versions',
    ru: 'Варианты текста'
  },
  lyricsSyncedBadge: {
    en: 'Synced',
    ru: 'Синхро'
  },
  lyricsPlainBadge: {
    en: 'Plain',
    ru: 'Текст'
  },
  lyricsCandidatesSub: {
    en: 'Select a version to save and display for this track',
    ru: 'Выберите подходящий вариант, чтобы сохранить его для этого трека'
  },
  lyricsFallbackSub: {
    en: 'Matches found by title only. Choose the matching track:',
    ru: 'Совпадения найдены только по названию. Выберите нужный трек:'
  },
  lyricsManualSearch: {
    en: 'Manual search',
    ru: 'Поиск вручную'
  },
  lyricsSearchTitlePlaceholder: {
    en: 'Track title…',
    ru: 'Название трека…'
  },
  lyricsSearchArtistPlaceholder: {
    en: 'Artist (optional)…',
    ru: 'Исполнитель (необязательно)…'
  },
  lyricsSearchButton: {
    en: 'Search',
    ru: 'Найти'
  },
  lyricsNotFoundQuery: {
    en: 'No results found. Try changing the title or artist name.',
    ru: 'По этому запросу ничего не найдено. Попробуйте изменить название или исполнителя.'
  },
  lyricsUrlPlaceholder: {
    en: 'Direct link (LRCLIB, Genius, .lrc / .txt URL or LRCLIB ID)…',
    ru: 'Прямая ссылка (LRCLIB, Genius, .lrc / .txt или ID LRCLIB)…'
  },
  lyricsUrlLoad: { en: 'Load URL', ru: 'По ссылке' },
  lyricsUrlInvalid: { en: 'Invalid URL', ru: 'Некорректная ссылка' },
  lyricsUrlCfBlocked: {
    en: 'Genius blocked automated fetch with Cloudflare. Confirm captcha below or paste an LRCLIB / .lrc / .txt link.',
    ru: 'Genius защищён капчей Cloudflare. Подтвердите капчу ниже или вставьте ссылку LRCLIB / .lrc / .txt.'
  },
  lyricsVerifyGenius: {
    en: 'Confirm Genius captcha',
    ru: 'Пройти капчу Genius'
  },
  lyricsVerifyingGenius: {
    en: 'Waiting for captcha…',
    ru: 'Ожидание капчи…'
  },
  lyricsUrlFailed: {
    en: 'Could not load lyrics from that URL.',
    ru: 'Не удалось загрузить текст по этой ссылке.'
  },
  // hotkeys (settings)
  hotkeys: { en: 'Hotkeys', ru: 'Горячие клавиши' },
  hotkeysSub: {
    en: 'Bind keys or mouse buttons to actions. Keyboard combos work globally, even when the window is in the background.',
    ru: 'Назначьте клавиши или кнопки мыши на действия. Клавишные комбинации работают глобально, даже когда окно свёрнуто.'
  },
  addHotkey: { en: 'Add hotkey', ru: 'Добавить' },
  noHotkeys: { en: 'No hotkeys yet — tap “+” to add one.', ru: 'Пока нет горячих клавиш — нажмите «+».' },
  pickAction: { en: 'Choose an action', ru: 'Выберите действие' },
  searchAction: { en: 'Search actions…', ru: 'Поиск действий…' },
  pressKeyPrompt: {
    en: 'Press a key or mouse button…',
    ru: 'Нажмите клавишу или кнопку мыши…'
  },
  pressKeyCancel: { en: 'Esc to cancel', ru: 'Esc — отмена' },
  hotkeyReassigned: { en: 'Reassigned from', ru: 'Перенесено с' },
  hotkeyGlobalWarn: {
    en: 'No modifier — this bind works only while the app is focused (add Ctrl/Alt/Shift to make it work globally in the background).',
    ru: 'Без модификатора — работает только когда приложение в фокусе (добавьте Ctrl/Alt/Shift, чтобы работало глобально в фоне).'
  },
  // hotkey categories
  hkCatPlayback: { en: 'Playback', ru: 'Воспроизведение' },
  hkCatSeekVol: { en: 'Seek & volume', ru: 'Перемотка и громкость' },
  hkCatLibrary: { en: 'Library', ru: 'Библиотека' },
  hkCatPanels: { en: 'Panels & views', ru: 'Панели и виды' },
  hkCatNav: { en: 'Navigation', ru: 'Навигация' },
  // hotkey action labels
  hkTogglePlay: { en: 'Play / pause', ru: 'Плей / пауза' },
  hkNext: { en: 'Next track', ru: 'Следующий трек' },
  hkPrev: { en: 'Previous track', ru: 'Предыдущий трек' },
  hkShuffle: { en: 'Toggle shuffle', ru: 'Перемешивание' },
  hkRepeat: { en: 'Cycle repeat', ru: 'Режим повтора' },
  hkAutopilot: { en: 'Toggle autopilot', ru: 'Автопилот' },
  hkSeekBack: { en: 'Seek back 5s', ru: 'Назад на 5с' },
  hkSeekFwd: { en: 'Seek forward 5s', ru: 'Вперёд на 5с' },
  hkVolUp: { en: 'Volume up', ru: 'Громче' },
  hkVolDown: { en: 'Volume down', ru: 'Тише' },
  hkMute: { en: 'Mute / unmute', ru: 'Звук вкл/выкл' },
  hkLike: { en: 'Like current track', ru: 'Лайкнуть трек' },
  hkLyrics: { en: 'Fullscreen / lyrics', ru: 'Полный экран / текст' },
  hkRightPanel: { en: 'Toggle right panel', ru: 'Правая панель' },
  hkSidebar: { en: 'Toggle sidebar', ru: 'Боковая панель' },
  hkSettings: { en: 'Toggle settings', ru: 'Настройки' },
  hkEqualizer: { en: 'Toggle equalizer', ru: 'Эквалайзер' },
  hkGoHome: { en: 'Go to Home', ru: 'На главную' },
  hkGoExplore: { en: 'Go to Explore', ru: 'К поиску' },
  hkGoLikes: { en: 'Go to Likes', ru: 'К любимому' },
  hkGoRecent: { en: 'Go to Recently played', ru: 'К недавнему' },
  // library hub
  libEyebrow: { en: 'Your Collection', ru: 'Ваша медиатека' },
  libSubtitle: {
    en: 'Unified favorites, playlists, and downloads organized cleanly by music service.',
    ru: 'Любимые треки, плейлисты и офлайн-файлы с разделением по музыкальным сервисам.'
  },
  libSearchPlaceholder: {
    en: 'Filter tracks & playlists across your library…',
    ru: 'Поиск треков и плейлистов по всей библиотеке…'
  },
  libServicesTitle: { en: 'Services & Folders', ru: 'Разделы по сервисам' },
  libServicesSub: {
    en: 'Likes stay synced in shared Favorites and automatically split by provider here.',
    ru: 'Лайки попадают в общее «Любимое» и автоматически разделяются здесь по своим сервисам.'
  },
  libBackToAll: { en: 'All Library', ru: 'Вся библиотека' },
  libLikesFrom: { en: 'Likes from', ru: 'Лайки из' },
  libPlaylistsFrom: { en: 'Playlists from', ru: 'Плейлисты из' },
  libOfflineFrom: { en: 'Downloads from', ru: 'Скачанное из' },
  libLocalFolderDesc: { en: 'Audio files from your disk folders', ru: 'Локальные аудиофайлы на диске' },
  libYandexGenitive: { en: 'Yandex Music', ru: 'Яндекс Музыки' },
  libYoutubeGenitive: { en: 'YouTube Music', ru: 'YouTube Music' },
  libSoundcloudGenitive: { en: 'SoundCloud', ru: 'SoundCloud' },
  libSpotifyGenitive: { en: 'Spotify', ru: 'Spotify' },
  libLocalGenitive: { en: 'Local Files', ru: 'Локальной медиатеки' },
  libImportLikes: { en: 'Import likes', ru: 'Импорт лайков' },
  libImporting: { en: 'Importing…', ru: 'Импорт…' },
  libImportedCount: { en: 'Added {n}', ru: 'Добавлено: {n}' },
  libImportedUpToDate: { en: 'Up to date', ru: 'Уже актуально' },
  libConnect: { en: 'Connect', ru: 'Подключить' },
  libConnected: { en: 'Connected', ru: 'Подключён' },
  libReadyNoLogin: { en: 'Ready without login', ru: 'Готово без входа' },
  libNotConnected: { en: 'Not connected', ru: 'Не подключён' },
  libSoon: { en: 'Soon', ru: 'Скоро' },
  libSpotifyPlaceholderDesc: {
    en: 'Spotify background player & collection import will arrive in a future update.',
    ru: 'Интеграция Spotify (лайки, плейлисты и фоновый плеер) появится в ближайшем обновлении.'
  },
  libSpotifyComingSoonNotice: {
    en: 'Spotify integration is planned as a future provider — folders are reserved here.',
    ru: 'Поддержка Spotify запланирована далее — папки и кнопки уже подготовлены.'
  },
  libSavePlaylistToLib: { en: 'Save to playlists', ru: 'Сохранить в плейлисты' },
  libSavedToPlaylists: { en: 'Saved to Library', ru: 'Сохранено в библиотеку' },
  libAllServices: { en: 'All services', ru: 'Все сервисы' },
  libMixed: { en: 'Mixed', ru: 'Смешанный' },
  libPlaylistsCount: { en: 'playlists', ru: 'плейлистов' },
  libNoMatchingPlaylists: {
    en: 'No playlists in this section yet. Create one or save any playlist from a service.',
    ru: 'В этом разделе пока нет плейлистов. Создайте новый или сохраните плейлист из сервиса.'
  },
  libNoMatchingTracks: {
    en: 'No tracks in this folder yet.',
    ru: 'В этой папке пока нет треков.'
  },
  spAccount: { en: 'Spotify account', ru: 'Аккаунт Spotify' },
  signInSp: { en: 'Sign in with Spotify', ru: 'Войти через Spotify' },
  spHint: {
    en: 'Sign in for likes import, library sync, and Spotify audio playback.',
    ru: 'Вход открывает импорт лайков, синхронизацию коллекции и воспроизведение аудиопотока Spotify.'
  },
  unavailHeader: {
    en: 'Track unavailable on platform — choose replacement',
    ru: 'Трек удалён или недоступен — выберите замену'
  },
  altLinkedHeader: {
    en: 'Linked replacement source',
    ru: 'Источник трека настроен'
  },
  altYandexPreviewWarn: {
    en: 'Yandex Music is not signed in — tracks may play as 30s previews.',
    ru: 'Вы не вошли в Яндекс Музыку — без входа доступны только 30-секундные превью.'
  },
  altSearchPlaceholder: {
    en: 'Track title and artist…',
    ru: 'Название трека и автор…'
  },
  altReset: { en: 'Reset link', ru: 'Сбросить' },
  altNoResults: {
    en: 'Nothing found on this service — try editing the query or another platform.',
    ru: 'На этой площадке ничего не найдено — попробуйте изменить запрос или выбрать другой сервис.'
  },
  altChooseBtn: { en: 'Link', ru: 'Выбрать' },
  altLinkedBtn: { en: 'Linked', ru: 'Выбрано' },
  altChooseAndSave: { en: 'Save replacement source', ru: 'Сохранить источник для этого трека' },
  altChooseAndPlay: { en: 'Save replacement and play now', ru: 'Сохранить и включить сразу' },
  altFindSource: { en: 'Find on another service', ru: 'Найти на другой площадке' },
  altChangeSource: { en: 'Change linked source', ru: 'Настроить источник' },
  searchBtn: { en: 'Search', ru: 'Найти' },
  spStreamSourceTitle: { en: 'Spotify audio stream source', ru: 'Источник аудиопотока Spotify' },
  spStreamSourceSub: {
    en: 'Play exact artist + title matches from other services (without VPN). Falls back to Spotify for exclusive tracks.',
    ru: 'Воспроизводить точные совпадения (автор + название) через другие площадки (без VPN), иначе через Spotify.'
  },
  spStreamAuto: { en: 'Auto', ru: 'Авто' },
  spStreamYm: { en: 'Yandex', ru: 'Яндекс' },
  spConvertTitle: { en: 'Convert Spotify tracks', ru: 'Конвертация треков Spotify' },
  spConvertSub: {
    en: 'Automatically link Spotify tracks to another service (and optionally cache offline). Tracks keep their Spotify metadata, cover and likes.',
    ru: 'Автоматически привязывает треки Spotify к другой площадке (и по желанию скачивает в офлайн). Треки остаются со Spotify-карточкой, обложкой и лайками.'
  },
  spConvertScope: { en: 'Source collection', ru: 'Какие треки' },
  spConvertLikes: { en: 'Spotify likes', ru: 'Любимые Spotify' },
  spConvertLoadPlaylists: { en: 'Load Spotify playlists', ru: 'Загрузить плейлисты Spotify' },
  spConvertLoadingPlaylists: { en: 'Loading…', ru: 'Загрузка…' },
  spConvertTarget: { en: 'Target platform', ru: 'Целевая площадка' },
  spConvertMode: { en: 'Mode', ru: 'Режим' },
  spConvertModeLink: { en: 'Link source only', ru: 'Только привязать' },
  spConvertModeOffline: { en: 'Link + Offline', ru: 'Привязать + офлайн' },
  spConvertSkipLinked: {
    en: 'Skip tracks that already have a linked source',
    ru: 'Пропускать уже привязанные треки'
  },
  spConvertCreatePlaylist: {
    en: 'Create a separate playlist with converted tracks',
    ru: 'Создать отдельный плейлист со сконвертированными треками'
  },
  spConvertPlaylistPlaceholder: { en: 'Converted Spotify', ru: 'Spotify (конверт.)' },
  spConvertStart: { en: 'Start conversion', ru: 'Запустить конвертацию' },
  spConvertStop: { en: 'Stop', ru: 'Остановить' },
  spConvertNoTracks: {
    en: 'No Spotify tracks in the selected collection.',
    ru: 'В выбранной коллекции нет треков Spotify.'
  },
  spConvertProgress: {
    en: 'Processed {done}/{total} · Linked: {linked} · Offline: {dl} · Skipped: {skipped}',
    ru: 'Обработано {done}/{total} · Привязано: {linked} · Офлайн: {dl} · Пропущено: {skipped}'
  },
  spConvertPlaylistCreated: {
    en: 'Playlist created',
    ru: 'Создан плейлист'
  },
  spConvertOpenPlaylist: { en: 'Open', ru: 'Открыть' },
  spConvertSkippedTitle: {
    en: 'Could not auto-match {n} track(s) — find manually:',
    ru: 'Не удалось автоматически найти {n} трек(ов) — можно привязать вручную:'
  },
  spConvertFindManual: { en: 'Find manually', ru: 'Найти вручную' },
  spImportLinkTitle: {
    en: 'Import public Spotify playlist by link',
    ru: 'Импорт публичного плейлиста Spotify по ссылке'
  },
  spImportLinkSub: {
    en: 'Paste a Spotify playlist URL (open.spotify.com/playlist/...) to copy its name, cover and tracks into Latency for conversion.',
    ru: 'Вставьте ссылку на публичный плейлист Spotify — он сохранится с тем же названием, обложкой и треками, и его сразу можно будет конвертировать.'
  },
  spImportLinkBtn: { en: 'Import by link', ru: 'По ссылке' },
  spImportLinkPlaceholder: {
    en: 'https://open.spotify.com/playlist/...',
    ru: 'https://open.spotify.com/playlist/...'
  },
  spImportBtn: { en: 'Import', ru: 'Импортировать' },
  spImportLinkErr: {
    en: 'Could not load this playlist (check link or make sure it is public).',
    ru: 'Не удалось загрузить плейлист (проверьте ссылку и что плейлист публичный).'
  },
  spImportLinkOk: {
    en: 'Imported «{name}» ({n} tracks)',
    ru: 'Импортирован «{name}» ({n} треков)'
  },
  spLinksManageTitle: {
    en: 'Linked source bindings ({n})',
    ru: 'Привязки к площадкам ({n})'
  },
  spClearScopeLinks: {
    en: 'Unlink in selected ({n})',
    ru: 'Снять привязки в выбранном ({n})'
  },
  spClearAllLinks: {
    en: 'Clear all bindings ({n})',
    ru: 'Очистить все привязки ({n})'
  },
  spClearAllConfirm: {
    en: 'Confirm clear all ({n})',
    ru: 'Подтвердить очистку всех ({n})'
  },
  spShowLinkedTracks: {
    en: 'Select tracks ({n})',
    ru: 'Выбрать треки ({n})'
  },
  spHideLinkedTracks: { en: 'Hide list', ru: 'Скрыть список' },
  spUnlinkSelected: {
    en: 'Unlink selected ({n})',
    ru: 'Отвязать выбранные ({n})'
  },
  spUnlinkOne: { en: 'Unlink', ru: 'Отвязать' },
  speedHint: {
    en: 'Playback speed (LMB: +0.05 · RMB: -0.05 · MMB: 1.00)',
    ru: 'Скорость (ЛКМ: +0.05 · ПКМ: -0.05 · СКМ: 1.00)'
  },
  speedTouchHint: {
    en: 'Playback speed (tap to adjust)',
    ru: 'Скорость воспроизведения (нажмите для настройки)'
  },
  speedResetHint: {
    en: 'Reset speed to 1.00',
    ru: 'Сбросить скорость на 1.00'
  },
  pasteTokenSp: { en: 'Spotify session cookie', ru: 'Токен сессии Spotify' },
  spTokenHint: {
    en: 'Paste your sp_dc cookie from open.spotify.com (DevTools → Application → Cookies → sp_dc).',
    ru: 'Вставьте значение cookie sp_dc с сайта open.spotify.com (DevTools → Application → Cookies → sp_dc).'
  },
  smartRoutingTitle: { en: 'Smart traffic routing', ru: 'Умная маршрутизация трафика' },
  yandexDirectTitle: {
    en: 'Bypass proxy for Yandex Music (direct IP)',
    ru: 'Обход прокси-VPN для Яндекс Музыки (напрямую)'
  },
  yandexDirectSub: {
    en: 'Automatically bypasses system/app HTTP or SOCKS5 proxies for all Yandex domains so Spotify/SC/YT go through VPN while Yandex connects with your clean direct IP.',
    ru: 'Автоматически пускает домены Яндекса мимо системного или встроенного прокси — Spotify/SC/YouTube идут через VPN, а Яндекс открывается напрямую с чистого IP.'
  },
  foreignProxyTitle: {
    en: 'Proxy for Spotify / SoundCloud / YouTube',
    ru: 'Локальный прокси для Spotify / SC / YouTube'
  },
  foreignProxySub: {
    en: 'Optional: turn off global TUN VPN and point only foreign services at a local proxy (e.g. socks5://127.0.0.1:10808 or http://127.0.0.1:2080) while Yandex stays direct.',
    ru: 'Опционально: выключите глобальный TUN VPN и укажите локальный прокси только для зарубежных сервисов (например socks5://127.0.0.1:10808) — Яндекс останется напрямую.'
  },
  routingApply: { en: 'Apply', ru: 'Применить' },
  routingReset: { en: 'Reset', ru: 'Сбросить' },
  routingSaved: { en: 'Saved', ru: 'Применено' },
  routingTunNote: {
    en: 'Note: if your VPN uses a full system TUN tunnel (WireGuard / Amnezia / iOS / Android VPN), OS routing sends all sockets into the tunnel — add Yandex domains to your VPN app’s Split Tunneling (bypass/direct) list:',
    ru: 'Важно: если ваш VPN работает в режиме системного TUN-туннеля (WireGuard / Amnezia / iOS / Android VPN), ОС перехватывает весь трафик на уровне ядра — добавьте домены Яндекса в исключения (Split Tunneling) самого VPN:'
  },
  copyYandexDomains: { en: 'Copy Yandex domains', ru: 'Скопировать домены Яндекса' },
  copiedYandexDomains: { en: 'Copied!', ru: 'Скопировано!' }
}

export function t(key: string, lang: Lang): string {
  const e = dict[key]
  return e ? e[lang] : key
}

export function useT(): (key: string) => string {
  const lang = usePlayer((s) => s.lang)
  return (key: string) => t(key, lang)
}
