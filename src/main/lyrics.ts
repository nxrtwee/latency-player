import { promises as fs } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import { BrowserWindow, app, net, session } from 'electron'
import { foreignFetch as fetch } from './routing'

// Lyrics come from LRCLIB (lrclib.net) — free, no key, and crucially returns
// time-synced LRC when available, so we don't have to do forced alignment.

const UA = 'latency-player/0.1 (https://github.com/latency-player)'
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const API = 'https://lrclib.net/api'
const GENIUS_PARTITION = 'persist:genius'

function getGeniusSession() {
  return session.fromPartition(GENIUS_PARTITION)
}

let geniusWin: BrowserWindow | null = null
let geniusQuitting = false
let geniusQueue: Promise<unknown> = Promise.resolve()

function withGeniusWindow<T>(fn: (win: BrowserWindow) => Promise<T>): Promise<T> {
  const task = geniusQueue.then(async () => {
    const w = await getOrCreateGeniusWindow()
    return fn(w)
  })
  geniusQueue = task.catch(() => {})
  return task
}

async function getOrCreateGeniusWindow(): Promise<BrowserWindow> {
  if (geniusWin && !geniusWin.isDestroyed()) return geniusWin
  geniusWin = new BrowserWindow({
    width: 680,
    height: 760,
    show: false,
    autoHideMenuBar: true,
    title: 'Genius — подтвердите проверку Cloudflare',
    webPreferences: {
      partition: GENIUS_PARTITION,
      backgroundThrottling: false,
      nodeIntegration: false,
      contextIsolation: true
    }
  })
  geniusWin.webContents.setAudioMuted(true)
  geniusWin.on('close', (e) => {
    if (!geniusQuitting && geniusWin && !geniusWin.isDestroyed()) {
      e.preventDefault()
      geniusWin.hide()
    }
  })
  geniusWin.on('closed', () => {
    geniusWin = null
  })
  return geniusWin
}

const CF_REGEX =
  /один момент|just a moment|cloudflare|attention required|verify you are human|make sure you're a human|scrrrr|cf-mitigated/i

async function ensureGeniusOriginLoaded(w: BrowserWindow): Promise<void> {
  const cur = w.webContents.getURL()
  if (cur.startsWith('https://genius.com')) {
    const ok = await w.webContents
      .executeJavaScript('Boolean(document.body && document.readyState !== "loading")')
      .catch(() => false)
    if (ok) return
  }
  const domPromise = new Promise<void>((resolve) => {
    let done = false
    const fin = (): void => {
      if (done) return
      done = true
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(fin, 5000)
    w.webContents.once('dom-ready', fin)
  })
  void w.loadURL('https://genius.com/').catch(() => {})
  await domPromise
}

async function geniusSearchApiInPage(q: string): Promise<any | null> {
  return withGeniusWindow(async (w) => {
    await ensureGeniusOriginLoaded(w)
    const res = (await w.webContents
      .executeJavaScript(
        `(async () => {
          try {
            const r = await fetch('/api/search/multi?q=' + ${JSON.stringify(encodeURIComponent(q))});
            if (!r.ok) return { ok: false, status: r.status };
            return { ok: true, data: await r.json() };
          } catch {
            return { ok: false, status: 0 };
          }
        })()`
      )
      .catch(() => ({ ok: false, status: 0 }))) as { ok: boolean; status?: number; data?: any }
    if (res?.ok && res.data) return res.data
    return null
  })
}

let geniusChallengePromise: Promise<boolean> | null = null

/**
 * Show the persistent `persist:genius` window so the user can pass Cloudflare
 * human verification once. Uses the exact same live Chromium window used for
 * background Genius searches and lyrics extraction.
 */
export async function verifyGeniusChallenge(targetUrl?: string): Promise<boolean> {
  if (geniusChallengePromise) return geniusChallengePromise
  geniusChallengePromise = withGeniusWindow(async (w) => {
    const url =
      targetUrl && /^https?:\/\/([^/]*\.)?genius\.com\//i.test(targetUrl)
        ? targetUrl
        : 'https://genius.com/'
    w.show()
    w.focus()
    void w.loadURL(url).catch(() => {})

    return await new Promise<boolean>((resolve) => {
      let done = false
      let pollTimer: NodeJS.Timeout | null = null
      const finish = (ok: boolean): void => {
        if (done) return
        done = true
        if (pollTimer) clearInterval(pollTimer)
        if (!w.isDestroyed()) w.hide()
        resolve(ok)
      }

      const probe = async (): Promise<void> => {
        if (done || w.isDestroyed() || !w.isVisible()) {
          if (!done && (!w.isDestroyed() ? !w.isVisible() : true)) finish(false)
          return
        }
        try {
          const st = (await w.webContents.executeJavaScript(`
            (async () => {
              const title = document.title || '';
              const body = (document.body?.innerText || '').slice(0, 400);
              const cf = ${CF_REGEX.toString()}.test(title + ' ' + body);
              if (cf) return { ok: false };
              const hasLyrics = document.querySelectorAll('[data-lyrics-container="true"], [class*="Lyrics__Container"]').length > 0;
              if (hasLyrics) return { ok: true };
              const r = await fetch('/api/search/multi?q=test');
              return { ok: r.ok };
            })()
          `)) as { ok?: boolean }
          if (st?.ok) finish(true)
        } catch {
          /* page still navigating */
        }
      }

      pollTimer = setInterval(() => void probe(), 1100)
      const onHide = (): void => finish(false)
      w.once('hide', onHide)
      w.once('closed', onHide)
      setTimeout(() => finish(false), 150000)
    })
  }).finally(() => {
    geniusChallengePromise = null
  })
  return geniusChallengePromise
}

export function dispose(): void {
  geniusQuitting = true
  if (geniusWin && !geniusWin.isDestroyed()) {
    geniusWin.destroy()
    geniusWin = null
  }
}

/** fetch with a hard timeout so a slow lyrics source can't hang the request. */
async function fetchT(url: string, ms: number, headers: Record<string, string>): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { headers, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

export interface LyricsResult {
  source: 'lrclib' | 'genius' | 'lyricsovh' | 'manual' | 'url'
  synced: boolean
  /** true when the synced timing was created by the user (protected from auto-sync) */
  manual?: boolean
  /** Parsed synced lines (empty when only plain text is available). */
  lines: { timeSec: number; text: string }[]
  plain: string | null
  trackName?: string
  artistName?: string
}

const cacheDir = (): string => join(app.getPath('userData'), 'lyrics')

let ready = false
async function ensureDir(): Promise<void> {
  if (ready) return
  await fs.mkdir(cacheDir(), { recursive: true })
  ready = true
}

function cacheKey(title: string, artist: string, durationSec?: number): string {
  const dur = durationSec ? Math.round(durationSec) : 0
  return createHash('sha1').update(`${title}|${artist}|${dur}`.toLowerCase()).digest('hex')
}

/** Build an LRC string from synced lines (for export/storage). */
function linesToLrc(lines: { timeSec: number; text: string }[]): string {
  return lines
    .map((l) => {
      const m = Math.floor(l.timeSec / 60)
      const s = Math.floor(l.timeSec % 60)
      const cs = Math.round((l.timeSec - Math.floor(l.timeSec)) * 100)
      const stamp = `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`
      return `${stamp}${l.text}`
    })
    .join('\n')
}

/** Parse an LRC string into sorted {timeSec, text} lines. */
function parseLrc(lrc: string): { timeSec: number; text: string }[] {
  const out: { timeSec: number; text: string }[] = []
  for (const raw of lrc.split('\n')) {
    // a line may carry multiple timestamps: [00:12.34][01:02.00] text
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)]
    if (stamps.length === 0) continue
    const text = raw.replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim()
    for (const m of stamps) {
      const min = Number(m[1])
      const sec = Number(m[2])
      const frac = m[3] ? Number(`0.${m[3]}`) : 0
      out.push({ timeSec: min * 60 + sec + frac, text })
    }
  }
  out.sort((a, b) => a.timeSec - b.timeSec)
  return out
}

export interface LyricsCandidate {
  id: number
  source?: 'lrclib' | 'genius' | 'lyricsovh'
  url?: string
  trackName: string
  artistName: string
  albumName?: string
  duration?: number
  synced: boolean
  plain: boolean
  score: number
  syncedLyrics?: string | null
  plainLyrics?: string | null
}

export interface SearchCandidatesResult {
  candidates: LyricsCandidate[]
  isFallbackTitleOnly: boolean
}

interface LrclibItem {
  id?: number
  trackName?: string
  artistName?: string
  albumName?: string
  duration?: number
  syncedLyrics?: string | null
  plainLyrics?: string | null
}

function toResult(item: LrclibItem): LyricsResult {
  const synced = !!item.syncedLyrics
  return {
    source: 'lrclib',
    synced,
    lines: synced ? parseLrc(item.syncedLyrics as string) : [],
    plain: item.plainLyrics || null,
    trackName: item.trackName,
    artistName: item.artistName
  }
}

async function readCache(key: string): Promise<LyricsResult | null> {
  try {
    const raw = await fs.readFile(join(cacheDir(), `${key}.json`), 'utf-8')
    return JSON.parse(raw) as LyricsResult
  } catch {
    return null
  }
}

async function writeCache(key: string, result: LyricsResult): Promise<void> {
  try {
    await ensureDir()
    await fs.writeFile(join(cacheDir(), `${key}.json`), JSON.stringify(result), 'utf-8')
  } catch {
    /* best-effort */
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
}

/** Extract the inner HTML of each Genius data-lyrics-container, handling nested divs. */
function extractContainers(html: string): string[] {
  const out: string[] = []
  const open = /<div[^>]+data-lyrics-container="true"[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = open.exec(html))) {
    let depth = 1
    const tag = /<\/?div[^>]*>/g
    tag.lastIndex = m.index + m[0].length
    let t: RegExpExecArray | null
    let end = html.length
    while ((t = tag.exec(html))) {
      if (t[0].startsWith('</')) {
        depth--
        if (depth === 0) {
          end = t.index
          break
        }
      } else depth++
    }
    out.push(html.slice(m.index + m[0].length, end))
  }
  return out
}

/** Normalize to lowercase alphanumeric letters & digits for letter-by-letter matching. */
export function normalizeLetters(s: string): string {
  return (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Split a joined artist string (e.g. "Artist A, Artist B feat. C") into
 * distinct individual artist names, preserving order and deduping.
 */
export function splitArtists(raw: string): string[] {
  if (!raw) return []
  const normalized = raw
    .replace(/\s+(?:feat\.?|ft\.?|featuring|with|prod\.?\s*by)\s*:?\s*/gi, ',')
    .replace(/\s+[x×]\s+/gi, ',')
    .replace(/[,&/|;]+/g, ',')
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of normalized.split(',')) {
    const t = part.trim()
    if (!t) continue
    const k = normalizeLetters(t)
    if (k && !seen.has(k)) {
      seen.add(k)
      out.push(t)
    }
  }
  return out
}

function dedupeArtistList(list: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const t = item.trim()
    if (!t) continue
    const k = normalizeLetters(t)
    if (k && !seen.has(k)) {
      seen.add(k)
      out.push(t)
    }
  }
  return out
}

/**
 * Clean a track title by separating core title from bracketed metadata
 * and extracting featured artist names (e.g. "Song (feat: Artist B)").
 */
export function cleanTitle(rawTitle: string): { coreTitle: string; featArtists: string[] } {
  let title = (rawTitle || '').trim()
  const featArtists: string[] = []

  // Check brackets: (feat: ...), [ft. ...], {with ...}
  const bracketRegex = /[\(\[\{]([^\)\]\}]+)[\)\]\}]/g
  let m: RegExpExecArray | null
  while ((m = bracketRegex.exec(title)) !== null) {
    const inside = m[1]
    const featMatch = inside.match(/(?:feat\.?|ft\.?|featuring|with|prod\.?\s*by)\s*:?\s*(.+)/i)
    if (featMatch && featMatch[1]) {
      const parts = featMatch[1].split(/[,&/|]/).map((x) => x.trim()).filter(Boolean)
      featArtists.push(...parts)
    }
  }

  // Check unparenthesized trailing feat: Song feat. Artist B
  const trailingFeat = title.match(/\s+(?:feat\.?|ft\.?|featuring|with)\s+:?\s*(.+)$/i)
  if (trailingFeat && trailingFeat[1]) {
    const parts = trailingFeat[1]
      .replace(/[\(\[\{\)\]\}]/g, '')
      .split(/[,&/|]/)
      .map((x) => x.trim())
      .filter(Boolean)
    featArtists.push(...parts)
  }

  // Completely strip all square brackets [ ] and all text inside them (e.g. [FREE DL], [Remaster], [Official Video])
  const withoutSquare = title.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()
  if (withoutSquare) {
    title = withoutSquare
  } else {
    // If the entire title was enclosed in square brackets, strip just the brackets
    title = title.replace(/[\[\]]/g, ' ').replace(/\s+/g, ' ').trim()
  }

  // Strip metadata round/curly brackets: (feat...), (prod...), (remix...), (official video...), etc.
  title = title
    .replace(
      /[\(\{](?:feat\.?|ft\.?|featuring|with|prod\.?\s*by|remix|official|audio|video|lyrics|explicit|deluxe|bonus|version|edit|mono|stereo|live|acoustic|instrumental)[^\)\}]+[\)\}]/gi,
      ' '
    )
    .replace(/\s+(?:feat\.?|ft\.?|featuring|with)\s+:?\s*.+$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!title) {
    title = rawTitle.replace(/\[[^\]]*\]/g, '').replace(/[\(\[\{\)\]\}]/g, '').trim() || rawTitle.trim()
  }

  return { coreTitle: title, featArtists }
}

/** Bigram Dice coefficient for character sequence similarity (0..1). */
function bigramDice(a: string, b: string): number {
  if (a === b) return 1
  if (!a || !b) return 0
  if (a.length === 1 && b.length === 1) return a === b ? 1 : 0
  if (a.length < 2 || b.length < 2) return a.includes(b) || b.includes(a) ? 0.8 : 0

  const bigramsA = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2)
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1)
  }
  let intersection = 0
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2)
    const count = bigramsA.get(bg) || 0
    if (count > 0) {
      bigramsA.set(bg, count - 1)
      intersection++
    }
  }
  return (2 * intersection) / (a.length - 1 + b.length - 1)
}

/** Compare two strings based on normalized letters and character sequence similarity. */
export function letterSimilarity(rawA: string, rawB: string): number {
  // Strip square brackets and any text inside them before comparing letters:
  const aClean = (rawA || '').replace(/\[[^\]]*\]/g, ' ').replace(/[\[\]]/g, ' ')
  const bClean = (rawB || '').replace(/\[[^\]]*\]/g, ' ').replace(/[\[\]]/g, ' ')
  const normA = normalizeLetters(aClean.trim() || rawA)
  const normB = normalizeLetters(bClean.trim() || rawB)
  if (!normA || !normB) return 0
  if (normA === normB) return 1

  // If one is substring of the other (e.g. FE!N inside FE!N (Remix))
  if (normA.length >= 3 && normB.length >= 3) {
    if (normA.includes(normB) || normB.includes(normA)) {
      const minLen = Math.min(normA.length, normB.length)
      const maxLen = Math.max(normA.length, normB.length)
      return Math.max(0.75, minLen / maxLen)
    }
  }
  return bigramDice(normA, normB)
}

/** Strip artist prefix/suffix from a title if formatted as "Artist - Title" or "Title - Artist". */
export function stripArtistFromTitle(title: string, artist: string): string {
  let res = (title || '').trim()
  if (!artist) return res
  const normArtist = normalizeLetters(artist)
  if (!normArtist) return res

  const splitDash = res.split(/\s+[-—–]\s+/)
  if (splitDash.length >= 2) {
    if (normalizeLetters(splitDash[0]) === normArtist) {
      return splitDash.slice(1).join(' - ').trim()
    }
    if (normalizeLetters(splitDash[splitDash.length - 1]) === normArtist) {
      return splitDash.slice(0, -1).join(' - ').trim()
    }
  }
  return res
}

export interface MatchEvaluation {
  score: number
  titleScore: number
  artistScore: number
  artistMatched: boolean
}

function singleArtistSimilarity(a: string, b: string): number {
  const normA = normalizeLetters(a)
  const normB = normalizeLetters(b)
  if (!normA || !normB) return 0
  if (normA === normB) return 1
  if (normA.length >= 3 && normB.length >= 3) {
    if (normA.includes(normB) || normB.includes(normA)) {
      const minLen = Math.min(normA.length, normB.length)
      const maxLen = Math.max(normA.length, normB.length)
      return Math.max(0.85, minLen / maxLen)
    }
  }
  return bigramDice(normA, normB)
}

/**
 * Evaluate title + artist match. Requires both strong title similarity AND
 * at least one matching artist (when targetArtist is known) so unrelated
 * covers/tracks sharing only a title never pass.
 */
export function evaluateMatch(
  targetTitle: string,
  targetArtist: string,
  candTitle: string,
  candArtist: string,
  targetDuration?: number,
  candDuration?: number
): MatchEvaluation {
  const strippedCandTitle = stripArtistFromTitle(candTitle, candArtist || targetArtist)
  const cleaned = cleanTitle(targetTitle)
  const candCleaned = cleanTitle(strippedCandTitle)

  const titleScoreCore = letterSimilarity(cleaned.coreTitle, candCleaned.coreTitle)
  const titleScoreRaw = letterSimilarity(targetTitle, candTitle)
  const titleScoreStripped = letterSimilarity(cleaned.coreTitle, strippedCandTitle)
  const titleScore = Math.max(titleScoreCore, titleScoreRaw, titleScoreStripped)

  const targetArtists = dedupeArtistList([...splitArtists(targetArtist), ...cleaned.featArtists])
  const candArtists = dedupeArtistList([...splitArtists(candArtist), ...candCleaned.featArtists])

  let artistScore = 0
  let artistMatched = false
  if (targetArtists.length === 0) {
    artistScore = 0.8
    artistMatched = true
  } else if (candArtists.length > 0) {
    let matchedCount = 0
    let bestSim = 0
    for (const tA of targetArtists) {
      let bestForTarget = 0
      for (const cA of candArtists) {
        const sim = singleArtistSimilarity(tA, cA)
        if (sim > bestForTarget) bestForTarget = sim
      }
      if (bestForTarget > bestSim) bestSim = bestForTarget
      if (bestForTarget >= 0.78) matchedCount++
    }
    if (matchedCount > 0) {
      artistMatched = true
      artistScore = Math.min(1, 0.86 + Math.min(matchedCount - 1, 2) * 0.07)
    } else {
      artistScore = bestSim * 0.5
    }
  }

  let durationBonus = 0
  if (targetDuration && candDuration && candDuration > 0) {
    const diff = Math.abs(targetDuration - candDuration)
    if (diff <= 3) durationBonus = 0.05
    else if (diff <= 8) durationBonus = 0.02
    else if (diff > 45) durationBonus = -0.15
  }

  const score = Math.min(1, Math.max(0, titleScore * 0.62 + artistScore * 0.38 + durationBonus))
  return { score, titleScore, artistScore, artistMatched }
}

/**
 * Match score (0..1) between target song and a candidate:
 * analyzes core title vs candidate title, at-least-one artist match across
 * split artists + featured artists, and duration when available.
 */
export function computeLetterMatchScore(
  targetTitle: string,
  targetArtist: string,
  candTitle: string,
  candArtist: string,
  targetDuration?: number,
  candDuration?: number
): number {
  return evaluateMatch(targetTitle, targetArtist, candTitle, candArtist, targetDuration, candDuration)
    .score
}

/** Normalize a title/artist for fuzzy matching: lowercase, drop feat/brackets/punct. */
function normMatch(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\bfeat\.?\b|\bft\.?\b|\bprod\.?\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}
function tokenSet(s: string): Set<string> {
  return new Set(normMatch(s).split(' ').filter((w) => w.length > 1))
}
/** Fraction of `need` tokens that appear in `have` (0..1). */
function tokenOverlap(need: Set<string>, have: Set<string>): number {
  if (need.size === 0) return 0
  let hit = 0
  for (const w of need) if (have.has(w)) hit++
  return hit / need.size
}

/** LRCLIB fetch with a sane timeout and one retry on network failure/timeout. */
async function lrclibFetch(url: string): Promise<Response | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetchT(url, 6000, { 'User-Agent': UA })
    } catch {
      if (attempt === 1) return null
    }
  }
  return null
}

function hashCandidateId(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return -((h >>> 0) || 1)
}

/** Scrape plain lyrics from a Genius song URL using the background Genius BrowserWindow. */
async function scrapeGeniusPageDetailed(
  url: string
): Promise<{ text: string | null; blocked: boolean }> {
  try {
    return await withGeniusWindow(async (w) => {
      void w.loadURL(url).catch(() => {})
      let sawCf = false
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 400))
        if (w.isDestroyed()) return { text: null, blocked: false }
        const st = (await w.webContents
          .executeJavaScript(
            `(() => {
              const title = document.title || '';
              const body = (document.body?.innerText || '').slice(0, 500);
              const cf = ${CF_REGEX.toString()}.test(title + ' ' + body);
              const els = [...document.querySelectorAll('[data-lyrics-container="true"], [class*="Lyrics__Container"]')];
              if (!els.length) return { ready: false, cf, rs: document.readyState };
              const parts = els.map(el => {
                const c = el.cloneNode(true);
                c.querySelectorAll('[data-exclude-from-selection="true"], [class*="LyricsHeader"]').forEach(n => n.remove());
                c.querySelectorAll('br').forEach(br => br.replaceWith('\\n'));
                return c.innerText || c.textContent || '';
              });
              const text = parts.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
              return { ready: true, cf: false, text };
            })()`
          )
          .catch(() => ({ ready: false, cf: false, rs: 'loading' }))) as {
          ready: boolean
          cf: boolean
          rs?: string
          text?: string
        }
        if (st.cf) sawCf = true
        if (st.ready && st.text) {
          const cleaned = st.text
            .replace(/You might also like/gi, '')
            .replace(/\d*\s*Embed\s*$/i, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
          return { text: cleaned.length > 20 ? cleaned : null, blocked: false }
        }
        if (st.rs === 'complete' && !st.cf && i > 6) break
      }
      return { text: null, blocked: sawCf }
    })
  } catch {
    return { text: null, blocked: false }
  }
}

async function scrapeGeniusPage(url: string): Promise<string | null> {
  const res = await scrapeGeniusPageDetailed(url)
  return res.text
}

/** Open unblocked fallback via api.lyrics.ovh (v1 + suggest). */
async function searchLyricsOvhCandidates(
  title: string,
  artist: string,
  isTitleOnlyFallback: boolean,
  durationSec?: number
): Promise<LyricsCandidate[]> {
  const clean = cleanTitle(title)
  const artists = splitArtists(artist)
  const out: LyricsCandidate[] = []
  const seen = new Set<string>()

  const pushCand = (
    candTitle: string,
    candArtist: string,
    candDuration?: number,
    plainText?: string
  ): void => {
    const key = `${candTitle.toLowerCase()}|${candArtist.toLowerCase()}`
    if (seen.has(key)) return
    let score: number
    if (isTitleOnlyFallback) {
      const tScore = letterSimilarity(clean.coreTitle, candTitle)
      if (tScore < 0.5) return
      score = tScore
    } else {
      const ev = evaluateMatch(title, artist, candTitle, candArtist, durationSec, candDuration)
      if (!ev.artistMatched || ev.titleScore < 0.52 || ev.score < 0.55) return
      score = ev.score
    }
    seen.add(key)
    out.push({
      id: hashCandidateId(`ovh:${key}`),
      source: 'lyricsovh',
      url: `https://api.lyrics.ovh/v1/${encodeURIComponent(candArtist)}/${encodeURIComponent(candTitle)}`,
      trackName: candTitle,
      artistName: candArtist,
      duration: candDuration,
      synced: false,
      plain: true,
      score: Math.round(score * 100) / 100,
      plainLyrics: plainText || null
    })
  }

  try {
    const tasks: Promise<void>[] = []
    // Direct /v1 lookup for primary split artists
    if (!isTitleOnlyFallback && artists.length > 0) {
      for (const a of artists.slice(0, 2)) {
        tasks.push(
          fetchT(
            `https://api.lyrics.ovh/v1/${encodeURIComponent(a)}/${encodeURIComponent(clean.coreTitle)}`,
            5000,
            { 'User-Agent': UA }
          )
            .then(async (r) => {
              if (!r.ok) return
              const d = (await r.json()) as { lyrics?: string }
              if (d?.lyrics && d.lyrics.trim().length > 20) {
                pushCand(clean.coreTitle, a, durationSec, d.lyrics.trim())
              }
            })
            .catch(() => {})
        )
      }
    }

    const q = isTitleOnlyFallback ? clean.coreTitle : `${clean.coreTitle} ${artists[0] || artist}`.trim()
    if (q) {
      tasks.push(
        fetchT(`https://api.lyrics.ovh/suggest/${encodeURIComponent(q)}`, 5000, {
          'User-Agent': UA
        })
          .then(async (r) => {
            if (!r.ok) return
            const d = (await r.json()) as {
              data?: Array<{
                title?: string
                duration?: number
                artist?: { name?: string }
                album?: { title?: string }
              }>
            }
            for (const item of (d?.data || []).slice(0, 8)) {
              if (!item.title || !item.artist?.name) continue
              pushCand(item.title, item.artist.name, item.duration)
            }
          })
          .catch(() => {})
      )
    }
    await Promise.all(tasks)
  } catch {
    /* best-effort */
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5)
}

/** Search Genius song hits and score them with the same title + artist rules. */
async function searchGeniusCandidates(
  title: string,
  artist: string,
  isTitleOnlyFallback: boolean,
  durationSec?: number
): Promise<LyricsCandidate[]> {
  try {
    const clean = cleanTitle(title)
    const artists = splitArtists(artist)
    const qArtist = artists[0] || artist
    const q = isTitleOnlyFallback ? clean.coreTitle : `${clean.coreTitle} ${qArtist}`.trim()
    if (!q) return []
    const sdata = (await geniusSearchApiInPage(q)) as {
      response?: {
        sections?: Array<{
          hits?: Array<{
            type?: string
            result?: {
              url?: string
              title?: string
              full_title?: string
              artist_names?: string
              primary_artist?: { name?: string }
            }
          }>
        }>
      }
    } | null
    if (!sdata) return []
    const out: LyricsCandidate[] = []
    const seenUrls = new Set<string>()
    for (const sec of sdata.response?.sections || []) {
      for (const hit of sec.hits || []) {
        const r = hit.result
        if (hit.type !== 'song' || !r?.url || seenUrls.has(r.url)) continue
        seenUrls.add(r.url)
        const candTitle = r.title || r.full_title || ''
        const candArtist = r.artist_names || r.primary_artist?.name || ''
        if (!candTitle) continue

        let score: number
        if (isTitleOnlyFallback) {
          const stripped = stripArtistFromTitle(candTitle, candArtist)
          const tScore = Math.max(
            letterSimilarity(clean.coreTitle, candTitle),
            letterSimilarity(clean.coreTitle, stripped)
          )
          if (tScore < 0.45) continue
          score = tScore
        } else {
          const ev = evaluateMatch(title, artist, candTitle, candArtist, durationSec)
          if (!ev.artistMatched || ev.titleScore < 0.52 || ev.score < 0.55) continue
          score = ev.score
        }

        out.push({
          id: hashCandidateId(r.url),
          source: 'genius',
          url: r.url,
          trackName: candTitle,
          artistName: candArtist,
          synced: false,
          plain: true,
          score: Math.round(score * 100) / 100
        })
      }
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 8)
  } catch {
    return []
  }
}

/** Fallback: scrape plain lyrics from Genius (no official lyrics API). */
async function geniusLyrics(title: string, artist: string): Promise<string | null> {
  const cands = await searchGeniusCandidates(title, artist, false)
  if (!cands.length || !cands[0].url) return null
  return scrapeGeniusPage(cands[0].url)
}

export interface LyricSearchHit {
  title: string
  artist: string
  thumbnail?: string
  /** the matched lyric line (when Genius matched on lyrics rather than title) */
  snippet?: string
  url: string
}

interface GeniusHit {
  type?: string
  result?: {
    title?: string
    full_title?: string
    url?: string
    song_art_image_thumbnail_url?: string
    header_image_thumbnail_url?: string
    primary_artist?: { name?: string }
  }
  highlights?: Array<{ property?: string; value?: string }>
}

/**
 * Pull the matched lyric line out of a Genius hit's highlights. The raw value is
 * a multi-line snippet around the match; we collapse it and keep it short.
 */
function extractHighlight(h: GeniusHit): string | undefined {
  const hl = h.highlights?.find((x) => x.value && x.value.trim().length > 0)
  if (!hl?.value) return undefined
  const clean = decodeEntities(hl.value).replace(/\s*\n\s*/g, ' / ').replace(/\s+/g, ' ').trim()
  return clean.length > 140 ? `${clean.slice(0, 138)}…` : clean
}

/**
 * Find songs by a remembered lyric line. Uses Genius's multi-search, which
 * matches against lyrics and returns the matching snippet in `highlights`.
 * Returns title/artist/cover plus the matched line so the user can confirm.
 *
 * NB: the multi endpoint rejects per_page > 5, so we don't set it — Genius
 * returns its own fixed set of hits per section.
 */
export async function searchByLyrics(query: string, limit = 14): Promise<LyricSearchHit[]> {
  const q = query.trim()
  if (q.length < 2) return []
  try {
    const data = (await geniusSearchApiInPage(q)) as {
      response?: { sections?: Array<{ type?: string; hits?: GeniusHit[] }> }
    } | null
    if (!data) return []
    const out: LyricSearchHit[] = []
    const seen = new Set<string>()
    // The 'lyric' section is the lyric-match section; 'top_hit' and 'song' also
    // carry song hits. Prefer lyric/top_hit first so snippet-bearing hits win.
    const sections = data.response?.sections || []
    const order = (s: { type?: string }): number =>
      s.type === 'lyric' ? 0 : s.type === 'top_hit' ? 1 : s.type === 'song' ? 2 : 9
    for (const sec of [...sections].sort((a, b) => order(a) - order(b))) {
      if (sec.type !== 'lyric' && sec.type !== 'top_hit' && sec.type !== 'song') continue
      for (const h of sec.hits || []) {
        if (h.type !== 'song') continue // skip artist/album hits in top_hit
        const r = h.result
        if (!r?.url || seen.has(r.url)) continue
        if (!r.title && !r.full_title) continue
        seen.add(r.url)
        out.push({
          title: r.title || r.full_title || 'Unknown',
          artist: r.primary_artist?.name || '',
          thumbnail: r.song_art_image_thumbnail_url || r.header_image_thumbnail_url,
          snippet: extractHighlight(h),
          url: r.url
        })
      }
    }
    return out.slice(0, limit)
  } catch {
    return []
  }
}

/** Delete all cached lyrics (manual syncs are kept — they use a .manual suffix). */
export async function clearCache(): Promise<void> {
  try {
    const dir = cacheDir()
    const files = await fs.readdir(dir)
    await Promise.all(
      files
        .filter((f) => f.endsWith('.json') && !f.endsWith('.manual.json'))
        .map((f) => fs.unlink(join(dir, f)).catch(() => {}))
    )
  } catch {
    /* nothing to clear */
  }
}

/**
 * Search lyrics candidates on LRCLIB and Genius using title + at-least-one-artist
 * matching. When `artist` is present and `allowTitleFallback` is false, unrelated
 * title-only matches are rejected so wrong lyrics aren't auto-applied.
 */
export async function searchLyricsCandidates(
  title: string,
  artist: string,
  durationSec?: number,
  allowTitleFallback = false
): Promise<SearchCandidatesResult> {
  const clean = cleanTitle(title)
  const coreTitle = clean.coreTitle
  const rawArtist = (artist || '').trim()
  const parsedArtists = splitArtists(rawArtist)
  const isTitleOnly = !rawArtist || parsedArtists.length === 0

  const candidatesMap = new Map<number, LyricsCandidate>()

  const addItems = (items: LrclibItem[], isTitleOnlyFallback = false) => {
    for (const it of items) {
      if (!it.id || candidatesMap.has(it.id)) continue
      if (!it.syncedLyrics && !it.plainLyrics) continue

      let score: number
      if (isTitleOnlyFallback) {
        const stripped = stripArtistFromTitle(it.trackName || '', it.artistName || '')
        const tScore = Math.max(
          letterSimilarity(coreTitle, it.trackName || ''),
          letterSimilarity(coreTitle, stripped)
        )
        if (tScore < 0.45) continue
        score = tScore
      } else {
        const ev = evaluateMatch(
          title,
          rawArtist,
          it.trackName || '',
          it.artistName || '',
          durationSec,
          it.duration
        )
        if (!ev.artistMatched || ev.titleScore < 0.52 || ev.score < 0.55) continue
        score = ev.score
      }

      candidatesMap.set(it.id, {
        id: it.id,
        source: 'lrclib',
        trackName: it.trackName || title,
        artistName: it.artistName || rawArtist,
        albumName: it.albumName,
        duration: it.duration,
        synced: !!it.syncedLyrics,
        plain: !!it.plainLyrics,
        score: Math.round(score * 100) / 100,
        syncedLyrics: it.syncedLyrics,
        plainLyrics: it.plainLyrics
      })
    }
  }

  const sortCandidates = (list: LyricsCandidate[]): LyricsCandidate[] =>
    list.sort((a, b) => {
      if (a.synced !== b.synced) return a.synced ? -1 : 1
      const aSrcBonus = a.source === 'genius' ? 0 : 0.06
      const bSrcBonus = b.source === 'genius' ? 0 : 0.06
      const diffScore = b.score + bSrcBonus - (a.score + aSrcBonus)
      if (Math.abs(diffScore) > 0.1) return diffScore
      if (durationSec && a.duration && b.duration) {
        const diffA = Math.abs(a.duration - durationSec)
        const diffB = Math.abs(b.duration - durationSec)
        if (Math.abs(diffA - diffB) > 3) return diffA - diffB
      }
      return b.score + bSrcBonus - (a.score + aSrcBonus)
    })

  if (!isTitleOnly) {
    // 1. First search pass: LRCLIB (using raw artist + individual split artists) + Genius in parallel
    const searchPromises: Promise<void>[] = []
    const artistQueries = dedupeArtistList([rawArtist, ...parsedArtists.slice(0, 2)])

    for (const aQuery of artistQueries) {
      // 1a. Exact /api/get
      const getParams = new URLSearchParams({ track_name: coreTitle, artist_name: aQuery })
      if (durationSec) getParams.set('duration', String(Math.round(durationSec)))
      searchPromises.push(
        lrclibFetch(`${API}/get?${getParams}`).then(async (res) => {
          if (res && res.status === 200) {
            try {
              const item = (await res.json()) as LrclibItem
              if (item && item.id) addItems([item], false)
            } catch {}
          }
        })
      )

      // 1b. Field search /api/search?track_name=...&artist_name=...
      const fieldParams = new URLSearchParams({ track_name: coreTitle, artist_name: aQuery })
      searchPromises.push(
        lrclibFetch(`${API}/search?${fieldParams}`).then(async (res) => {
          if (res && res.status === 200) {
            try {
              const items = (await res.json()) as LrclibItem[]
              if (Array.isArray(items)) addItems(items, false)
            } catch {}
          }
        })
      )
    }

    // 1c. Flexible search queries
    const queries = [
      `${coreTitle} ${parsedArtists[0] || rawArtist}`,
      `${coreTitle} ${rawArtist}`
    ]
    if (clean.featArtists.length > 0) {
      queries.push(`${coreTitle} ${parsedArtists[0] || rawArtist} ${clean.featArtists.join(' ')}`)
    }
    if (title.trim().toLowerCase() !== coreTitle.toLowerCase()) {
      queries.push(`${title.trim()} ${parsedArtists[0] || rawArtist}`)
    }

    const seenQueries = new Set<string>()
    for (const q of queries) {
      const trimmed = q.trim()
      if (!trimmed || seenQueries.has(trimmed.toLowerCase())) continue
      seenQueries.add(trimmed.toLowerCase())
      searchPromises.push(
        lrclibFetch(`${API}/search?q=${encodeURIComponent(trimmed)}`).then(async (res) => {
          if (res && res.status === 200) {
            try {
              const items = (await res.json()) as LrclibItem[]
              if (Array.isArray(items)) addItems(items, false)
            } catch {}
          }
        })
      )
    }

    let geniusCands: LyricsCandidate[] = []
    let ovhCands: LyricsCandidate[] = []
    searchPromises.push(
      searchGeniusCandidates(title, rawArtist, false, durationSec).then((res) => {
        geniusCands = res
      }),
      searchLyricsOvhCandidates(title, rawArtist, false, durationSec).then((res) => {
        ovhCands = res
      })
    )

    await Promise.all(searchPromises)

    const list = sortCandidates([...candidatesMap.values(), ...geniusCands, ...ovhCands])
    if (list.length > 0 || !allowTitleFallback) {
      const topGen = list.filter((c) => c.source === 'genius').slice(0, 4)
      const rest = list.filter((c) => c.source !== 'genius').slice(0, Math.max(0, 15 - topGen.length))
      return { candidates: sortCandidates([...rest, ...topGen]), isFallbackTitleOnly: false }
    }
  }

  // 2. Title-only search (only when artist is empty or caller explicitly asked for fallback)
  let geniusFallbackCands: LyricsCandidate[] = []
  let ovhFallbackCands: LyricsCandidate[] = []
  if (coreTitle.length >= 2) {
    await Promise.all([
      lrclibFetch(`${API}/search?q=${encodeURIComponent(coreTitle)}`).then(async (titleRes) => {
        if (titleRes && titleRes.status === 200) {
          try {
            const items = (await titleRes.json()) as LrclibItem[]
            if (Array.isArray(items)) addItems(items, true)
          } catch {}
        }
      }),
      searchGeniusCandidates(coreTitle, '', true, durationSec).then((res) => {
        geniusFallbackCands = res
      }),
      searchLyricsOvhCandidates(coreTitle, '', true, durationSec).then((res) => {
        ovhFallbackCands = res
      })
    ])
  }

  const fallbackList = sortCandidates([
    ...candidatesMap.values(),
    ...geniusFallbackCands,
    ...ovhFallbackCands
  ])
  return { candidates: fallbackList.slice(0, 15), isFallbackTitleOnly: true }
}

/** Save a chosen candidate (LRCLIB, Genius, or Lyrics.ovh) to cache and return as LyricsResult. */
export async function applyLyricsCandidate(
  title: string,
  artist: string,
  durationSec: number | undefined,
  cand: LyricsCandidate
): Promise<LyricsResult> {
  if (cand.source === 'genius' || cand.source === 'lyricsovh') {
    let plain = cand.plainLyrics || null
    if (!plain && cand.url) {
      if (cand.source === 'genius') {
        plain = await scrapeGeniusPage(cand.url)
      } else {
        try {
          const r = await fetchT(cand.url, 6000, { 'User-Agent': UA })
          if (r.ok) {
            const d = (await r.json()) as { lyrics?: string }
            if (d?.lyrics && d.lyrics.trim().length > 20) plain = d.lyrics.trim()
          }
        } catch {}
      }
    }
    const result: LyricsResult = {
      source: cand.source,
      synced: false,
      lines: [],
      plain,
      trackName: cand.trackName,
      artistName: cand.artistName
    }
    if (plain) {
      const key = cacheKey(title.trim(), (artist || '').trim(), durationSec)
      await writeCache(key, result)
    }
    return result
  }
  const synced = !!cand.syncedLyrics
  const result: LyricsResult = {
    source: 'lrclib',
    synced,
    lines: synced && cand.syncedLyrics ? parseLrc(cand.syncedLyrics) : [],
    plain: cand.plainLyrics || null,
    trackName: cand.trackName,
    artistName: cand.artistName
  }
  const key = cacheKey(title.trim(), (artist || '').trim(), durationSec)
  await writeCache(key, result)
  return result
}

/** Fetch lyrics directly from a user-supplied URL (LRCLIB, Genius, or raw .lrc/.txt). */
export async function applyLyricsFromUrl(
  title: string,
  artist: string,
  durationSec: number | undefined,
  rawUrl: string
): Promise<
  | { ok: true; result: LyricsResult }
  | { ok: false; reason: 'invalid_url' | 'cloudflare_blocked' | 'not_found' | 'fetch_failed' }
> {
  const input = (rawUrl || '').trim()
  if (!input) return { ok: false, reason: 'invalid_url' }

  // Allow bare numeric LRCLIB track IDs too
  const targetUrl = /^\d+$/.test(input) ? `${API}/get/${input}` : input
  let parsed: URL
  try {
    parsed = new URL(targetUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: 'invalid_url' }
    }
  } catch {
    return { ok: false, reason: 'invalid_url' }
  }

  const key = cacheKey(title.trim(), (artist || '').trim(), durationSec)

  // 1. LRCLIB URL or /api/get/<id>
  if (parsed.hostname.includes('lrclib.net')) {
    const idMatch = parsed.pathname.match(/\/(\d+)(?:\/|$)/)
    const apiUrl = parsed.pathname.startsWith('/api/')
      ? parsed.toString()
      : idMatch
        ? `${API}/get/${idMatch[1]}`
        : null
    if (!apiUrl) return { ok: false, reason: 'invalid_url' }
    try {
      const res = await lrclibFetch(apiUrl)
      if (!res || !res.ok) return { ok: false, reason: 'not_found' }
      const item = (await res.json()) as LrclibItem
      if (!item?.syncedLyrics && !item?.plainLyrics) return { ok: false, reason: 'not_found' }
      const result = toResult(item)
      await writeCache(key, result)
      return { ok: true, result }
    } catch {
      return { ok: false, reason: 'fetch_failed' }
    }
  }

  // 2. Genius URL
  if (parsed.hostname.includes('genius.com')) {
    const res = await scrapeGeniusPageDetailed(parsed.toString())
    if (res.blocked) return { ok: false, reason: 'cloudflare_blocked' }
    if (!res.text) return { ok: false, reason: 'not_found' }
    const result: LyricsResult = {
      source: 'genius',
      synced: false,
      lines: [],
      plain: res.text,
      trackName: title,
      artistName: artist
    }
    await writeCache(key, result)
    return { ok: true, result }
  }

  // 3. Direct .lrc / .txt / raw text URL
  try {
    const res = await net.fetch(parsed.toString(), { headers: { 'User-Agent': BROWSER_UA } })
    if (!res.ok) return { ok: false, reason: 'fetch_failed' }
    const text = (await res.text()).trim()
    if (!text || text.length < 10) return { ok: false, reason: 'not_found' }
    // Reject obvious HTML error pages
    if (/^\s*<!doctype\s+html/i.test(text) || /^\s*<html/i.test(text)) {
      return { ok: false, reason: 'not_found' }
    }
    const lines = parseLrc(text)
    const synced = lines.length >= 2
    const result: LyricsResult = {
      source: 'url',
      synced,
      lines: synced ? lines : [],
      plain: synced ? lines.map((l) => l.text).join('\n') : text,
      trackName: title,
      artistName: artist
    }
    await writeCache(key, result)
    return { ok: true, result }
  } catch {
    return { ok: false, reason: 'fetch_failed' }
  }
}

/**
 * Hit the network (LRCLIB priority -> Genius -> Lyrics.ovh fallback) and return the best
 * artist-matched result, preferring SYNCED. Does NOT touch the cache.
 */
async function fetchFromNetwork(
  cleanTitleStr: string,
  cleanArtist: string,
  durationSec: number | undefined,
  useGenius: boolean
): Promise<LyricsResult | null> {
  const { candidates } = await searchLyricsCandidates(cleanTitleStr, cleanArtist, durationSec, false)
  const lrclibTop = candidates.find((c) => c.source === 'lrclib' || !c.source)
  if (lrclibTop) {
    return {
      source: 'lrclib',
      synced: lrclibTop.synced,
      lines: lrclibTop.synced && lrclibTop.syncedLyrics ? parseLrc(lrclibTop.syncedLyrics) : [],
      plain: lrclibTop.plainLyrics || null,
      trackName: lrclibTop.trackName,
      artistName: lrclibTop.artistName
    }
  }

  if (useGenius) {
    const geniusTop = candidates.find((c) => c.source === 'genius')
    if (geniusTop?.url) {
      const plain = await scrapeGeniusPage(geniusTop.url)
      if (plain) {
        return {
          source: 'genius',
          synced: false,
          lines: [],
          plain,
          trackName: geniusTop.trackName,
          artistName: geniusTop.artistName
        }
      }
    }
    const ovhTop = candidates.find((c) => c.source === 'lyricsovh')
    if (ovhTop) {
      let plain = ovhTop.plainLyrics || null
      if (!plain && ovhTop.url) {
        try {
          const r = await fetchT(ovhTop.url, 5000, { 'User-Agent': UA })
          if (r.ok) {
            const d = (await r.json()) as { lyrics?: string }
            if (d?.lyrics && d.lyrics.trim().length > 20) plain = d.lyrics.trim()
          }
        } catch {}
      }
      if (plain) {
        return {
          source: 'lyricsovh',
          synced: false,
          lines: [],
          plain,
          trackName: ovhTop.trackName,
          artistName: ovhTop.artistName
        }
      }
    }
  }

  return null
}

export async function fetchLyrics(
  title: string,
  artist: string,
  durationSec?: number,
  useGenius = true,
  force = false
): Promise<LyricsResult | null> {
  const cleanTitle = title.trim()
  const cleanArtist = (artist || '').trim()
  if (!cleanTitle) return null

  const key = cacheKey(cleanTitle, cleanArtist, durationSec)
  // a manually-synced version always wins over network sources
  const manual = await readCache(`${key}.manual`)
  if (manual) return manual

  // `force` (the karaoke "reset" button) bypasses the cache entirely.
  const cached = force ? null : await readCache(key)
  // A cached SYNCED result is authoritative — serve it without any network hit.
  if (cached?.synced) return cached

  // No cache, or only a PLAIN cache: go to the network and prefer synced. This is
  // the fix for "everything shows up unsynced" — a plain-only cache used to be
  // returned forever, so a track that later gained timing never upgraded.
  const fresh = await fetchFromNetwork(cleanTitle, cleanArtist, durationSec, useGenius)
  if (fresh?.synced) {
    await writeCache(key, fresh)
    return fresh
  }

  // No synced upstream: prefer an existing plain cache, else cache+return fresh plain.
  if (cached) return cached
  if (fresh) {
    await writeCache(key, fresh)
    return fresh
  }
  return null
}

/** Whether a user-made manual sync exists for this track. */
export async function hasManualSync(
  title: string,
  artist: string,
  durationSec?: number
): Promise<boolean> {
  const key = cacheKey(title.trim(), (artist || '').trim(), durationSec)
  return (await readCache(`${key}.manual`)) !== null
}

/** Save a user-made manual sync (protected — fetchLyrics returns it first). */
export async function saveManualSync(
  title: string,
  artist: string,
  durationSec: number | undefined,
  lines: { timeSec: number; text: string }[]
): Promise<void> {
  const key = cacheKey(title.trim(), (artist || '').trim(), durationSec)
  const sorted = [...lines].sort((a, b) => a.timeSec - b.timeSec)
  const result: LyricsResult = {
    source: 'manual',
    synced: true,
    manual: true,
    lines: sorted,
    plain: linesToLrc(sorted).replace(/\[\d{2}:\d{2}\.\d{2}\]/g, ''),
    trackName: title,
    artistName: artist
  }
  await writeCache(`${key}.manual`, result)
}

/** Remove a manual sync (revert to network lyrics). */
export async function deleteManualSync(
  title: string,
  artist: string,
  durationSec?: number
): Promise<void> {
  const key = cacheKey(title.trim(), (artist || '').trim(), durationSec)
  try {
    await fs.unlink(join(cacheDir(), `${key}.manual.json`))
  } catch {
    /* nothing to remove */
  }
}
