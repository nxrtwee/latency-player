/**
 * Persistent cover artwork cache backed by IndexedDB (`lp-cover-cache-v1`).
 *
 * Caches remote cover art (tracks, albums, playlists, and artist images —
 * including Spotify CDN artwork when reachable) as raw image Blobs so covers
 * load instantaneously without re-hitting external CDNs or falling back to
 * another provider once cached.
 *
 * Scope can be configured in Settings:
 *   - `'all'` ("Everywhere"): caches every viewed cover (home, explore, artists, albums, queue).
 *   - `'library'` ("My library only"): caches only artwork belonging to likes, playlists, offline, local, and mixes.
 */

export type CoverCacheScope = 'all' | 'library'

const DB_NAME = 'lp-cover-cache-v1'
const STORE_NAME = 'covers'
const SCOPE_KEY = 'lp.coverCacheScope'
const MAX_ENTRIES = 2400
const MAX_BYTES = 280 * 1024 * 1024 // 280 MB soft ceiling
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface StoredCoverRecord {
  url: string
  blob: Blob
  size: number
  ts: number
}

const memBlobUrls = new Map<string, string>()
const knownMissing = new Set<string>()
const inFlightReads = new Map<string, Promise<string | null>>()
const inFlightFetches = new Map<string, Promise<string | null>>()
const listeners = new Set<() => void>()
let libraryUrlSet = new Set<string>()
let dbPromise: Promise<IDBDatabase | null> | null = null
let cachedScope: CoverCacheScope = (() => {
  try {
    return localStorage.getItem(SCOPE_KEY) === 'library' ? 'library' : 'all'
  } catch {
    return 'all'
  }
})()

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      /* ignore */
    }
  }
}

export function subscribeCoverCache(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getCoverCacheScope(): CoverCacheScope {
  return cachedScope
}

export function setCoverCacheScopePref(scope: CoverCacheScope): void {
  cachedScope = scope
  try {
    localStorage.setItem(SCOPE_KEY, scope)
  } catch {
    /* ignore */
  }
  notifyListeners()
}

export function setLibraryCoverUrls(urls: Iterable<string>): void {
  const next = new Set<string>()
  for (const u of urls) {
    if (u && isCacheableUrl(u)) next.add(u)
  }
  libraryUrlSet = next
}

export function isCacheableUrl(url?: string): url is string {
  if (!url) return false
  return url.startsWith('https://') || url.startsWith('http://')
}

export function shouldCacheCover(url: string, inLibraryHint?: boolean): boolean {
  if (!isCacheableUrl(url)) return false
  if (cachedScope === 'all') return true
  if (inLibraryHint === true) return true
  return libraryUrlSet.has(url)
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'url' })
          store.createIndex('ts', 'ts', { unique: false })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

function rememberMemBlob(url: string, blob: Blob): string {
  const existing = memBlobUrls.get(url)
  if (existing) return existing
  const objUrl = URL.createObjectURL(blob)
  memBlobUrls.set(url, objUrl)
  knownMissing.delete(url)
  return objUrl
}

export function getCachedCoverSync(url?: string): string | undefined {
  if (!url || !isCacheableUrl(url)) return undefined
  return memBlobUrls.get(url)
}

export function evictCachedCoverByBlobUrl(objUrl: string): string | undefined {
  for (const [origUrl, blobUrl] of memBlobUrls.entries()) {
    if (blobUrl === objUrl) {
      memBlobUrls.delete(origUrl)
      knownMissing.add(origUrl)
      try {
        URL.revokeObjectURL(objUrl)
      } catch {
        /* ignore */
      }
      void openDb().then((db) => {
        if (!db) return
        try {
          db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(origUrl)
        } catch {
          /* ignore */
        }
      })
      return origUrl
    }
  }
  return undefined
}

async function readFromIdb(url: string): Promise<string | null> {
  const mem = memBlobUrls.get(url)
  if (mem) return mem
  const pending = inFlightReads.get(url)
  if (pending) return pending

  const p = (async () => {
    const db = await openDb()
    if (!db) return null
    return new Promise<string | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).get(url)
        req.onsuccess = () => {
          const rec = req.result as StoredCoverRecord | undefined
          if (rec?.blob && rec.blob.size > 0) {
            resolve(rememberMemBlob(url, rec.blob))
          } else {
            resolve(null)
          }
        }
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  })().finally(() => {
    inFlightReads.delete(url)
  })

  inFlightReads.set(url, p)
  return p
}

function base64ToImageBlob(b64: string, mime = 'image/jpeg'): Blob | null {
  try {
    const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64
    const bin = atob(clean)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    if (bytes.length < 128) return null
    return new Blob([bytes], { type: mime })
  } catch {
    return null
  }
}

async function fetchImageBlob(url: string): Promise<Blob | null> {
  const isElectron =
    typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent)

  if (isElectron) {
    try {
      const res = await fetch(`media://remote/${encodeURIComponent(url)}`)
      if (res.ok) {
        const blob = await res.blob()
        if (blob.size >= 128 && (!blob.type || blob.type.startsWith('image/'))) {
          return blob
        }
      }
    } catch {
      /* fall through to plain fetch */
    }
  }

  const cap = (globalThis as {
    Capacitor?: {
      isNativePlatform?: () => boolean
      Plugins?: {
        CapacitorHttp?: {
          request: (o: {
            url: string
            method: string
            responseType?: string
            headers?: Record<string, string>
          }) => Promise<{ status: number; data: unknown; headers?: Record<string, string> }>
        }
      }
    }
  }).Capacitor

  if (cap?.isNativePlatform?.() && cap.Plugins?.CapacitorHttp) {
    try {
      const res = await cap.Plugins.CapacitorHttp.request({
        url,
        method: 'GET',
        responseType: 'blob',
        headers: { 'User-Agent': UA }
      })
      if (res.status < 400 && typeof res.data === 'string' && res.data.length > 0) {
        const ct =
          res.headers?.['Content-Type'] ||
          res.headers?.['content-type'] ||
          'image/jpeg'
        if (!ct.toLowerCase().includes('text/html')) {
          const blob = base64ToImageBlob(res.data, ct.split(';')[0] || 'image/jpeg')
          if (blob) return blob
        }
      }
    } catch {
      /* fall through */
    }
  }

  // Dev browser proxy or CORS-enabled CDN
  const tryUrls =
    !isElectron && !cap?.isNativePlatform?.()
      ? [`/__scfetch?url=${encodeURIComponent(url)}`, url]
      : [url]

  for (const candidate of tryUrls) {
    try {
      const res = await fetch(candidate)
      if (!res.ok) continue
      const blob = await res.blob()
      if (blob.size >= 128 && (!blob.type || blob.type.startsWith('image/'))) {
        return blob
      }
    } catch {
      /* try next */
    }
  }
  return null
}

async function trimIfNeeded(db: IDBDatabase): Promise<void> {
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const idx = store.index('ts')
    const entries: { url: string; size: number; ts: number }[] = []
    let totalBytes = 0

    await new Promise<void>((resolve) => {
      const curReq = idx.openCursor()
      curReq.onsuccess = () => {
        const cur = curReq.result
        if (!cur) return resolve()
        const rec = cur.value as StoredCoverRecord
        const sz = rec.size || rec.blob?.size || 0
        totalBytes += sz
        entries.push({ url: rec.url, size: sz, ts: rec.ts || 0 })
        cur.continue()
      }
      curReq.onerror = () => resolve()
    })

    if (entries.length <= MAX_ENTRIES && totalBytes <= MAX_BYTES) return

    let count = entries.length
    for (const item of entries) {
      if (count <= MAX_ENTRIES * 0.85 && totalBytes <= MAX_BYTES * 0.85) break
      store.delete(item.url)
      count--
      totalBytes -= item.size
    }
  } catch {
    /* non-fatal */
  }
}

async function writeToIdb(url: string, blob: Blob): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put({
        url,
        blob,
        size: blob.size,
        ts: Date.now()
      } satisfies StoredCoverRecord)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
  void trimIfNeeded(db)
}

/**
 * Resolve a remote artwork URL from the persistent cache, or fetch & store it
 * if allowed by the current `coverCacheScope` (`'all'` vs `'library'`).
 */
export async function resolveOrCacheCover(
  url: string,
  inLibraryHint?: boolean
): Promise<string | null> {
  if (!isCacheableUrl(url)) return null

  const fromIdb = await readFromIdb(url)
  if (fromIdb) {
    notifyListeners()
    return fromIdb
  }

  if (knownMissing.has(url)) return null
  if (!shouldCacheCover(url, inLibraryHint)) return null

  const active = inFlightFetches.get(url)
  if (active) return active

  const task = (async () => {
    const blob = await fetchImageBlob(url)
    if (!blob) {
      knownMissing.add(url)
      return null
    }
    const objUrl = rememberMemBlob(url, blob)
    await writeToIdb(url, blob)
    notifyListeners()
    return objUrl
  })().finally(() => {
    inFlightFetches.delete(url)
  })

  inFlightFetches.set(url, task)
  return task
}

/** Warm a batch of URLs into the cover cache silently (e.g. imported library items). */
export async function warmCoverCache(urls: string[], inLibrary = true): Promise<void> {
  const unique = [...new Set(urls.filter((u) => isCacheableUrl(u) && !memBlobUrls.has(u)))].slice(0, 80)
  if (unique.length === 0) return
  let idx = 0
  const workers = Math.min(3, unique.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (idx < unique.length) {
        const next = unique[idx++]
        await resolveOrCacheCover(next, inLibrary).catch(() => null)
      }
    })
  )
}

export async function getCoverCacheStats(): Promise<{ count: number; bytes: number }> {
  const db = await openDb()
  if (!db) return { count: 0, bytes: 0 }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).openCursor()
      let count = 0
      let bytes = 0
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) return resolve({ count, bytes })
        const rec = cur.value as StoredCoverRecord
        count++
        bytes += rec.size || rec.blob?.size || 0
        cur.continue()
      }
      req.onerror = () => resolve({ count, bytes })
    } catch {
      resolve({ count: 0, bytes: 0 })
    }
  })
}

export async function clearCoverCache(): Promise<void> {
  for (const objUrl of memBlobUrls.values()) {
    try {
      URL.revokeObjectURL(objUrl)
    } catch {
      /* ignore */
    }
  }
  memBlobUrls.clear()
  knownMissing.clear()
  inFlightReads.clear()
  inFlightFetches.clear()

  const db = await openDb()
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).clear()
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }
  notifyListeners()
}
