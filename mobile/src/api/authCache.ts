import type { Artist } from '@shared/types'
import { DATA_DIR, fsPlugin, isNative } from './capfs'

export type AuthService = 'sc' | 'ym' | 'sp'

const TOKEN_KEYS: Record<AuthService, string> = {
  sc: 'lp.m.sc.token',
  ym: 'lp.m.ym.token',
  sp: 'lp.m.sp_dc'
}

const ME_KEYS: Record<AuthService, string> = {
  sc: 'lp.m.sc.me',
  ym: 'lp.m.ym.me',
  sp: 'lp.m.sp.me'
}

const BACKUP_PATH = 'latency-auth.json'

interface BackupPayload {
  tokens?: Partial<Record<AuthService, string>>
  me?: Partial<Record<AuthService, Artist>>
}

let hydratePromise: Promise<void> | null = null
let writeChain: Promise<void> = Promise.resolve()

function b64EncodeUtf8(str: string): string {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function b64DecodeUtf8(b64: string): string {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

export function readStoredToken(svc: AuthService): string | null {
  try {
    return localStorage.getItem(TOKEN_KEYS[svc])
  } catch {
    return null
  }
}

export function readCachedMe(svc: AuthService): Artist | null {
  try {
    const raw = localStorage.getItem(ME_KEYS[svc])
    if (!raw) return null
    const parsed = JSON.parse(raw) as Artist
    return parsed && typeof parsed.name === 'string' ? parsed : null
  } catch {
    return null
  }
}

function collectPayload(): BackupPayload {
  const tokens: Partial<Record<AuthService, string>> = {}
  const me: Partial<Record<AuthService, Artist>> = {}
  for (const svc of ['sc', 'ym', 'sp'] as AuthService[]) {
    const t = readStoredToken(svc)
    if (t) tokens[svc] = t
    const u = readCachedMe(svc)
    if (u) me[svc] = u
  }
  return { tokens, me }
}

function scheduleNativeBackupWrite(): void {
  const fs = fsPlugin()
  if (!isNative() || !fs) return
  const data = b64EncodeUtf8(JSON.stringify(collectPayload()))
  writeChain = writeChain
    .then(() => fs.writeFile({ path: BACKUP_PATH, directory: DATA_DIR, data, recursive: true }))
    .then(() => undefined)
    .catch(() => undefined)
}

export function saveStoredToken(svc: AuthService, token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEYS[svc], token)
    } else {
      localStorage.removeItem(TOKEN_KEYS[svc])
      localStorage.removeItem(ME_KEYS[svc])
    }
  } catch {
    /* non-fatal */
  }
  scheduleNativeBackupWrite()
}

export function saveCachedMe(svc: AuthService, user: Artist | null): void {
  try {
    if (user) localStorage.setItem(ME_KEYS[svc], JSON.stringify(user))
    else localStorage.removeItem(ME_KEYS[svc])
  } catch {
    /* non-fatal */
  }
  scheduleNativeBackupWrite()
}

/**
 * Restore auth tokens and cached user profiles from native app-scoped storage
 * if WKWebView / WebView evicted localStorage between launches.
 */
export function hydrateAuthBackup(): Promise<void> {
  if (hydratePromise) return hydratePromise
  hydratePromise = (async () => {
    const fs = fsPlugin()
    if (!isNative() || !fs) return
    try {
      const { data } = await fs.readFile({ path: BACKUP_PATH, directory: DATA_DIR })
      const parsed = JSON.parse(b64DecodeUtf8(data)) as BackupPayload
      let seededAny = false
      for (const svc of ['sc', 'ym', 'sp'] as AuthService[]) {
        const bakTok = parsed.tokens?.[svc]
        if (bakTok && !readStoredToken(svc)) {
          try {
            localStorage.setItem(TOKEN_KEYS[svc], bakTok)
            seededAny = true
          } catch {
            /* ignore */
          }
        }
        const bakMe = parsed.me?.[svc]
        if (bakMe && !readCachedMe(svc)) {
          try {
            localStorage.setItem(ME_KEYS[svc], JSON.stringify(bakMe))
          } catch {
            /* ignore */
          }
        }
      }
      if (!seededAny && (readStoredToken('sc') || readStoredToken('ym') || readStoredToken('sp'))) {
        scheduleNativeBackupWrite()
      }
    } catch {
      // No backup yet — persist current localStorage tokens if any exist.
      if (readStoredToken('sc') || readStoredToken('ym') || readStoredToken('sp')) {
        scheduleNativeBackupWrite()
      }
    }
  })()
  return hydratePromise
}
