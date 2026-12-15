import { app, session } from 'electron'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, promises as fsp } from 'node:fs'
import * as net from 'node:net'
import { join } from 'node:path'
import type { MirrorMetadata, SmtcAction } from './ytmPlayer'
import { SP_PARTITION, isAuthed } from './spotify'
import { readRoutingConfig, YANDEX_BYPASS_RULES } from './routing'

/** Minimal zero-dependency RFC 6455 loopback client for Electron Node main process. */
interface CdpSocket {
  isOpen: () => boolean
  sendText: (text: string) => void
  close: () => void
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const maskKey = randomBytes(4)
  const len = payload.length
  let header: Buffer
  if (len < 126) {
    header = Buffer.allocUnsafe(6)
    header[0] = 0x80 | opcode
    header[1] = 0x80 | len
    maskKey.copy(header, 2)
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(8)
    header[0] = 0x80 | opcode
    header[1] = 0x80 | 126
    header.writeUInt16BE(len, 2)
    maskKey.copy(header, 4)
  } else {
    header = Buffer.allocUnsafe(14)
    header[0] = 0x80 | opcode
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(len), 2)
    maskKey.copy(header, 10)
  }
  const masked = Buffer.allocUnsafe(len)
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ maskKey[i & 3]
  }
  return Buffer.concat([header, masked])
}

function connectCdpSocket(
  wsUrl: string,
  onMessage: (data: string) => void,
  onClose: () => void
): Promise<CdpSocket> {
  const u = new URL(wsUrl)
  const host = u.hostname || '127.0.0.1'
  const port = Number(u.port)
  const path = (u.pathname || '/') + (u.search || '')
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port })
    let open = false
    let settled = false
    let buf: Buffer = Buffer.alloc(0)
    let fragChunks: Buffer[] = []
    let fragOpcode = 0

    const fail = (err: Error): void => {
      if (!settled) {
        settled = true
        reject(err)
      }
      try {
        sock.destroy()
      } catch {
        /* ignore */
      }
    }

    const handleFrame = (fin: boolean, opcode: number, payload: Buffer): void => {
      if (opcode === 0x8) {
        open = false
        try {
          sock.end(encodeWsFrame(0x8, Buffer.alloc(0)))
        } catch {
          /* ignore */
        }
        return
      }
      if (opcode === 0x9) {
        try {
          sock.write(encodeWsFrame(0xa, payload))
        } catch {
          /* ignore */
        }
        return
      }
      if (opcode === 0xa) return
      if (opcode !== 0) {
        fragOpcode = opcode
        fragChunks = [payload]
      } else {
        fragChunks.push(payload)
      }
      if (fin && fragOpcode === 0x1) {
        const msg = Buffer.concat(fragChunks).toString('utf8')
        fragChunks = []
        fragOpcode = 0
        onMessage(msg)
      }
    }

    const drainFrames = (): void => {
      while (buf.length >= 2) {
        const b0 = buf[0]
        const b1 = buf[1]
        const fin = Boolean(b0 & 0x80)
        const opcode = b0 & 0x0f
        const masked = Boolean(b1 & 0x80)
        let len = b1 & 0x7f
        let offset = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buf.length < 10) return
          const big = buf.readBigUInt64BE(2)
          len = Number(big)
          offset = 10
        }
        const total = offset + (masked ? 4 : 0) + len
        if (buf.length < total) return
        let payload = buf.subarray(offset + (masked ? 4 : 0), total)
        if (masked) {
          const mk = buf.subarray(offset, offset + 4)
          const dec = Buffer.allocUnsafe(len)
          for (let i = 0; i < len; i++) dec[i] = payload[i] ^ mk[i & 3]
          payload = dec
        }
        buf = buf.subarray(total)
        handleFrame(fin, opcode, payload)
      }
    }

    sock.once('error', (err) => fail(err))
    sock.on('close', () => {
      open = false
      onClose()
      if (!settled) fail(new Error('CDP socket closed before handshake'))
    })

    sock.once('connect', () => {
      const key = randomBytes(16).toString('base64')
      const req = [
        `GET ${path} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '',
        ''
      ].join('\r\n')
      sock.write(req)
    })

    sock.on('data', (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
      if (!open) {
        const hdrEnd = buf.indexOf('\r\n\r\n')
        if (hdrEnd === -1) return
        const hdr = buf.subarray(0, hdrEnd).toString('utf8')
        if (!/^HTTP\/1\.[01]\s+101\b/i.test(hdr)) {
          fail(new Error('CDP handshake failed'))
          return
        }
        open = true
        buf = buf.subarray(hdrEnd + 4)
        settled = true
        resolve({
          isOpen: () => open && !sock.destroyed,
          sendText: (text: string) => {
            if (open && !sock.destroyed) sock.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')))
          },
          close: () => {
            open = false
            try {
              sock.end(encodeWsFrame(0x8, Buffer.alloc(0)))
            } catch {
              /* ignore */
            }
          }
        })
      }
      if (open && buf.length > 0) drainFrames()
    })
  })
}

export interface SpPlayerEvent {
  sessionId: number
  type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
  timeSec?: number
  durationSec?: number
  playing?: boolean
  error?: string
  unavailable?: boolean
}

type EventSink = (ev: SpPlayerEvent) => void
type SmtcSink = (action: SmtcAction, arg?: number) => void

let sink: EventSink | null = null
let smtcSink: SmtcSink | null = null
let mirrorMeta: MirrorMetadata | null = null
let lastPushedMetaKey = ''

let browserProc: ChildProcess | null = null
let cdpPort = 0
let cdpWs: CdpSocket | null = null
let cdpReadyPromise: Promise<void> | null = null
let cdpSeq = 1
const cdpPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

let cookiesSynced = false
let pollTimer: NodeJS.Timeout | null = null
let quitting = false

let activeSessionId = 0
let activeTrackId = ''
let prevTrackId = ''
let prevTrackSig = ''
let prevMediaSrc = ''
let desiredVolume = 1
let desiredSpeed = 1
let wantPlaying = false
let lastPlaying: boolean | null = null
let lastDuration = 0
let lastKnownTime = 0
let readyEmitted = false
let endedEmitted = false
let wasNearEnd = false
let startTrackSignature = ''
let ignoreTimeUntil = 0
let pollStartedAt = 0
let recoveryTriedForSession = 0
let streamRecoverCount = 0
let streamRecovering = false
let adRecoveryAt = 0
let volumeSeedScriptId = ''
let navChain: Promise<void> = Promise.resolve()

export function setEventSink(cb: EventSink): void {
  sink = cb
}

export function setSmtcSink(cb: SmtcSink): void {
  smtcSink = cb
}

export function isActive(): boolean {
  return activeSessionId > 0 && Boolean(activeTrackId)
}

export function setMirrorMetadata(meta: MirrorMetadata | null): void {
  mirrorMeta = meta ? { ...meta } : null
  if (!isActive() || !cdpWs?.isOpen()) return
  const nextKey = mirrorMeta
    ? `${mirrorMeta.title}|${mirrorMeta.artist || ''}|${mirrorMeta.album || ''}|${mirrorMeta.artwork || ''}|${wantPlaying}`
    : ''
  if (nextKey === lastPushedMetaKey) return
  lastPushedMetaKey = nextKey
  void pushMirrorMetadataToPage()
}

function emit(ev: SpPlayerEvent): void {
  sink?.(ev)
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
}

function findWidevineBrowser(): string | null {
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const local = process.env['LOCALAPPDATA'] || ''
    const candidates = [
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ].filter(Boolean)
    return candidates.find((p) => existsSync(p)) || null
  }
  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ]
    return candidates.find((p) => existsSync(p)) || null
  }
  const linux = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/brave-browser',
    '/usr/bin/microsoft-edge'
  ]
  return linux.find((p) => existsSync(p)) || null
}

function getProfileDir(): string {
  return join(app.getPath('userData'), 'sp-chrome')
}

function closeCdp(): void {
  for (const [, p] of cdpPending) p.reject(new Error('CDP closed'))
  cdpPending.clear()
  if (cdpWs) {
    try {
      cdpWs.close()
    } catch {
      /* ignore */
    }
    cdpWs = null
  }
  cdpReadyPromise = null
}

function terminatePidTree(pid: number): void {
  if (!pid || pid <= 0) return
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 3000
      })
      return
    } catch {
      /* process already exited or taskkill unavailable */
    }
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* ignore */
  }
}

function cleanupOrphanSpChromeOnWin(): void {
  if (process.platform !== 'win32') return
  try {
    const prof = getProfileDir().replace(/'/g, "''")
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'" | Where-Object { $_.CommandLine -like '*${prof}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
      ],
      { stdio: 'ignore', windowsHide: true, timeout: 4000 }
    )
  } catch {
    /* ignore */
  }
}

function killBrowser(): void {
  const proc = browserProc
  const pid = proc?.pid
  if (cdpWs?.isOpen()) {
    try {
      cdpWs.sendText(JSON.stringify({ id: cdpSeq++, method: 'Browser.close', params: {} }))
    } catch {
      /* ignore */
    }
  }
  closeCdp()
  volumeSeedScriptId = ''
  cookiesSynced = false
  browserProc = null
  cdpPort = 0
  if (proc) {
    if (pid) terminatePidTree(pid)
    else {
      try {
        proc.kill('SIGTERM')
      } catch {
        /* ignore */
      }
    }
  }
}

process.once('exit', () => {
  quitting = true
  killBrowser()
})

function cdpSend<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const ws = cdpWs
  if (!ws || !ws.isOpen()) {
    return Promise.reject(new Error('CDP socket is not connected'))
  }
  const id = cdpSeq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (cdpPending.has(id)) {
        cdpPending.delete(id)
        reject(new Error(`CDP timeout on ${method}`))
      }
    }, 15000)
    cdpPending.set(id, {
      resolve: (v) => {
        clearTimeout(timer)
        resolve(v as T)
      },
      reject: (e) => {
        clearTimeout(timer)
        reject(e)
      }
    })
    ws.sendText(JSON.stringify({ id, method, params }))
  })
}

async function evalPage<T = unknown>(expression: string): Promise<T> {
  const res = (await cdpSend<{
    result?: { value?: T }
    exceptionDetails?: { text?: string; exception?: { description?: string } }
  }>('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  }))
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed'
    )
  }
  return res.result?.value as T
}

const INJECT_INIT_SCRIPT = `(() => {
  if (window.__lpSpInit) return;
  window.__lpSpInit = true;
  if (typeof window.__lpVol !== 'number') window.__lpVol = 1;
  if (typeof window.__lpFadeMul !== 'number') window.__lpFadeMul = 1;
  if (typeof window.__lpSpeed !== 'number') window.__lpSpeed = 1;
  window.__lpSwitching = false;
  window.__lpMedia = new Set();
  window.__lpSpHandlers = {};
  window.__lpSpConn = { devId: '', auth: '', clientToken: '', spclient: '' };

  const volDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
  const applyVol = (el) => {
    if (!el || !volDesc || !volDesc.set) return;
    const base = typeof window.__lpVol === 'number' ? window.__lpVol : 1;
    const mul = typeof window.__lpFadeMul === 'number' ? window.__lpFadeMul : 1;
    const eff = Math.min(1, Math.max(0, base * mul));
    try { volDesc.set.call(el, eff); } catch {}
    if (eff <= 0.0001) { try { el.muted = true; } catch {} }
  };
  window.__lpApplyVol = applyVol;

  window.__lpCmd = async function(cmd) {
    const c = window.__lpSpConn;
    if (!c.devId || !c.auth || !c.spclient) return { ok: false, reason: 'no-conn' };
    try {
      const r = await fetch(c.spclient + '/connect-state/v1/player/command/from/' + c.devId + '/to/' + c.devId, {
        method: 'POST',
        headers: {
          'Authorization': c.auth,
          'Content-Type': 'application/json',
          ...(c.clientToken ? { 'client-token': c.clientToken } : {})
        },
        body: JSON.stringify({ command: cmd })
      });
      return { ok: r.ok, status: r.status };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  };

  // Capture Connect device credentials without modifying requests
  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const hdrs = (init && init.headers) || (typeof input !== 'string' && input && input.headers) || null;
      if (hdrs) {
        const getH = (k) => (hdrs instanceof Headers ? hdrs.get(k) : (hdrs[k] || hdrs[k.toLowerCase()]));
        const auth = getH('Authorization') || getH('authorization');
        const ct = getH('client-token') || getH('Client-Token');
        if (typeof auth === 'string' && auth.startsWith('Bearer ')) window.__lpSpConn.auth = auth;
        if (typeof ct === 'string' && ct.length > 8) window.__lpSpConn.clientToken = ct;
      }
      const m =
        url.match(/(https:\\/\\/[^\\/]+)\\/connect-state\\/v1\\/devices\\/(?:hobs_)?([a-f0-9]+)/i) ||
        url.match(/(https:\\/\\/[^\\/]+)\\/track-playback\\/v1\\/devices\\/([a-f0-9]+)/i);
      if (m) {
        window.__lpSpConn.spclient = m[1];
        window.__lpSpConn.devId = m[2];
      }
    } catch {}
    return origFetch.apply(this, arguments);
  };

  // Capture off-DOM & DOM media elements + enforce composition-safe volume lock before playback starts
  const applySpeed = (el) => {
    if (!el) return;
    const s = typeof window.__lpSpeed === 'number' ? window.__lpSpeed : 1;
    try {
      el.preservesPitch = false;
      if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = false;
      if (Math.abs(el.playbackRate - s) > 0.005) el.playbackRate = s;
    } catch {}
  };
  const track = (el) => {
    if (el && (el.tagName === 'AUDIO' || el.tagName === 'VIDEO')) {
      window.__lpMedia.add(el);
      applyVol(el);
      applySpeed(el);
    }
  };
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() {
    track(this);
    applyVol(this);
    applySpeed(this);
    return origPlay.apply(this, arguments);
  };
  const origSetKeys = HTMLMediaElement.prototype.setMediaKeys;
  if (origSetKeys) {
    HTMLMediaElement.prototype.setMediaKeys = function() {
      track(this);
      return origSetKeys.apply(this, arguments);
    };
  }
  const origCreate = document.createElement.bind(document);
  document.createElement = function(tag) {
    const el = origCreate.apply(document, arguments);
    if (String(tag).toLowerCase() === 'audio' || String(tag).toLowerCase() === 'video') track(el);
    return el;
  };
  const OrigAudio = window.Audio;
  if (OrigAudio) {
    window.Audio = function(...args) {
      const el = new OrigAudio(...args);
      track(el);
      return el;
    };
  }

  if (volDesc && volDesc.get && volDesc.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get() { return volDesc.get.call(this); },
      set(val) {
        const base = typeof window.__lpVol === 'number' ? window.__lpVol : val;
        const mul = typeof window.__lpFadeMul === 'number' ? window.__lpFadeMul : 1;
        volDesc.set.call(this, Math.min(1, Math.max(0, base * mul)));
      }
    });
  }

  window.__lpGetActiveMedia = function() {
    const arr = Array.from(window.__lpMedia || []);
    for (const el of document.querySelectorAll('audio, video')) {
      if (!arr.includes(el)) arr.push(el);
    }
    const candidates = arr.filter((m) => Number.isFinite(m.duration) && m.duration > 20);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const score = (x) =>
        (x.paused ? 0 : 100) +
        (x.mediaKeys ? 20 : 0) +
        (x.readyState >= 2 ? 10 : 0);
      return score(b) - score(a);
    });
    return candidates[0];
  };

  // Silence Windows SMTC for background Chrome completely while capturing Spotify's own play/pause handlers
  try {
    const ms = navigator.mediaSession;
    const msProto = typeof MediaSession !== 'undefined' ? MediaSession.prototype : Object.getPrototypeOf(ms);
    if (ms && msProto) {
      const realMetaDesc = Object.getOwnPropertyDescriptor(msProto, 'metadata');
      const realStateDesc = Object.getOwnPropertyDescriptor(msProto, 'playbackState');

      try { realMetaDesc?.set?.call(ms, null); } catch {}
      try { realStateDesc?.set?.call(ms, 'none'); } catch {}

      window.__lpMsSync = function() {};

      msProto.setActionHandler = function(action, cb) {
        if (cb) window.__lpSpHandlers[action] = cb;
      };
      try {
        Object.defineProperty(msProto, 'metadata', {
          configurable: true,
          get() { return null; },
          set() {}
        });
      } catch {}
      try {
        Object.defineProperty(msProto, 'playbackState', {
          configurable: true,
          get() { return 'none'; },
          set() {}
        });
      } catch {}
      try { msProto.setPositionState = function() {}; } catch {}
    }
  } catch {}
})();`

async function syncAuthCookiesToChrome(): Promise<boolean> {
  if (!cdpWs?.isOpen()) return false
  const ses = session.fromPartition(SP_PARTITION)
  const cookies = await ses.cookies.get({ domain: '.spotify.com' }).catch(() => [])
  const hasSpDc = cookies.some((c) => c.name === 'sp_dc' && c.value.length > 10)
  if (!hasSpDc) return false

  for (const c of cookies) {
    if (!c.name || !c.value) continue
    await cdpSend('Network.setCookie', {
      name: c.name,
      value: c.value,
      domain: c.domain || '.spotify.com',
      path: c.path || '/',
      secure: c.secure !== false,
      httpOnly: Boolean(c.httpOnly)
    }).catch(() => {})
  }
  cookiesSynced = true
  return true
}

async function syncVolumeSeedScript(): Promise<void> {
  if (!cdpWs?.isOpen()) return
  if (volumeSeedScriptId) {
    await cdpSend('Page.removeScriptToEvaluateOnNewDocument', {
      identifier: volumeSeedScriptId
    }).catch(() => {})
    volumeSeedScriptId = ''
  }
  const res = await cdpSend<{ identifier?: string }>('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__lpVol = ${desiredVolume};`
  }).catch(() => null)
  if (res?.identifier) volumeSeedScriptId = res.identifier
}

async function spawnWidevineBrowser(allowOrphanCleanup = true): Promise<void> {
  if (quitting) throw new Error('Spotify browser quitting')
  const exe = findWidevineBrowser()
  if (!exe) {
    throw new Error('Spotify: не найден браузер с Widevine CDM (установите Google Chrome)')
  }
  const prof = getProfileDir()
  await fsp.mkdir(prof, { recursive: true })
  try {
    await fsp.unlink(join(prof, 'DevToolsActivePort'))
  } catch {
    /* ignore */
  }

  const routingCfg = readRoutingConfig()
  const proxyArgs: string[] = []
  if (routingCfg.foreignProxy) {
    proxyArgs.push(`--proxy-server=${routingCfg.foreignProxy}`)
  }
  if (routingCfg.yandexDirectRouting) {
    proxyArgs.push(`--proxy-bypass-list=${[...YANDEX_BYPASS_RULES, '<local>'].join(';')}`)
  }

  const proc = spawn(
    exe,
    [
      `--user-data-dir=${prof}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,820',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=HardwareMediaKeyHandling,MediaSessionService,GlobalMediaControls',
      '--autoplay-policy=no-user-gesture-required',
      ...proxyArgs,
      '--headless=new',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  browserProc = proc
  let earlyExitCode: number | null = null
  proc.on('exit', (code) => {
    earlyExitCode = code
    if (browserProc === proc) {
      browserProc = null
      cdpPort = 0
      closeCdp()
      if (!quitting && activeSessionId > 0 && wantPlaying && !endedEmitted && !streamRecovering) {
        void recoverInterruptedStream(activeSessionId, 'Фоновый процесс Spotify неожиданно завершился')
      }
    }
  })

  let stderrBuf = ''
  let detectedPort: number
  try {
    detectedPort = await new Promise<number>((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(new Error('Spotify: фоновый плеер не запустился вовремя'))
      }, 15000)

      const finish = (port: number): void => {
        clearTimeout(deadline)
        resolve(port)
      }

      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8')
        const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
        if (m) finish(Number(m[1]))
      })

      const pollPortFile = async (): Promise<void> => {
        for (let i = 0; i < 45; i++) {
          if (quitting || browserProc !== proc) {
            clearTimeout(deadline)
            reject(
              new Error(
                earlyExitCode === 0
                  ? 'Spotify orphan profile lock'
                  : 'Spotify browser stopped'
              )
            )
            return
          }
          try {
            const txt = await fsp.readFile(join(prof, 'DevToolsActivePort'), 'utf8')
            const firstLine = Number(txt.split(/\r?\n/)[0]?.trim())
            if (Number.isFinite(firstLine) && firstLine > 0) {
              finish(firstLine)
              return
            }
          } catch {
            /* wait for file */
          }
          await new Promise((r) => setTimeout(r, 200))
        }
      }
      void pollPortFile()
    })
  } catch (err) {
    if (allowOrphanCleanup && !quitting) {
      killBrowser()
      cleanupOrphanSpChromeOnWin()
      await spawnWidevineBrowser(false)
      return
    }
    throw err
  }

  if (quitting) {
    killBrowser()
    throw new Error('Spotify browser quitting')
  }
  cdpPort = detectedPort

  let pageWsUrl = ''
  for (let i = 0; i < 25; i++) {
    if (quitting) {
      killBrowser()
      throw new Error('Spotify browser quitting')
    }
    try {
      const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{
        type?: string
        webSocketDebuggerUrl?: string
      }>
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page?.webSocketDebuggerUrl) {
        pageWsUrl = page.webSocketDebuggerUrl
        break
      }
    } catch {
      /* wait */
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  if (!pageWsUrl) throw new Error('Spotify: не удалось подключиться к вкладке плеера')

  const ws = await connectCdpSocket(
    pageWsUrl,
    (raw) => {
      try {
        const msg = JSON.parse(raw) as {
          id?: number
          error?: { message?: string }
          result?: unknown
          method?: string
          params?: { name?: string; payload?: string }
        }
        if (typeof msg.id === 'number' && cdpPending.has(msg.id)) {
          const entry = cdpPending.get(msg.id)!
          cdpPending.delete(msg.id)
          if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'))
          else entry.resolve(msg.result)
        } else if (
          msg.method === 'Runtime.bindingCalled' &&
          msg.params?.name === '__lpSmtcEmit' &&
          msg.params.payload
        ) {
          const parsed = JSON.parse(msg.params.payload) as { action?: string; arg?: number }
          if (
            parsed.action &&
            ['play', 'pause', 'nexttrack', 'previoustrack', 'seekto', 'seekbackward', 'seekforward'].includes(
              parsed.action
            )
          ) {
            smtcSink?.(parsed.action as SmtcAction, parsed.arg)
          }
        }
      } catch {
        /* ignore malformed CDP frame */
      }
    },
    () => {
      if (cdpWs === ws) {
        closeCdp()
        if (!quitting && activeSessionId > 0 && wantPlaying && !endedEmitted && !streamRecovering) {
          void recoverInterruptedStream(activeSessionId, 'Соединение с фоновым плеером Spotify потеряно')
        }
      }
    }
  )
  if (quitting) {
    ws.close()
    killBrowser()
    throw new Error('Spotify browser quitting')
  }
  cdpWs = ws

  await cdpSend('Runtime.enable')
  await cdpSend('Network.enable')
  await cdpSend('Page.enable')
  await cdpSend('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 820,
    deviceScaleFactor: 1,
    mobile: false
  })
  await cdpSend('Runtime.addBinding', { name: '__lpSmtcEmit' })
  await syncVolumeSeedScript()
  await cdpSend('Page.addScriptToEvaluateOnNewDocument', { source: INJECT_INIT_SCRIPT })
}

async function ensureReady(): Promise<void> {
  if (cdpWs?.isOpen() && browserProc) {
    if (!cookiesSynced) await syncAuthCookiesToChrome()
    return
  }
  if (!cdpReadyPromise) {
    cdpReadyPromise = (async () => {
      try {
        await spawnWidevineBrowser()
        await syncAuthCookiesToChrome()
      } catch (err) {
        killBrowser()
        throw err
      }
    })()
  }
  await cdpReadyPromise
}

async function pushMirrorMetadataToPage(): Promise<void> {
  if (!cdpWs?.isOpen()) return
  const payload = mirrorMeta
    ? JSON.stringify({
        title: mirrorMeta.title,
        artist: mirrorMeta.artist || '',
        album: mirrorMeta.album || '',
        artwork: mirrorMeta.artwork || ''
      })
    : 'null'
  const pbState = wantPlaying ? 'playing' : 'paused'
  await evalPage(`window.__lpMsSync?.(${payload}, ${JSON.stringify(pbState)})`).catch(() => {})
}

async function syncVolumeInPage(vol: number, fadeMul = 1): Promise<void> {
  if (!cdpWs?.isOpen()) return
  await evalPage(
    `(() => {
      window.__lpVol = ${vol};
      window.__lpFadeMul = ${fadeMul};
      for (const el of window.__lpMedia || []) window.__lpApplyVol?.(el);
      const m = window.__lpGetActiveMedia?.();
      if (m) {
        window.__lpApplyVol?.(m);
        if (m.muted && ${vol} * ${fadeMul} > 0.0001) m.muted = false;
      }
    })()`
  ).catch(() => {})
}

async function recoverInterruptedStream(sessionId: number, reason: string): Promise<void> {
  if (
    quitting ||
    streamRecovering ||
    sessionId !== activeSessionId ||
    !activeTrackId ||
    endedEmitted
  ) {
    return
  }
  if (streamRecoverCount >= 2) {
    stopPoll()
    emit({ sessionId, type: 'error', error: reason })
    return
  }
  streamRecovering = true
  streamRecoverCount++
  const resumeAt = lastKnownTime > 2 ? lastKnownTime : 0
  const trackToRestore = activeTrackId
  stopPoll()
  try {
    killBrowser()
    await ensureReady()
    if (quitting || sessionId !== activeSessionId || trackToRestore !== activeTrackId) return
    readyEmitted = false
    wasNearEnd = false
    startTrackSignature = ''
    prevTrackId = ''
    prevTrackSig = ''
    prevMediaSrc = ''
    await navigateAndStartTrack(sessionId, trackToRestore, true)
    if (resumeAt > 2 && sessionId === activeSessionId) {
      for (let i = 0; i < 40; i++) {
        if (sessionId !== activeSessionId || readyEmitted) break
        await new Promise((r) => setTimeout(r, 150))
      }
      if (sessionId === activeSessionId && readyEmitted) {
        await seek(sessionId, resumeAt).catch(() => {})
      }
    }
  } catch {
    if (sessionId === activeSessionId && !quitting) {
      emit({ sessionId, type: 'error', error: reason })
    }
  } finally {
    streamRecovering = false
  }
}

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function startPoll(sessionId: number): void {
  stopPoll()
  pollStartedAt = Date.now()
  let lastRepeatFixAt = 0
  pollTimer = setInterval(async () => {
    if (sessionId !== activeSessionId) {
      stopPoll()
      return
    }
    if (!cdpWs?.isOpen() || !browserProc) {
      if (!quitting && wantPlaying && !endedEmitted && !streamRecovering) {
        void recoverInterruptedStream(sessionId, 'Фоновый плеер Spotify остановлен')
      }
      return
    }
    try {
      const state = await evalPage<{
        hasMedia: boolean
        paused: boolean
        ended: boolean
        readyState: number
        currentTime: number
        duration: number
        vol: number
        src: string
        sig: string
        ppLabel: string | null
        adShowing: boolean
        unavailPage: boolean
        repeatState: string | null
      }>(`(() => {
        document.getElementById('onetrust-consent-sdk')?.remove();
        const m = window.__lpGetActiveMedia?.();
        const bar = document.querySelector('[data-testid="now-playing-bar"]');
        const barText = (bar?.textContent || '').trim();
        const hasAdEl = Boolean(document.querySelector('[data-testid="ad-slot-container"], [data-testid="ad-break-indicator"], [data-testid="context-item-info-ad"], a[href*="/ad/"]'));
        const adShowing = hasAdEl || (/\\b(reklama|реклама|advertisement|sponsored)\\b/i.test(barText) && !document.querySelector('[data-testid="now-playing-bar"] a[href*="/album/"]'));
        const switching = Boolean(window.__lpSwitching);
        window.__lpVol = adShowing ? 0 : ${desiredVolume};
        window.__lpFadeMul = (adShowing || switching) ? 0 : 1;
        window.__lpSpeed = ${desiredSpeed};
        if (m) {
          try {
            m.preservesPitch = false;
            if ('webkitPreservesPitch' in m) m.webkitPreservesPitch = false;
            const targetRate = adShowing ? 1 : ${desiredSpeed};
            if (Math.abs(m.playbackRate - targetRate) > 0.005) m.playbackRate = targetRate;
          } catch {}
          if (adShowing || switching) {
            m.muted = true;
            m.volume = 0;
            if (switching) m.pause();
          } else {
            if (Math.abs(m.volume - ${desiredVolume}) > 0.005) m.volume = ${desiredVolume};
            if (m.muted && ${desiredVolume} > 0.0001) m.muted = false;
            if (${wantPlaying ? 'true' : 'false'} && m.paused && !m.ended && m.readyState >= 2) {
              if (window.__lpSpHandlers?.play) window.__lpSpHandlers.play({});
              else m.play().catch(() => {});
            }
          }
        }
        const links = Array.from(document.querySelectorAll('[data-testid="now-playing-bar"] a[href]'))
          .map(a => (a.textContent || '').trim())
          .filter(Boolean);
        const fd = document.querySelector('[data-testid="playback-duration"]')?.textContent || '';
        const ppLabel = document.querySelector('[data-testid="control-button-playpause"]')?.getAttribute('aria-label') || null;
        const repeatState = document.querySelector('[data-testid="control-button-repeat"]')?.getAttribute('aria-checked') || null;
        const mainText = (document.querySelector('main')?.innerText || '').slice(0, 600);
        const mainBtn = document.querySelector('main [data-testid="action-bar-row"] [data-testid="play-button"]');
        const btnDisabled = Boolean(mainBtn && (mainBtn.disabled || mainBtn.getAttribute('aria-disabled') === 'true'));
        const unavailPage = !m && (btnDisabled || /трек недоступен|song is unavailable|track is unavailable|content is not available/i.test(mainText));
        return {
          hasMedia: Boolean(m),
          paused: m ? m.paused : true,
          ended: m ? m.ended : false,
          readyState: m ? m.readyState : 0,
          currentTime: m ? m.currentTime : 0,
          duration: m ? m.duration : 0,
          vol: m ? m.volume : 1,
          src: m ? (m.currentSrc || m.src || '') : '',
          sig: links.join('|') + '|' + fd,
          ppLabel,
          adShowing,
          unavailPage,
          repeatState
        };
      })()`)

      if (sessionId !== activeSessionId) return

      // Ensure Spotify's own Repeat is OFF so tracks never loop indefinitely inside Chrome
      if (state.repeatState && state.repeatState !== 'false' && Date.now() - lastRepeatFixAt > 1500) {
        lastRepeatFixAt = Date.now()
        void evalPage(
          `(() => {
            if (window.__lpCmd) {
              void window.__lpCmd({ endpoint: 'set_repeat', repeating_context: false, repeating_track: false });
            }
            const r = document.querySelector('[data-testid="control-button-repeat"]');
            if (r && r.getAttribute('aria-checked') !== 'false') r.click();
          })()`
        ).catch(() => {})
      }

      // Skip audio ads immediately by reloading the track cleanly while muted
      if (state.adShowing && activeTrackId && Date.now() - adRecoveryAt > 4000) {
        adRecoveryAt = Date.now()
        stopPoll()
        void reloadAndPlayCurrentTrack(sessionId)
        return
      }

      if (!readyEmitted && state.unavailPage && Date.now() - pollStartedAt > 3500) {
        emit({ sessionId, type: 'error', unavailable: true, error: 'Трек удалён или недоступен в Spotify' })
        stopPoll()
        return
      }

      const stillOldTrack =
        Boolean(prevTrackId) &&
        prevTrackId !== activeTrackId &&
        !readyEmitted &&
        (state.sig === '|' ||
          state.sig === '' ||
          (Boolean(prevTrackSig) && state.sig === prevTrackSig) ||
          (Boolean(prevMediaSrc) && state.src === prevMediaSrc && state.currentTime > 1.5))
      if (stillOldTrack) {
        if (Date.now() - pollStartedAt > 6500 && recoveryTriedForSession !== sessionId) {
          recoveryTriedForSession = sessionId
          stopPoll()
          void reloadAndPlayCurrentTrack(sessionId)
        }
        return
      }

      // New track started in now-playing-bar or got a fresh media src: clear switching mute lock
      if (!readyEmitted) {
        await evalPage(
          `if (window.__lpSwitching) {
            window.__lpSwitching = false;
            window.__lpFadeMul = 1;
            const m = window.__lpGetActiveMedia?.();
            if (m) {
              window.__lpApplyVol?.(m);
              if (${desiredVolume} > 0.0001) m.muted = false;
            }
          }`
        ).catch(() => {})
      }

      // Startup watchdog: if Spotify UI got stuck without starting playback after 7.5s, reload once cleanly
      if (!readyEmitted && Date.now() - pollStartedAt > 7500) {
        if (recoveryTriedForSession !== sessionId && activeTrackId) {
          recoveryTriedForSession = sessionId
          stopPoll()
          void reloadAndPlayCurrentTrack(sessionId)
          return
        }
        if (Date.now() - pollStartedAt > 15000) {
          emit({ sessionId, type: 'error', error: 'Spotify: трек не ответил за 15с' })
          stopPoll()
          return
        }
      }

      // Proactive end-of-track cutoff + wrap-around/context-switch guard so Spotify
      // never bursts into the next album track or loops on repeat before Latency switches.
      const nearCutoff =
        readyEmitted &&
        lastDuration > 20 &&
        state.hasMedia &&
        state.currentTime >= lastDuration - 0.24
      const wrappedToStart =
        readyEmitted &&
        wasNearEnd &&
        lastDuration > 20 &&
        lastKnownTime > lastDuration - 5 &&
        state.currentTime < 3
      const contextSwitchedAtEnd =
        readyEmitted &&
        wasNearEnd &&
        Boolean(startTrackSignature) &&
        Boolean(state.sig) &&
        state.sig !== startTrackSignature

      if (readyEmitted && !endedEmitted && (state.ended || nearCutoff || wrappedToStart || contextSwitchedAtEnd)) {
        endedEmitted = true
        wantPlaying = false
        await evalPage(
          `(() => {
            window.__lpFadeMul = 0;
            const m = window.__lpGetActiveMedia?.();
            if (m) { m.muted = true; m.volume = 0; m.pause(); }
            window.__lpSpHandlers?.pause?.({});
          })()`
        ).catch(() => {})
        emit({ sessionId, type: 'ended' })
        stopPoll()
        return
      }

      if (state.hasMedia && state.readyState >= 2 && Number.isFinite(state.duration) && state.duration > 20) {
        if (!readyEmitted) {
          readyEmitted = true
          if (state.sig && state.sig !== '|') startTrackSignature = state.sig
          await pushMirrorMetadataToPage()
          emit({
            sessionId,
            type: 'ready',
            durationSec: state.duration
          })
        } else if (!startTrackSignature && state.sig && state.sig !== '|' && state.currentTime > 1) {
          startTrackSignature = state.sig
        }

        if (Math.abs(state.duration - lastDuration) > 0.5) {
          lastDuration = state.duration
          emit({ sessionId, type: 'duration', durationSec: state.duration })
        }
      }

      if (state.hasMedia && Number.isFinite(state.currentTime) && Date.now() >= ignoreTimeUntil) {
        lastKnownTime = state.currentTime
        if (lastDuration > 5 && state.currentTime >= lastDuration - 2.5) {
          wasNearEnd = true
        }
        emit({ sessionId, type: 'time', timeSec: state.currentTime })
      }

      const playingNow = wantPlaying ? !state.ended && !state.paused : false
      if (lastPlaying !== playingNow && readyEmitted) {
        lastPlaying = playingNow
        void pushMirrorMetadataToPage()
        emit({ sessionId, type: 'playing', playing: playingNow })
      }
    } catch {
      /* page navigating — retry on next tick */
    }
  }, 100)
}

export function warmup(): void {
  if (quitting || activeSessionId > 0) return
  void isAuthed()
    .then(async (authed) => {
      if (!authed || quitting || activeSessionId > 0) return
      await ensureReady()
      if (quitting || activeSessionId > 0) return
      const curUrl = await evalPage<string>('location.href').catch(() => '')
      if (!curUrl.startsWith('https://open.spotify.com') && activeSessionId === 0) {
        await cdpSend('Page.navigate', { url: 'https://open.spotify.com/' }).catch(() => {})
      }
    })
    .catch(() => {})
}

async function navigateAndStartTrack(sessionId: number, bare: string, forceReload = false): Promise<void> {
  if (sessionId !== activeSessionId || quitting) return
  const prevMainSig = await evalPage<string>(
    `(() => {
      const h1 = document.querySelector('main h1')?.textContent || '';
      const links = Array.from(document.querySelectorAll('main a[href*="/track/"], main a[href*="/album/"]'))
        .slice(0, 3)
        .map(a => a.getAttribute('href') || '')
        .join(',');
      return h1 + '|' + links;
    })()`
  ).catch(() => '')

  const curUrl = await evalPage<string>('location.href').catch(() => '')
  if (!forceReload && curUrl.startsWith('https://open.spotify.com')) {
    if (!curUrl.includes(bare)) {
      await evalPage(
        `(() => {
          const a = document.createElement('a');
          a.href = '/track/${encodeURIComponent(bare)}';
          document.body.appendChild(a);
          a.click();
          a.remove();
        })()`
      ).catch(() => {})
      // Wait for SPA router to enter the target track/album URL before reading DOM controls
      let routed = false
      for (let i = 0; i < 20; i++) {
        if (sessionId !== activeSessionId) return
        await new Promise((r) => setTimeout(r, 120))
        const hrefNow = await evalPage<string>('location.href').catch(() => '')
        if (hrefNow.includes(bare)) {
          routed = true
          break
        }
      }
      if (!routed && sessionId === activeSessionId) {
        await cdpSend('Page.navigate', { url: `https://open.spotify.com/track/${encodeURIComponent(bare)}` })
      }
    }
  } else {
    await cdpSend('Page.navigate', { url: `https://open.spotify.com/track/${encodeURIComponent(bare)}` })
  }
  if (sessionId !== activeSessionId) return

  // Wait cleanly for target controls / row to mount — never confuse stale <main> from previous track
  for (let i = 0; i < 40; i++) {
    if (sessionId !== activeSessionId) return
    await new Promise((r) => setTimeout(r, 120))
    const ready = await evalPage<boolean>(
      `(() => {
        document.getElementById('onetrust-accept-btn-handler')?.click();
        document.getElementById('onetrust-consent-sdk')?.remove();
        if (!location.href.includes(${JSON.stringify(bare)})) return false;
        const hasRow = Boolean(document.querySelector('[data-testid="tracklist-row"] a[href*="${bare}"]'));
        if (hasRow) return true;
        const h1 = document.querySelector('main h1')?.textContent || '';
        const links = Array.from(document.querySelectorAll('main a[href*="/track/"], main a[href*="/album/"]'))
          .slice(0, 3)
          .map(a => a.getAttribute('href') || '')
          .join(',');
        const curMainSig = h1 + '|' + links;
        const mainChanged = !${JSON.stringify(prevMainSig)} || curMainSig !== ${JSON.stringify(prevMainSig)};
        const hasMain = Boolean(document.querySelector('main [data-testid="action-bar-row"] [data-testid="play-button"]'));
        if (location.pathname.includes('/track/') && mainChanged && hasMain) return true;
        const mainText = (document.querySelector('main')?.innerText || '').slice(0, 500);
        if (mainChanged && /трек недоступен|song is unavailable|track is unavailable/i.test(mainText)) return true;
        return location.pathname.includes('/album/') && mainChanged;
      })()`
    ).catch(() => false)
    if (ready) break
  }
  if (sessionId !== activeSessionId) return

  await syncVolumeInPage(desiredVolume, 1)

  // Handle virtualized album lists: if redirected to /album/...?highlight=..., scroll until track row mounts
  const startRes = await evalPage<string>(
    `(async () => {
      document.getElementById('onetrust-consent-sdk')?.remove();
      window.__lpVol = ${desiredVolume};
      window.__lpFadeMul = 1;
      const tid = ${JSON.stringify(bare)};
      const findRow = () => Array.from(document.querySelectorAll('[data-testid="tracklist-row"]')).find((r) => r.querySelector('a[href*="' + tid + '"]'));
      let row = findRow();
      if (!row && location.pathname.includes('/album/')) {
        const scroller = document.querySelector('main [data-overlayscrollbars-viewport], main')?.closest('[data-overlayscrollbars-viewport]') || document.querySelector('main');
        let lastTop = -1;
        for (let step = 0; step < 25 && !row; step++) {
          const curTop = scroller ? scroller.scrollTop : window.scrollY;
          if (curTop === lastTop && step > 1) break;
          lastTop = curTop;
          if (scroller) scroller.scrollBy(0, 600);
          else window.scrollBy(0, 600);
          await new Promise(r => setTimeout(r, 50));
          row = findRow();
        }
      }
      if (row) {
        row.scrollIntoView({ block: 'center' });
        const rb = row.querySelector('button[data-testid="play-button"], button[aria-label*="Слушать"], button[aria-label*="Play"], button');
        if (rb) {
          if (rb.disabled || rb.getAttribute('aria-disabled') === 'true') return 'unavailable';
          const lbl = rb.getAttribute('aria-label') || '';
          if (!/пауза|pause/i.test(lbl)) rb.click();
          return 'row-play';
        }
      }
      // On /album/ pages never fall back to album-level play button (that would play track #1!)
      if (!location.pathname.includes('/album/')) {
        const mb = document.querySelector('main [data-testid="action-bar-row"] [data-testid="play-button"]');
        if (mb) {
          if (mb.disabled || mb.getAttribute('aria-disabled') === 'true') return 'unavailable';
          const lbl = mb.getAttribute('aria-label') || '';
          if (!/пауза|pause/i.test(lbl)) mb.click();
          return 'main-play';
        }
      }
      const mainText = (document.querySelector('main')?.innerText || '').slice(0, 500);
      if (/трек недоступен|song is unavailable|track is unavailable/i.test(mainText)) return 'unavailable';
      return 'none';
    })()`
  ).catch(() => 'none')

  if (sessionId !== activeSessionId) return
  if (startRes === 'unavailable') {
    emit({ sessionId, type: 'error', unavailable: true, error: 'Трек удалён или недоступен в Spotify' })
    return
  }

  startPoll(sessionId)

  // Quick unpause nudge ONLY after Spotify switched away from the previous track's bar/media
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 320))
    if (sessionId !== activeSessionId || !wantPlaying || readyEmitted) break
    await evalPage(
      `(() => {
        const links = Array.from(document.querySelectorAll('[data-testid="now-playing-bar"] a[href]'))
          .map(a => (a.textContent || '').trim()).filter(Boolean);
        const fd = document.querySelector('[data-testid="playback-duration"]')?.textContent || '';
        const curSig = links.join('|') + '|' + fd;
        if (${JSON.stringify(prevTrackId && prevTrackId !== bare ? prevTrackSig : '')} && curSig === ${JSON.stringify(prevTrackSig)}) {
          return false;
        }
        const m = window.__lpGetActiveMedia?.();
        if (m && !m.paused && m.currentTime > 0.15) return true;
        if (window.__lpSpHandlers?.play) {
          window.__lpSpHandlers.play({});
        } else {
          const pp = document.querySelector('[data-testid="control-button-playpause"]');
          const lbl = pp?.getAttribute('aria-label') || '';
          if (pp && !/пауза|pause/i.test(lbl)) pp.click();
        }
        return false;
      })()`
    ).catch(() => {})
  }
}

async function reloadAndPlayCurrentTrack(sessionId: number): Promise<void> {
  if (sessionId !== activeSessionId || !activeTrackId || !cdpWs?.isOpen()) return
  await navigateAndStartTrack(sessionId, activeTrackId, true).catch(() => {})
}

export async function playTrack(
  trackId: string,
  sessionId: number,
  initialVolume?: number
): Promise<void> {
  const bare = trackId.replace(/^sp:/, '').trim()
  if (!bare) throw new Error('Spotify: некорректный ID трека')

  const authed = await isAuthed()
  if (!authed) {
    emit({ sessionId, type: 'error', error: 'Spotify: войдите в аккаунт в Настройках' })
    return
  }

  prevTrackId = activeTrackId
  prevTrackSig = startTrackSignature
  prevMediaSrc = ''
  activeSessionId = sessionId
  activeTrackId = bare
  if (typeof initialVolume === 'number' && Number.isFinite(initialVolume)) {
    desiredVolume = clamp01(initialVolume)
  }
  wantPlaying = true
  lastPlaying = null
  lastDuration = 0
  lastKnownTime = 0
  readyEmitted = false
  endedEmitted = false
  wasNearEnd = false
  startTrackSignature = ''
  ignoreTimeUntil = 0
  recoveryTriedForSession = 0
  streamRecoverCount = 0

  const run = async (): Promise<void> => {
    if (sessionId !== activeSessionId || quitting) return
    await ensureReady()
    if (sessionId !== activeSessionId || quitting) return

    await syncVolumeSeedScript()

    // Capture old media src/signature, mute & pause lingering track before switching
    const prevSnap = await evalPage<{ sig: string; src: string }>(
      `(() => {
        window.__lpVol = ${desiredVolume};
        window.__lpFadeMul = 0;
        window.__lpSwitching = ${prevTrackId && prevTrackId !== bare ? 'true' : 'false'};
        for (const el of window.__lpMedia || []) {
          try { el.muted = true; el.volume = 0; el.pause(); } catch {}
        }
        const m = window.__lpGetActiveMedia?.();
        const src = m ? (m.currentSrc || m.src || '') : '';
        if (m) { m.muted = true; m.volume = 0; m.pause(); }
        window.__lpSpHandlers?.pause?.({});
        const links = Array.from(document.querySelectorAll('[data-testid="now-playing-bar"] a[href]'))
          .map(a => (a.textContent || '').trim()).filter(Boolean);
        const fd = document.querySelector('[data-testid="playback-duration"]')?.textContent || '';
        return { sig: links.join('|') + '|' + fd, src };
      })()`
    ).catch(() => ({ sig: '', src: '' }))
    if (sessionId !== activeSessionId || quitting) return
    if (prevSnap?.sig) prevTrackSig = prevSnap.sig
    if (prevSnap?.src) prevMediaSrc = prevSnap.src

    await navigateAndStartTrack(sessionId, bare, false)
  }

  const next = navChain.then(run, run)
  navChain = next.catch(() => {})
  await next
}

export async function play(sessionId: number): Promise<void> {
  if (sessionId !== activeSessionId || !cdpWs) return
  wantPlaying = true
  await syncVolumeInPage(desiredVolume, 1)
  await pushMirrorMetadataToPage()
  await evalPage(
    `(() => {
      if (window.__lpSpHandlers?.play) { window.__lpSpHandlers.play({}); return; }
      const pp = document.querySelector('[data-testid="control-button-playpause"]');
      if (pp && !/пауза|pause/i.test(pp.getAttribute('aria-label') || '')) pp.click();
      window.__lpGetActiveMedia?.()?.play()?.catch(() => {});
    })()`
  ).catch(() => {})
  lastPlaying = true
  emit({ sessionId, type: 'playing', playing: true })
}

export async function pause(sessionId: number): Promise<void> {
  if (sessionId !== activeSessionId || !cdpWs) return
  wantPlaying = false
  await pushMirrorMetadataToPage()
  await evalPage(
    `(() => {
      if (window.__lpSpHandlers?.pause) { window.__lpSpHandlers.pause({}); return; }
      const pp = document.querySelector('[data-testid="control-button-playpause"]');
      if (pp && /пауза|pause/i.test(pp.getAttribute('aria-label') || '')) pp.click();
      window.__lpGetActiveMedia?.()?.pause();
    })()`
  ).catch(() => {})
  lastPlaying = false
  emit({ sessionId, type: 'playing', playing: false })
}

export async function seek(sessionId: number, sec: number): Promise<void> {
  if (sessionId !== activeSessionId || !cdpWs) return
  const target = Math.max(0, Number(sec) || 0)
  const targetMs = Math.round(target * 1000)
  ignoreTimeUntil = Date.now() + 900
  lastKnownTime = target

  const res = await evalPage<{ ok?: boolean }>(
    `window.__lpCmd ? window.__lpCmd({ endpoint: 'seek_to', value: ${targetMs} }) : Promise.resolve({ ok: false })`
  ).catch(() => ({ ok: false }))

  if (!res?.ok) {
    // Fallback to UI progress bar click if connect-state device id wasn't captured yet
    const box = await evalPage<{ x: number; y: number } | null>(
      `(() => {
        document.getElementById('onetrust-consent-sdk')?.remove();
        const durSec = window.__lpGetActiveMedia?.()?.duration || ${lastDuration || 200};
        const frac = Math.min(0.99, Math.max(0.01, ${target} / Math.max(1, durSec)));
        const b = document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar"]')?.getBoundingClientRect();
        return b && b.width > 10 ? { x: Math.round(b.left + b.width * frac), y: Math.round(b.top + b.height * 0.5) } : null;
      })()`
    ).catch(() => null)
    if (box) {
      await cdpSend('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }).catch(() => {})
      await cdpSend('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: box.x,
        y: box.y,
        button: 'left',
        clickCount: 1
      }).catch(() => {})
      await new Promise((r) => setTimeout(r, 40))
      await cdpSend('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: box.x,
        y: box.y,
        button: 'left',
        clickCount: 1
      }).catch(() => {})
    }
  }
  emit({ sessionId, type: 'time', timeSec: target })
}

export async function setVolume(sessionId: number, vol: number): Promise<void> {
  if (sessionId !== activeSessionId) return
  desiredVolume = clamp01(Number(vol) || 0)
  await syncVolumeSeedScript()
  await syncVolumeInPage(desiredVolume, 1)
}

export async function setSpeed(speed: number): Promise<void> {
  const s = Number.isFinite(speed) ? Math.min(2.0, Math.max(0.5, Math.round(speed * 20) / 20)) : 1
  desiredSpeed = s
  if (!cdpWs?.isOpen()) return
  await evalPage(
    `(() => {
      window.__lpSpeed = ${s};
      for (const el of window.__lpMedia || []) {
        try {
          el.preservesPitch = false;
          if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = false;
          el.playbackRate = ${s};
        } catch {}
      }
      const m = window.__lpGetActiveMedia?.();
      if (m) {
        try {
          m.preservesPitch = false;
          if ('webkitPreservesPitch' in m) m.webkitPreservesPitch = false;
          m.playbackRate = ${s};
        } catch {}
      }
    })()`
  ).catch(() => {})
}

export async function stop(sessionId?: number): Promise<void> {
  if (sessionId !== undefined && sessionId !== activeSessionId) return
  wantPlaying = false
  activeSessionId++
  activeTrackId = ''
  lastPushedMetaKey = ''
  stopPoll()
  await evalPage(
    `(() => {
      window.__lpSpHandlers?.pause?.({});
      window.__lpGetActiveMedia?.()?.pause();
    })()`
  ).catch(() => {})
}

export function resetSession(): void {
  wantPlaying = false
  activeSessionId++
  activeTrackId = ''
  lastPushedMetaKey = ''
  stopPoll()
  killBrowser()
}

export function dispose(): void {
  quitting = true
  stopPoll()
  killBrowser()
}
