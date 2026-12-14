export const MOBILE_WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

interface CapHttpPlugin {
  request: (o: {
    url: string
    method: string
    headers?: Record<string, string>
    data?: unknown
    responseType?: 'text' | 'json' | 'arraybuffer'
  }) => Promise<{ data: unknown; status: number; headers?: Record<string, string> }>
}

function getCapHttp(): CapHttpPlugin | null {
  const cap = (
    globalThis as {
      Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> }
    }
  ).Capacitor
  if (cap?.isNativePlatform?.() && cap.Plugins?.CapacitorHttp) {
    return cap.Plugins.CapacitorHttp as CapHttpPlugin
  }
  return null
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * Platform-aware HTTP request bypassing CORS:
 *  - On Capacitor device (Android/iOS): calls native `CapacitorHttp`.
 *  - In `npm run dev:mobile` browser preview: tunnels through Vite's `/__scfetch`.
 */
export async function netFetch(
  url: string,
  opts: {
    method?: string
    headers?: Record<string, string>
    body?: string
    binary?: boolean
  } = {}
): Promise<Response> {
  const method = opts.method || 'GET'
  const headers: Record<string, string> = { 'User-Agent': MOBILE_WEB_UA, ...(opts.headers || {}) }

  const http = getCapHttp()
  if (http) {
    const res = await http.request({
      url,
      method,
      headers,
      data: opts.body,
      responseType: opts.binary ? 'arraybuffer' : undefined
    })
    if (opts.binary && typeof res.data === 'string') {
      const bytes = b64ToBytes(res.data)
      return new Response(bytes.buffer as ArrayBuffer, { status: res.status })
    }
    const body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '')
    return new Response(body, { status: res.status })
  }

  const reqHeaders: Record<string, string> = {
    'x-sc-headers': JSON.stringify(headers),
    'x-sc-method': method
  }
  if (headers.Range) reqHeaders.Range = headers.Range
  return fetch('/__scfetch?url=' + encodeURIComponent(url), {
    method: method === 'GET' ? 'GET' : 'POST',
    headers: reqHeaders,
    body: method === 'GET' ? undefined : opts.body
  })
}

export async function netFetchBytes(
  url: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; bytes: Uint8Array }> {
  const res = await netFetch(url, { method: 'GET', headers, binary: true })
  const ab = await res.arrayBuffer()
  return { status: res.status, bytes: new Uint8Array(ab) }
}
