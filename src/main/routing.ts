import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, net, session } from 'electron'

export interface RoutingConfig {
  yandexDirectRouting: boolean
  foreignProxy: string
}

export const YANDEX_BYPASS_RULES = [
  '*.yandex.net',
  '*.yandex.ru',
  '*.yandex.by',
  '*.yandex.kz',
  '*.yandex.md',
  '*.yandex.uz',
  '*.yastatic.net'
]

export const YANDEX_SPLIT_TUNNEL_DOMAINS = [
  'api.music.yandex.net',
  'music.yandex.net',
  'music.yandex.ru',
  'avatars.yandex.net',
  'storage.yandex.net',
  'oauth.yandex.ru',
  'passport.yandex.ru',
  '*.yandex.net',
  '*.yandex.ru'
]

const routingPath = (): string => join(app.getPath('userData'), 'routing.json')

export function readRoutingConfig(): RoutingConfig {
  try {
    const raw = JSON.parse(readFileSync(routingPath(), 'utf-8')) as Partial<RoutingConfig>
    return {
      yandexDirectRouting: raw.yandexDirectRouting !== false,
      foreignProxy: typeof raw.foreignProxy === 'string' ? raw.foreignProxy.trim() : ''
    }
  } catch {
    return { yandexDirectRouting: true, foreignProxy: '' }
  }
}

export function writeRoutingConfig(patch: Partial<RoutingConfig>): RoutingConfig {
  const prev = readRoutingConfig()
  const next: RoutingConfig = {
    yandexDirectRouting:
      typeof patch.yandexDirectRouting === 'boolean'
        ? patch.yandexDirectRouting
        : prev.yandexDirectRouting,
    foreignProxy:
      typeof patch.foreignProxy === 'string' ? patch.foreignProxy.trim() : prev.foreignProxy
  }
  try {
    writeFileSync(routingPath(), JSON.stringify(next, null, 2))
  } catch {
    /* non-fatal */
  }
  return next
}

export function isYandexUrl(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase()
    return (
      h === 'yandex.net' ||
      h.endsWith('.yandex.net') ||
      h === 'yandex.ru' ||
      h.endsWith('.yandex.ru') ||
      h.endsWith('.yandex.by') ||
      h.endsWith('.yandex.kz') ||
      h.endsWith('.yandex.md') ||
      h.endsWith('.yandex.uz') ||
      h.endsWith('.yastatic.net')
    )
  } catch {
    return false
  }
}

const PARTITIONS = [
  'persist:ymauth',
  'persist:scauth',
  'persist:spauth',
  'persist:ytmauth',
  'persist:ytmplayer',
  'persist:genius'
]

export async function applyElectronProxyRouting(): Promise<RoutingConfig> {
  const cfg = readRoutingConfig()
  if (!app.isReady()) return cfg

  const bypassList = cfg.yandexDirectRouting
    ? [...YANDEX_BYPASS_RULES, '<local>'].join(',')
    : '<local>'

  const proxyConfig: Electron.ProxyConfig = cfg.foreignProxy
    ? {
        mode: 'fixed_servers',
        proxyRules: cfg.foreignProxy,
        proxyBypassRules: bypassList
      }
    : {
        mode: 'system',
        proxyBypassRules: bypassList
      }

  const sessions = [session.defaultSession, ...PARTITIONS.map((p) => session.fromPartition(p))]
  await Promise.all(
    sessions.map((ses) =>
      ses.setProxy(proxyConfig).catch(() => {
        /* ignore invalid proxy rule syntax */
      })
    )
  )
  return cfg
}

/**
 * Fetch helper for non-Yandex main-process backends (Spotify, SoundCloud,
 * YouTube Music, Genius/LRCLIB). Routes via Electron's `net.fetch` once the
 * app session is ready so `foreignProxy` and `yandexDirectRouting` rules apply
 * consistently, falling back to Node's native `fetch` otherwise.
 */
export function foreignFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (!app.isReady()) {
    return globalThis.fetch(input as Parameters<typeof globalThis.fetch>[0], init)
  }
  const urlStr =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (readRoutingConfig().yandexDirectRouting && isYandexUrl(urlStr)) {
    return globalThis.fetch(input as Parameters<typeof globalThis.fetch>[0], init)
  }
  return net.fetch(
    urlStr,
    init as Parameters<typeof net.fetch>[1]
  ) as unknown as Promise<Response>
}
