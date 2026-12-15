import { BrowserWindow, app, ipcMain, session } from 'electron'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'

const YTM_PLAYER_PARTITION = 'persist:ytmplayer'
const HANDOFF_INTERVAL_SEC = 29
const PREP_LEAD_SEC = 12
const CROSSFADE_MS = 1400

export interface YtmPlayerEvent {
  sessionId: number
  type: 'ready' | 'time' | 'duration' | 'playing' | 'ended' | 'error'
  timeSec?: number
  durationSec?: number
  playing?: boolean
  error?: string
  loudnessLufs?: number
}

export interface MirrorMetadata {
  title: string
  artist?: string
  album?: string
  artwork?: string
  playing?: boolean
  positionSec?: number
  durationSec?: number
  playbackRate?: number
}

export type SmtcAction =
  | 'play'
  | 'pause'
  | 'nexttrack'
  | 'previoustrack'
  | 'seekto'
  | 'seekbackward'
  | 'seekforward'

type EventSink = (ev: YtmPlayerEvent) => void
type SmtcSink = (action: SmtcAction, arg?: number) => void
type LevelsSink = (bins: number[]) => void

interface StandbyReady {
  idx: number
  sessionId: number
  videoId: string
  tSec: number
  createdAt: number
}

const slots: [BrowserWindow | null, BrowserWindow | null] = [null, null]
let activeIdx = 0
const readyPromises: [Promise<void> | null, Promise<void> | null] = [null, null]
let pollTimer: NodeJS.Timeout | null = null
let quitting = false

let activeSessionId = 0
let activeVideoId = ''
let desiredVolume = 1
let desiredSpeed = 1
let wantPlaying = false
let lastPlaying: boolean | null = null
let lastDuration = 0
let lastKnownTime = 0
let segmentStartSec = 0
let endedEmitted = false
let readyEmitted = false
let hadAd = false
let wasNearEnd = false
let ignoreTimeUntil = 0

let standbyPrepTarget: number | null = null
let standbyReady: StandbyReady | null = null
let handoffInFlight = false
let recoveryInFlight = false
let recoverCount = 0
let mirrorMeta: MirrorMetadata | null = null
let preloadPath: string | null = null
let smtcIpcWired = false
let eqGains: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
let eqEnabled = false

let sink: EventSink | null = null
let smtcSink: SmtcSink | null = null
let levelsSink: LevelsSink | null = null

export function setEventSink(cb: EventSink): void {
  sink = cb
}

export function setSmtcSink(cb: SmtcSink): void {
  smtcSink = cb
}

export function setLevelsSink(cb: LevelsSink): void {
  levelsSink = cb
}

export async function setEq(gains: number[], enabled: boolean): Promise<void> {
  eqGains = Array.isArray(gains) && gains.length === 10 ? gains.map((g) => Number(g) || 0) : eqGains
  eqEnabled = Boolean(enabled)
  const payload = JSON.stringify(eqGains)
  for (const w of slots) {
    if (!w || w.isDestroyed()) continue
    await w.webContents
      .executeJavaScript(`window.__lpSetEq?.(${payload}, ${eqEnabled ? 'true' : 'false'})`)
      .catch(() => {})
  }
}

export async function setSpeed(speed: number): Promise<void> {
  const s = Number.isFinite(speed) ? Math.min(2.0, Math.max(0.5, Math.round(speed * 20) / 20)) : 1
  desiredSpeed = s
  for (const w of slots) {
    if (!w || w.isDestroyed()) continue
    await w.webContents
      .executeJavaScript(`window.__lpSetSpeed?.(${s}, 180)`)
      .catch(() => {})
  }
  const aw = activeWin()
  if (aw) void pushMirrorMetadataToWin(aw)
}

let lastPushedMetaKey = ''

export function setMirrorMetadata(meta: MirrorMetadata | null): void {
  mirrorMeta = meta ? { ...meta } : null
  const nextKey = mirrorMeta
    ? `${mirrorMeta.title}|${mirrorMeta.artist || ''}|${mirrorMeta.album || ''}|${mirrorMeta.artwork || ''}|${Boolean(mirrorMeta.playing)}|${Math.round(mirrorMeta.positionSec ?? 0)}|${Math.round(mirrorMeta.durationSec ?? 0)}|${mirrorMeta.playbackRate ?? desiredSpeed}`
    : ''
  if (nextKey === lastPushedMetaKey) return
  lastPushedMetaKey = nextKey
  const w = activeWin()
  if (w) void pushMirrorMetadataToWin(w)
}

function emit(ev: YtmPlayerEvent): void {
  sink?.(ev)
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
}

function getCleanUa(): string {
  const ses = session.fromPartition(YTM_PLAYER_PARTITION)
  return ses.getUserAgent().replace(/\s*Electron\/[^\s]+/, '')
}

function activeWin(): BrowserWindow | null {
  const w = slots[activeIdx]
  return w && !w.isDestroyed() ? w : null
}

async function ensurePlayerPreload(): Promise<string> {
  if (preloadPath) return preloadPath
  if (!smtcIpcWired) {
    smtcIpcWired = true
    const ALLOWED = new Set<string>([
      'play',
      'pause',
      'nexttrack',
      'previoustrack',
      'seekto',
      'seekbackward',
      'seekforward'
    ])
    ipcMain.on('ytm:smtcAction', (_e, action: string, arg?: unknown) => {
      if (!ALLOWED.has(action)) return
      const num = typeof arg === 'number' && Number.isFinite(arg) ? arg : undefined
      smtcSink?.(action as SmtcAction, num)
    })
    ipcMain.on('ytm:levels', (e, bins: unknown) => {
      const aw = activeWin()
      if (!aw || aw.isDestroyed() || e.sender !== aw.webContents) return
      if (Array.isArray(bins) && bins.length > 0) {
        levelsSink?.(bins as number[])
      }
    })
  }
  const file = join(app.getPath('userData'), 'ytm-player-preload.js')
  const code = `const { contextBridge, ipcRenderer, webFrame } = require('electron');
const ALLOWED = new Set(['play', 'pause', 'nexttrack', 'previoustrack', 'seekto', 'seekbackward', 'seekforward']);
contextBridge.exposeInMainWorld('__lpSmtcEmit', (action, arg) => {
  if (ALLOWED.has(action)) {
    ipcRenderer.send('ytm:smtcAction', action, typeof arg === 'number' && Number.isFinite(arg) ? arg : undefined);
  }
});
contextBridge.exposeInMainWorld('__lpSendLevels', (bins) => {
  if (Array.isArray(bins)) ipcRenderer.send('ytm:levels', bins);
});
webFrame.executeJavaScript(\`(() => {
  if (window.__lpPreloadDone) return;
  window.__lpPreloadDone = true;
  window.__lpVol = 1;
  window.__lpFadeMul = 1;
  window.__lpSpeed = 1;
  window.__lpEqState = { gains: [0,0,0,0,0,0,0,0,0,0], enabled: false };
  window.__lpEqConnected = new WeakSet();

  const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const applyToneSmoothing = () => {
    const ctx = window.__lpEqCtx;
    const hp = window.__lpSpeedHp;
    const sf = window.__lpSpeedSoft;
    if (!ctx || !hp || !sf) return;
    const now = ctx.currentTime;
    const s = typeof window.__lpSpeed === 'number' ? window.__lpSpeed : 1;
    const hpFreq = s < 1 ? Math.min(38, 20 + (1 - s) * 36) : 18;
    const shelfGain = s > 1 ? Math.max(-4, -(s - 1) * 4.5) : 0;
    const shelfFreq = s > 1 ? Math.max(7000, 10500 - (s - 1) * 3000) : 9500;
    hp.frequency.setTargetAtTime(hpFreq, now, 0.04);
    sf.frequency.setTargetAtTime(shelfFreq, now, 0.04);
    sf.gain.setTargetAtTime(shelfGain, now, 0.04);
  };
  window.__lpEnsureEq = function(el) {
    if (!el || window.__lpEqConnected.has(el)) {
      if (window.__lpEqCtx && window.__lpEqCtx.state === 'suspended') {
        window.__lpEqCtx.resume().catch(() => {});
      }
      return;
    }
    try {
      let ctx = window.__lpEqCtx;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        const filters = EQ_FREQS.map((f, i) => {
          const b = ctx.createBiquadFilter();
          b.type = 'peaking';
          b.frequency.value = f;
          b.Q.value = 1.1;
          b.gain.value = window.__lpEqState.enabled ? (window.__lpEqState.gains[i] || 0) : 0;
          return b;
        });
        const speedHp = ctx.createBiquadFilter();
        speedHp.type = 'highpass';
        speedHp.Q.value = 0.707;
        speedHp.frequency.value = 18;
        const speedSoft = ctx.createBiquadFilter();
        speedSoft.type = 'highshelf';
        speedSoft.frequency.value = 9500;
        speedSoft.gain.value = 0;

        const fadeGain = ctx.createGain();
        fadeGain.gain.value = typeof window.__lpFadeMul === 'number' ? window.__lpFadeMul : 1;
        fadeGain.connect(filters[0]);
        for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
        filters[filters.length - 1].connect(speedHp);
        speedHp.connect(speedSoft);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.82;
        speedSoft.connect(analyser);
        analyser.connect(ctx.destination);
        window.__lpEqCtx = ctx;
        window.__lpFadeGain = fadeGain;
        window.__lpEqFilters = filters;
        window.__lpSpeedHp = speedHp;
        window.__lpSpeedSoft = speedSoft;
        window.__lpAnalyser = analyser;
        window.__lpFreqBuf = new Uint8Array(analyser.frequencyBinCount);
        applyToneSmoothing();
      }
      const src = ctx.createMediaElementSource(el);
      src.connect(window.__lpFadeGain);
      window.__lpEqConnected.add(el);
      if (window.__lpFadeGain && ctx) {
        const now = ctx.currentTime;
        const target = typeof window.__lpFadeMul === 'number' ? window.__lpFadeMul : 1;
        window.__lpFadeGain.gain.cancelScheduledValues(now);
        window.__lpFadeGain.gain.setValueAtTime(target, now);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch {}
  };

  window.__lpSetFadeGain = function(val, rampMs) {
    const target = Math.min(1, Math.max(0, Number.isFinite(val) ? val : 1));
    window.__lpFadeMul = target;
    const fg = window.__lpFadeGain;
    const ctx = window.__lpEqCtx;
    if (fg && ctx) {
      try {
        const now = ctx.currentTime;
        const p = fg.gain;
        p.cancelScheduledValues(now);
        p.setValueAtTime(p.value, now);
        if (rampMs && rampMs > 0) p.linearRampToValueAtTime(target, now + rampMs / 1000);
        else p.setValueAtTime(target, now);
        return;
      } catch {}
    }
    const v = document.querySelector('video');
    if (v) window.__lpApplyVol?.(v);
  };

  window.__lpSetEq = function(gains, enabled) {
    window.__lpEqState = {
      gains: Array.isArray(gains) && gains.length === 10 ? gains.slice() : [0,0,0,0,0,0,0,0,0,0],
      enabled: Boolean(enabled)
    };
    const filters = window.__lpEqFilters;
    if (filters) {
      for (let i = 0; i < filters.length; i++) {
        filters[i].gain.value = window.__lpEqState.enabled ? (window.__lpEqState.gains[i] || 0) : 0;
      }
    }
  };

  window.__lpSetSpeed = function(speed, rampMs) {
    const target = Math.min(2, Math.max(0.5, Number.isFinite(speed) ? speed : 1));
    window.__lpSpeed = target;
    applyToneSmoothing();
    if (window.__lpSpeedTimer) { clearInterval(window.__lpSpeedTimer); window.__lpSpeedTimer = null; }
    const v = document.querySelector('video');
    if (!v) return;
    try {
      v.preservesPitch = false;
      if ('webkitPreservesPitch' in v) v.webkitPreservesPitch = false;
    } catch {}
    const cur = Number.isFinite(v.playbackRate) ? v.playbackRate : 1;
    if (!rampMs || rampMs <= 0 || v.paused || Math.abs(cur - target) < 0.005) {
      try { v.playbackRate = target; v.defaultPlaybackRate = target; } catch {}
      return;
    }
    const start = Date.now();
    window.__lpSpeedTimer = setInterval(() => {
      const p = Math.min(1, Math.max(0, (Date.now() - start) / rampMs));
      const eased = 1 - Math.pow(1 - p, 3);
      const val = cur + (target - cur) * eased;
      try { v.playbackRate = val; v.defaultPlaybackRate = val; } catch {}
      if (p >= 1) {
        clearInterval(window.__lpSpeedTimer);
        window.__lpSpeedTimer = null;
        try { v.playbackRate = target; } catch {}
      }
    }, 16);
  };

  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() {
    window.__lpEnsureEq?.(this);
    try {
      this.preservesPitch = false;
      if ('webkitPreservesPitch' in this) this.webkitPreservesPitch = false;
      if (typeof window.__lpSpeed === 'number' && Math.abs(this.playbackRate - window.__lpSpeed) > 0.005) {
        this.playbackRate = window.__lpSpeed;
      }
    } catch {}
    return origPlay.apply(this, arguments);
  };

  if (!window.__lpLevelsTimer) {
    window.__lpLevelsTimer = setInterval(() => {
      const an = window.__lpAnalyser;
      const buf = window.__lpFreqBuf;
      const v = document.querySelector('video');
      if (!an || !buf || !v || v.paused || v.muted || v.volume <= 0.001 || window.__lpFadeMul <= 0.05) return;
      an.getByteFrequencyData(buf);
      const usable = Math.floor(buf.length * 0.7);
      const n = 24;
      const out = new Array(n);
      let total = 0;
      for (let i = 0; i < n; i++) {
        const start = Math.floor((i / n) * usable);
        const end = Math.max(start + 1, Math.floor(((i + 1) / n) * usable));
        let sum = 0;
        for (let j = start; j < end; j++) sum += buf[j];
        const val = sum / (end - start) / 255;
        out[i] = val;
        total += val;
      }
      if (total > 0.01) window.__lpSendLevels?.(out);
    }, 33);
  }

  // Composition-safe volume lock (base volume * crossfade multiplier, or GainNode when Web Audio connected)
  const volDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
  if (volDesc && volDesc.get && volDesc.set) {
    window.__lpApplyVol = function(el) {
      if (!el) return;
      const base = window.__lpVol ?? 1;
      const mul = window.__lpEqConnected?.has(el) ? 1 : (window.__lpFadeMul ?? 1);
      volDesc.set.call(el, Math.min(1, Math.max(0, base * mul)));
    };
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get() { return volDesc.get.call(this); },
      set(val) {
        const base = typeof window.__lpVol === 'number' ? window.__lpVol : val;
        const mul = window.__lpEqConnected?.has(this)
          ? 1
          : (typeof window.__lpFadeMul === 'number' ? window.__lpFadeMul : 1);
        volDesc.set.call(this, Math.min(1, Math.max(0, base * mul)));
      }
    });
  }

  // Isolate Windows MediaSession / hardware media keys from music.youtube.com scripts
  try {
    const ms = navigator.mediaSession;
    const msProto = typeof MediaSession !== 'undefined' ? MediaSession.prototype : Object.getPrototypeOf(ms);
    if (ms && msProto) {
      const realMetaDesc = Object.getOwnPropertyDescriptor(msProto, 'metadata');
      const realStateDesc = Object.getOwnPropertyDescriptor(msProto, 'playbackState');
      const realSetAction = msProto.setActionHandler;
      const realSetPos = msProto.setPositionState;

      // Mirror Latency controls onto SMTC so media keys always drive Latency, never YT
      if (realSetAction) {
        for (const act of ['play', 'pause', 'nexttrack', 'previoustrack', 'seekto', 'seekbackward', 'seekforward']) {
          try {
            realSetAction.call(ms, act, (details) => {
              const arg = details && (details.seekTime ?? details.seekOffset);
              window.__lpSmtcEmit?.(act, typeof arg === 'number' ? arg : undefined);
            });
          } catch {}
        }
      }

      window.__lpMsSync = function(meta, playbackState, posState) {
        try {
          const metaKey = meta ? JSON.stringify(meta) : '';
          if (realMetaDesc && realMetaDesc.set && window.__lpLastMsMetaKey !== metaKey) {
            window.__lpLastMsMetaKey = metaKey;
            if (meta && meta.title) {
              realMetaDesc.set.call(ms, new MediaMetadata({
                title: meta.title,
                artist: meta.artist || '',
                album: meta.album || '',
                artwork: meta.artwork ? [{ src: meta.artwork, sizes: '512x512' }] : []
              }));
            } else {
              realMetaDesc.set.call(ms, null);
            }
          }
          if (realStateDesc && realStateDesc.set && playbackState && window.__lpLastMsState !== playbackState) {
            window.__lpLastMsState = playbackState;
            realStateDesc.set.call(ms, playbackState);
          }
          if (realSetPos && posState && posState.duration > 0 && Number.isFinite(posState.duration)) {
            realSetPos.call(ms, {
              duration: posState.duration,
              position: Math.max(0, Math.min(posState.position || 0, posState.duration)),
              playbackRate: posState.playbackRate > 0 ? posState.playbackRate : 1
            });
          }
        } catch {}
      };

      // Prevent YouTube Music scripts from overwriting metadata, state, position, or key handlers
      try {
        Object.defineProperty(msProto, 'metadata', {
          configurable: true,
          get() { return realMetaDesc?.get ? realMetaDesc.get.call(this) : null; },
          set() { /* locked by Latency */ }
        });
      } catch {}
      try {
        Object.defineProperty(msProto, 'playbackState', {
          configurable: true,
          get() { return realStateDesc?.get ? realStateDesc.get.call(this) : 'none'; },
          set() { /* locked by Latency */ }
        });
      } catch {}
      try { msProto.setActionHandler = function() {}; } catch {}
      try { msProto.setPositionState = function() {}; } catch {}
    }
  } catch {}
})();\`).catch(() => {});
`
  await fsp.writeFile(file, code, 'utf-8')
  preloadPath = file
  return file
}

async function pushMirrorMetadataToWin(w: BrowserWindow): Promise<void> {
  if (w.isDestroyed()) return
  const payload = mirrorMeta
    ? JSON.stringify({
        title: mirrorMeta.title,
        artist: mirrorMeta.artist || '',
        album: mirrorMeta.album || '',
        artwork: mirrorMeta.artwork || ''
      })
    : 'null'
  const pbState = wantPlaying ? 'playing' : 'paused'
  const dur = mirrorMeta?.durationSec && mirrorMeta.durationSec > 0 ? mirrorMeta.durationSec : lastDuration
  const pos = mirrorMeta?.positionSec != null ? mirrorMeta.positionSec : lastKnownTime
  const posPayload =
    dur > 0 && Number.isFinite(dur)
      ? JSON.stringify({
          duration: dur,
          position: Math.max(0, Math.min(pos, dur)),
          playbackRate: mirrorMeta?.playbackRate || desiredSpeed || 1
        })
      : 'null'
  await w.webContents
    .executeJavaScript(`window.__lpMsSync?.(${payload}, ${JSON.stringify(pbState)}, ${posPayload})`)
    .catch(() => {})
}

async function syncVolumeHookInPage(
  w: BrowserWindow,
  vol: number,
  fadeMul = 1
): Promise<void> {
  if (w.isDestroyed()) return
  await w.webContents
    .executeJavaScript(
      `(() => {
        window.__lpVol = ${vol};
        window.__lpFadeMul = ${fadeMul};
        try {
          const pct = Math.round(${vol} * 100);
          localStorage.setItem('yt-player-volume', JSON.stringify({
            data: JSON.stringify({ volume: pct, muted: false }),
            creation: Date.now(),
            expiration: Date.now() + 2592000000
          }));
        } catch {}
        if (!window.__lpPreloadDone) {
          window.__lpPreloadDone = true;
          const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
          if (desc && desc.get && desc.set) {
            Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
              configurable: true,
              get() { return desc.get.call(this); },
              set(val) {
                const eff = Math.min(1, Math.max(0, (typeof window.__lpVol === 'number' ? window.__lpVol : val) * (typeof window.__lpFadeMul === 'number' ? window.__lpFadeMul : 1)));
                desc.set.call(this, eff);
              }
            });
          }
        }
        const v = document.querySelector('video');
        window.__lpSetEq?.(${JSON.stringify(eqGains)}, ${eqEnabled ? 'true' : 'false'});
        window.__lpSetSpeed?.(${desiredSpeed}, 0);
        if (v) {
          window.__lpEnsureEq?.(v);
          window.__lpSetFadeGain?.(${fadeMul}, 0);
          v.volume = ${vol};
          if (v.muted && ${vol} * ${fadeMul} > 0.0001) v.muted = false;
        }
      })()`
    )
    .catch(() => {})
}

async function getOrCreateSlot(idx: 0 | 1): Promise<BrowserWindow> {
  const existing = slots[idx]
  if (existing && !existing.isDestroyed()) return existing

  const preload = await ensurePlayerPreload()
  const ses = session.fromPartition(YTM_PLAYER_PARTITION)
  const ua = getCleanUa()
  await ses.setUserAgent(ua)

  const w = new BrowserWindow({
    width: 1180,
    height: 780,
    show: false,
    autoHideMenuBar: true,
    title: 'Latency',
    webPreferences: {
      partition: YTM_PLAYER_PARTITION,
      preload,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  w.webContents.setUserAgent(ua)
  w.webContents.setAudioMuted(true)

  w.on('close', (e) => {
    if (!quitting && !w.isDestroyed()) {
      e.preventDefault()
      w.hide()
    }
  })
  w.on('closed', () => {
    if (slots[idx] === w) slots[idx] = null
    readyPromises[idx] = null
  })

  slots[idx] = w
  return w
}

async function dismissConsentIfNeeded(w: BrowserWindow): Promise<void> {
  if (w.isDestroyed()) return
  const url = w.webContents.getURL()
  if (!url.includes('consent.youtube.com')) return
  await w.webContents
    .executeJavaScript(
      `(() => {
        const btn = document.querySelector('form button[aria-label*="Reject"], form button[aria-label*="Отклонить"], form button');
        if (btn) btn.click();
        return !!btn;
      })()`
    )
    .catch(() => {})
  const deadline = Date.now() + 8000
  while (Date.now() < deadline && !w.isDestroyed()) {
    if (w.webContents.getURL().startsWith('https://music.youtube.com')) break
    await new Promise((r) => setTimeout(r, 250))
  }
}

export async function ensureReady(idx: 0 | 1 = activeIdx as 0 | 1): Promise<BrowserWindow> {
  const w = await getOrCreateSlot(idx)
  if (!readyPromises[idx]) {
    readyPromises[idx] = (async () => {
      try {
        const current = w.webContents.getURL()
        if (!current.startsWith('https://music.youtube.com')) {
          await w.loadURL('https://music.youtube.com/')
          await new Promise((r) => setTimeout(r, 1200))
          await dismissConsentIfNeeded(w)
        }
        const deadline = Date.now() + 10000
        while (Date.now() < deadline && !w.isDestroyed()) {
          await dismissConsentIfNeeded(w)
          const hasApp = await w.webContents
            .executeJavaScript('Boolean(document.querySelector("ytmusic-app"))')
            .catch(() => false)
          if (hasApp) break
          await new Promise((r) => setTimeout(r, 250))
        }
        await syncVolumeHookInPage(w, desiredVolume, 1)
        await pushMirrorMetadataToWin(w)
      } catch (err) {
        readyPromises[idx] = null
        throw err
      }
    })()
  }
  await readyPromises[idx]
  return w
}

/** Pre-warm music.youtube.com silently after launch so the first YT track starts quickly. */
export function warmup(): void {
  if (quitting) return
  void ensureReady(0).catch(() => {
    readyPromises[0] = null
  })
}

export async function showWindow(targetUrl?: string): Promise<void> {
  const idx = (activeIdx === 1 ? 1 : 0) as 0 | 1
  const w = await getOrCreateSlot(idx)
  if (targetUrl) {
    await w.loadURL(targetUrl).catch(() => {})
  } else if (!w.webContents.getURL().startsWith('https://music.youtube.com')) {
    await ensureReady(idx).catch(() => {})
  }
  if (!w.isDestroyed()) {
    w.show()
    w.focus()
  }
}

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function clearStandby(discardPage = false): void {
  standbyPrepTarget = null
  standbyReady = null
  const sbIdx = activeIdx === 0 ? 1 : 0
  const sb = slots[sbIdx]
  if (sb && !sb.isDestroyed()) {
    sb.webContents.setAudioMuted(true)
    void sb.webContents
      .executeJavaScript(
        `(() => {
          if (window.__lpFadeTimer) { clearInterval(window.__lpFadeTimer); window.__lpFadeTimer = null; }
          window.__lpFadeMul = 1;
          const v = document.querySelector('video');
          if (v) { v.playbackRate = 1; v.pause(); }
        })()`
      )
      .catch(() => {})
    if (discardPage && sb.webContents.getURL().startsWith('https://music.youtube.com')) {
      void sb.loadURL('about:blank').catch(() => {})
      readyPromises[sbIdx] = null
    }
  }
}

function isFatalPermanentError(errText: string | null): boolean {
  if (!errText) return false
  return /private|unavailable|sign in|age|недоступ|приватн|войд/i.test(errText)
}

async function prepareStandby(sessionId: number, videoId: string, targetSec: number): Promise<void> {
  const sbIdx = (activeIdx === 0 ? 1 : 0) as 0 | 1
  try {
    const sb = await getOrCreateSlot(sbIdx)
    if (sessionId !== activeSessionId || videoId !== activeVideoId || sb.isDestroyed()) return
    sb.webContents.setAudioMuted(true)
    const startAt = Math.max(1, Math.floor(targetSec) - 2)
    await sb.loadURL(
      `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${startAt}`
    )
    if (sessionId !== activeSessionId || videoId !== activeVideoId || sb.isDestroyed()) return
    await dismissConsentIfNeeded(sb)
    await syncVolumeHookInPage(sb, desiredVolume, 0)
    await pushMirrorMetadataToWin(sb)

    for (let i = 0; i < 48; i++) {
      if (sessionId !== activeSessionId || videoId !== activeVideoId || sb.isDestroyed()) return
      await new Promise((r) => setTimeout(r, 200))
      const res = (await sb.webContents
        .executeJavaScript(
          `(() => {
            const v = document.querySelector('video');
            const mp = document.getElementById('movie_player');
            const ad = Boolean(mp && mp.classList.contains('ad-showing'));
            if (ad) {
              if (v) v.muted = true;
              document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern')?.click();
              return { ad: true };
            }
            if (!v || !mp) return { wait: true };
            v.muted = true;
            window.__lpVol = ${desiredVolume};
            window.__lpFadeMul = 0;
            v.volume = 0;
            let bufEnd = 0;
            if (v.buffered) {
              for (let j = 0; j < v.buffered.length; j++) {
                if (v.currentTime >= v.buffered.start(j) - 1 && v.currentTime <= v.buffered.end(j) + 1) {
                  bufEnd = Math.max(bufEnd, v.buffered.end(j));
                }
              }
            }
            if (v.readyState >= 3 && bufEnd > v.currentTime + 6 && v.currentTime >= ${Math.max(0, startAt - 3)}) {
              v.pause();
              return { ready: true, t: v.currentTime };
            }
            if (v.paused && v.readyState >= 2) v.play().catch(() => {});
            return { wait: true };
          })()`
        )
        .catch(() => ({ wait: true }))) as { ad?: boolean; wait?: boolean; ready?: boolean; t?: number }

      if (res.ready && typeof res.t === 'number') {
        if (sessionId !== activeSessionId || videoId !== activeVideoId) return
        standbyReady = {
          idx: sbIdx,
          sessionId,
          videoId,
          tSec: res.t,
          createdAt: Date.now()
        }
        return
      }
    }
  } catch {
    /* ignore standby prep failures; recovery handles any playback error */
  } finally {
    if (standbyPrepTarget === targetSec && !standbyReady) {
      standbyPrepTarget = null
    }
  }
}

async function readSlotClock(
  w: BrowserWindow
): Promise<{ t: number; paused: boolean; rs: number; stamp: number } | null> {
  if (w.isDestroyed()) return null
  return w.webContents
    .executeJavaScript(
      `(() => {
        const v = document.querySelector('video');
        return v ? { t: v.currentTime, paused: v.paused, rs: v.readyState, stamp: Date.now() } : null;
      })()`
    )
    .catch(() => null)
}

function clampRate(r: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(r) ? r : 1))
}

/**
 * Overlap active slot with standby slot: warm B at 0 volume, phase-lock B to A
 * within <4 ms using playbackRate trim, then run a 16 ms equal-power sin/cos crossfade.
 */
async function performCrossfadeHandoff(sb: StandbyReady): Promise<void> {
  if (handoffInFlight) return
  const oldWin = activeWin()
  const newWin = slots[sb.idx]
  if (!oldWin || !newWin || newWin.isDestroyed() || oldWin === newWin) {
    clearStandby(true)
    return
  }

  handoffInFlight = true
  const { sessionId, videoId } = sb
  const aborted = (): boolean =>
    sessionId !== activeSessionId ||
    videoId !== activeVideoId ||
    !wantPlaying ||
    oldWin.isDestroyed() ||
    newWin.isDestroyed()

  try {
    // Sync metadata & wake B silently (__lpFadeMul = 0) so Chromium audio pipeline runs cleanly
    await pushMirrorMetadataToWin(newWin)
    newWin.webContents.setAudioMuted(desiredVolume <= 0.0001)
    await newWin.webContents
      .executeJavaScript(
        `(() => {
          if (window.__lpFadeTimer) { clearInterval(window.__lpFadeTimer); window.__lpFadeTimer = null; }
          window.__lpVol = ${desiredVolume};
          window.__lpSetFadeGain?.(0, 0);
          const v = document.querySelector('video');
          if (v) {
            window.__lpEnsureEq?.(v);
            window.__lpSetFadeGain?.(0, 0);
            v.volume = ${desiredVolume};
            v.muted = false;
            v.playbackRate = 1;
            if (v.paused) v.play().catch(() => {});
          }
        })()`
      )
      .catch(() => {})

    await new Promise((r) => setTimeout(r, 170))
    if (aborted()) return

    // Coarse RAM jump on B if more than 40 ms away from A
    const [a0, b0] = await Promise.all([readSlotClock(oldWin), readSlotClock(newWin)])
    if (aborted() || !a0 || !b0) return
    const now0 = Math.max(a0.stamp, b0.stamp)
    const pA0 = a0.t + (now0 - a0.stamp) / 1000
    const pB0 = b0.t + (now0 - b0.stamp) / 1000
    if (Math.abs(pB0 - pA0) > 0.04) {
      await newWin.webContents
        .executeJavaScript(
          `(() => { const v = document.querySelector('video'); if (v) v.currentTime = ${pA0 + 0.025}; })()`
        )
        .catch(() => {})
      await new Promise((r) => setTimeout(r, 110))
      if (aborted()) return
    }

    // Closed-loop phase lock (<4 ms error) while B is still silent
    let lockHits = 0
    for (let i = 0; i < 16; i++) {
      if (aborted()) return
      const [a, b] = await Promise.all([readSlotClock(oldWin), readSlotClock(newWin)])
      if (!a || !b) return
      const now = Math.max(a.stamp, b.stamp)
      const pA = a.t + (now - a.stamp) / 1000
      const pB = b.t + (now - b.stamp) / 1000
      const diff = pB - pA
      const rate = clampRate(desiredSpeed * (1.0 - diff * 3.0), desiredSpeed * 0.90, desiredSpeed * 1.10)
      await newWin.webContents
        .executeJavaScript(`(() => { const v = document.querySelector('video'); if (v) v.playbackRate = ${rate}; })()`)
        .catch(() => {})
      if (Math.abs(diff) <= 0.004) lockHits++
      else lockHits = 0
      if (lockHits >= 2) break
      await new Promise((r) => setTimeout(r, 50))
    }
    if (aborted()) return

    // Reset playbackRate to desiredSpeed cleanly before triggering sample-accurate Web Audio 60ms ramp
    await newWin.webContents
      .executeJavaScript(`window.__lpSetSpeed?.(${desiredSpeed}, 0)`)
      .catch(() => {})
    await new Promise((r) => setTimeout(r, 40))
    if (aborted()) return

    // Sample-accurate 60 ms Web Audio GainNode micro-crossfade: zero audible fade dip, zero waveform click
    ignoreTimeUntil = Date.now() + 350
    await Promise.all([
      newWin.webContents.executeJavaScript(`window.__lpSetFadeGain?.(1, 60)`).catch(() => {}),
      oldWin.webContents.executeJavaScript(`window.__lpSetFadeGain?.(0, 60)`).catch(() => {})
    ])
    await new Promise((r) => setTimeout(r, 85))
    if (!oldWin.isDestroyed()) {
      oldWin.webContents.setAudioMuted(true)
      await oldWin.webContents
        .executeJavaScript(`(() => { const v = document.querySelector('video'); if (v) { v.muted = true; v.pause(); } })()`)
        .catch(() => {})
    }

    const bEnd = await readSlotClock(newWin)
    const oldIdx = activeIdx as 0 | 1
    activeIdx = sb.idx
    segmentStartSec = Math.floor(bEnd ? bEnd.t : sb.tSec)
    lastKnownTime = bEnd ? bEnd.t : sb.tSec
    standbyReady = null
    standbyPrepTarget = null
    recoverCount = 0

    if (!oldWin.isDestroyed()) {
      oldWin.webContents.setAudioMuted(true)
      await oldWin.webContents
        .executeJavaScript(
          `(() => {
            if (window.__lpFadeTimer) { clearInterval(window.__lpFadeTimer); window.__lpFadeTimer = null; }
            window.__lpFadeMul = 1;
            const v = document.querySelector('video');
            if (v) { v.muted = true; v.pause(); }
          })()`
        )
        .catch(() => {})
      void oldWin.loadURL('about:blank').catch(() => {})
      readyPromises[oldIdx] = null
    }
  } finally {
    handoffInFlight = false
  }
}

async function recoverPlayback(sessionId: number, videoId: string, resumeSec: number): Promise<void> {
  if (recoveryInFlight || handoffInFlight || sessionId !== activeSessionId || videoId !== activeVideoId) {
    return
  }
  recoveryInFlight = true
  try {
    recoverCount++
    if (
      standbyReady &&
      standbyReady.sessionId === sessionId &&
      standbyReady.videoId === videoId &&
      Math.abs(standbyReady.tSec - resumeSec) <= 8
    ) {
      const sb = standbyReady
      standbyReady = null
      standbyPrepTarget = null
      const newWin = slots[sb.idx]
      const oldWin = activeWin()
      if (newWin && !newWin.isDestroyed()) {
        await pushMirrorMetadataToWin(newWin)
        newWin.webContents.setAudioMuted(desiredVolume <= 0.0001)
        await newWin.webContents
          .executeJavaScript(
            `(() => {
              window.__lpVol = ${desiredVolume}; window.__lpFadeMul = 1;
              const v = document.querySelector('video');
              if (v) { v.playbackRate = 1; v.volume = ${desiredVolume}; v.muted = false; v.play().catch(() => {}); }
            })()`
          )
          .catch(() => {})
        if (oldWin && !oldWin.isDestroyed() && oldWin !== newWin) {
          oldWin.webContents.setAudioMuted(true)
          const oldIdx = activeIdx as 0 | 1
          void oldWin.loadURL('about:blank').catch(() => {})
          readyPromises[oldIdx] = null
        }
        activeIdx = sb.idx
        segmentStartSec = Math.floor(sb.tSec)
        return
      }
    }

    clearStandby(true)
    const idx = (activeIdx === 1 ? 1 : 0) as 0 | 1
    const w = await getOrCreateSlot(idx)
    if (sessionId !== activeSessionId || w.isDestroyed()) return
    w.webContents.setAudioMuted(true)
    ignoreTimeUntil = Date.now() + 2000
    const target = Math.max(0, Math.floor(resumeSec))
    segmentStartSec = target
    readyPromises[idx] = null
    await w.loadURL(`https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${target}`)
    await dismissConsentIfNeeded(w)
    await syncVolumeHookInPage(w, desiredVolume, 1)
    await pushMirrorMetadataToWin(w)
    if (wantPlaying && !w.isDestroyed()) {
      await w.webContents
        .executeJavaScript(
          `(() => {
            window.__lpVol = ${desiredVolume}; window.__lpFadeMul = 1;
            const v = document.querySelector('video');
            if (v) { v.volume = ${desiredVolume}; v.muted = false; v.play().catch(() => {}); }
          })()`
        )
        .catch(() => {})
    }
  } catch {
    /* next poll tick retries if still broken */
  } finally {
    recoveryInFlight = false
  }
}

function startPoll(sessionId: number, videoId: string): void {
  stopPoll()
  pollTimer = setInterval(async () => {
    const w = activeWin()
    if (sessionId !== activeSessionId || !w) {
      if (sessionId !== activeSessionId) stopPoll()
      return
    }
    if (handoffInFlight || recoveryInFlight) return

    try {
      const state = (await w.webContents.executeJavaScript(`
        (() => {
          const v = document.querySelector('video');
          const mp = document.getElementById('movie_player');
          const adShowing = Boolean(mp && mp.classList.contains('ad-showing'));
          if (adShowing) {
            const skip = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
            if (skip) skip.click();
          }
          const cont = document.querySelector('ytmusic-you-there-renderer yt-button-renderer button, ytmusic-you-there-renderer tp-yt-paper-button');
          if (cont) cont.click();

          const errScreen = document.querySelector('#error-screen, yt-player-error-message-renderer, .ytp-error');
          const errVisible = Boolean(errScreen && errScreen.offsetParent !== null && (errScreen.innerText || '').trim().length > 0);
          const errText = errVisible ? (errScreen.innerText || '').trim().slice(0, 180) : null;
          let ps = null;
          try { ps = mp?.getPlayerState?.(); } catch {}
          let urlVid = null;
          try { urlVid = new URLSearchParams(location.search).get('v'); } catch {}

          window.__lpVol = ${desiredVolume};
          window.__lpFadeMul = 1;
          if (v && !adShowing) {
            window.__lpEnsureEq?.(v);
            if (Math.abs(v.volume - ${desiredVolume}) > 0.005) v.volume = ${desiredVolume};
            if (v.muted && ${desiredVolume} > 0.0001) v.muted = false;
            if (${wantPlaying ? 'true' : 'false'} && v.paused && !v.ended && v.readyState >= 2) {
              v.play().catch(() => {});
            }
          }
          if (v && adShowing && !v.muted) v.muted = true;

          let loudnessLufs = null;
          try {
            const l = mp?.getPlayerResponse?.()?.playerConfig?.audioConfig?.trackAbsoluteLoudnessLkfs;
            if (typeof l === 'number' && Number.isFinite(l)) loudnessLufs = l;
          } catch {}
          return {
            urlVid,
            hasVideo: Boolean(v),
            paused: v ? v.paused : true,
            ended: v ? v.ended : false,
            readyState: v ? v.readyState : 0,
            currentTime: v ? v.currentTime : 0,
            duration: v ? v.duration : 0,
            vol: v ? v.volume : 1,
            ps,
            adShowing,
            errVisible,
            errText,
            loudnessLufs
          };
        })()
      `)) as {
        urlVid: string | null
        hasVideo: boolean
        paused: boolean
        ended: boolean
        readyState: number
        currentTime: number
        duration: number
        vol: number
        ps: number | null
        adShowing: boolean
        errVisible: boolean
        errText: string | null
        loudnessLufs: number | null
      }

      if (sessionId !== activeSessionId || handoffInFlight || recoveryInFlight) return

      const fatalPlayerDrop =
        state.errVisible ||
        (readyEmitted &&
          !state.adShowing &&
          state.ps === -1 &&
          state.readyState === 0 &&
          Date.now() >= ignoreTimeUntil)
      if (fatalPlayerDrop) {
        if (!isFatalPermanentError(state.errText) && recoverCount < 3) {
          void recoverPlayback(sessionId, videoId, lastKnownTime)
          return
        }
        emit({ sessionId, type: 'error', error: state.errText || 'Ошибка воспроизведения YouTube Music' })
        stopPoll()
        return
      }

      if (state.adShowing) {
        hadAd = true
        if (!w.isDestroyed()) w.webContents.setAudioMuted(true)
        return
      }

      if (
        state.urlVid &&
        state.urlVid !== videoId &&
        readyEmitted &&
        (wasNearEnd || hadAd)
      ) {
        if (!endedEmitted) {
          endedEmitted = true
          wantPlaying = false
          await w.webContents
            .executeJavaScript('document.querySelector("video")?.pause()')
            .catch(() => {})
          emit({ sessionId, type: 'ended' })
        }
        stopPoll()
        return
      }

      if (hadAd && state.urlVid === videoId) hadAd = false

      if (state.urlVid === videoId && state.hasVideo && state.readyState >= 2) {
        if (!readyEmitted) {
          readyEmitted = true
          await pushMirrorMetadataToWin(w)
          emit({
            sessionId,
            type: 'ready',
            durationSec: Number.isFinite(state.duration) ? state.duration : undefined,
            loudnessLufs: state.loudnessLufs ?? undefined
          })
        }
        if (Math.abs(state.vol - desiredVolume) <= 0.02) {
          w.webContents.setAudioMuted(desiredVolume <= 0.0001)
        }
      }

      if (
        state.urlVid === videoId &&
        Number.isFinite(state.duration) &&
        state.duration > 0 &&
        Math.abs(state.duration - lastDuration) > 0.5
      ) {
        lastDuration = state.duration
        emit({ sessionId, type: 'duration', durationSec: state.duration })
      }

      if (
        state.urlVid === videoId &&
        Number.isFinite(state.currentTime) &&
        Date.now() >= ignoreTimeUntil
      ) {
        lastKnownTime = state.currentTime
        if (lastDuration > 5 && state.currentTime >= lastDuration - 2) {
          wasNearEnd = true
        }
        emit({ sessionId, type: 'time', timeSec: state.currentTime })
      }

      if (standbyReady && Date.now() - standbyReady.createdAt > 90000) {
        clearStandby(true)
      }

      // Pre-buffer next segment before the ~38-40s cutoff
      const nextHandoff = segmentStartSec + HANDOFF_INTERVAL_SEC
      const curDuration =
        Number.isFinite(state.duration) && state.duration > 0 ? state.duration : lastDuration
      if (
        wantPlaying &&
        readyEmitted &&
        !standbyReady &&
        standbyPrepTarget === null &&
        curDuration > nextHandoff + 4 &&
        state.urlVid === videoId &&
        state.currentTime >= nextHandoff - PREP_LEAD_SEC
      ) {
        standbyPrepTarget = nextHandoff
        void prepareStandby(sessionId, videoId, nextHandoff)
      }

      // Begin millisecond phase-lock + 1.4s smooth equal-power overlap around ~28s-29s
      if (
        wantPlaying &&
        standbyReady &&
        standbyReady.sessionId === sessionId &&
        standbyReady.videoId === videoId &&
        state.urlVid === videoId &&
        state.currentTime >= Math.max(standbyReady.tSec + 0.1, nextHandoff - CROSSFADE_MS / 1000)
      ) {
        void performCrossfadeHandoff(standbyReady)
        return
      }

      const playingNow = wantPlaying ? !state.ended && (!state.paused || state.readyState >= 2) : false
      if (lastPlaying !== playingNow && readyEmitted) {
        lastPlaying = playingNow
        void pushMirrorMetadataToWin(w)
        emit({ sessionId, type: 'playing', playing: playingNow })
      }

      if (state.ended && state.urlVid === videoId && !endedEmitted) {
        endedEmitted = true
        wantPlaying = false
        clearStandby(true)
        emit({ sessionId, type: 'ended' })
        stopPoll()
      }
    } catch {
      /* page navigating — retry next tick */
    }
  }, 220)
}

export async function playTrack(
  videoId: string,
  sessionId: number,
  initialVolume?: number
): Promise<void> {
  const bare = videoId.replace(/^yt:/, '')
  activeSessionId = sessionId
  activeVideoId = bare
  if (typeof initialVolume === 'number' && Number.isFinite(initialVolume)) {
    desiredVolume = clamp01(initialVolume)
  }
  wantPlaying = true
  lastPlaying = null
  lastDuration = 0
  lastKnownTime = 0
  segmentStartSec = 0
  endedEmitted = false
  readyEmitted = false
  hadAd = false
  wasNearEnd = false
  ignoreTimeUntil = 0
  handoffInFlight = false
  recoveryInFlight = false
  recoverCount = 0
  clearStandby(true)

  const w = await ensureReady(activeIdx as 0 | 1)
  if (sessionId !== activeSessionId || w.isDestroyed()) return

  w.webContents.setAudioMuted(true)
  await syncVolumeHookInPage(w, desiredVolume, 1)
  await pushMirrorMetadataToWin(w)

  const navOk = await w.webContents.executeJavaScript(`
    (() => {
      const appEl = document.querySelector('ytmusic-app');
      const v = document.querySelector('video');
      const curVid = new URLSearchParams(location.search).get('v');
      window.__lpVol = ${desiredVolume};
      window.__lpFadeMul = 1;
      if (v) {
        v.muted = false;
        v.volume = ${desiredVolume};
      }
      if (curVid === ${JSON.stringify(bare)} && v) {
        const mp = document.getElementById('movie_player');
        if (mp?.seekTo) mp.seekTo(0, true);
        else v.currentTime = 0;
        v.play().catch(() => {});
        return true;
      }
      if (!appEl) return false;
      appEl.dispatchEvent(new CustomEvent('yt-navigate', {
        bubbles: true,
        composed: true,
        detail: { endpoint: { watchEndpoint: { videoId: ${JSON.stringify(bare)} } } }
      }));
      return true;
    })()
  `)

  if (!navOk) {
    await w.loadURL(`https://music.youtube.com/watch?v=${encodeURIComponent(bare)}`)
    await syncVolumeHookInPage(w, desiredVolume, 1)
    await pushMirrorMetadataToWin(w)
  }

  if (sessionId !== activeSessionId) return
  startPoll(sessionId, bare)

  setTimeout(() => {
    const cur = activeWin()
    if (sessionId !== activeSessionId || !wantPlaying || !cur) return
    void cur.webContents
      .executeJavaScript(
        `(() => {
          const v = document.querySelector('video');
          if (v) {
            window.__lpVol = ${desiredVolume};
            window.__lpFadeMul = 1;
            v.volume = ${desiredVolume};
            if (v.muted && ${desiredVolume} > 0.0001) v.muted = false;
            if (v.paused) v.play().catch(() => {});
          }
        })()`
      )
      .catch(() => {})
  }, 550)
}

export async function play(sessionId: number): Promise<void> {
  const w = activeWin()
  if (sessionId !== activeSessionId || !w) return
  wantPlaying = true
  await syncVolumeHookInPage(w, desiredVolume, 1)
  await pushMirrorMetadataToWin(w)
  await w.webContents
    .executeJavaScript('document.querySelector("video")?.play()?.catch(() => {})')
    .catch(() => {})
  lastPlaying = true
  emit({ sessionId, type: 'playing', playing: true })
}

export async function pause(sessionId: number): Promise<void> {
  const w = activeWin()
  if (sessionId !== activeSessionId || !w) return
  wantPlaying = false
  await pushMirrorMetadataToWin(w)
  await w.webContents
    .executeJavaScript('document.querySelector("video")?.pause()')
    .catch(() => {})
  lastPlaying = false
  emit({ sessionId, type: 'playing', playing: false })
}

export async function seek(sessionId: number, sec: number): Promise<void> {
  const w = activeWin()
  if (sessionId !== activeSessionId || !w) return
  const target = Math.max(0, Number(sec) || 0)
  ignoreTimeUntil = Date.now() + 900
  lastKnownTime = target
  clearStandby(true)

  const inBuffered = await w.webContents
    .executeJavaScript(
      `(() => {
        const v = document.querySelector('video');
        if (!v || !v.buffered) return false;
        for (let i = 0; i < v.buffered.length; i++) {
          if (${target} >= v.buffered.start(i) && ${target} <= v.buffered.end(i) - 1) return true;
        }
        return false;
      })()`
    )
    .catch(() => false)

  if (inBuffered || Math.abs(target - segmentStartSec) <= 22) {
    await w.webContents
      .executeJavaScript(
        `(() => {
          const mp = document.getElementById('movie_player');
          const v = document.querySelector('video');
          if (mp && typeof mp.seekTo === 'function') {
            mp.seekTo(${target}, true);
          } else if (v) {
            v.currentTime = ${target};
          }
          if (${wantPlaying ? 'true' : 'false'} && v && v.paused) {
            v.play().catch(() => {});
          }
        })()`
      )
      .catch(() => {})
  } else if (activeVideoId) {
    segmentStartSec = Math.floor(target)
    ignoreTimeUntil = Date.now() + 2600
    w.webContents.setAudioMuted(true)
    const idx = (activeIdx === 1 ? 1 : 0) as 0 | 1
    readyPromises[idx] = null
    await w
      .loadURL(`https://music.youtube.com/watch?v=${encodeURIComponent(activeVideoId)}&t=${Math.floor(target)}`)
      .catch(() => {})
    await syncVolumeHookInPage(w, desiredVolume, 1)
    await pushMirrorMetadataToWin(w)
    if (!wantPlaying && !w.isDestroyed()) {
      await w.webContents.executeJavaScript('document.querySelector("video")?.pause()').catch(() => {})
    }
  }
  emit({ sessionId, type: 'time', timeSec: target })
}

export async function setVolume(sessionId: number, vol: number): Promise<void> {
  if (sessionId !== activeSessionId) return
  desiredVolume = clamp01(Number(vol) || 0)
  for (const w of slots) {
    if (!w || w.isDestroyed()) continue
    if (readyEmitted && w === activeWin()) {
      w.webContents.setAudioMuted(desiredVolume <= 0.0001)
    }
    await w.webContents
      .executeJavaScript(
        `(() => {
          window.__lpVol = ${desiredVolume};
          const v = document.querySelector('video');
          if (v) v.volume = ${desiredVolume};
        })()`
      )
      .catch(() => {})
  }
}

export async function stop(sessionId?: number): Promise<void> {
  if (sessionId !== undefined && sessionId !== activeSessionId) return
  wantPlaying = false
  activeSessionId++
  stopPoll()
  clearStandby(true)
  const w = activeWin()
  if (w) {
    w.webContents.setAudioMuted(true)
    await w.webContents
      .executeJavaScript('document.querySelector("video")?.pause()')
      .catch(() => {})
  }
}

export function dispose(): void {
  quitting = true
  stopPoll()
  for (let i = 0; i < slots.length; i++) {
    const w = slots[i]
    if (w && !w.isDestroyed()) {
      w.destroy()
      slots[i] = null
    }
  }
}
