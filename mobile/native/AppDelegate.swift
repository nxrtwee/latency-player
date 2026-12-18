// Full AppDelegate copied over the Capacitor-generated one during the iOS build
// (see scripts/patch-ios.sh). Pinned to the Capacitor 8 template structure.
//
// Native pieces:
//   1. AVAudioSession .playback → audio when locked/backgrounded.
//   2. NativeAudioBridge → WKScriptMessageHandler for lock-screen prev/next-track
//      and native AVPlayer playback. Handles both network URLs and base64-encoded
//      blob data (for offline files that can't be played via blob: URLs).
//   3. A 10-band equalizer inside the audio tap. Because playback is AVPlayer, the
//      renderer's Web Audio EQ is not in the path at all; the tap's PCM is, so the
//      filtering happens here and JS only forwards the slider values ("setEq").
//   4. Loudness leveling in the same tap, for the same reason: AGC → compressor →
//      limiter, mirroring src/renderer/src/audio/leveler.ts. JS forwards the config
//      ("setLeveler") and nothing else.
import UIKit
import Capacitor
import AVFoundation
import MediaPlayer
import WebKit
import Accelerate
import Network
import os

// MARK: - Equalizer settings (shared between the bridge and the audio thread)

/// The EQ curve as JS last set it. Written from the WebKit message handler (main
/// thread), read by the audio thread once per buffer.
///
/// The lock is only ever *tried* on the audio side: if JS happens to hold it while
/// a buffer is being filtered, that buffer reuses the previous gains (~10 ms stale)
/// instead of blocking a real-time thread.
final class EqSettings {
    static let shared = EqSettings()

    /// Same centre frequencies, Q and range as the renderer's Web Audio EQ
    /// (src/renderer/src/audio/analyser.ts). One curve, identical on both platforms.
    static let frequencies: [Double] = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
    static let q: Double = 1.1
    static let maxDb: Double = 12
    static var bandCount: Int { frequencies.count }

    private let lock = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
    private let gains = UnsafeMutablePointer<Double>.allocate(capacity: EqSettings.bandCount)

    private init() {
        lock.initialize(to: os_unfair_lock())
        gains.initialize(repeating: 0, count: EqSettings.bandCount)
    }

    /// Copy the current gains without waiting. False = lock busy, caller keeps
    /// whatever it read last time.
    func tryCopy(into out: UnsafeMutablePointer<Double>) -> Bool {
        guard os_unfair_lock_trylock(lock) else { return false }
        out.update(from: gains, count: EqSettings.bandCount)
        os_unfair_lock_unlock(lock)
        return true
    }

    /// Blocking copy — for tap setup, which is not a real-time callback.
    func copy(into out: UnsafeMutablePointer<Double>) {
        os_unfair_lock_lock(lock)
        out.update(from: gains, count: EqSettings.bandCount)
        os_unfair_lock_unlock(lock)
    }

    /// Store the gains in dB. A disabled EQ is stored as all-zero, so the audio
    /// thread never has to know about the on/off flag — flat means bypass.
    func update(gains newGains: [Double], enabled: Bool) {
        var next = [Double](repeating: 0, count: EqSettings.bandCount)
        if enabled {
            for i in 0..<min(newGains.count, next.count) {
                let v = newGains[i]
                next[i] = v.isFinite ? max(-EqSettings.maxDb, min(EqSettings.maxDb, v)) : 0
            }
        }
        os_unfair_lock_lock(lock)
        for i in 0..<EqSettings.bandCount { gains[i] = next[i] }
        os_unfair_lock_unlock(lock)
    }
}

// MARK: - Loudness leveling settings (shared between the bridge and the audio thread)

/// What Settings last asked of the leveler. Same lock discipline as EqSettings: the
/// audio thread only ever *tries* the lock and keeps its previous copy on a miss.
///
/// The presets mirror src/renderer/src/audio/leveler.ts one for one — one behaviour
/// described in two languages, so a track sounds the same however it is playing.
final class LevelerSettings {
    static let shared = LevelerSettings()

    struct Preset {
        let threshold: Float   // dBFS where the compressor starts holding back
        let knee: Float        // dB of soft knee
        let ratio: Float
        let attack: Float      // seconds
        let release: Float     // seconds
        let maxBoost: Float    // dB the AGC may add
        let maxCut: Float      // dB the AGC may take away
    }

    static let presets: [Preset] = [
        /* light  */ Preset(threshold: -18, knee: 10, ratio: 2, attack: 0.02, release: 0.35, maxBoost: 9, maxCut: 12),
        /* medium */ Preset(threshold: -22, knee: 12, ratio: 3, attack: 0.012, release: 0.28, maxBoost: 12, maxCut: 15),
        /* strong */ Preset(threshold: -28, knee: 12, ratio: 5, attack: 0.008, release: 0.2, maxBoost: 15, maxCut: 18)
    ]

    struct State {
        var enabled = false
        var target: Float = -14   // program loudness to aim for
        var strength = 1          // index into `presets`
    }

    private let lock = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
    private var state = State()

    private init() { lock.initialize(to: os_unfair_lock()) }

    func tryRead() -> State? {
        guard os_unfair_lock_trylock(lock) else { return nil }
        let copy = state
        os_unfair_lock_unlock(lock)
        return copy
    }

    func read() -> State {
        os_unfair_lock_lock(lock)
        let copy = state
        os_unfair_lock_unlock(lock)
        return copy
    }

    func update(enabled: Bool, target: Double, strength: String) {
        let idx = strength == "light" ? 0 : (strength == "strong" ? 2 : 1)
        let t = target.isFinite ? Float(max(-30, min(-5, target))) : -14
        os_unfair_lock_lock(lock)
        state = State(enabled: enabled, target: t, strength: idx)
        os_unfair_lock_unlock(lock)
    }
}

// MARK: - Playback speed settings (shared between bridge and audio thread)

final class SpeedSettings {
    static let shared = SpeedSettings()

    private let lock = UnsafeMutablePointer<os_unfair_lock>.allocate(capacity: 1)
    private var speed: Float = 1.0

    private init() { lock.initialize(to: os_unfair_lock()) }

    func tryRead() -> Float? {
        guard os_unfair_lock_trylock(lock) else { return nil }
        let val = speed
        os_unfair_lock_unlock(lock)
        return val
    }

    func read() -> Float {
        os_unfair_lock_lock(lock)
        let val = speed
        os_unfair_lock_unlock(lock)
        return val
    }

    func update(speed newSpeed: Double) {
        let clamped = newSpeed.isFinite ? Float(max(0.5, min(2.0, newSpeed))) : 1.0
        os_unfair_lock_lock(lock)
        speed = clamped
        os_unfair_lock_unlock(lock)
    }
}

/// The leveling chain, per tap: AGC → compressor → limiter, exactly the stages the
/// renderer builds out of Web Audio nodes (audio/leveler.ts).
///
/// Everything is per-sample scalar maths on the tap's own buffer — no allocation, no
/// locking beyond the one `tryRead`, so it is safe on the real-time thread. Stereo is
/// LINKED: one gain for all channels, computed from the loudest channel, otherwise the
/// image would wander as the two sides were reduced by different amounts.
final class Leveler {
    /// Max channels the pointer table is sized for. A wider buffer is left alone
    /// rather than half-processed (no real player item hands the tap more than this).
    private static let maxChannels = 8

    private var sampleRate: Float = 44100
    private var channels = 0
    /// This buffer's channel base pointers. Allocated in prepare() so that process()
    /// — a real-time callback — never allocates (the EQ above follows the same rule).
    private var chans: UnsafeMutablePointer<UnsafeMutablePointer<Float>?>?

    // AGC
    private var envDb: Float = -30        // slow envelope of program level
    private var agcGain: Float = 1        // smoothed, what we actually multiply by
    private var agcTarget: Float = 1
    // Compressor / limiter envelopes, in linear gain (1 = no reduction).
    private var compGain: Float = 1
    private var limGain: Float = 1

    private var envUp: Float = 0          // per-buffer smoothing coefficients
    private var envDown: Float = 0
    private var agcSmooth: Float = 0      // per-sample
    private var attackCoef: Float = 0
    private var releaseCoef: Float = 0
    private var limRelease: Float = 0
    private var lastStrength = -1
    private var lastFrames = 0
    /// Re-seed the envelope from the next buffer instead of gliding to it.
    private var seedNext = true
    /// Last config seen. The audio thread only *tries* the settings lock; on a miss it
    /// keeps working from this rather than letting a buffer through unprocessed, which
    /// would be an audible step in level.
    private var cfg = LevelerSettings.State()

    // K-weighted measurement (ITU-R BS.1770): channels are summed into `scratch`, then
    // run through a ~38 Hz high-pass and a +4 dB shelf above ~1.7 kHz before the RMS.
    // That is roughly how loud a band SOUNDS rather than how much energy it carries —
    // without it bass dominates the measurement and a bass-heavy track gets pushed
    // down too far. The measurement happens BEFORE the EQ (see TapContext.process), so
    // the user's own curve never feeds back into the AGC.
    private static let scratchCapacity = 8192
    private var scratch: UnsafeMutablePointer<Float>?
    private var hp = (b0: Float(1), b1: Float(0), b2: Float(0), a1: Float(0), a2: Float(0))
    private var shelf = (b0: Float(1), b1: Float(0), b2: Float(0), a1: Float(0), a2: Float(0))
    private var hpState = (x1: Float(0), x2: Float(0), y1: Float(0), y2: Float(0))
    private var shelfState = (x1: Float(0), x2: Float(0), y1: Float(0), y2: Float(0))

    /// Below this a buffer is a gap, not music — hold the gain instead of boosting
    /// the noise floor and then slamming back down when the track returns.
    private let gateDb: Float = -55

    func prepare(sampleRate: Double, channels: Int) {
        self.sampleRate = Float(sampleRate > 0 ? sampleRate : 44100)
        self.channels = min(max(1, channels), Leveler.maxChannels)
        chans?.deallocate()
        let table = UnsafeMutablePointer<UnsafeMutablePointer<Float>?>.allocate(capacity: Leveler.maxChannels)
        table.initialize(repeating: nil, count: Leveler.maxChannels)
        chans = table
        cfg = LevelerSettings.shared.read()
        envDb = cfg.target
        agcGain = 1
        agcTarget = 1
        compGain = 1
        limGain = 1
        lastStrength = -1
        lastFrames = 0
        // A tap is created per player item, so this runs once per track — which is
        // exactly when the envelope should forget the previous one.
        seedNext = true
        // 0.4 s gain glide, as on the desktop: fast enough to follow a section, slow
        // enough that the ear hears level rather than movement.
        agcSmooth = 1 - exp(-1 / (0.4 * self.sampleRate))
        limRelease = 1 - exp(-1 / (0.1 * self.sampleRate))

        scratch?.deallocate()
        let sc = UnsafeMutablePointer<Float>.allocate(capacity: Leveler.scratchCapacity)
        sc.initialize(repeating: 0, count: Leveler.scratchCapacity)
        scratch = sc
        buildWeighting()
    }

    /// RBJ-cookbook coefficients for the two K-weighting sections, normalized by a0.
    private func buildWeighting() {
        hpState = (0, 0, 0, 0)
        shelfState = (0, 0, 0, 0)

        // Stage 2 of BS.1770: high-pass, 38 Hz, Q 0.5.
        var w0 = 2 * Float.pi * 38 / sampleRate
        var cosw = cos(w0)
        var alpha = sin(w0) / (2 * 0.5)
        var a0 = 1 + alpha
        hp = (
            b0: ((1 + cosw) / 2) / a0,
            b1: (-(1 + cosw)) / a0,
            b2: ((1 + cosw) / 2) / a0,
            a1: (-2 * cosw) / a0,
            a2: (1 - alpha) / a0
        )

        // Stage 1: high shelf, 1681 Hz, +4 dB, S = 1.
        let A: Float = pow(10, 4 / 40)
        w0 = 2 * Float.pi * 1681 / sampleRate
        cosw = cos(w0)
        alpha = sin(w0) / 2 * sqrt(2)
        let sqrtA = sqrt(A)
        a0 = (A + 1) - (A - 1) * cosw + 2 * sqrtA * alpha
        shelf = (
            b0: (A * ((A + 1) + (A - 1) * cosw + 2 * sqrtA * alpha)) / a0,
            b1: (-2 * A * ((A - 1) + (A + 1) * cosw)) / a0,
            b2: (A * ((A + 1) + (A - 1) * cosw - 2 * sqrtA * alpha)) / a0,
            a1: (2 * ((A - 1) - (A + 1) * cosw)) / a0,
            a2: ((A + 1) - (A - 1) * cosw - 2 * sqrtA * alpha) / a0
        )
    }

    func teardown() {
        chans?.deallocate()
        chans = nil
        scratch?.deallocate()
        scratch = nil
        channels = 0
    }

    private func refreshCoefficients(_ preset: LevelerSettings.Preset, frames: Int) {
        // Envelope constants are expressed as time, then converted for this buffer
        // size — the renderer ticks on a 100 ms timer, the tap on ~23 ms buffers, and
        // both have to end up with the same rise/fall in seconds.
        let dt = Float(max(1, frames)) / sampleRate
        envUp = 1 - exp(-dt / 0.3)
        envDown = 1 - exp(-dt / 5.0)
        attackCoef = 1 - exp(-1 / (max(0.001, preset.attack) * sampleRate))
        releaseCoef = 1 - exp(-1 / (max(0.001, preset.release) * sampleRate))
    }

    /// AGC + compressor, in place, BEFORE the EQ (see TapContext.process). Measuring and
    /// detecting ahead of the EQ is what keeps a bass boost from turning the whole track
    /// down and from ducking the vocal on every kick — leveler.ts has the same split.
    func preProcess(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frames: Int, isFloat: Bool) {
        guard isFloat, channels > 0, frames > 0, let chans = chans else { return }
        if let fresh = LevelerSettings.shared.tryRead() { cfg = fresh }
        let preset = LevelerSettings.presets[min(max(cfg.strength, 0), LevelerSettings.presets.count - 1)]
        if cfg.strength != lastStrength || frames != lastFrames {
            refreshCoefficients(preset, frames: frames)
            lastStrength = cfg.strength
            lastFrames = frames
        }

        // Resolve this buffer's channel pointers into the preallocated table. The two
        // layouts the tap uses (one buffer per channel, or one interleaved buffer)
        // differ only here.
        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        var step = 1
        if abl.count >= channels {
            for ch in 0..<channels {
                guard let raw = abl[ch].mData else { return }
                chans[ch] = raw.assumingMemoryBound(to: Float.self)
            }
        } else if abl.count == 1, Int(abl[0].mNumberChannels) == channels, let raw = abl[0].mData {
            let base = raw.assumingMemoryBound(to: Float.self)
            step = channels
            for ch in 0..<channels { chans[ch] = base + ch }
        } else {
            return
        }

        if !cfg.enabled {
            // Glide back to unity rather than jumping, so switching the setting off
            // mid-track is not a step in level.
            guard abs(agcGain - 1) > 0.0005 || abs(compGain - 1) > 0.0005 || abs(limGain - 1) > 0.0005
            else { return }
            agcTarget = 1
            var idx = 0
            for _ in 0..<frames {
                agcGain += (agcTarget - agcGain) * agcSmooth
                compGain += (1 - compGain) * releaseCoef
                limGain += (1 - limGain) * limRelease
                let g = agcGain * compGain * limGain
                for ch in 0..<channels {
                    if let p = chans[ch] { p[idx] = max(-1, min(1, p[idx] * g)) }
                }
                idx += step
            }
            return
        }

        // ---- AGC: where should the whole program sit? ----
        // Mono sum into the scratch buffer, K-weighted, then RMS. A buffer larger than
        // the scratch (never seen in practice) just keeps the previous envelope.
        if let sc = scratch, frames <= Leveler.scratchCapacity {
            var idx = 0
            for i in 0..<frames {
                var sum: Float = 0
                for ch in 0..<channels {
                    if let p = chans[ch] { sum += p[idx] }
                }
                sc[i] = sum / Float(channels)
                idx += step
            }
            // Two biquad sections in series, state carried across buffers.
            var s = hpState
            for i in 0..<frames {
                let x = sc[i]
                let y = hp.b0 * x + hp.b1 * s.x1 + hp.b2 * s.x2 - hp.a1 * s.y1 - hp.a2 * s.y2
                s.x2 = s.x1; s.x1 = x
                s.y2 = s.y1; s.y1 = y
                sc[i] = y
            }
            hpState = s
            var t = shelfState
            for i in 0..<frames {
                let x = sc[i]
                let y = shelf.b0 * x + shelf.b1 * t.x1 + shelf.b2 * t.x2 - shelf.a1 * t.y1 - shelf.a2 * t.y2
                t.x2 = t.x1; t.x1 = x
                t.y2 = t.y1; t.y1 = y
                sc[i] = y
            }
            shelfState = t

            var meanSq: Float = 0
            vDSP_measqv(sc, 1, &meanSq, vDSP_Length(frames))
            let db: Float = 20 * log10(max(sqrt(meanSq), 1e-7))
            if db > gateDb {
                if seedNext {
                    // First real buffer of a new track: start the envelope AT it (see
                    // the JS twin's resetForTrack) so the level is right in one glide.
                    seedNext = false
                    envDb = db
                } else {
                    envDb += (db - envDb) * (db > envDb ? envUp : envDown)
                }
                let want = max(-preset.maxCut, min(preset.maxBoost, cfg.target - envDb))
                agcTarget = pow(10, want / 20)
            }
        }

        // ---- Per sample: compressor → makeup ----
        let slope: Float = 1 - 1 / preset.ratio
        let kneeLo: Float = preset.threshold - preset.knee / 2
        let kneeHi: Float = preset.threshold + preset.knee / 2

        var idx = 0
        for _ in 0..<frames {
            // Linked detector: the loudest channel decides the reduction, or the
            // stereo image would wander as the two sides were ducked differently.
            var peak: Float = 0
            for ch in 0..<channels {
                if let p = chans[ch] { peak = max(peak, abs(p[idx])) }
            }

            // Static curve with a soft knee, in dB, then smoothed with
            // attack/release — the shape DynamicsCompressorNode implements.
            var reductionDb: Float = 0
            if peak > 1e-7 {
                let peakDb: Float = 20 * log10(peak)
                if peakDb > kneeHi {
                    reductionDb = (peakDb - preset.threshold) * slope
                } else if peakDb > kneeLo, preset.knee > 0 {
                    let x = peakDb - kneeLo
                    reductionDb = slope * x * x / (2 * preset.knee)
                }
            }
            let compWant: Float = pow(10, -reductionDb / 20)
            compGain += (compWant - compGain) * (compWant < compGain ? attackCoef : releaseCoef)

            agcGain += (agcTarget - agcGain) * agcSmooth
            let g = compGain * agcGain

            for ch in 0..<channels {
                if let p = chans[ch] { p[idx] = p[idx] * g }
            }
            idx += step
        }
    }

    /// The brickwall, AFTER the EQ. It has to be last: a boosted band is exactly what
    /// pushes a levelled track past full scale, and clipping there would be the one
    /// thing worse than the level being slightly off.
    func limit(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frames: Int, isFloat: Bool) {
        guard isFloat, channels > 0, frames > 0, let chans = chans else { return }
        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        var step = 1
        if abl.count >= channels {
            for ch in 0..<channels {
                guard let raw = abl[ch].mData else { return }
                chans[ch] = raw.assumingMemoryBound(to: Float.self)
            }
        } else if abl.count == 1, Int(abl[0].mNumberChannels) == channels, let raw = abl[0].mData {
            let base = raw.assumingMemoryBound(to: Float.self)
            step = channels
            for ch in 0..<channels { chans[ch] = base + ch }
        } else {
            return
        }

        let limitLin: Float = pow(10, -1.5 / 20)
        var idx = 0
        for _ in 0..<frames {
            var peak: Float = 0
            for ch in 0..<channels {
                if let p = chans[ch] { peak = max(peak, abs(p[idx])) }
            }
            // Instant attack, 100 ms release: it ducks the overshoot instead of
            // colouring the whole passage.
            if peak > limitLin {
                limGain = min(limGain, limitLin / peak)
            } else {
                limGain += (1 - limGain) * limRelease
            }
            if limGain < 0.999 {
                for ch in 0..<channels {
                    if let p = chans[ch] { p[idx] = max(-1, min(1, p[idx] * limGain)) }
                }
            } else {
                for ch in 0..<channels {
                    if let p = chans[ch] { p[idx] = max(-1, min(1, p[idx])) }
                }
            }
            idx += step
        }
    }
}

// MARK: - Audio tap (equalizer + real visualizer levels)

// Streamed/offline audio on iOS plays through AVPlayer (outside Web Audio), so the
// JS analyser can't see it and the JS EQ can't shape it. An MTAudioProcessingTap on
// the player item hands us the PCM on a real-time audio thread: we filter it in
// place (that buffer is what continues to the output — see applyEq), then run an FFT
// and push per-band 0..1 levels to JS (throttled, on the main thread) to drive the
// visualizer.
final class TapContext {
    weak var bridge: NativeAudioBridge?
    let bandCount = 24
    private let n = 1024
    private var half: Int { n / 2 }
    private let log2n: vDSP_Length = 10 // log2(1024)
    private var fftSetup: FFTSetup?
    private var window: UnsafeMutablePointer<Float>?
    private var samples: UnsafeMutablePointer<Float>?
    private var realp: UnsafeMutablePointer<Float>?
    private var imagp: UnsafeMutablePointer<Float>?
    private var mags: UnsafeMutablePointer<Float>?
    private var smoothed = [Float](repeating: 0, count: 24)
    private var lastSend: CFTimeInterval = 0

    // EQ: everything below is allocated in prepare() and only read/written by the
    // audio thread afterwards, so no buffer is ever allocated inside process().
    private let eqBands = EqSettings.bandCount
    private var eqSampleRate: Double = 44100
    private var eqChannels = 0
    private var eqFloat = false
    private var eqTarget: UnsafeMutablePointer<Double>?  // gains JS asked for
    private var eqCurrent: UnsafeMutablePointer<Double>? // gains we are actually at
    private var eqCoeffs: UnsafeMutablePointer<Float>?   // 5 per band: b0 b1 b2 a1 a2
    private var eqState: UnsafeMutablePointer<Float>?    // 4 per (channel, band)
    private var eqActive = false

    // Loudness leveling runs after the EQ on the same buffer (see process).
    private let leveler = Leveler()

    // Varispeed acoustic tone-smoothing (mirrors analyser.ts setSpeedToneSmoothing).
    private var speedApplied: Float = 1.0
    private var speedHpCoeffs = (b0: Float(1), b1: Float(0), b2: Float(0), a1: Float(0), a2: Float(0))
    private var speedShelfCoeffs = (b0: Float(1), b1: Float(0), b2: Float(0), a1: Float(0), a2: Float(0))
    private var speedHpState: UnsafeMutablePointer<Float>?
    private var speedShelfState: UnsafeMutablePointer<Float>?

    private weak var player: NativePlayer?

    init(bridge: NativeAudioBridge?, player: NativePlayer?) {
        self.bridge = bridge
        self.player = player
    }

    func prepare(format: AudioStreamBasicDescription) {
        fftSetup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2))
        window = .allocate(capacity: n)
        vDSP_hann_window(window!, vDSP_Length(n), Int32(vDSP_HANN_NORM))
        samples = .allocate(capacity: n)
        realp = .allocate(capacity: half)
        imagp = .allocate(capacity: half)
        mags = .allocate(capacity: half)

        // The tap's processing format decides the filter: coefficients depend on the
        // real sample rate, and the state array on the real channel count.
        eqSampleRate = format.mSampleRate > 0 ? format.mSampleRate : 44100
        eqChannels = max(1, Int(format.mChannelsPerFrame))
        eqFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0 && format.mBitsPerChannel == 32
        let target = UnsafeMutablePointer<Double>.allocate(capacity: eqBands)
        let current = UnsafeMutablePointer<Double>.allocate(capacity: eqBands)
        let coeffs = UnsafeMutablePointer<Float>.allocate(capacity: eqBands * 5)
        let state = UnsafeMutablePointer<Float>.allocate(capacity: eqBands * eqChannels * 4)
        target.initialize(repeating: 0, count: eqBands)
        coeffs.initialize(repeating: 0, count: eqBands * 5)
        state.initialize(repeating: 0, count: eqBands * eqChannels * 4)
        // Start *at* the saved curve instead of gliding up to it, so switching
        // tracks doesn't sweep the EQ in from flat.
        EqSettings.shared.copy(into: target)
        current.initialize(from: target, count: eqBands)
        eqTarget = target
        eqCurrent = current
        eqCoeffs = coeffs
        eqState = state
        updateCoefficients()
        eqActive = (0..<eqBands).contains { current[$0] != 0 }
        let hpSt = UnsafeMutablePointer<Float>.allocate(capacity: eqChannels * 4)
        let shSt = UnsafeMutablePointer<Float>.allocate(capacity: eqChannels * 4)
        hpSt.initialize(repeating: 0, count: eqChannels * 4)
        shSt.initialize(repeating: 0, count: eqChannels * 4)
        speedHpState = hpSt
        speedShelfState = shSt
        speedApplied = SpeedSettings.shared.read()
        updateSpeedToneCoefficients(for: speedApplied)
        leveler.prepare(sampleRate: eqSampleRate, channels: eqChannels)
    }

    func teardown() {
        if let s = fftSetup { vDSP_destroy_fftsetup(s); fftSetup = nil }
        window?.deallocate(); window = nil
        samples?.deallocate(); samples = nil
        realp?.deallocate(); realp = nil
        imagp?.deallocate(); imagp = nil
        mags?.deallocate(); mags = nil
        eqTarget?.deallocate(); eqTarget = nil
        eqCurrent?.deallocate(); eqCurrent = nil
        eqCoeffs?.deallocate(); eqCoeffs = nil
        eqState?.deallocate(); eqState = nil
        speedHpState?.deallocate(); speedHpState = nil
        speedShelfState?.deallocate(); speedShelfState = nil
        eqChannels = 0
        eqActive = false
        leveler.teardown()
    }

    func process(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frames: Int) {
        guard frames > 0 else { return }
        // Order matters and mirrors the desktop graph (audio/analyser.ts):
        //   AGC + compressor → EQ → speed tone smoothing → FFT → limiter.
        leveler.preProcess(bufferList, frames: frames, isFloat: eqFloat)
        applyEq(bufferList, frames: frames)
        applySpeedTone(bufferList, frames: frames)
        analyse(bufferList, frames: frames)
        leveler.limit(bufferList, frames: frames, isFloat: eqFloat)
    }

    private func updateSpeedToneCoefficients(for s: Float) {
        let sr = max(8000.0, eqSampleRate)
        if s < 0.995 {
            let hpFreq = min(38.0, 20.0 + Double(1.0 - s) * 36.0)
            let w0 = 2.0 * Double.pi * hpFreq / sr
            let cosw = cos(w0)
            let alpha = sin(w0) / (2.0 * 0.707)
            let a0 = 1.0 + alpha
            speedHpCoeffs = (
                b0: Float(((1.0 + cosw) / 2.0) / a0),
                b1: Float((-(1.0 + cosw)) / a0),
                b2: Float(((1.0 + cosw) / 2.0) / a0),
                a1: Float((-2.0 * cosw) / a0),
                a2: Float((1.0 - alpha) / a0)
            )
        } else {
            speedHpCoeffs = (1, 0, 0, 0, 0)
        }

        if s > 1.005 {
            let db = max(-4.0, -Double(s - 1.0) * 4.5)
            let freq = max(7000.0, 10500.0 - Double(s - 1.0) * 3000.0)
            let A = pow(10.0, db / 40.0)
            let w0 = 2.0 * Double.pi * freq / sr
            let cosw = cos(w0)
            let alpha = sin(w0) / 2.0 * sqrt(2.0)
            let sqrtA = sqrt(A)
            let a0 = (A + 1.0) - (A - 1.0) * cosw + 2.0 * sqrtA * alpha
            speedShelfCoeffs = (
                b0: Float((A * ((A + 1.0) + (A - 1.0) * cosw + 2.0 * sqrtA * alpha)) / a0),
                b1: Float((-2.0 * A * ((A - 1.0) + (A + 1.0) * cosw)) / a0),
                b2: Float((A * ((A + 1.0) + (A - 1.0) * cosw - 2.0 * sqrtA * alpha)) / a0),
                a1: Float((2.0 * ((A - 1.0) - (A + 1.0) * cosw)) / a0),
                a2: Float(((A + 1.0) - (A - 1.0) * cosw - 2.0 * sqrtA * alpha) / a0)
            )
        } else {
            speedShelfCoeffs = (1, 0, 0, 0, 0)
        }
    }

    private func runSingleBiquad(
        _ p: UnsafeMutablePointer<Float>,
        frames: Int,
        step: Int,
        state: UnsafeMutablePointer<Float>,
        c: (b0: Float, b1: Float, b2: Float, a1: Float, a2: Float)
    ) {
        var x1 = state[0], x2 = state[1], y1 = state[2], y2 = state[3]
        var idx = 0
        for _ in 0..<frames {
            let x = p[idx]
            let y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2
            x2 = x1; x1 = x
            y2 = y1; y1 = y
            p[idx] = y
            idx += step
        }
        state[0] = x1; state[1] = x2; state[2] = y1; state[3] = y2
    }

    private func applySpeedTone(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frames: Int) {
        guard eqFloat, eqChannels > 0, let hpSt = speedHpState, let shSt = speedShelfState else { return }
        if let fresh = SpeedSettings.shared.tryRead(), abs(fresh - speedApplied) > 0.002 {
            speedApplied = fresh
            updateSpeedToneCoefficients(for: fresh)
        }
        let needHp = speedApplied < 0.995
        let needShelf = speedApplied > 1.005
        guard needHp || needShelf else { return }

        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        if abl.count >= eqChannels {
            for ch in 0..<eqChannels {
                guard let raw = abl[ch].mData else { continue }
                let ptr = raw.assumingMemoryBound(to: Float.self)
                if needHp { runSingleBiquad(ptr, frames: frames, step: 1, state: hpSt + ch * 4, c: speedHpCoeffs) }
                if needShelf { runSingleBiquad(ptr, frames: frames, step: 1, state: shSt + ch * 4, c: speedShelfCoeffs) }
            }
        } else if abl.count == 1, Int(abl[0].mNumberChannels) == eqChannels, let raw = abl[0].mData {
            let base = raw.assumingMemoryBound(to: Float.self)
            for ch in 0..<eqChannels {
                let ptr = base + ch
                if needHp { runSingleBiquad(ptr, frames: frames, step: eqChannels, state: hpSt + ch * 4, c: speedHpCoeffs) }
                if needShelf { runSingleBiquad(ptr, frames: frames, step: eqChannels, state: shSt + ch * 4, c: speedShelfCoeffs) }
            }
        }
    }

    // MARK: EQ

    /// Shape the tap's PCM in place. This buffer is what AVPlayer sends downstream,
    /// so filtering it here *is* the equalizer. It runs before the FFT below, which
    /// makes the visualizer post-EQ — the same order as the desktop graph
    /// (source → … → EQ → analyser).
    private func applyEq(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frames: Int) {
        guard eqFloat, eqChannels > 0,
              let target = eqTarget, let current = eqCurrent, let state = eqState else { return }

        _ = EqSettings.shared.tryCopy(into: target)

        // Glide toward the target so dragging a slider can't click: 25% of the
        // remaining distance per buffer settles in ~100-200 ms. Coefficients are
        // only recomputed while something is actually moving.
        var moved = false
        var active = false
        for i in 0..<eqBands {
            let delta = target[i] - current[i]
            if abs(delta) > 0.001 {
                current[i] += delta * 0.25
                if abs(target[i] - current[i]) <= 0.001 { current[i] = target[i] }
                moved = true
            }
            if current[i] != 0 { active = true }
        }
        if moved { updateCoefficients() }

        guard active else {
            // Flat curve: leave the PCM untouched, and drop the filter history so a
            // later re-enable starts clean instead of ringing out an old buffer.
            if eqActive { state.update(repeating: 0, count: eqBands * eqChannels * 4) }
            eqActive = false
            return
        }
        eqActive = true

        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        if abl.count >= eqChannels {
            // Deinterleaved (what the tap normally hands out): one buffer per channel.
            for ch in 0..<eqChannels {
                guard let raw = abl[ch].mData else { continue }
                filter(raw.assumingMemoryBound(to: Float.self), frames: frames, step: 1, channel: ch)
            }
        } else if abl.count == 1, Int(abl[0].mNumberChannels) == eqChannels,
                  let raw = abl[0].mData {
            let base = raw.assumingMemoryBound(to: Float.self)
            for ch in 0..<eqChannels {
                filter(base + ch, frames: frames, step: eqChannels, channel: ch)
            }
        }
    }

    /// Run one channel through the cascade of peaking sections (direct form 1, the
    /// same topology and state layout Web Audio uses).
    private func filter(_ p: UnsafeMutablePointer<Float>, frames: Int, step: Int, channel: Int) {
        guard let coeffs = eqCoeffs, let state = eqState else { return }
        for band in 0..<eqBands {
            let c = coeffs + band * 5
            // A 0 dB band is written as a literal pass-through, so skipping it here
            // is exact, not an approximation.
            if c[0] == 1 && c[1] == 0 && c[2] == 0 && c[3] == 0 && c[4] == 0 { continue }
            let b0 = c[0], b1 = c[1], b2 = c[2], a1 = c[3], a2 = c[4]
            let st = state + (channel * eqBands + band) * 4
            var x1 = st[0], x2 = st[1], y1 = st[2], y2 = st[3]
            var idx = 0
            for _ in 0..<frames {
                let x = p[idx]
                let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
                x2 = x1; x1 = x
                y2 = y1; y1 = y
                p[idx] = y
                idx += step
            }
            st[0] = x1; st[1] = x2; st[2] = y1; st[3] = y2
        }
        // A boosted band can push peaks past full scale; clip so the output stage
        // gets valid samples instead of wrapping into a crackle.
        var lo: Float = -1, hi: Float = 1
        vDSP_vclip(p, step, &lo, &hi, p, step, vDSP_Length(frames))
    }

    /// RBJ-cookbook peaking coefficients, normalized by a0 — the same formulas
    /// BiquadFilterNode uses, so a curve dialled in on the desktop sounds the same
    /// here. Called on a gain change, never per buffer.
    private func updateCoefficients() {
        guard let current = eqCurrent, let coeffs = eqCoeffs else { return }
        let nyquist = eqSampleRate / 2
        for (band, f) in EqSettings.frequencies.enumerated() {
            let out = coeffs + band * 5
            let db = current[band]
            // Nothing to shape at 0 dB, or above Nyquist at this sample rate.
            guard abs(db) > 0.0005, f < nyquist else {
                out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0; out[4] = 0
                continue
            }
            let a = pow(10, db / 40) // sqrt of the linear gain
            let w0 = 2 * Double.pi * f / eqSampleRate
            let alpha = sin(w0) / (2 * EqSettings.q)
            let cosw = cos(w0)
            let a0 = 1 + alpha / a
            out[0] = Float((1 + alpha * a) / a0)
            out[1] = Float((-2 * cosw) / a0)
            out[2] = Float((1 - alpha * a) / a0)
            out[3] = Float((-2 * cosw) / a0)
            out[4] = Float((1 - alpha / a) / a0)
        }
    }

    // MARK: Levels

    private func analyse(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frames: Int) {
        guard let setup = fftSetup, let window, let samples, let realp, let imagp, let mags,
              frames > 0 else { return }
        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        guard let first = abl.first, let raw = first.mData else { return }
        let src = raw.assumingMemoryBound(to: Float.self)

        let count = min(frames, n)
        memset(samples, 0, n * MemoryLayout<Float>.size)
        samples.update(from: src, count: count)
        vDSP_vmul(samples, 1, window, 1, samples, 1, vDSP_Length(n))

        var split = DSPSplitComplex(realp: realp, imagp: imagp)
        samples.withMemoryRebound(to: DSPComplex.self, capacity: half) { cp in
            vDSP_ctoz(cp, 2, &split, 1, vDSP_Length(half))
        }
        vDSP_fft_zrip(setup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
        vDSP_zvmags(&split, 1, mags, 1, vDSP_Length(half))

        // Bin the lower ~60% of bins (music energy) into bands; sqrt(power) → amplitude.
        let usable = Int(Float(half) * 0.6)
        var bars = [Double](repeating: 0, count: bandCount)
        for b in 0..<bandCount {
            let lo = b * usable / bandCount
            let hi = max(lo + 1, (b + 1) * usable / bandCount)
            var sum: Float = 0
            for i in lo..<hi { sum += mags[i] }
            let amp = sqrtf(sum / Float(hi - lo))
            // Perceptual scale + smoothing (rise fast, fall slow).
            var v = amp / 900.0
            if v > 1 { v = 1 }
            let prev = smoothed[b]
            let eased = v > prev ? prev + (v - prev) * 0.6 : prev + (v - prev) * 0.25
            smoothed[b] = eased
            bars[b] = Double(eased)
        }

        // Throttle to ~30 fps and hop to the main thread for the JS call.
        let now = CFAbsoluteTimeGetCurrent()
        if now - lastSend < 0.033 { return }
        lastSend = now
        DispatchQueue.main.async { [weak bridge, weak player] in
            guard let bridge = bridge, let player = player else { return }
            if bridge.activePlayerId == nil || bridge.activePlayerId == player.id {
                bridge.sendLevels(bars)
            }
        }
    }
}

private let tapInit: MTAudioProcessingTapInitCallback = { _, clientInfo, tapStorageOut in
    tapStorageOut.pointee = clientInfo
}
private let tapFinalize: MTAudioProcessingTapFinalizeCallback = { tap in
    let ctx = Unmanaged<TapContext>.fromOpaque(MTAudioProcessingTapGetStorage(tap))
    ctx.takeUnretainedValue().teardown()
    ctx.release()
}
private let tapPrepare: MTAudioProcessingTapPrepareCallback = { tap, _, format in
    Unmanaged<TapContext>.fromOpaque(MTAudioProcessingTapGetStorage(tap))
        .takeUnretainedValue()
        .prepare(format: format.pointee)
}
private let tapUnprepare: MTAudioProcessingTapUnprepareCallback = { tap in
    Unmanaged<TapContext>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue().teardown()
}
private let tapProcess: MTAudioProcessingTapProcessCallback = { tap, numberFrames, _, bufferListInOut, numberFramesOut, flagsOut in
    let status = MTAudioProcessingTapGetSourceAudio(tap, numberFrames, bufferListInOut, flagsOut, nil, numberFramesOut)
    guard status == noErr else { return }
    Unmanaged<TapContext>.fromOpaque(MTAudioProcessingTapGetStorage(tap))
        .takeUnretainedValue()
        .process(bufferListInOut, frames: Int(numberFramesOut.pointee))
}

// MARK: - NativePlayer

final class NativePlayer: NSObject {
    let id: String
    private weak var bridge: NativeAudioBridge?
    var player: AVPlayer?
    private var timeObserver: Any?
    private var statusObserver: NSKeyValueObservation?
    private var didEndObserver: NSObjectProtocol?
    var currentDuration: Double = 0
    var masterVolume: Float = 1.0
    var fadeValue: Float = 1.0
    var targetSpeed: Float = SpeedSettings.shared.read()
    var isPlaying: Bool = false
    private var tempFileURL: URL?
    private var fadeTimer: DispatchSourceTimer?
    private var speedTimer: DispatchSourceTimer?
    private var tapContext: TapContext?
    private var timeControlObserver: NSKeyValueObservation?
    private var lastSyncedPlaying: Bool?
    private var lastSyncedAt: CFTimeInterval = 0

    init(id: String, bridge: NativeAudioBridge) {
        self.id = id
        self.bridge = bridge
        super.init()
    }

    func loadURL(_ url: URL) {
        if url.isFileURL {
            let decodedPath = url.path.removingPercentEncoding ?? url.path
            let fileUrl = FileManager.default.fileExists(atPath: url.path)
                ? url
                : URL(fileURLWithPath: decodedPath)
            guard FileManager.default.fileExists(atPath: fileUrl.path) else {
                bridge?.reportError("Offline audio file missing: \(fileUrl.lastPathComponent)", id: id)
                return
            }
            startPlayer(asset: AVURLAsset(url: fileUrl), tempFile: nil)
            return
        }
        let isLocalhost = url.host == "127.0.0.1" || url.host == "localhost"
        let asset = isLocalhost
            ? AVURLAsset(url: url)
            : AVURLAsset(url: url, options: [
                "AVURLAssetHTTPHeaderFieldsKey": ["User-Agent": NativeAudioBridge.browserUA]
            ])
        startPlayer(asset: asset, tempFile: nil)
    }

    func loadBase64(_ b64: String, mimeType: String? = nil) {
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
            bridge?.reportError("Failed to decode offline base64 audio", id: id)
            return
        }
        let m = (mimeType ?? "").lowercased()
        let ext: String
        if m.contains("mp4") || m.contains("m4a") || m.contains("aac") {
            ext = "m4a"
        } else if m.contains("wav") {
            ext = "wav"
        } else if m.contains("flac") {
            ext = "flac"
        } else {
            ext = "mp3"
        }
        let tmp = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("lp_audio_\(ProcessInfo.processInfo.globallyUniqueString).\(ext)")
        do {
            try data.write(to: tmp)
        } catch {
            print("NativePlayer [\(id)]: failed to write temp file: \(error)")
            return
        }
        startPlayer(asset: AVURLAsset(url: tmp), tempFile: tmp)
    }

    private func startPlayer(asset: AVURLAsset, tempFile: URL? = nil) {
        cleanupPlayer()
        self.tempFileURL = tempFile
        let item = AVPlayerItem(asset: asset)
        // Analog varispeed (pitch shifts smoothly with tempo) — matches preservesPitch = false on desktop/Android.
        item.audioTimePitchAlgorithm = .varispeed
        let av = AVPlayer(playerItem: item)
        av.volume = max(0.0, min(1.0, masterVolume * fadeValue))
        av.allowsExternalPlayback = true
        self.player = av
        lastSyncedPlaying = nil
        lastSyncedAt = 0
        attachObservers(av)
        attachTap(to: item, asset: asset)
        if isPlaying {
            av.play()
            if abs(targetSpeed - 1.0) > 0.005 {
                av.rate = targetSpeed
            }
        }
    }

    private func attachTap(to item: AVPlayerItem, asset: AVURLAsset) {
        // MTAudioProcessingTap does not support segmented HLS (.m3u8) items and
        // attaching an audioMix can silence offline SoundCloud or YTM HLS playback.
        let lowerUrl = asset.url.absoluteString.lowercased()
        guard asset.url.pathExtension.lowercased() != "m3u8",
              !lowerUrl.contains(".m3u8"),
              !lowerUrl.contains("hls_playlist") else { return }
        asset.loadValuesAsynchronously(forKeys: ["tracks"]) { [weak self, weak item] in
            guard let self = self else { return }
            guard asset.statusOfValue(forKey: "tracks", error: nil) == .loaded,
                  let track = asset.tracks(withMediaType: .audio).first else { return }
            let ctx = TapContext(bridge: self.bridge, player: self)
            self.tapContext = ctx
            var callbacks = MTAudioProcessingTapCallbacks(
                version: kMTAudioProcessingTapCallbacksVersion_0,
                clientInfo: UnsafeMutableRawPointer(Unmanaged.passRetained(ctx).toOpaque()),
                init: tapInit,
                finalize: tapFinalize,
                prepare: tapPrepare,
                unprepare: tapUnprepare,
                process: tapProcess
            )
            #if compiler(>=6.2)
            var tap: MTAudioProcessingTap?
            let status = MTAudioProcessingTapCreate(kCFAllocatorDefault, &callbacks,
                                                    kMTAudioProcessingTapCreationFlag_PostEffects, &tap)
            guard status == noErr, let tapObj = tap else { return }
            #else
            var tap: Unmanaged<MTAudioProcessingTap>?
            let status = MTAudioProcessingTapCreate(kCFAllocatorDefault, &callbacks,
                                                    kMTAudioProcessingTapCreationFlag_PostEffects, &tap)
            guard status == noErr, let tapObj = tap?.takeRetainedValue() else { return }
            #endif
            let params = AVMutableAudioMixInputParameters(track: track)
            params.audioTapProcessor = tapObj
            let mix = AVMutableAudioMix()
            mix.inputParameters = [params]
            DispatchQueue.main.async { item?.audioMix = mix }
        }
    }

    func isActivelyPlaying() -> Bool {
        guard let av = player else { return false }
        return av.timeControlStatus == .playing && av.rate > 0
    }

    private func effectiveDuration(for av: AVPlayer?) -> Double {
        let itemDur = av?.currentItem?.duration.seconds ?? 0
        if itemDur.isFinite && itemDur > 0 { return itemDur }
        if currentDuration > 0 { return currentDuration }
        return bridge?.fallbackDuration() ?? 0
    }

    private func syncLockScreen(force: Bool = false) {
        guard let bridge = bridge, bridge.activePlayerId == id else { return }
        let av = player
        let pos = av?.currentTime().seconds ?? 0
        let safePos = (pos.isFinite && pos >= 0) ? pos : 0
        let dur = effectiveDuration(for: av)
        let activePlay = isActivelyPlaying()
        let now = CACurrentMediaTime()
        if !force, lastSyncedPlaying == activePlay, now - lastSyncedAt < 1.5 {
            return
        }
        lastSyncedPlaying = activePlay
        lastSyncedAt = now
        bridge.syncPlayerProgress(position: safePos, playing: activePlay, duration: dur)
    }

    private func attachObservers(_ av: AVPlayer) {
        let interval = CMTime(seconds: 0.2, preferredTimescale: 600)
        timeObserver = av.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            guard let self = self else { return }
            let sec = time.seconds
            guard sec.isFinite else { return }
            let effectiveDur = self.effectiveDuration(for: av)
            self.bridge?.sendEvent("timeUpdate", id: self.id, data: ["position": sec, "duration": effectiveDur])
            if self.isActivelyPlaying() && sec > 0 {
                self.syncLockScreen(force: self.lastSyncedPlaying != true)
            }
        }
        timeControlObserver = av.observe(\.timeControlStatus, options: [.new]) { [weak self] playerObj, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if self.isPlaying && playerObj.timeControlStatus == .playing && abs(playerObj.rate - self.targetSpeed) > 0.005 {
                    playerObj.rate = self.targetSpeed
                }
                self.syncLockScreen(force: true)
            }
        }
        if let item = av.currentItem {
            didEndObserver = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
            ) { [weak self] _ in
                guard let self = self else { return }
                self.bridge?.sendEvent("ended", id: self.id, data: [:])
            }
            statusObserver = item.observe(\.status, options: [.new]) { [weak self] it, _ in
                guard let self = self else { return }
                if it.status == .readyToPlay {
                    if self.isPlaying, let av = self.player {
                        av.play()
                        if abs(self.targetSpeed - 1.0) > 0.005 {
                            av.rate = self.targetSpeed
                        }
                    }
                    self.syncLockScreen(force: true)
                } else if it.status == .failed {
                    let e = it.error as NSError?
                    let base = e?.localizedDescription ?? "AVPlayerItem failed"
                    let underlying = (e?.userInfo[NSUnderlyingErrorKey] as? NSError)?.localizedDescription
                    let detail = underlying != nil ? " (\(underlying!))" : ""
                    let msg = "\(base)\(detail) [\(e?.domain ?? "?"):\(e?.code ?? 0)]"
                    self.bridge?.reportError(msg, id: self.id)
                }
            }
        }
    }

    func play() {
        isPlaying = true
        guard let av = player else { return }
        if av.timeControlStatus != .playing {
            av.play()
        }
        if abs(targetSpeed - 1.0) > 0.005, abs(av.rate - targetSpeed) > 0.005 {
            av.rate = targetSpeed
        }
        bridge?.sendEvent("playingChange", id: id, data: ["playing": true])
        syncLockScreen(force: true)
    }

    func pause() {
        isPlaying = false
        speedTimer?.cancel()
        speedTimer = nil
        player?.pause()
        bridge?.sendEvent("playingChange", id: id, data: ["playing": false])
        syncLockScreen(force: true)
    }

    func setSpeed(_ speed: Float) {
        let clamped = max(0.5, min(2.0, speed))
        targetSpeed = clamped
        speedTimer?.cancel()
        speedTimer = nil

        guard isPlaying, let av = player, av.timeControlStatus == .playing else {
            syncLockScreen(force: true)
            return
        }
        let from = av.rate > 0.1 ? av.rate : 1.0
        if abs(from - clamped) < 0.005 {
            av.rate = clamped
            syncLockScreen(force: true)
            return
        }
        let startTime = CACurrentMediaTime()
        let duration = 0.18
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.main)
        timer.schedule(deadline: .now() + 0.025, repeating: 0.025)
        timer.setEventHandler { [weak self] in
            guard let self = self, self.isPlaying, let p = self.player else {
                self?.speedTimer?.cancel()
                self?.speedTimer = nil
                return
            }
            let elapsed = CACurrentMediaTime() - startTime
            let progress = min(1.0, Float(elapsed / duration))
            let eased = 1.0 - pow(1.0 - progress, 3)
            p.rate = from + (clamped - from) * eased
            if progress >= 1.0 {
                p.rate = clamped
                self.speedTimer?.cancel()
                self.speedTimer = nil
                self.syncLockScreen(force: true)
            }
        }
        speedTimer = timer
        timer.resume()
    }

    func seek(to seconds: Double) {
        let target = CMTime(seconds: seconds, preferredTimescale: 600)
        player?.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            guard let self = self, finished else { return }
            DispatchQueue.main.async {
                self.syncLockScreen(force: true)
            }
        }
    }

    func applyEffectiveVolume() {
        let effective = max(0.0, min(1.0, masterVolume * fadeValue))
        player?.volume = effective
    }

    func setMasterVolume(_ vol: Float) {
        masterVolume = max(0.0, min(1.0, vol))
        applyEffectiveVolume()
    }

    func setFade(to target: Float, duration: Double) {
        fadeTimer?.cancel()
        fadeTimer = nil

        let clampedTarget = max(0.0, min(1.0, target))
        if duration <= 0 {
            fadeValue = clampedTarget
            applyEffectiveVolume()
            return
        }

        let startFade = fadeValue
        let startTime = CACurrentMediaTime()
        let stepInterval = 0.05 // 50ms = 20 steps per second
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.main)
        timer.schedule(deadline: .now() + stepInterval, repeating: stepInterval)
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            let elapsed = CACurrentMediaTime() - startTime
            let progress = min(1.0, Float(elapsed / duration))
            self.fadeValue = startFade + (clampedTarget - startFade) * progress
            self.applyEffectiveVolume()
            if progress >= 1.0 {
                self.fadeValue = clampedTarget
                self.applyEffectiveVolume()
                self.fadeTimer?.cancel()
                self.fadeTimer = nil
            }
        }
        fadeTimer = timer
        timer.resume()
    }

    func currentTime() -> Double {
        let sec = player?.currentTime().seconds ?? 0
        return sec.isFinite ? sec : 0
    }

    func duration() -> Double {
        if currentDuration > 0 { return currentDuration }
        let dur = player?.currentItem?.duration.seconds ?? 0
        return dur.isFinite ? dur : 0
    }

    private func cleanupPlayer() {
        fadeTimer?.cancel()
        fadeTimer = nil
        speedTimer?.cancel()
        speedTimer = nil
        if let obs = timeObserver, let p = player { p.removeTimeObserver(obs) }
        timeObserver = nil
        if let obs = didEndObserver { NotificationCenter.default.removeObserver(obs) }
        didEndObserver = nil
        statusObserver?.invalidate()
        statusObserver = nil
        timeControlObserver?.invalidate()
        timeControlObserver = nil
        player?.pause()
        player = nil
        tapContext = nil
        if let tmp = tempFileURL {
            try? FileManager.default.removeItem(at: tmp)
            tempFileURL = nil
        }
    }

    func teardown() {
        cleanupPlayer()
        isPlaying = false
    }
}

// MARK: - LocalOfflineServer (serves offline audio & local HLS .m3u8 with byte-range support)

final class LocalOfflineServer {
    static let shared = LocalOfflineServer()

    private let queue = DispatchQueue(label: "latency.offline.server", qos: .userInitiated)
    private var listener: NWListener?
    private(set) var port: UInt16 = 0
    private var starting = false

    private init() {}

    func ensureStarted(completion: ((UInt16) -> Void)? = nil) {
        queue.async { [weak self] in
            guard let self = self else { return }
            if self.port > 0, self.listener?.state == .ready {
                if let completion = completion {
                    DispatchQueue.main.async { completion(self.port) }
                }
                return
            }
            if self.starting {
                if let completion = completion {
                    self.queue.asyncAfter(deadline: .now() + 0.08) {
                        self.ensureStarted(completion: completion)
                    }
                }
                return
            }
            self.starting = true
            do {
                let params = NWParameters.tcp
                params.allowLocalEndpointReuse = true
                let l = try NWListener(using: params, on: .any)
                l.stateUpdateHandler = { [weak self] state in
                    guard let self = self else { return }
                    switch state {
                    case .ready:
                        self.starting = false
                        self.port = l.port?.rawValue ?? 0
                        if let completion = completion {
                            DispatchQueue.main.async { completion(self.port) }
                        }
                    case .failed, .cancelled:
                        self.starting = false
                        self.port = 0
                        self.listener = nil
                    default:
                        break
                    }
                }
                l.newConnectionHandler = { [weak self] conn in
                    self?.handleConnection(conn)
                }
                self.listener = l
                l.start(queue: self.queue)
            } catch {
                self.starting = false
                if let completion = completion {
                    DispatchQueue.main.async { completion(0) }
                }
            }
        }
    }

    func resolveOfflineFileURL(relativePath: String) -> URL? {
        let clean = relativePath
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .removingPercentEncoding ?? relativePath
        guard !clean.isEmpty, !clean.contains("..") else { return nil }
        let fm = FileManager.default
        let roots: [URL] = [
            fm.urls(for: .libraryDirectory, in: .userDomainMask).first?.appendingPathComponent("NoCloud"),
            fm.urls(for: .documentDirectory, in: .userDomainMask).first,
            fm.urls(for: .cachesDirectory, in: .userDomainMask).first
        ].compactMap { $0 }

        for root in roots {
            let candidate = root.appendingPathComponent(clean)
            if fm.fileExists(atPath: candidate.path) {
                return candidate
            }
        }
        return nil
    }

    func httpURL(for relativePath: String) -> URL? {
        guard port > 0 else { return nil }
        let clean = relativePath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let encoded = clean
            .split(separator: "/")
            .map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? String($0) }
            .joined(separator: "/")
        return URL(string: "http://127.0.0.1:\(port)/\(encoded)")
    }

    private func handleConnection(_ conn: NWConnection) {
        conn.start(queue: queue)
        receiveHTTPRequest(on: conn, buffer: Data())
    }

    private func receiveHTTPRequest(on conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
            guard let self = self else { conn.cancel(); return }
            if let data = data, !data.isEmpty {
                var acc = buffer
                acc.append(data)
                if let range = acc.range(of: Data("\r\n\r\n".utf8)) {
                    let headerData = acc.subdata(in: 0..<range.lowerBound)
                    let headerText = String(data: headerData, encoding: .utf8) ?? ""
                    self.serveRequest(headerText, on: conn)
                    return
                }
                if acc.count < 32768 && !isComplete && error == nil {
                    self.receiveHTTPRequest(on: conn, buffer: acc)
                    return
                }
            }
            conn.cancel()
        }
    }

    private func serveRequest(_ headerText: String, on conn: NWConnection) {
        let lines = headerText.components(separatedBy: "\r\n")
        guard let reqLine = lines.first else {
            sendSimple(status: "400 Bad Request", on: conn)
            return
        }
        let parts = reqLine.split(separator: " ")
        guard parts.count >= 2 else {
            sendSimple(status: "400 Bad Request", on: conn)
            return
        }
        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1]).split(separator: "?").first.map(String.init) ?? "/"
        guard let fileUrl = resolveOfflineFileURL(relativePath: rawTarget) else {
            sendSimple(status: "404 Not Found", on: conn)
            return
        }
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileUrl.path),
              let totalNum = attrs[.size] as? NSNumber else {
            sendSimple(status: "404 Not Found", on: conn)
            return
        }
        let totalSize = totalNum.int64Value
        let mime = Self.mimeType(for: fileUrl.pathExtension)

        var rangeHeader: String?
        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                if key == "range" {
                    rangeHeader = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                    break
                }
            }
        }

        var start: Int64 = 0
        var end: Int64 = max(0, totalSize - 1)
        var isPartial = false

        if let rh = rangeHeader, rh.lowercased().hasPrefix("bytes="), totalSize > 0 {
            let spec = rh.dropFirst(6).split(separator: ",").first.map(String.init) ?? ""
            let bounds = spec.split(separator: "-", omittingEmptySubsequences: false)
            if bounds.count == 2 {
                let sStr = bounds[0].trimmingCharacters(in: .whitespaces)
                let eStr = bounds[1].trimmingCharacters(in: .whitespaces)
                if sStr.isEmpty, let suffix = Int64(eStr), suffix > 0 {
                    start = max(0, totalSize - suffix)
                    end = totalSize - 1
                    isPartial = true
                } else if let sVal = Int64(sStr) {
                    start = sVal
                    end = eStr.isEmpty ? (totalSize - 1) : min(totalSize - 1, Int64(eStr) ?? (totalSize - 1))
                    isPartial = true
                }
            }
        }

        if totalSize > 0 && (start < 0 || start >= totalSize || end < start) {
            let head = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */\(totalSize)\r\nConnection: close\r\n\r\n"
            conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in conn.cancel() })
            return
        }

        let length = totalSize == 0 ? 0 : (end - start + 1)
        var header = isPartial
            ? "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes \(start)-\(end)/\(totalSize)\r\n"
            : "HTTP/1.1 200 OK\r\n"
        header += "Content-Type: \(mime)\r\n"
        header += "Content-Length: \(length)\r\n"
        header += "Accept-Ranges: bytes\r\n"
        header += "Access-Control-Allow-Origin: *\r\n"
        header += "Connection: close\r\n\r\n"

        guard method != "HEAD", length > 0, let fh = try? FileHandle(forReadingFrom: fileUrl) else {
            conn.send(content: Data(header.utf8), completion: .contentProcessed { _ in conn.cancel() })
            return
        }

        conn.send(content: Data(header.utf8), completion: .contentProcessed { [weak self] err in
            if err != nil {
                try? fh.close()
                conn.cancel()
                return
            }
            self?.streamFileRange(fh: fh, offset: start, remaining: length, on: conn)
        })
    }

    private func streamFileRange(fh: FileHandle, offset: Int64, remaining: Int64, on conn: NWConnection) {
        queue.async { [weak self] in
            guard let self = self else {
                try? fh.close()
                conn.cancel()
                return
            }
            if remaining <= 0 {
                try? fh.close()
                conn.cancel()
                return
            }
            let chunk = Int(min(remaining, 131072))
            do {
                try fh.seek(toOffset: UInt64(offset))
                let data = try fh.read(upToCount: chunk) ?? Data()
                if data.isEmpty {
                    try? fh.close()
                    conn.cancel()
                    return
                }
                conn.send(content: data, completion: .contentProcessed { [weak self] err in
                    if err != nil {
                        try? fh.close()
                        conn.cancel()
                        return
                    }
                    self?.streamFileRange(
                        fh: fh,
                        offset: offset + Int64(data.count),
                        remaining: remaining - Int64(data.count),
                        on: conn
                    )
                })
            } catch {
                try? fh.close()
                conn.cancel()
            }
        }
    }

    private func sendSimple(status: String, on conn: NWConnection) {
        let resp = "HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        conn.send(content: Data(resp.utf8), completion: .contentProcessed { _ in conn.cancel() })
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "mp3": return "audio/mpeg"
        case "m4a", "mp4": return "audio/mp4"
        case "m4s": return "video/iso.segment"
        case "ts": return "video/mp2t"
        case "m3u8": return "application/vnd.apple.mpegurl"
        case "aac": return "audio/aac"
        case "flac": return "audio/flac"
        case "wav": return "audio/wav"
        case "ogg", "opus": return "audio/ogg"
        default: return "application/octet-stream"
        }
    }
}

// MARK: - NativeAudioBridge

class NativeAudioBridge: NSObject, WKScriptMessageHandler {

    static let handlerName = "latencyAudio"
    static let shared = NativeAudioBridge()

    static let browserUA =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 " +
        "(KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"

    private weak var webView: WKWebView?
    private var players: [String: NativePlayer] = [:]
    var activePlayerId: String?

    private var destroyedPlayerIds: Set<String> = []
    private static var isAudioSessionConfigured = false

    var activePlayer: NativePlayer? {
        if let id = activePlayerId, let p = players[id] { return p }
        return players.values.first
    }

    func hasAnyActivelyPlayingPlayer() -> Bool {
        if players.values.contains(where: { $0.isActivelyPlaying() }) {
            return true
        }
        if let ywp = ytmWebPlayer, ywp.isActive, ywp.isCurrentlyPlaying {
            return true
        }
        return false
    }

    private var currentDuration: Double = 0
    private var currentTrackId: String = ""
    private var currentTrackLiked: Bool = false
    private var currentTrackExplicit: Bool = false
    private var currentArtworkUrl: String = ""
    private var artworkGeneration: Int = 0
    private let artworkCache = NSCache<NSString, UIImage>()
    private var nextHandler: NSObjectProtocol?
    private var prevHandler: NSObjectProtocol?
    private var playHandler: NSObjectProtocol?
    private var pauseHandler: NSObjectProtocol?
    private var togglePlayPauseHandler: NSObjectProtocol?
    private var likeHandler: NSObjectProtocol?
    private var seekHandler: NSObjectProtocol?
    private var capsuleTabBar: NativeCapsuleTabBar?
    private var miniPlayerCapsule: NativeMiniPlayerCapsule?
    private var pageChrome: NativePageChrome?
    private var filterGlassBar: NativeFilterGlassBar?
    private var fullPlayerOverlay: NativeFullPlayerOverlay?
    private var ytmWebPlayer: NativeYtmWebPlayer?
    private lazy var ephemeralYtmSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpCookieAcceptPolicy = .never
        cfg.httpShouldSetCookies = false
        cfg.timeoutIntervalForRequest = 10
        return URLSession(configuration: cfg)
    }()

    private override init() { super.init() }

    func install(on webView: WKWebView) {
        self.webView = webView
        webView.allowsLinkPreview = false
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.configuration.userContentController.add(self, name: Self.handlerName)
        LocalOfflineServer.shared.ensureStarted()
        setupRemoteCommands()
    }

    private func ensureCapsuleTabBar() -> NativeCapsuleTabBar? {
        if let bar = capsuleTabBar { return bar }
        guard let wv = webView, let host = wv.superview ?? AppDelegate.shared?.window?.rootViewController?.view else {
            return nil
        }
        let bar = NativeCapsuleTabBar()
        bar.isHidden = true
        bar.alpha = 0
        bar.onTabSelected = { [weak self] tabId in
            self?.sendEvent("tabSelected", data: ["tab": tabId])
        }
        host.addSubview(bar)
        bar.installConstraints(in: host)
        capsuleTabBar = bar
        return bar
    }

    private func ensureMiniPlayerCapsule() -> NativeMiniPlayerCapsule? {
        if let mini = miniPlayerCapsule { return mini }
        guard let wv = webView, let host = wv.superview ?? AppDelegate.shared?.window?.rootViewController?.view else {
            return nil
        }
        let mini = NativeMiniPlayerCapsule(bridge: self)
        mini.isHidden = true
        mini.alpha = 0
        mini.onAction = { [weak self] act in
            self?.sendEvent("miniPlayerAction", data: ["act": act])
        }
        if let tab = capsuleTabBar {
            host.insertSubview(mini, belowSubview: tab)
        } else {
            host.addSubview(mini)
        }
        mini.installConstraints(in: host)
        miniPlayerCapsule = mini
        return mini
    }

    private func ensurePageChrome() -> NativePageChrome? {
        if let chrome = pageChrome { return chrome }
        guard let wv = webView, let host = wv.superview ?? AppDelegate.shared?.window?.rootViewController?.view else {
            return nil
        }
        let chrome = NativePageChrome()
        chrome.isHidden = true
        chrome.alpha = 0
        chrome.onAction = { [weak self] act in
            self?.sendEvent("pageChromeAction", data: ["act": act])
        }
        if let mini = miniPlayerCapsule {
            host.insertSubview(chrome, belowSubview: mini)
        } else if let tab = capsuleTabBar {
            host.insertSubview(chrome, belowSubview: tab)
        } else {
            host.addSubview(chrome)
        }
        chrome.installConstraints(in: host)
        pageChrome = chrome
        return chrome
    }

    private func ensureFilterGlassBar() -> NativeFilterGlassBar? {
        if let bar = filterGlassBar { return bar }
        guard let wv = webView, let host = wv.superview ?? AppDelegate.shared?.window?.rootViewController?.view else {
            return nil
        }
        let bar = NativeFilterGlassBar()
        bar.isHidden = true
        bar.alpha = 0
        bar.onTextChanged = { [weak self] text in
            self?.sendEvent("filterTextChanged", data: ["text": text])
        }
        if let chrome = pageChrome {
            host.insertSubview(bar, belowSubview: chrome)
        } else if let mini = miniPlayerCapsule {
            host.insertSubview(bar, belowSubview: mini)
        } else {
            host.addSubview(bar)
        }
        filterGlassBar = bar
        return bar
    }

    private func ensureFullPlayerOverlay() -> NativeFullPlayerOverlay? {
        if let fp = fullPlayerOverlay { return fp }
        guard let wv = webView, let host = wv.superview ?? AppDelegate.shared?.window?.rootViewController?.view else {
            return nil
        }
        let fp = NativeFullPlayerOverlay()
        fp.isHidden = true
        fp.alpha = 0
        fp.onAction = { [weak self] act in
            self?.sendEvent("fullPlayerAction", data: ["act": act])
        }
        host.addSubview(fp)
        fp.installConstraints(in: host)
        fullPlayerOverlay = fp
        return fp
    }

    private func player(for id: String) -> NativePlayer {
        if let existing = players[id] { return existing }
        let p = NativePlayer(id: id, bridge: self)
        players[id] = p
        if activePlayerId == nil {
            activePlayerId = id
        }
        return p
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName,
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        let handleId = body["id"] as? String ?? (activePlayerId ?? "default")

        switch action {
        case "load":
            guard let urlStr = body["url"] as? String else { return }
            let p = player(for: handleId)
            if urlStr.hasPrefix("offline://") {
                let relPath = String(urlStr.dropFirst("offline://".count))
                guard let localFile = LocalOfflineServer.shared.resolveOfflineFileURL(relativePath: relPath) else {
                    reportError("Offline track file not found", id: handleId)
                    return
                }
                if localFile.pathExtension.lowercased() == "m3u8" {
                    LocalOfflineServer.shared.ensureStarted { [weak self, weak p] _ in
                        guard let p = p else { return }
                        if let httpUrl = LocalOfflineServer.shared.httpURL(for: relPath) {
                            p.loadURL(httpUrl)
                        } else {
                            self?.reportError("Failed to start local HLS server", id: handleId)
                        }
                    }
                } else {
                    p.loadURL(localFile)
                }
                return
            }
            guard let url = URL(string: urlStr) ?? URL(fileURLWithPath: urlStr) as URL? else { return }
            p.loadURL(url)
        case "loadBase64":
            guard let b64 = body["base64"] as? String else { return }
            let mime = body["mimeType"] as? String
            let p = player(for: handleId)
            p.loadBase64(b64, mimeType: mime)
        case "play":
            guard !destroyedPlayerIds.contains(handleId) else { return }
            Self.activatePlaybackSession()
            if body["id"] != nil {
                player(for: handleId).play()
            } else if let p = players[handleId] {
                p.play()
            } else {
                activePlayer?.play()
            }
        case "pause":
            if let p = players[handleId] {
                p.pause()
            } else if body["id"] == nil {
                activePlayer?.pause()
            }
        case "seek":
            if let time = body["time"] as? Double {
                players[handleId]?.seek(to: time)
            }
        case "setVolume":
            guard !destroyedPlayerIds.contains(handleId) else { return }
            let volNum = (body["volume"] as? NSNumber)?.floatValue ?? (body["volume"] as? Double).map(Float.init)
            if let vol = volNum {
                let p = body["id"] != nil ? player(for: handleId) : players[handleId]
                p?.setMasterVolume(vol)
            }
        case "fade":
            guard !destroyedPlayerIds.contains(handleId) else { return }
            let targetNum = (body["target"] as? NSNumber)?.floatValue ?? (body["target"] as? Double).map(Float.init) ?? 1.0
            let durNum = (body["duration"] as? NSNumber)?.doubleValue ?? body["duration"] as? Double ?? 0.0
            let p = body["id"] != nil ? player(for: handleId) : players[handleId]
            p?.setFade(to: targetNum, duration: durNum)
        case "setSpeed":
            guard !destroyedPlayerIds.contains(handleId) else { return }
            let spd = (body["speed"] as? NSNumber)?.doubleValue ?? body["speed"] as? Double ?? 1.0
            SpeedSettings.shared.update(speed: spd)
            let p = body["id"] != nil ? player(for: handleId) : players[handleId]
            p?.setSpeed(Float(spd))
            if p == nil, let ap = activePlayer {
                ap.setSpeed(Float(spd))
            }
            if let ywp = ytmWebPlayer, ywp.isActive {
                DispatchQueue.main.async { ywp.setSpeedForActive(Float(spd)) }
            }
        case "setActive":
            guard !destroyedPlayerIds.contains(handleId) else { return }
            activePlayerId = handleId
            if let ap = activePlayer {
                syncPlayerProgress(position: ap.currentTime(), playing: ap.isActivelyPlaying(), duration: ap.duration())
            }
        case "destroy":
            destroyedPlayerIds.insert(handleId)
            if let p = players.removeValue(forKey: handleId) {
                p.teardown()
            }
            if activePlayerId == handleId {
                activePlayerId = players.values.first(where: { $0.isPlaying })?.id ?? players.keys.first
                if let ap = activePlayer {
                    syncPlayerProgress(position: ap.currentTime(), playing: ap.isActivelyPlaying(), duration: ap.duration())
                }
            }
        case "setEq":
            let gains = (body["gains"] as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? []
            EqSettings.shared.update(gains: gains, enabled: body["enabled"] as? Bool ?? false)
        case "setLeveler":
            LevelerSettings.shared.update(
                enabled: body["enabled"] as? Bool ?? false,
                target: (body["target"] as? NSNumber)?.doubleValue ?? -14,
                strength: body["strength"] as? String ?? "medium"
            )
        case "setMetadata":
            if let dur = (body["duration"] as? NSNumber)?.doubleValue {
                players[handleId]?.currentDuration = dur
            }
            setMetadata(
                trackId: body["trackId"] as? String,
                title: body["title"] as? String ?? "",
                artist: body["artist"] as? String ?? "",
                artwork: body["artwork"] as? String,
                duration: (body["duration"] as? NSNumber)?.doubleValue,
                liked: body["liked"] as? Bool,
                explicit: body["explicit"] as? Bool
            )
        case "setArtwork":
            setArtwork(
                artwork: body["artwork"] as? String,
                trackId: body["trackId"] as? String
            )
        case "setLiked":
            if let liked = body["liked"] as? Bool {
                currentTrackLiked = liked
                let cmd = MPRemoteCommandCenter.shared().likeCommand
                if cmd.isActive != liked {
                    cmd.isActive = liked
                }
            }
        case "setPlaybackState":
            updateNowPlayingProgress(
                position: (body["position"] as? NSNumber)?.doubleValue,
                playing: body["playing"] as? Bool ?? false,
                duration: (body["duration"] as? NSNumber)?.doubleValue
            )
        case "getPosition":
            let sec = players[handleId]?.currentTime() ?? 0
            sendEvent("positionResult", id: handleId, data: ["position": sec])
        case "getDuration":
            let dur = players[handleId]?.duration() ?? 0
            sendEvent("durationResult", id: handleId, data: ["duration": dur])
        case "openAuth":
            guard let prov = body["provider"] as? String else { return }
            DispatchQueue.main.async { [weak self] in
                self?.presentAuth(provider: prov)
            }
        case "closeAuth":
            DispatchQueue.main.async { [weak self] in
                self?.closeAuth()
            }
        case "setTabBarState":
            let activeTab = body["activeTab"] as? String
            let visible = body["visible"] as? Bool ?? true
            let accentHex = body["accentHex"] as? String ?? "#ff2e54"
            let labels = body["labels"] as? [String: String] ?? [:]
            let frameDict = body["frame"] as? [String: Any]
            DispatchQueue.main.async { [weak self] in
                guard let bar = self?.ensureCapsuleTabBar() else { return }
                bar.applyState(
                    activeTab: (activeTab?.isEmpty == false) ? activeTab : nil,
                    visible: visible,
                    accentHex: accentHex,
                    labels: labels,
                    frame: frameDict
                )
            }
        case "setMiniPlayerState":
            let visible = body["visible"] as? Bool ?? true
            let hasTrack = body["hasTrack"] as? Bool ?? false
            let trackId = body["trackId"] as? String ?? ""
            let title = body["title"] as? String ?? ""
            let artist = body["artist"] as? String ?? ""
            let artwork = body["artwork"] as? String ?? ""
            let liked = body["liked"] as? Bool ?? false
            let playing = body["playing"] as? Bool ?? false
            let progress = (body["progress"] as? NSNumber)?.doubleValue ?? 0
            let accentHex = body["accentHex"] as? String ?? "#ff2e54"
            let emptyLabel = body["emptyLabel"] as? String ?? "Nothing playing"
            let frameDict = body["frame"] as? [String: Any]
            DispatchQueue.main.async { [weak self] in
                guard let mini = self?.ensureMiniPlayerCapsule() else { return }
                mini.applyState(
                    visible: visible,
                    hasTrack: hasTrack,
                    trackId: trackId,
                    title: title,
                    artist: artist,
                    artwork: artwork,
                    liked: liked,
                    playing: playing,
                    progress: progress,
                    accentHex: accentHex,
                    emptyLabel: emptyLabel,
                    frame: frameDict
                )
            }
        case "setPageChromeState":
            let visible = body["visible"] as? Bool ?? false
            let showBack = body["showBack"] as? Bool ?? false
            let showShuffle = body["showShuffle"] as? Bool ?? false
            let shuffleDisabled = body["shuffleDisabled"] as? Bool ?? false
            let downloadMode = body["downloadMode"] as? String ?? "none"
            let downloadState = body["downloadState"] as? String ?? "idle"
            let downloadDisabled = body["downloadDisabled"] as? Bool ?? false
            let playlistMode = body["playlistMode"] as? String ?? "none"
            let playlistSaved = body["playlistSaved"] as? Bool ?? false
            let playlistBusy = body["playlistBusy"] as? Bool ?? false
            let playlistDisabled = body["playlistDisabled"] as? Bool ?? false
            let accentHex = body["accentHex"] as? String ?? "#ff2e54"
            DispatchQueue.main.async { [weak self] in
                guard let chrome = self?.ensurePageChrome() else { return }
                chrome.applyState(
                    visible: visible,
                    showBack: showBack,
                    showShuffle: showShuffle,
                    shuffleDisabled: shuffleDisabled,
                    downloadMode: downloadMode,
                    downloadState: downloadState,
                    downloadDisabled: downloadDisabled,
                    playlistMode: playlistMode,
                    playlistSaved: playlistSaved,
                    playlistBusy: playlistBusy,
                    playlistDisabled: playlistDisabled,
                    accentHex: accentHex
                )
            }
        case "setFilterBarState":
            let visible = body["visible"] as? Bool ?? false
            let value = body["value"] as? String ?? ""
            let placeholder = body["placeholder"] as? String ?? ""
            let alphaVal = (body["alpha"] as? NSNumber)?.doubleValue ?? 1.0
            let frameDict = body["frame"] as? [String: Any]
            DispatchQueue.main.async { [weak self] in
                guard let bar = self?.ensureFilterGlassBar() else { return }
                bar.applyState(
                    visible: visible,
                    value: value,
                    placeholder: placeholder,
                    alpha: alphaVal,
                    frame: frameDict
                )
            }
        case "setFullPlayerState":
            let visible = body["visible"] as? Bool ?? false
            let transportVisible = body["transportVisible"] as? Bool ?? false
            let playing = body["playing"] as? Bool ?? false
            let liked = body["liked"] as? Bool ?? false
            let shuffle = body["shuffle"] as? Bool ?? false
            let repeatMode = body["repeat"] as? String ?? "off"
            let sourceProvider = body["sourceProvider"] as? String ?? "local"
            let sourceLabel = body["sourceLabel"] as? String ?? ""
            let sourceName = body["sourceName"] as? String ?? ""
            let accentHex = body["accentHex"] as? String ?? "#ff2e54"
            let frames = body["frames"] as? [String: Any]
            DispatchQueue.main.async { [weak self] in
                guard let fp = self?.ensureFullPlayerOverlay() else { return }
                fp.applyState(
                    visible: visible,
                    transportVisible: transportVisible,
                    playing: playing,
                    liked: liked,
                    shuffle: shuffle,
                    repeatMode: repeatMode,
                    sourceProvider: sourceProvider,
                    sourceLabel: sourceLabel,
                    sourceName: sourceName,
                    accentHex: accentHex,
                    frames: frames
                )
            }
        case "resolveYtmStream":
            guard let reqId = body["reqId"] as? String,
                  let videoId = body["videoId"] as? String else { return }
            resolveYtmDirect(reqId: reqId, videoId: videoId)
        case "ytmWebLoad":
            guard let videoId = body["videoId"] as? String else { return }
            let autoplay = body["autoplay"] as? Bool ?? true
            let vol = (body["volume"] as? NSNumber)?.floatValue ?? 1.0
            let spd = (body["speed"] as? NSNumber)?.floatValue ?? 1.0
            let seekSec = (body["seek"] as? NSNumber)?.doubleValue
            Self.activatePlaybackSession()
            DispatchQueue.main.async { [weak self] in
                guard let self = self,
                      let host = self.webView?.superview ?? AppDelegate.shared?.window?.rootViewController?.view else { return }
                if self.ytmWebPlayer == nil {
                    self.ytmWebPlayer = NativeYtmWebPlayer(bridge: self)
                }
                self.ytmWebPlayer?.load(id: handleId, videoId: videoId, in: host, autoplay: autoplay, volume: vol, speed: spd, seek: seekSec)
            }
        case "ytmWebPlay":
            Self.activatePlaybackSession()
            DispatchQueue.main.async { [weak self] in self?.ytmWebPlayer?.play(id: handleId) }
        case "ytmWebPause":
            DispatchQueue.main.async { [weak self] in self?.ytmWebPlayer?.pause(id: handleId) }
        case "ytmWebSeek":
            let t = (body["time"] as? NSNumber)?.doubleValue ?? 0
            DispatchQueue.main.async { [weak self] in self?.ytmWebPlayer?.seek(id: handleId, to: t) }
        case "ytmWebVolume":
            let v = (body["volume"] as? NSNumber)?.floatValue ?? 1.0
            DispatchQueue.main.async { [weak self] in self?.ytmWebPlayer?.setVolume(id: handleId, volume: v) }
        case "ytmWebSpeed":
            let s = (body["speed"] as? NSNumber)?.floatValue ?? 1.0
            DispatchQueue.main.async { [weak self] in self?.ytmWebPlayer?.setSpeed(id: handleId, speed: s) }
        case "ytmWebDestroy":
            DispatchQueue.main.async { [weak self] in self?.ytmWebPlayer?.stop(id: handleId) }
        default:
            break
        }
    }

    // MARK: - Audio session

    @discardableResult
    static func activatePlaybackSession() -> Bool {
        let session = AVAudioSession.sharedInstance()
        // Never reconfigure or re-activate the category mid-playback (e.g. when a crossfade
        // incoming handle starts behind the active player) — calling setCategory on an active
        // session interrupts CoreAudio momentarily and causes a split-second stutter/stop.
        let alreadyPlaying = NativeAudioBridge.shared.hasAnyActivelyPlayingPlayer()
        if isAudioSessionConfigured && session.category == .playback && alreadyPlaying {
            return true
        }
        do {
            if !isAudioSessionConfigured || session.category != .playback || session.mode != .default {
                try session.setCategory(.playback, mode: .default, options: [])
                isAudioSessionConfigured = true
            }
            if !alreadyPlaying {
                try session.setActive(true)
            }
            return true
        } catch {
            NativeAudioBridge.shared.reportError("audio session: \(error.localizedDescription)")
            return false
        }
    }

    func reportError(_ message: String, id: String? = nil) {
        sendEvent("nativeError", id: id, data: ["message": message])
    }

    func sendLevels(_ bars: [Double]) {
        sendEvent("levels", data: ["bars": bars])
    }

    // MARK: - Lock Screen

    private func setupRemoteCommands() {
        let cc = MPRemoteCommandCenter.shared()
        cc.skipForwardCommand.isEnabled = false
        cc.skipBackwardCommand.isEnabled = false
        cc.changePlaybackPositionCommand.isEnabled = true
        seekHandler = cc.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let self = self,
                  let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let targetPos = max(0, posEvent.positionTime)
            if let ap = self.activePlayer {
                ap.seek(to: targetPos)
                self.updateNowPlayingProgress(position: targetPos, playing: ap.isActivelyPlaying(), duration: nil)
                self.sendEvent("remoteSeek", data: ["position": targetPos, "nativeHandled": true])
            } else if let ywp = self.ytmWebPlayer, ywp.isActive {
                DispatchQueue.main.async { ywp.seekActive(to: targetPos) }
                self.updateNowPlayingProgress(position: targetPos, playing: ywp.isCurrentlyPlaying, duration: nil)
                self.sendEvent("remoteSeek", data: ["position": targetPos, "nativeHandled": true])
            } else {
                self.updateNowPlayingProgress(position: targetPos, playing: true, duration: nil)
                self.sendEvent("remoteSeek", data: ["position": targetPos, "nativeHandled": false])
            }
            return .success
        } as? NSObjectProtocol
        playHandler = cc.playCommand.addTarget { [weak self] _ in
            if let ap = self?.activePlayer {
                ap.play()
            } else if let ywp = self?.ytmWebPlayer, ywp.isActive {
                DispatchQueue.main.async { ywp.playActive() }
            }
            self?.sendEvent("remotePlay", data: [:])
            if let id = self?.activePlayerId {
                self?.sendEvent("playingChange", id: id, data: ["playing": true])
            }
            return .success
        } as? NSObjectProtocol
        pauseHandler = cc.pauseCommand.addTarget { [weak self] _ in
            if let ap = self?.activePlayer {
                ap.pause()
            } else if let ywp = self?.ytmWebPlayer, ywp.isActive {
                DispatchQueue.main.async { ywp.pauseActive() }
            }
            self?.sendEvent("remotePause", data: [:])
            if let id = self?.activePlayerId {
                self?.sendEvent("playingChange", id: id, data: ["playing": false])
            }
            return .success
        } as? NSObjectProtocol
        cc.togglePlayPauseCommand.isEnabled = true
        togglePlayPauseHandler = cc.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            if let active = self.activePlayer {
                if active.isPlaying {
                    active.pause()
                    self.sendEvent("remotePause", data: [:])
                    self.sendEvent("playingChange", id: active.id, data: ["playing": false])
                } else {
                    Self.activatePlaybackSession()
                    active.play()
                    self.sendEvent("remotePlay", data: [:])
                    self.sendEvent("playingChange", id: active.id, data: ["playing": true])
                }
            } else if let ywp = self.ytmWebPlayer, ywp.isActive {
                if ywp.isCurrentlyPlaying {
                    DispatchQueue.main.async { ywp.pauseActive() }
                    self.sendEvent("remotePause", data: [:])
                } else {
                    Self.activatePlaybackSession()
                    DispatchQueue.main.async { ywp.playActive() }
                    self.sendEvent("remotePlay", data: [:])
                }
            }
            return .success
        } as? NSObjectProtocol
        nextHandler = cc.nextTrackCommand.addTarget { [weak self] _ in
            self?.sendEvent("nextTrack", data: [:])
            return .success
        } as? NSObjectProtocol
        prevHandler = cc.previousTrackCommand.addTarget { [weak self] _ in
            self?.sendEvent("previousTrack", data: [:])
            return .success
        } as? NSObjectProtocol
        cc.nextTrackCommand.isEnabled = true
        cc.previousTrackCommand.isEnabled = true
        cc.likeCommand.isEnabled = true
        cc.likeCommand.localizedTitle = "Нравится"
        cc.likeCommand.localizedShortTitle = "Нравится"
        likeHandler = cc.likeCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            let next = !self.currentTrackLiked
            self.currentTrackLiked = next
            cc.likeCommand.isActive = next
            self.sendEvent("remoteLike", data: ["liked": next])
            return .success
        } as? NSObjectProtocol
    }

    // MARK: - Metadata

    func fallbackDuration() -> Double {
        return currentDuration
    }

    func syncPlayerProgress(position: Double, playing: Bool, duration: Double) {
        updateNowPlayingProgress(position: position, playing: playing, duration: duration)
    }

    private func loadLocalOrDataArtwork(_ artStr: String) -> UIImage? {
        if artStr.hasPrefix("offline://") {
            let rel = String(artStr.dropFirst("offline://".count))
            if let fileUrl = LocalOfflineServer.shared.resolveOfflineFileURL(relativePath: rel),
               let img = UIImage(contentsOfFile: fileUrl.path) {
                return img
            }
            return nil
        }
        if artStr.hasPrefix("data:"), let comma = artStr.firstIndex(of: ",") {
            let b64 = String(artStr[artStr.index(after: comma)...])
            if let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) {
                return UIImage(data: data)
            }
            return nil
        }
        if artStr.hasPrefix("file://") {
            let rawPath = String(artStr.dropFirst("file://".count))
            let decoded = rawPath.removingPercentEncoding ?? rawPath
            if let img = UIImage(contentsOfFile: decoded) { return img }
            if let u = URL(string: artStr), let img = UIImage(contentsOfFile: u.path) { return img }
            return nil
        }
        if let range = artStr.range(of: "_capacitor_file_") {
            let rawPath = String(artStr[range.upperBound...])
            let decoded = rawPath.removingPercentEncoding ?? rawPath
            return UIImage(contentsOfFile: decoded)
        }
        if artStr.hasPrefix("/") {
            let decoded = artStr.removingPercentEncoding ?? artStr
            return UIImage(contentsOfFile: decoded)
        }
        return nil
    }

    func fetchArtworkImage(_ raw: String, completion: @escaping (UIImage?) -> Void) {
        let artKey = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !artKey.isEmpty else {
            completion(nil)
            return
        }
        if let cached = artworkCache.object(forKey: artKey as NSString) {
            completion(cached)
            return
        }
        if let direct = loadLocalOrDataArtwork(artKey) {
            artworkCache.setObject(direct, forKey: artKey as NSString)
            completion(direct)
            return
        }
        guard let artURL = URL(string: artKey) else {
            completion(nil)
            return
        }
        var req = URLRequest(url: artURL, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 8.0)
        req.setValue(NativeAudioBridge.browserUA, forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 200
            if status < 400, let data = data, let img = UIImage(data: data) {
                self?.artworkCache.setObject(img, forKey: artKey as NSString)
                DispatchQueue.main.async { completion(img) }
                return
            }
            if (artKey.contains("yandex.net/get-") || artKey.contains("avatars.yandex.net")),
               artKey.contains("/1000x1000"),
               let fallbackURL = URL(string: artKey.replacingOccurrences(of: "/1000x1000", with: "/400x400")) {
                var r2 = URLRequest(url: fallbackURL, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 8.0)
                r2.setValue(NativeAudioBridge.browserUA, forHTTPHeaderField: "User-Agent")
                URLSession.shared.dataTask(with: r2) { [weak self] d2, resp2, _ in
                    let st2 = (resp2 as? HTTPURLResponse)?.statusCode ?? 200
                    if st2 < 400, let d2 = d2, let img2 = UIImage(data: d2) {
                        self?.artworkCache.setObject(img2, forKey: artKey as NSString)
                        DispatchQueue.main.async { completion(img2) }
                        return
                    }
                    DispatchQueue.main.async { completion(nil) }
                }.resume()
                return
            }
            DispatchQueue.main.async { completion(nil) }
        }.resume()
    }

    private func applyArtworkImage(_ img: UIImage) {
        var i = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        i[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = i
    }

    private func loadRemoteArtwork(_ artKey: String, gen: Int, notifyFailure: Bool) {
        guard !artKey.isEmpty, let artURL = URL(string: artKey) else { return }
        let isSpotifyCdn = artKey.contains("scdn.co") || artKey.contains("spotifycdn.com")
        var req = URLRequest(
            url: artURL,
            cachePolicy: .returnCacheDataElseLoad,
            timeoutInterval: isSpotifyCdn ? 4.0 : 12.0
        )
        req.setValue(NativeAudioBridge.browserUA, forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: req) { [weak self] data, response, _ in
            guard let self = self else { return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 200
            if status < 400, let data = data, let img = UIImage(data: data) {
                self.artworkCache.setObject(img, forKey: artKey as NSString)
                DispatchQueue.main.async {
                    guard gen == self.artworkGeneration else { return }
                    self.applyArtworkImage(img)
                }
                return
            }
            if notifyFailure {
                DispatchQueue.main.async {
                    guard gen == self.artworkGeneration else { return }
                    self.sendEvent("artworkFailed", data: ["url": artKey, "trackId": self.currentTrackId])
                }
            }
        }.resume()
    }

    private func setArtwork(artwork: String?, trackId: String?) {
        if let tid = trackId, !tid.isEmpty, !currentTrackId.isEmpty, tid != currentTrackId {
            return
        }
        let artKey = (artwork ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !artKey.isEmpty else { return }
        currentArtworkUrl = artKey
        artworkGeneration += 1
        let gen = artworkGeneration
        if let cached = artworkCache.object(forKey: artKey as NSString) {
            applyArtworkImage(cached)
            return
        }
        if let directImg = loadLocalOrDataArtwork(artKey) {
            artworkCache.setObject(directImg, forKey: artKey as NSString)
            applyArtworkImage(directImg)
            return
        }
        loadRemoteArtwork(artKey, gen: gen, notifyFailure: false)
    }

    private func setMetadata(trackId: String?, title: String, artist: String, artwork: String?, duration: Double?, liked: Bool?, explicit: Bool?) {
        if let tid = trackId { currentTrackId = tid }
        if let d = duration, d.isFinite, d > 0 { currentDuration = d } else { currentDuration = 0 }

        let cc = MPRemoteCommandCenter.shared()
        cc.likeCommand.isEnabled = true
        if let liked = liked {
            currentTrackLiked = liked
            if cc.likeCommand.isActive != liked {
                cc.likeCommand.isActive = liked
            }
        }
        if let explicit = explicit {
            currentTrackExplicit = explicit
        }

        var info: [String: Any] = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = title
        info[MPMediaItemPropertyArtist] = artist
        info[MPMediaItemPropertyAlbumTitle] = "Latency"
        info[MPMediaItemPropertyIsExplicit] = NSNumber(value: currentTrackExplicit)
        if currentDuration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = currentDuration
        } else {
            info.removeValue(forKey: MPMediaItemPropertyPlaybackDuration)
        }

        let pos = activePlayer?.currentTime() ?? 0
        let activePlay = activePlayer?.isActivelyPlaying() == true
        let playRate = Double(activePlayer?.targetSpeed ?? SpeedSettings.shared.read())
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = (pos.isFinite && pos >= 0) ? pos : 0
        info[MPNowPlayingInfoPropertyPlaybackRate] = activePlay ? playRate : 0.0

        let artKey = (artwork ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        artworkGeneration += 1
        let gen = artworkGeneration
        if artKey != currentArtworkUrl {
            currentArtworkUrl = artKey
            info.removeValue(forKey: MPMediaItemPropertyArtwork)
        }
        if !artKey.isEmpty, let cached = artworkCache.object(forKey: artKey as NSString) {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: cached.size) { _ in cached }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            return
        }
        if !artKey.isEmpty, let directImg = loadLocalOrDataArtwork(artKey) {
            artworkCache.setObject(directImg, forKey: artKey as NSString)
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: directImg.size) { _ in directImg }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            return
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        loadRemoteArtwork(artKey, gen: gen, notifyFailure: true)
    }

    private func updateNowPlayingProgress(position: Double?, playing: Bool, duration: Double?) {
        if let d = duration, d.isFinite, d > 0 { currentDuration = d }
        var i = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        if let p = position, p.isFinite, p >= 0 { i[MPNowPlayingInfoPropertyElapsedPlaybackTime] = p }
        if currentDuration > 0 { i[MPMediaItemPropertyPlaybackDuration] = currentDuration }
        let activePlay = activePlayer?.isActivelyPlaying() ?? playing
        let playRate = Double(activePlayer?.targetSpeed ?? SpeedSettings.shared.read())
        i[MPNowPlayingInfoPropertyPlaybackRate] = activePlay ? playRate : 0.0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = i
    }

    // MARK: - JS Communication

    func sendEvent(_ name: String, id: String? = nil, data: [String: Any]) {
        var json = data
        json["_event"] = name
        if let id = id {
            json["_id"] = id
        }
        guard let jsonData = try? JSONSerialization.data(withJSONObject: json),
              let jsonStr = String(data: jsonData, encoding: .utf8) else { return }
        let js = "window.__nativeAudioEvent && window.__nativeAudioEvent(\(jsonStr))"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js)
        }
    }

    private func resolveYtmDirect(reqId: String, videoId: String) {
        let bare = videoId.replacingOccurrences(of: "yt:", with: "")
        let singleChunkCap = 1_048_576
        let clients: [(name: String, num: String, ver: String, ua: String, maxBytes: Int, clientDict: [String: Any])] = [
            (
                name: "ANDROID_VR",
                num: "28",
                ver: "1.60.19",
                ua: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
                maxBytes: 24 * 1024 * 1024,
                clientDict: [
                    "clientName": "ANDROID_VR",
                    "clientVersion": "1.60.19",
                    "deviceMake": "Oculus",
                    "deviceModel": "Quest 3",
                    "androidSdkVersion": 32,
                    "osName": "Android",
                    "osVersion": "12L",
                    "hl": "en",
                    "gl": "US"
                ]
            ),
            (
                name: "IOS",
                num: "5",
                ver: "20.10.4",
                ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)",
                maxBytes: 12 * 1024 * 1024,
                clientDict: [
                    "clientName": "IOS",
                    "clientVersion": "20.10.4",
                    "deviceModel": "iPhone16,2",
                    "osName": "iPhone OS",
                    "osVersion": "18.1.0.22B83",
                    "hl": "en",
                    "gl": "US"
                ]
            )
        ]

        func attempt(_ idx: Int, lastErr: String) {
            if idx >= clients.count {
                self.sendEvent("ytmResolveResult", data: ["reqId": reqId, "error": lastErr])
                return
            }
            let c = clients[idx]
            guard let playerURL = URL(string: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"),
                  let bodyData = try? JSONSerialization.data(withJSONObject: [
                      "context": ["client": c.clientDict],
                      "videoId": bare,
                      "contentCheckOk": true,
                      "racyCheckOk": true
                  ]) else {
                attempt(idx + 1, lastErr: lastErr)
                return
            }
            var req = URLRequest(url: playerURL)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(c.ua, forHTTPHeaderField: "User-Agent")
            req.setValue(c.num, forHTTPHeaderField: "X-YouTube-Client-Name")
            req.setValue(c.ver, forHTTPHeaderField: "X-YouTube-Client-Version")
            req.httpBody = bodyData

            ephemeralYtmSession.dataTask(with: req) { [weak self] data, resp, err in
                guard let self = self else { return }
                if let err = err {
                    attempt(idx + 1, lastErr: err.localizedDescription)
                    return
                }
                let httpCode = (resp as? HTTPURLResponse)?.statusCode ?? 0
                guard httpCode >= 200, httpCode < 300, let data = data,
                      let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                    attempt(idx + 1, lastErr: "YTM player failed (\(c.name) \(httpCode))")
                    return
                }
                let playability = json["playabilityStatus"] as? [String: Any]
                let reason = (playability?["reason"] as? String) ?? "No playable YouTube audio format"
                let streaming = json["streamingData"] as? [String: Any]
                let adaptive = (streaming?["adaptiveFormats"] as? [[String: Any]]) ?? []
                let audioFmts = adaptive.filter {
                    ($0["url"] as? String) != nil && (($0["mimeType"] as? String)?.hasPrefix("audio/") == true)
                }
                let chosen = audioFmts.first(where: { ($0["itag"] as? Int) == 140 })
                    ?? audioFmts.first(where: { ($0["mimeType"] as? String)?.contains("audio/mp4") == true })
                    ?? audioFmts.first
                guard let streamStr = chosen?["url"] as? String, let streamURL = URL(string: streamStr) else {
                    attempt(idx + 1, lastErr: reason)
                    return
                }
                let lenVal: Int = {
                    if let s = chosen?["contentLength"] as? String, let n = Int(s), n > 0 { return n }
                    if let n = chosen?["contentLength"] as? Int, n > 0 { return n }
                    return singleChunkCap + 1
                }()

                var lufs: Double?
                if let pCfg = json["playerConfig"] as? [String: Any],
                   let aCfg = pCfg["audioConfig"] as? [String: Any],
                   let lkfs = aCfg["trackAbsoluteLoudnessLkfs"] as? Double,
                   lkfs.isFinite {
                    lufs = lkfs
                }

                let downloadFullAudio = {
                    let endByte = min(lenVal - 1, c.maxBytes)
                    var dlReq = URLRequest(url: streamURL)
                    dlReq.setValue(c.ua, forHTTPHeaderField: "User-Agent")
                    dlReq.setValue("bytes=0-\(endByte)", forHTTPHeaderField: "Range")

                    self.ephemeralYtmSession.dataTask(with: dlReq) { [weak self] audioData, dlResp, dlErr in
                        guard let self = self else { return }
                        let dlStatus = (dlResp as? HTTPURLResponse)?.statusCode ?? 0
                        let expectedBytes = endByte + 1
                        guard dlErr == nil, (dlStatus == 200 || dlStatus == 206),
                              let audioData = audioData,
                              audioData.count >= min(expectedBytes, lenVal) else {
                            attempt(idx + 1, lastErr: dlErr?.localizedDescription ?? "YouTube stream incomplete (\(c.name) \(dlStatus))")
                            return
                        }
                        let fm = FileManager.default
                        let tmpDir = URL(fileURLWithPath: NSTemporaryDirectory())
                        if let files = try? fm.contentsOfDirectory(at: tmpDir, includingPropertiesForKeys: [.creationDateKey]) {
                            let cutoff = Date().addingTimeInterval(-1800)
                            for f in files where f.lastPathComponent.hasPrefix("lp_ytm_") {
                                if let attrs = try? f.resourceValues(forKeys: [.creationDateKey]),
                                   let created = attrs.creationDate, created < cutoff {
                                    try? fm.removeItem(at: f)
                                }
                            }
                        }
                        let outFile = tmpDir.appendingPathComponent("lp_ytm_\(reqId).m4a")
                        do {
                            try audioData.write(to: outFile)
                            var payload: [String: Any] = ["reqId": reqId, "tempUrl": outFile.absoluteString]
                            if let lufs = lufs { payload["loudnessLufs"] = lufs }
                            self.sendEvent("ytmResolveResult", data: payload)
                        } catch {
                            attempt(idx + 1, lastErr: error.localizedDescription)
                        }
                    }.resume()
                }

                // Never write a 1 MiB-truncated M4A for a full-length song: YouTube caps
                // unauthenticated IOS streams past 1 MiB with 403, causing playback to
                // go silent after ~65s while progress continues to advance. Probe byte 1 MiB
                // first and fall back to WKWebView when chunk 2 is rejected.
                if lenVal > singleChunkCap {
                    var probeReq = URLRequest(url: streamURL)
                    probeReq.setValue(c.ua, forHTTPHeaderField: "User-Agent")
                    probeReq.setValue("bytes=\(singleChunkCap)-\(singleChunkCap + 1)", forHTTPHeaderField: "Range")
                    self.ephemeralYtmSession.dataTask(with: probeReq) { _, pResp, pErr in
                        let pStatus = (pResp as? HTTPURLResponse)?.statusCode ?? 0
                        if pErr != nil || (pStatus != 200 && pStatus != 206) {
                            attempt(idx + 1, lastErr: "YouTube stream capped at 1 MiB (\(c.name) \(pStatus))")
                            return
                        }
                        downloadFullAudio()
                    }.resume()
                } else {
                    downloadFullAudio()
                }
            }.resume()
        }

        attempt(0, lastErr: "No playable YouTube audio format")
    }

    // MARK: - In-App OAuth Presentation

    private weak var currentAuthVC: AuthViewController?

    func presentAuth(provider: String) {
        closeAuth()
        let authVC = AuthViewController(provider: provider, bridge: self)
        self.currentAuthVC = authVC
        let nav = UINavigationController(rootViewController: authVC)
        nav.modalPresentationStyle = .pageSheet
        authVC.presentationController?.delegate = authVC
        if #available(iOS 15.0, *) {
            if let sheet = nav.sheetPresentationController {
                sheet.detents = [.large()]
                sheet.prefersGrabberVisible = true
            }
        }
        guard let topVC = Self.topViewController() else {
            reportError("Could not find view controller to present auth")
            return
        }
        topVC.present(nav, animated: true, completion: nil)
    }

    func closeAuth() {
        if let auth = currentAuthVC {
            auth.cleanUp()
            auth.dismiss(animated: true, completion: nil)
            currentAuthVC = nil
        }
    }

    static func topViewController(base: UIViewController? = nil) -> UIViewController? {
        let root = base ?? AppDelegate.shared?.window?.rootViewController ?? UIApplication.shared.windows.first(where: { $0.isKeyWindow })?.rootViewController
        guard let current = root else { return nil }
        if let nav = current as? UINavigationController {
            return topViewController(base: nav.visibleViewController)
        }
        if let tab = current as? UITabBarController {
            return topViewController(base: tab.selectedViewController)
        }
        if let presented = current.presentedViewController {
            return topViewController(base: presented)
        }
        return current
    }
}

// MARK: - AuthViewController

final class AuthViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIAdaptivePresentationControllerDelegate, WKHTTPCookieStoreObserver {
    let provider: String
    private weak var bridge: NativeAudioBridge?
    private var webView: WKWebView!
    private var isDone = false
    private var isCleanedUp = false
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var checkTimer: Timer?

    init(provider: String, bridge: NativeAudioBridge) {
        self.provider = provider
        self.bridge = bridge
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        if provider == "soundcloud" || provider == "spotify" {
            WKWebsiteDataStore.default().httpCookieStore.add(self)
            startPeriodicCheck()
        }
        loadAuthPage()
    }

    private func startPeriodicCheck() {
        checkTimer?.invalidate()
        checkTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if self.provider == "spotify" {
                self.checkSpotifyAuth()
            } else {
                self.checkSoundCloudAuth()
            }
        }
    }

    private func stopPeriodicCheck() {
        checkTimer?.invalidate()
        checkTimer = nil
    }

    private func setupUI() {
        title = provider == "yandex" ? "Яндекс Музыка" : provider == "spotify" ? "Spotify" : "SoundCloud"
        view.backgroundColor = .systemBackground
        navigationController?.presentationController?.delegate = self

        let closeItem = UIBarButtonItem(
            title: "Закрыть",
            style: .plain,
            target: self,
            action: #selector(cancelTapped)
        )
        navigationItem.leftBarButtonItem = closeItem

        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore.default()
        config.preferences.javaScriptEnabled = true

        let userContent = WKUserContentController()
        userContent.add(self, name: "latencyAuthCapture")

        if provider == "soundcloud" {
            let scHook = """
            (function() {
                if (window.__scAuthHooked) return;
                window.__scAuthHooked = true;

                function notify(auth) {
                    if (!auth || typeof auth !== 'string') return;
                    var m = auth.match(/OAuth\\s+([^\\s]+)/i);
                    var tok = m ? m[1] : (auth.indexOf('2-') !== -1 ? auth : null);
                    if (tok) {
                        try {
                            window.webkit.messageHandlers.latencyAuthCapture.postMessage({ token: tok });
                        } catch(e) {}
                    }
                }

                var _origFetch = window.fetch;
                if (_origFetch) {
                    window.fetch = function(input, init) {
                        try {
                            if (typeof input === 'string') {
                                var qm = input.match(/[?&](?:oauth_token|access_token)=([^&#]+)/i);
                                if (qm && qm[1]) notify(decodeURIComponent(qm[1]));
                            }
                            if (init && init.headers) {
                                if (typeof init.headers.get === 'function') {
                                    notify(init.headers.get('Authorization') || init.headers.get('authorization'));
                                } else if (typeof init.headers === 'object') {
                                    notify(init.headers['Authorization'] || init.headers['authorization']);
                                }
                            }
                        } catch(e) {}
                        return _origFetch.apply(this, arguments);
                    };
                }

                var _origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
                XMLHttpRequest.prototype.setRequestHeader = function(header, value) {
                    try {
                        if (header && header.toLowerCase() === 'authorization') {
                            notify(value);
                        }
                    } catch(e) {}
                    return _origSetHeader.apply(this, arguments);
                };
            })();
            """
            let script = WKUserScript(
                source: scHook,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false
            )
            userContent.addUserScript(script)
        }

        config.userContentController = userContent

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.customUserAgent = NativeAudioBridge.browserUA
        view.addSubview(webView)

        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.hidesWhenStopped = true
        view.addSubview(spinner)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
    }

    private func loadAuthPage() {
        spinner.startAnimating()
        if provider == "yandex" {
            let clientId = "23cabbbdc6cd418abb4b39c32c41195d"
            let urlStr = "https://oauth.yandex.ru/authorize?response_type=token&client_id=\(clientId)"
            if let url = URL(string: urlStr) {
                webView.load(URLRequest(url: url))
            }
        } else if provider == "spotify" {
            if let url = URL(string: "https://accounts.spotify.com/en/login?continue=https%3A%2F%2Fopen.spotify.com%2F") {
                webView.load(URLRequest(url: url))
            }
        } else {
            if let url = URL(string: "https://soundcloud.com/signin") {
                webView.load(URLRequest(url: url))
            }
        }
    }

    func cleanUp() {
        guard !isCleanedUp else { return }
        isCleanedUp = true
        stopPeriodicCheck()
        if provider == "soundcloud" || provider == "spotify" {
            WKWebsiteDataStore.default().httpCookieStore.remove(self)
        }
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "latencyAuthCapture")
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
    }

    @objc private func cancelTapped() {
        guard !isDone else { return }
        isDone = true
        cleanUp()
        dismiss(animated: true) { [weak self] in
            guard let self = self else { return }
            self.bridge?.sendEvent("authCanceled", data: ["provider": self.provider])
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard !isDone else { return }
        isDone = true
        cleanUp()
        bridge?.sendEvent("authCanceled", data: ["provider": provider])
    }

    private func onCandidateToken(_ token: String) {
        var cleaned = token.replacingOccurrences(of: "^OAuth\\s+", with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("%22") && cleaned.hasSuffix("%22") && cleaned.count >= 6 {
            cleaned = cleaned.removingPercentEncoding ?? cleaned
        }
        if cleaned.hasPrefix("\"") && cleaned.hasSuffix("\"") && cleaned.count >= 2 {
            cleaned = String(cleaned.dropFirst().dropLast())
        }
        cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return }
        bridge?.sendEvent("authCandidate", data: [
            "provider": self.provider,
            "token": cleaned
        ])
    }

    private func checkSoundCloudAuth() {
        guard !isDone, provider == "soundcloud" else { return }

        // 1. Check HTTP cookies
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self = self, !self.isDone else { return }
            for cookie in cookies {
                let name = cookie.name.lowercased()
                if cookie.domain.contains("soundcloud.com") && (name == "oauth_token" || name == "_sc_auth_token") && !cookie.value.isEmpty {
                    self.onCandidateToken(cookie.value)
                }
            }
        }

        // 2. Also evaluate JavaScript to inspect document.cookie, localStorage and sessionStorage
        let extractJs = """
        (function() {
            try {
                var m = document.cookie.match(/(?:^|;\\s*)oauth_token=([^;]+)/);
                if (m && m[1]) return decodeURIComponent(m[1]);
                for (var i = 0; i < localStorage.length; i++) {
                    var k = localStorage.key(i);
                    if (k && (k === 'oauth_token' || k.indexOf('token') !== -1 || k.indexOf('oauth') !== -1)) {
                        var v = localStorage.getItem(k);
                        if (v && typeof v === 'string') {
                            var tok = v.match(/2-[a-zA-Z0-9\\-_]{15,}/);
                            if (tok) return tok[0];
                        }
                    }
                }
                for (var j = 0; j < sessionStorage.length; j++) {
                    var sk = sessionStorage.key(j);
                    if (sk && (sk === 'oauth_token' || sk.indexOf('token') !== -1 || sk.indexOf('oauth') !== -1)) {
                        var sv = sessionStorage.getItem(sk);
                        if (sv && typeof sv === 'string') {
                            var stok = sv.match(/2-[a-zA-Z0-9\\-_]{15,}/);
                            if (stok) return stok[0];
                        }
                    }
                }
            } catch(e) {}
            return null;
        })();
        """
        webView?.evaluateJavaScript(extractJs) { [weak self] result, _ in
            guard let self = self, !self.isDone else { return }
            if let token = result as? String, !token.isEmpty {
                self.onCandidateToken(token)
            }
        }
    }

    private func checkSpotifyAuth() {
        guard !isDone, provider == "spotify" else { return }
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self = self, !self.isDone else { return }
            for cookie in cookies {
                if cookie.domain.contains("spotify.com") && cookie.name == "sp_dc" && !cookie.value.isEmpty {
                    self.onCandidateToken(cookie.value)
                }
            }
        }
    }

    // MARK: - WKHTTPCookieStoreObserver
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        if provider == "soundcloud" {
            checkSoundCloudAuth()
        } else if provider == "spotify" {
            checkSpotifyAuth()
        }
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "latencyAuthCapture",
           let body = message.body as? [String: Any],
           let token = body["token"] as? String, !token.isEmpty {
            onCandidateToken(token)
        }
    }

    // MARK: - WKUIDelegate
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil {
            webView.load(navigationAction.request)
        }
        return nil
    }

    // MARK: - WKNavigationDelegate
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimating()
        if provider == "yandex" {
            if let url = webView.url, let token = extractYandexToken(from: url) {
                onCandidateToken(token)
            }
        } else if provider == "soundcloud" {
            checkSoundCloudAuth()
        } else if provider == "spotify" {
            checkSpotifyAuth()
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url {
            if provider == "yandex", let token = extractYandexToken(from: url) {
                decisionHandler(.cancel)
                onCandidateToken(token)
                return
            }
            if provider == "soundcloud" {
                checkSoundCloudAuth()
            } else if provider == "spotify" {
                checkSpotifyAuth()
            }
            if let scheme = url.scheme?.lowercased(), scheme != "http" && scheme != "https" && scheme != "about" {
                if UIApplication.shared.canOpenURL(url) {
                    UIApplication.shared.open(url, options: [:], completionHandler: nil)
                }
                decisionHandler(.cancel)
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if provider == "yandex", let url = navigationResponse.response.url, let token = extractYandexToken(from: url) {
            decisionHandler(.cancel)
            onCandidateToken(token)
            return
        }
        if provider == "soundcloud" {
            checkSoundCloudAuth()
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        if provider == "yandex", let url = webView.url, let token = extractYandexToken(from: url) {
            onCandidateToken(token)
        } else if provider == "soundcloud" {
            checkSoundCloudAuth()
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if provider == "yandex", let url = webView.url, let token = extractYandexToken(from: url) {
            onCandidateToken(token)
        } else if provider == "soundcloud" {
            checkSoundCloudAuth()
        }
    }

    private func extractYandexToken(from url: URL) -> String? {
        if let frag = url.fragment, let token = parseToken(from: frag) {
            return token
        }
        if let query = url.query, let token = parseToken(from: query) {
            return token
        }
        let str = url.absoluteString
        if let range = str.range(of: "access_token=([^&\\s#]+)", options: .regularExpression) {
            let match = String(str[range])
            let parts = match.components(separatedBy: "=")
            if parts.count > 1 && !parts[1].isEmpty {
                return parts[1].removingPercentEncoding ?? parts[1]
            }
        }
        return nil
    }

    private func parseToken(from string: String) -> String? {
        let items = string.components(separatedBy: "&")
        for item in items {
            let pair = item.components(separatedBy: "=")
            if pair.count == 2 && pair[0] == "access_token" && !pair[1].isEmpty {
                return pair[1].removingPercentEncoding ?? pair[1]
            }
        }
        return nil
    }
}

// MARK: - NativeMiniPlayerCapsule (iOS 26+ Liquid Glass / iOS <26 Translucent Capsule)

final class NativeMiniPlayerCapsule: UIView, UIGestureRecognizerDelegate {
    private weak var bridge: NativeAudioBridge?
    var onAction: ((String) -> Void)?

    private var accentColor: UIColor = UIColor(red: 1.0, green: 0.18, blue: 0.33, alpha: 1.0)
    private var barVisible = false
    private var currentTrackId = ""
    private var currentArtworkKey = ""
    private var artworkToken = 0
    private var currentProgress: CGFloat = 0

    private var leadingConstraint: NSLayoutConstraint?
    private var trailingConstraint: NSLayoutConstraint?
    private var bottomConstraint: NSLayoutConstraint?
    private var heightConstraint: NSLayoutConstraint?
    private var progressWidthConstraint: NSLayoutConstraint?

    private let shadowWrapper = UIView()
    private let contentClip = UIView()
    private var outerEffectView: UIVisualEffectView?

    private let coverBox = UIView()
    private let coverImageView = UIImageView()
    private let coverPlaceholder = UILabel()
    private let metaStack = UIStackView()
    private let titleLabel = UILabel()
    private let artistLabel = UILabel()
    private let emptyLabelView = UILabel()

    private let likeBtn = UIButton(type: .system)
    private let prevBtn = UIButton(type: .system)
    private let playBtn = UIButton(type: .system)
    private let nextBtn = UIButton(type: .system)

    private let progressTrack = UIView()
    private let progressFill = UIView()

    init(bridge: NativeAudioBridge) {
        self.bridge = bridge
        super.init(frame: .zero)
        setupView()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func installConstraints(in host: UIView) {
        translatesAutoresizingMaskIntoConstraints = false
        let l = leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 13)
        let r = trailingAnchor.constraint(equalTo: host.trailingAnchor, constant: -13)
        let defaultBottom = -(min(host.safeAreaInsets.bottom, 14) + 74)
        let b = bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: defaultBottom)
        let h = heightAnchor.constraint(equalToConstant: 60)
        leadingConstraint = l
        trailingConstraint = r
        bottomConstraint = b
        heightConstraint = h
        NSLayoutConstraint.activate([l, r, b, h])
    }

    private func setupView() {
        backgroundColor = .clear

        shadowWrapper.translatesAutoresizingMaskIntoConstraints = false
        shadowWrapper.backgroundColor = .clear
        shadowWrapper.layer.shadowColor = UIColor.black.cgColor
        shadowWrapper.layer.shadowOpacity = 0.42
        shadowWrapper.layer.shadowRadius = 18
        shadowWrapper.layer.shadowOffset = CGSize(width: 0, height: 8)
        addSubview(shadowWrapper)

        contentClip.translatesAutoresizingMaskIntoConstraints = false
        contentClip.backgroundColor = .clear
        contentClip.clipsToBounds = true
        shadowWrapper.addSubview(contentClip)

        NSLayoutConstraint.activate([
            shadowWrapper.topAnchor.constraint(equalTo: topAnchor),
            shadowWrapper.bottomAnchor.constraint(equalTo: bottomAnchor),
            shadowWrapper.leadingAnchor.constraint(equalTo: leadingAnchor),
            shadowWrapper.trailingAnchor.constraint(equalTo: trailingAnchor),

            contentClip.topAnchor.constraint(equalTo: shadowWrapper.topAnchor),
            contentClip.bottomAnchor.constraint(equalTo: shadowWrapper.bottomAnchor),
            contentClip.leadingAnchor.constraint(equalTo: shadowWrapper.leadingAnchor),
            contentClip.trailingAnchor.constraint(equalTo: shadowWrapper.trailingAnchor)
        ])

        setupBackdrop()

        coverBox.translatesAutoresizingMaskIntoConstraints = false
        coverBox.backgroundColor = UIColor.white.withAlphaComponent(0.08)
        coverBox.layer.cornerRadius = 12
        coverBox.clipsToBounds = true

        coverPlaceholder.translatesAutoresizingMaskIntoConstraints = false
        coverPlaceholder.text = "♫"
        coverPlaceholder.textColor = UIColor.white.withAlphaComponent(0.6)
        coverPlaceholder.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
        coverPlaceholder.textAlignment = .center
        coverBox.addSubview(coverPlaceholder)

        coverImageView.translatesAutoresizingMaskIntoConstraints = false
        coverImageView.contentMode = .scaleAspectFill
        coverImageView.clipsToBounds = true
        coverBox.addSubview(coverImageView)

        titleLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .semibold)
        titleLabel.textColor = .white
        titleLabel.lineBreakMode = .byTruncatingTail

        artistLabel.font = UIFont.systemFont(ofSize: 11.5, weight: .regular)
        artistLabel.textColor = UIColor.white.withAlphaComponent(0.66)
        artistLabel.lineBreakMode = .byTruncatingTail

        metaStack.translatesAutoresizingMaskIntoConstraints = false
        metaStack.axis = .vertical
        metaStack.spacing = 1.5
        metaStack.addArrangedSubview(titleLabel)
        metaStack.addArrangedSubview(artistLabel)

        emptyLabelView.translatesAutoresizingMaskIntoConstraints = false
        emptyLabelView.font = UIFont.systemFont(ofSize: 13.5, weight: .medium)
        emptyLabelView.textColor = UIColor.white.withAlphaComponent(0.55)
        emptyLabelView.lineBreakMode = .byTruncatingTail

        likeBtn.translatesAutoresizingMaskIntoConstraints = false
        likeBtn.tintColor = UIColor.white.withAlphaComponent(0.74)
        likeBtn.setImage(Self.makeHeartImage(filled: false), for: .normal)
        likeBtn.addTarget(self, action: #selector(onLikeTap), for: .touchUpInside)

        prevBtn.translatesAutoresizingMaskIntoConstraints = false
        prevBtn.tintColor = .white
        prevBtn.setImage(Self.makeSkipImage(next: false), for: .normal)
        prevBtn.addTarget(self, action: #selector(onPrevTap), for: .touchUpInside)

        playBtn.translatesAutoresizingMaskIntoConstraints = false
        playBtn.backgroundColor = accentColor
        playBtn.tintColor = .white
        playBtn.layer.cornerRadius = 20
        playBtn.clipsToBounds = true
        playBtn.setImage(Self.makePlayImage(playing: false), for: .normal)
        playBtn.addTarget(self, action: #selector(onPlayTap), for: .touchUpInside)

        nextBtn.translatesAutoresizingMaskIntoConstraints = false
        nextBtn.tintColor = .white
        nextBtn.setImage(Self.makeSkipImage(next: true), for: .normal)
        nextBtn.addTarget(self, action: #selector(onNextTap), for: .touchUpInside)

        progressTrack.translatesAutoresizingMaskIntoConstraints = false
        progressTrack.backgroundColor = UIColor.white.withAlphaComponent(0.08)
        progressTrack.isUserInteractionEnabled = false

        progressFill.translatesAutoresizingMaskIntoConstraints = false
        progressFill.backgroundColor = accentColor
        progressFill.isUserInteractionEnabled = false
        progressTrack.addSubview(progressFill)

        contentClip.addSubview(coverBox)
        contentClip.addSubview(metaStack)
        contentClip.addSubview(emptyLabelView)
        contentClip.addSubview(likeBtn)
        contentClip.addSubview(prevBtn)
        contentClip.addSubview(playBtn)
        contentClip.addSubview(nextBtn)
        contentClip.addSubview(progressTrack)

        let pWidth = progressFill.widthAnchor.constraint(equalToConstant: 0)
        progressWidthConstraint = pWidth

        NSLayoutConstraint.activate([
            coverPlaceholder.centerXAnchor.constraint(equalTo: coverBox.centerXAnchor),
            coverPlaceholder.centerYAnchor.constraint(equalTo: coverBox.centerYAnchor),
            coverImageView.topAnchor.constraint(equalTo: coverBox.topAnchor),
            coverImageView.bottomAnchor.constraint(equalTo: coverBox.bottomAnchor),
            coverImageView.leadingAnchor.constraint(equalTo: coverBox.leadingAnchor),
            coverImageView.trailingAnchor.constraint(equalTo: coverBox.trailingAnchor),

            coverBox.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor, constant: 9),
            coverBox.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            coverBox.widthAnchor.constraint(equalToConstant: 42),
            coverBox.heightAnchor.constraint(equalToConstant: 42),

            metaStack.leadingAnchor.constraint(equalTo: coverBox.trailingAnchor, constant: 9),
            metaStack.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            metaStack.trailingAnchor.constraint(lessThanOrEqualTo: likeBtn.leadingAnchor, constant: -4),

            emptyLabelView.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor, constant: 16),
            emptyLabelView.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            emptyLabelView.trailingAnchor.constraint(lessThanOrEqualTo: prevBtn.leadingAnchor, constant: -8),

            nextBtn.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor, constant: -8),
            nextBtn.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            nextBtn.widthAnchor.constraint(equalToConstant: 34),
            nextBtn.heightAnchor.constraint(equalToConstant: 36),

            playBtn.trailingAnchor.constraint(equalTo: nextBtn.leadingAnchor, constant: -2),
            playBtn.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            playBtn.widthAnchor.constraint(equalToConstant: 40),
            playBtn.heightAnchor.constraint(equalToConstant: 40),

            prevBtn.trailingAnchor.constraint(equalTo: playBtn.leadingAnchor, constant: -2),
            prevBtn.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            prevBtn.widthAnchor.constraint(equalToConstant: 34),
            prevBtn.heightAnchor.constraint(equalToConstant: 36),

            likeBtn.trailingAnchor.constraint(equalTo: prevBtn.leadingAnchor, constant: -2),
            likeBtn.centerYAnchor.constraint(equalTo: contentClip.centerYAnchor, constant: -1),
            likeBtn.widthAnchor.constraint(equalToConstant: 34),
            likeBtn.heightAnchor.constraint(equalToConstant: 36),

            progressTrack.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor),
            progressTrack.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor),
            progressTrack.bottomAnchor.constraint(equalTo: contentClip.bottomAnchor),
            progressTrack.heightAnchor.constraint(equalToConstant: 3),

            progressFill.leadingAnchor.constraint(equalTo: progressTrack.leadingAnchor),
            progressFill.topAnchor.constraint(equalTo: progressTrack.topAnchor),
            progressFill.bottomAnchor.constraint(equalTo: progressTrack.bottomAnchor),
            pWidth
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(onExpandTap))
        tap.delegate = self
        addGestureRecognizer(tap)
    }

    private func setupBackdrop() {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect(style: .regular)
            glass.isInteractive = true
            glass.tintColor = UIColor(red: 0.06, green: 0.05, blue: 0.11, alpha: 0.44)
            let outer = UIVisualEffectView(effect: glass)
            outer.translatesAutoresizingMaskIntoConstraints = false
            outer.cornerConfiguration = .capsule()
            contentClip.cornerConfiguration = .capsule()
            contentClip.addSubview(outer)
            NSLayoutConstraint.activate([
                outer.topAnchor.constraint(equalTo: contentClip.topAnchor),
                outer.bottomAnchor.constraint(equalTo: contentClip.bottomAnchor),
                outer.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor),
                outer.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor)
            ])
            outerEffectView = outer
            return
        }
        #endif

        contentClip.layer.borderWidth = 1
        contentClip.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor
        let blur = UIBlurEffect(style: .systemUltraThinMaterialDark)
        let outer = UIVisualEffectView(effect: blur)
        outer.translatesAutoresizingMaskIntoConstraints = false
        outer.contentView.backgroundColor = UIColor(red: 0.05, green: 0.04, blue: 0.09, alpha: 0.48)
        contentClip.addSubview(outer)
        NSLayoutConstraint.activate([
            outer.topAnchor.constraint(equalTo: contentClip.topAnchor),
            outer.bottomAnchor.constraint(equalTo: contentClip.bottomAnchor),
            outer.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor),
            outer.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor)
        ])
        outerEffectView = outer
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            // cornerConfiguration = .capsule() handles rounding dynamically.
        } else {
            contentClip.layer.cornerRadius = h / 2
        }
        #else
        contentClip.layer.cornerRadius = h / 2
        #endif
        shadowWrapper.layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: h / 2).cgPath
        progressWidthConstraint?.constant = bounds.width * currentProgress
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if let v = touch.view, v is UIControl {
            return false
        }
        return true
    }

    func applyState(
        visible: Bool,
        hasTrack: Bool,
        trackId: String,
        title: String,
        artist: String,
        artwork: String,
        liked: Bool,
        playing: Bool,
        progress: Double,
        accentHex: String,
        emptyLabel: String,
        frame: [String: Any]?
    ) {
        if let f = frame {
            if let l = (f["left"] as? NSNumber)?.doubleValue { leadingConstraint?.constant = CGFloat(l) }
            if let r = (f["right"] as? NSNumber)?.doubleValue { trailingConstraint?.constant = -CGFloat(r) }
            if let b = (f["bottom"] as? NSNumber)?.doubleValue { bottomConstraint?.constant = -CGFloat(b) }
            if let h = (f["height"] as? NSNumber)?.doubleValue, h > 30 { heightConstraint?.constant = CGFloat(h) }
        }

        if let parsed = NativeCapsuleTabBar.parseHexColor(accentHex) {
            accentColor = parsed
        }
        playBtn.backgroundColor = accentColor
        progressFill.backgroundColor = accentColor

        coverBox.isHidden = !hasTrack
        metaStack.isHidden = !hasTrack
        likeBtn.isHidden = !hasTrack
        emptyLabelView.isHidden = hasTrack
        emptyLabelView.text = emptyLabel
        progressTrack.isHidden = !hasTrack

        titleLabel.text = title
        artistLabel.text = artist.isEmpty ? "Latency" : artist
        likeBtn.setImage(Self.makeHeartImage(filled: liked), for: .normal)
        likeBtn.tintColor = liked ? accentColor : UIColor.white.withAlphaComponent(0.72)
        playBtn.setImage(Self.makePlayImage(playing: playing), for: .normal)

        currentProgress = CGFloat(max(0, min(1, progress)))
        progressWidthConstraint?.constant = bounds.width * currentProgress

        if !hasTrack {
            currentTrackId = ""
            currentArtworkKey = ""
            coverImageView.image = nil
            coverPlaceholder.isHidden = false
        } else if trackId != currentTrackId || artwork != currentArtworkKey {
            if trackId != currentTrackId {
                coverImageView.image = nil
                coverPlaceholder.isHidden = false
            }
            currentTrackId = trackId
            currentArtworkKey = artwork
            artworkToken += 1
            let token = artworkToken
            if artwork.isEmpty {
                coverImageView.image = nil
                coverPlaceholder.isHidden = false
            } else {
                bridge?.fetchArtworkImage(artwork) { [weak self] img in
                    guard let self = self, token == self.artworkToken else { return }
                    self.coverImageView.image = img
                    self.coverPlaceholder.isHidden = (img != nil)
                }
            }
        }

        if visible != barVisible {
            barVisible = visible
            if visible {
                isHidden = false
                isUserInteractionEnabled = true
                UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                    self.alpha = 1
                    self.transform = .identity
                }
            } else {
                isUserInteractionEnabled = false
                UIView.animate(withDuration: 0.18, delay: 0, options: [.curveEaseIn]) {
                    self.alpha = 0
                    self.transform = CGAffineTransform(translationX: 0, y: 16)
                } completion: { finished in
                    if finished && !self.barVisible {
                        self.isHidden = true
                    }
                }
            }
        }
    }

    @objc private func onExpandTap() { onAction?("expand") }
    @objc private func onLikeTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("toggleLike")
    }
    @objc private func onPrevTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("prev")
    }
    @objc private func onPlayTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("togglePlay")
    }
    @objc private func onNextTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("next")
    }

    private static func makeHeartImage(filled: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 19, height: 19)).image { ctx in
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 9.5, y: 16.2))
            p.addCurve(to: CGPoint(x: 2.2, y: 7.1), controlPoint1: CGPoint(x: 5.5, y: 13.0), controlPoint2: CGPoint(x: 2.2, y: 10.2))
            p.addArc(withCenter: CGPoint(x: 5.8, y: 6.3), radius: 3.6, startAngle: .pi, endAngle: -0.25, clockwise: true)
            p.addLine(to: CGPoint(x: 9.5, y: 5.2))
            p.addArc(withCenter: CGPoint(x: 13.2, y: 6.3), radius: 3.6, startAngle: -.pi + 0.25, endAngle: 0, clockwise: true)
            p.addCurve(to: CGPoint(x: 9.5, y: 16.2), controlPoint1: CGPoint(x: 16.8, y: 10.2), controlPoint2: CGPoint(x: 13.5, y: 13.0))
            p.close()
            if filled {
                UIColor.white.setFill()
                p.fill()
            } else {
                UIColor.white.setStroke()
                p.lineWidth = 1.65
                p.lineJoinStyle = .round
                p.stroke()
            }
            _ = ctx
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeSkipImage(next: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 18, height: 18)).image { ctx in
            let cg = ctx.cgContext
            if !next {
                cg.translateBy(x: 18, y: 0)
                cg.scaleBy(x: -1, y: 1)
            }
            UIColor.white.setFill()
            let tri = UIBezierPath()
            tri.move(to: CGPoint(x: 3.5, y: 3.8))
            tri.addLine(to: CGPoint(x: 12.2, y: 9))
            tri.addLine(to: CGPoint(x: 3.5, y: 14.2))
            tri.close()
            tri.fill()
            UIBezierPath(roundedRect: CGRect(x: 13.2, y: 4.0, width: 2.0, height: 10.0), cornerRadius: 1.0).fill()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makePlayImage(playing: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 18, height: 18)).image { _ in
            UIColor.white.setFill()
            if playing {
                UIBezierPath(roundedRect: CGRect(x: 4.2, y: 3.5, width: 3.4, height: 11.0), cornerRadius: 1.2).fill()
                UIBezierPath(roundedRect: CGRect(x: 10.4, y: 3.5, width: 3.4, height: 11.0), cornerRadius: 1.2).fill()
            } else {
                let tri = UIBezierPath()
                tri.move(to: CGPoint(x: 5.5, y: 3.2))
                tri.addLine(to: CGPoint(x: 15.0, y: 9.0))
                tri.addLine(to: CGPoint(x: 5.5, y: 14.8))
                tri.close()
                tri.fill()
            }
        }
        return img.withRenderingMode(.alwaysTemplate)
    }
}

// MARK: - NativeCapsuleTabBar (iOS 26+ Liquid Glass / iOS <26 Translucent Capsule)

final class NativeCapsuleTabBar: UIView {

    private let tabIds = ["home", "library", "explore", "settings"]
    private var tabLabels: [String: String] = [
        "home": "Главная",
        "library": "Библиотека",
        "explore": "Поиск",
        "settings": "Настройки"
    ]

    var onTabSelected: ((String) -> Void)?

    private var activeTabId: String? = "home"
    private var accentColor: UIColor = UIColor(red: 1.0, green: 0.18, blue: 0.33, alpha: 1.0)
    private var lastGlassAccentHex: String = ""
    private var barVisible = false

    private var leadingConstraint: NSLayoutConstraint?
    private var trailingConstraint: NSLayoutConstraint?
    private var bottomConstraint: NSLayoutConstraint?
    private var heightConstraint: NSLayoutConstraint?

    private let shadowWrapper = UIView()
    private let contentClip = UIView()
    private var glassHostView: UIView?
    private var outerEffectView: UIVisualEffectView?
    private var activePillView: UIView = UIView()
    private var activePillGlassEffectView: UIVisualEffectView?
    private let stackView = UIStackView()
    private var itemViews: [CapsuleTabItemView] = []

    private var lastBarHeight: CGFloat = 60
    private var panStartIndex: Int = 0
    private var isPanning = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        setupView()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        setupView()
    }

    func installConstraints(in host: UIView) {
        translatesAutoresizingMaskIntoConstraints = false
        let l = leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 13)
        let r = trailingAnchor.constraint(equalTo: host.trailingAnchor, constant: -13)
        let defaultBottom = -(min(host.safeAreaInsets.bottom, 14) + 6)
        let b = bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: defaultBottom)
        let h = heightAnchor.constraint(equalToConstant: 60)
        leadingConstraint = l
        trailingConstraint = r
        bottomConstraint = b
        heightConstraint = h
        NSLayoutConstraint.activate([l, r, b, h])
    }

    private func setupView() {
        backgroundColor = .clear

        shadowWrapper.translatesAutoresizingMaskIntoConstraints = false
        shadowWrapper.backgroundColor = .clear
        shadowWrapper.layer.shadowColor = UIColor.black.cgColor
        shadowWrapper.layer.shadowOpacity = 0.45
        shadowWrapper.layer.shadowRadius = 20
        shadowWrapper.layer.shadowOffset = CGSize(width: 0, height: 10)
        addSubview(shadowWrapper)

        contentClip.translatesAutoresizingMaskIntoConstraints = false
        contentClip.backgroundColor = .clear
        shadowWrapper.addSubview(contentClip)

        NSLayoutConstraint.activate([
            shadowWrapper.topAnchor.constraint(equalTo: topAnchor),
            shadowWrapper.bottomAnchor.constraint(equalTo: bottomAnchor),
            shadowWrapper.leadingAnchor.constraint(equalTo: leadingAnchor),
            shadowWrapper.trailingAnchor.constraint(equalTo: trailingAnchor),

            contentClip.topAnchor.constraint(equalTo: shadowWrapper.topAnchor),
            contentClip.bottomAnchor.constraint(equalTo: shadowWrapper.bottomAnchor),
            contentClip.leadingAnchor.constraint(equalTo: shadowWrapper.leadingAnchor),
            contentClip.trailingAnchor.constraint(equalTo: shadowWrapper.trailingAnchor)
        ])

        setupBackdropAndPill()

        stackView.translatesAutoresizingMaskIntoConstraints = false
        stackView.axis = .horizontal
        stackView.distribution = .fillEqually
        stackView.alignment = .fill
        stackView.spacing = 2
        contentClip.addSubview(stackView)

        NSLayoutConstraint.activate([
            stackView.topAnchor.constraint(equalTo: contentClip.topAnchor, constant: 4),
            stackView.bottomAnchor.constraint(equalTo: contentClip.bottomAnchor, constant: -4),
            stackView.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor, constant: 4),
            stackView.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor, constant: -4)
        ])

        for (idx, id) in tabIds.enumerated() {
            let item = CapsuleTabItemView(
                tabId: id,
                title: tabLabels[id] ?? id,
                icon: Self.makeIcon(for: id)
            )
            item.tag = idx
            item.addTarget(self, action: #selector(handleTap(_:)), for: .touchUpInside)
            itemViews.append(item)
            stackView.addArrangedSubview(item)
        }

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.cancelsTouchesInView = false
        addGestureRecognizer(pan)
    }

    private func setupBackdropAndPill() {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let outerGlass = UIGlassEffect(style: .regular)
            outerGlass.tintColor = UIColor(red: 0.06, green: 0.05, blue: 0.11, alpha: 0.42)
            let outer = UIVisualEffectView(effect: outerGlass)
            outer.translatesAutoresizingMaskIntoConstraints = false
            outer.cornerConfiguration = .capsule()
            contentClip.cornerConfiguration = .capsule()
            contentClip.addSubview(outer)
            NSLayoutConstraint.activate([
                outer.topAnchor.constraint(equalTo: contentClip.topAnchor),
                outer.bottomAnchor.constraint(equalTo: contentClip.bottomAnchor),
                outer.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor),
                outer.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor)
            ])
            outerEffectView = outer

            // Keep the active slider pill in its own standalone clear Liquid Glass
            // view above `outer` instead of merging inside the same UIGlassContainerEffect
            // (merging inside a full-width tinted glass makes the pill look like a flat
            // colored backing instead of a refractive lens).
            let pillGlass = UIGlassEffect(style: .clear)
            pillGlass.isInteractive = true
            pillGlass.tintColor = accentColor.withAlphaComponent(0.14)
            let pill = UIVisualEffectView(effect: pillGlass)
            pill.cornerConfiguration = .capsule()
            pill.isUserInteractionEnabled = false
            contentClip.addSubview(pill)
            activePillGlassEffectView = pill
            activePillView = pill
            return
        }
        #endif

        // iOS < 26 fallback: pure translucent blur capsule without Liquid Glass
        contentClip.layer.masksToBounds = true
        contentClip.layer.borderWidth = 1
        contentClip.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor

        let blur = UIBlurEffect(style: .systemUltraThinMaterialDark)
        let outer = UIVisualEffectView(effect: blur)
        outer.translatesAutoresizingMaskIntoConstraints = false
        outer.contentView.backgroundColor = UIColor(red: 0.05, green: 0.04, blue: 0.09, alpha: 0.48)
        contentClip.addSubview(outer)
        NSLayoutConstraint.activate([
            outer.topAnchor.constraint(equalTo: contentClip.topAnchor),
            outer.bottomAnchor.constraint(equalTo: contentClip.bottomAnchor),
            outer.leadingAnchor.constraint(equalTo: contentClip.leadingAnchor),
            outer.trailingAnchor.constraint(equalTo: contentClip.trailingAnchor)
        ])
        outerEffectView = outer

        let pill = UIView()
        pill.backgroundColor = accentColor.withAlphaComponent(0.22)
        pill.layer.borderWidth = 1
        pill.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor
        pill.isUserInteractionEnabled = false
        contentClip.addSubview(pill)
        activePillView = pill
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height
        if h > 0, abs(h - lastBarHeight) > 0.5 {
            lastBarHeight = h
        }
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            // cornerConfiguration = .capsule() handles rounding dynamically.
        } else {
            contentClip.layer.cornerRadius = h / 2
            activePillView.layer.cornerRadius = max(0, (h - 8) / 2)
        }
        #else
        contentClip.layer.cornerRadius = h / 2
        activePillView.layer.cornerRadius = max(0, (h - 8) / 2)
        #endif
        shadowWrapper.layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: h / 2).cgPath
        if !isPanning {
            positionPill(animated: false)
        }
    }

    func applyState(
        activeTab: String?,
        visible: Bool,
        accentHex: String,
        labels: [String: String],
        frame: [String: Any]?
    ) {
        if let f = frame {
            if let l = (f["left"] as? NSNumber)?.doubleValue { leadingConstraint?.constant = CGFloat(l) }
            if let r = (f["right"] as? NSNumber)?.doubleValue { trailingConstraint?.constant = -CGFloat(r) }
            if let b = (f["bottom"] as? NSNumber)?.doubleValue { bottomConstraint?.constant = -CGFloat(b) }
            if let h = (f["height"] as? NSNumber)?.doubleValue, h > 30 { heightConstraint?.constant = CGFloat(h) }
        }

        let normalizedHex = accentHex.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let accentChanged = !normalizedHex.isEmpty && normalizedHex != lastGlassAccentHex
        if let parsed = Self.color(fromHex: accentHex) {
            accentColor = parsed
        }
        if !labels.isEmpty {
            for (k, v) in labels where !v.isEmpty {
                tabLabels[k] = v
            }
            for item in itemViews {
                item.setTitle(tabLabels[item.tabId] ?? item.tabId)
            }
        }

        #if compiler(>=6.2)
        if #available(iOS 26.0, *), let pillEffectView = activePillGlassEffectView {
            // Only swap the UIGlassEffect when the accent hex actually changes;
            // re-assigning .effect on every applyState resets Liquid Glass mid-animation.
            if accentChanged {
                lastGlassAccentHex = normalizedHex
                let glass = UIGlassEffect(style: .clear)
                glass.isInteractive = true
                glass.tintColor = accentColor.withAlphaComponent(0.14)
                pillEffectView.effect = glass
            }
        } else {
            activePillView.backgroundColor = accentColor.withAlphaComponent(0.22)
        }
        #else
        activePillView.backgroundColor = accentColor.withAlphaComponent(0.22)
        #endif

        let tabChanged = activeTabId != activeTab
        activeTabId = activeTab
        for item in itemViews {
            item.setActive(item.tabId == activeTab, accent: accentColor)
        }
        if tabChanged {
            positionPill(animated: true, pulseGlass: true)
        } else {
            positionPill(animated: false)
        }

        if visible != barVisible {
            barVisible = visible
            if visible {
                isHidden = false
                isUserInteractionEnabled = true
                UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                    self.alpha = 1
                    self.transform = .identity
                }
            } else {
                isUserInteractionEnabled = false
                UIView.animate(withDuration: 0.18, delay: 0, options: [.curveEaseIn]) {
                    self.alpha = 0
                    self.transform = CGAffineTransform(translationX: 0, y: 16)
                } completion: { finished in
                    if finished && !self.barVisible {
                        self.isHidden = true
                    }
                }
            }
        }
    }

    private func targetFrameForActiveTab() -> CGRect? {
        guard let active = activeTabId, let idx = tabIds.firstIndex(of: active), idx < itemViews.count else {
            return nil
        }
        let item = itemViews[idx]
        let rect = item.convert(item.bounds, to: contentClip)
        guard rect.width > 0, rect.height > 0 else { return nil }
        return rect
    }

    private func positionPill(animated: Bool, pulseGlass: Bool = false) {
        guard let target = targetFrameForActiveTab() else {
            if animated {
                UIView.animate(withDuration: 0.2) { self.activePillView.alpha = 0 }
            } else {
                activePillView.alpha = 0
            }
            return
        }

        if !animated {
            activePillView.transform = .identity
            activePillView.frame = target
            activePillView.alpha = 1
            return
        }

        if activePillView.alpha < 0.05 || activePillView.bounds.width < 1 {
            activePillView.frame = target
            activePillView.transform = CGAffineTransform(scaleX: 0.85, y: 0.85)
            UIView.animate(withDuration: 0.36, delay: 0, usingSpringWithDamping: 0.72, initialSpringVelocity: 0.5, options: [.allowUserInteraction]) {
                self.activePillView.alpha = 1
                self.activePillView.transform = .identity
            }
            return
        }

        if pulseGlass {
            // Spring move + non-conflicting keyframe liquid droplet pulse
            UIView.animateKeyframes(withDuration: 0.44, delay: 0, options: [.calculationModeCubic, .allowUserInteraction]) {
                UIView.addKeyframe(withRelativeStartTime: 0.0, relativeDuration: 0.32) {
                    self.activePillView.transform = CGAffineTransform(scaleX: 1.09, y: 1.05)
                }
                UIView.addKeyframe(withRelativeStartTime: 0.32, relativeDuration: 0.68) {
                    self.activePillView.transform = .identity
                }
            }
        }
        UIView.animate(
            withDuration: 0.44,
            delay: 0,
            usingSpringWithDamping: 0.74,
            initialSpringVelocity: 0.55,
            options: [.allowUserInteraction, .beginFromCurrentState]
        ) {
            self.activePillView.alpha = 1
            self.activePillView.bounds = CGRect(origin: .zero, size: target.size)
            self.activePillView.center = CGPoint(x: target.midX, y: target.midY)
            if !pulseGlass {
                self.activePillView.transform = .identity
            }
        }
    }

    @objc private func handleTap(_ sender: CapsuleTabItemView) {
        selectTab(at: sender.tag, haptic: true)
    }

    @objc private func handlePan(_ gr: UIPanGestureRecognizer) {
        let loc = gr.location(in: stackView)
        let count = itemViews.count
        guard count > 0, stackView.bounds.width > 0 else { return }

        switch gr.state {
        case .began:
            isPanning = true
            panStartIndex = activeTabId.flatMap { tabIds.firstIndex(of: $0) } ?? 0
            UIView.animate(withDuration: 0.15, delay: 0, options: [.allowUserInteraction]) {
                self.activePillView.transform = CGAffineTransform(scaleX: 1.10, y: 1.08)
            }
        case .changed:
            let pillW = (stackView.bounds.width - CGFloat(count - 1) * 2) / CGFloat(count)
            let minX = stackView.frame.minX + pillW / 2
            let maxX = stackView.frame.maxX - pillW / 2
            let clampedX = min(maxX, max(minX, stackView.frame.minX + loc.x))
            activePillView.alpha = 1
            activePillView.bounds = CGRect(x: 0, y: 0, width: pillW, height: stackView.bounds.height)
            activePillView.center = CGPoint(x: clampedX, y: stackView.frame.midY)
            let hoverIdx = min(count - 1, max(0, Int((loc.x / stackView.bounds.width) * CGFloat(count))))
            for (i, item) in itemViews.enumerated() {
                item.setActive(i == hoverIdx, accent: accentColor)
            }
        case .ended, .cancelled:
            isPanning = false
            let idx = min(count - 1, max(0, Int((loc.x / stackView.bounds.width) * CGFloat(count))))
            selectTab(at: idx, haptic: idx != panStartIndex)
        default:
            isPanning = false
            positionPill(animated: true)
        }
    }

    private func selectTab(at idx: Int, haptic: Bool) {
        guard idx >= 0, idx < tabIds.count else { return }
        let id = tabIds[idx]
        if haptic {
            let gen = UIImpactFeedbackGenerator(style: .light)
            gen.impactOccurred()
        }
        activeTabId = id
        for item in itemViews {
            item.setActive(item.tabId == id, accent: accentColor)
        }
        positionPill(animated: true, pulseGlass: true)
        onTabSelected?(id)
    }

    static func parseHexColor(_ hex: String) -> UIColor? {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let val = UInt64(s, radix: 16) else { return nil }
        return UIColor(
            red: CGFloat((val >> 16) & 0xff) / 255.0,
            green: CGFloat((val >> 8) & 0xff) / 255.0,
            blue: CGFloat(val & 0xff) / 255.0,
            alpha: 1.0
        )
    }

    static func color(fromHex hex: String) -> UIColor? {
        return parseHexColor(hex)
    }

    private static func makeIcon(for id: String) -> UIImage {
        let size = CGSize(width: 22, height: 22)
        let renderer = UIGraphicsImageRenderer(size: size)
        let img = renderer.image { ctx in
            let cg = ctx.cgContext
            cg.setStrokeColor(UIColor.white.cgColor)
            cg.setFillColor(UIColor.white.cgColor)
            cg.setLineWidth(1.75)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)

            switch id {
            case "home":
                // Matches HomeIcon (24x24 scaled to 22x22)
                let s: CGFloat = 22.0 / 24.0
                cg.scaleBy(x: s, y: s)
                let p = UIBezierPath()
                p.move(to: CGPoint(x: 3.5, y: 10.5))
                p.addLine(to: CGPoint(x: 12, y: 3.5))
                p.addLine(to: CGPoint(x: 20.5, y: 10.5))
                p.addLine(to: CGPoint(x: 20.5, y: 19.5))
                p.addQuadCurve(to: CGPoint(x: 19, y: 21), controlPoint: CGPoint(x: 20.5, y: 21))
                p.addLine(to: CGPoint(x: 15, y: 21))
                p.addLine(to: CGPoint(x: 15, y: 14.5))
                p.addLine(to: CGPoint(x: 9, y: 14.5))
                p.addLine(to: CGPoint(x: 9, y: 21))
                p.addLine(to: CGPoint(x: 5, y: 21))
                p.addQuadCurve(to: CGPoint(x: 3.5, y: 19.5), controlPoint: CGPoint(x: 3.5, y: 21))
                p.close()
                p.lineWidth = 1.85
                p.lineJoinStyle = .round
                p.stroke()
            case "library":
                // Matches SidebarLibraryIcon (24x24 scaled to 22x22)
                let s: CGFloat = 22.0 / 24.0
                cg.scaleBy(x: s, y: s)
                let r1 = UIBezierPath(roundedRect: CGRect(x: 3.2, y: 4.2, width: 4.2, height: 15.6), cornerRadius: 1.3)
                r1.lineWidth = 1.75
                r1.stroke()
                let r2 = UIBezierPath(roundedRect: CGRect(x: 9.5, y: 4.2, width: 4.2, height: 15.6), cornerRadius: 1.3)
                r2.lineWidth = 1.75
                r2.stroke()
                let p = UIBezierPath()
                p.move(to: CGPoint(x: 15.8, y: 5.2))
                p.addLine(to: CGPoint(x: 19.6, y: 4.3))
                p.addLine(to: CGPoint(x: 21.1, y: 19.2))
                p.addLine(to: CGPoint(x: 16.9, y: 19.9))
                p.close()
                p.lineWidth = 1.75
                p.lineJoinStyle = .round
                p.stroke()
            case "explore":
                // Matches CompassIcon (24x24 scaled to 22x22)
                let s: CGFloat = 22.0 / 24.0
                cg.scaleBy(x: s, y: s)
                let circle = UIBezierPath(ovalIn: CGRect(x: 3, y: 3, width: 18, height: 18))
                circle.lineWidth = 1.8
                circle.stroke()
                let needle = UIBezierPath()
                needle.move(to: CGPoint(x: 15.6, y: 8.4))
                needle.addLine(to: CGPoint(x: 13.4, y: 13.4))
                needle.addLine(to: CGPoint(x: 8.4, y: 15.6))
                needle.addLine(to: CGPoint(x: 10.6, y: 10.6))
                needle.close()
                needle.lineWidth = 1.65
                needle.lineJoinStyle = .round
                needle.stroke()
            default:
                // Settings gear matching SettingsIcon
                let c = CGPoint(x: 11, y: 11)
                let inner = UIBezierPath(arcCenter: c, radius: 3.1, startAngle: 0, endAngle: .pi * 2, clockwise: true)
                inner.lineWidth = 1.7
                inner.stroke()
                let gear = UIBezierPath()
                let teeth = 8
                let rOuter: CGFloat = 8.4
                let rInner: CGFloat = 6.3
                for i in 0..<(teeth * 2) {
                    let a0 = CGFloat(i) * (.pi / CGFloat(teeth))
                    let r = (i % 2 == 0) ? rOuter : rInner
                    let pt = CGPoint(x: c.x + cos(a0) * r, y: c.y + sin(a0) * r)
                    if i == 0 { gear.move(to: pt) } else { gear.addLine(to: pt) }
                }
                gear.close()
                gear.lineWidth = 1.6
                gear.lineJoinStyle = .round
                gear.stroke()
            }
        }
        return img.withRenderingMode(.alwaysTemplate)
    }
}

private final class CapsuleTabItemView: UIControl {
    let tabId: String
    private let iconView = UIImageView()
    private let titleLabel = UILabel()

    init(tabId: String, title: String, icon: UIImage) {
        self.tabId = tabId
        super.init(frame: .zero)

        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.image = icon
        iconView.contentMode = .scaleAspectFit
        iconView.tintColor = UIColor.white.withAlphaComponent(0.68)

        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = title
        titleLabel.font = UIFont.systemFont(ofSize: 10, weight: .semibold)
        titleLabel.textAlignment = .center
        titleLabel.textColor = UIColor.white.withAlphaComponent(0.68)
        titleLabel.adjustsFontSizeToFitWidth = true
        titleLabel.minimumScaleFactor = 0.8

        addSubview(iconView)
        addSubview(titleLabel)

        NSLayoutConstraint.activate([
            iconView.centerXAnchor.constraint(equalTo: centerXAnchor),
            iconView.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            iconView.widthAnchor.constraint(equalToConstant: 21),
            iconView.heightAnchor.constraint(equalToConstant: 21),

            titleLabel.topAnchor.constraint(equalTo: iconView.bottomAnchor, constant: 2),
            titleLabel.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 4),
            titleLabel.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4)
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func setTitle(_ title: String) {
        titleLabel.text = title
    }

    func setActive(_ active: Bool, accent: UIColor) {
        let color = active ? accent : UIColor.white.withAlphaComponent(0.68)
        UIView.transition(with: titleLabel, duration: 0.16, options: .transitionCrossDissolve) {
            self.titleLabel.textColor = color
        }
        iconView.tintColor = color
    }
}

// MARK: - NativePageChrome (iOS 26+ Liquid Glass floating Back + Shuffle/Download/Playlist capsule)

final class NativePageChrome: UIView {
    var onAction: ((String) -> Void)?

    private let backWrap = UIView()
    private let backBtn = UIButton(type: .system)
    private let actionsWrap = UIView()
    private let actionsStack = UIStackView()
    private let shuffleBtn = UIButton(type: .system)
    private let downloadBtn = UIButton(type: .system)
    private let downloadSpinner = UIActivityIndicatorView(style: .medium)
    private let dividerView = UIView()
    private let playlistBtn = UIButton(type: .system)

    private var accentColor: UIColor = UIColor(red: 1.0, green: 0.18, blue: 0.33, alpha: 1.0)
    private var chromeVisible = false
    private var topConstraint: NSLayoutConstraint?

    override init(frame: CGRect) {
        super.init(frame: frame)
        setupView()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        setupView()
    }

    func installConstraints(in host: UIView) {
        translatesAutoresizingMaskIntoConstraints = false
        let topAnchorRef = host.safeAreaLayoutGuide.topAnchor
        topConstraint = topAnchor.constraint(equalTo: topAnchorRef, constant: 6)
        NSLayoutConstraint.activate([
            topConstraint!,
            leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 13),
            trailingAnchor.constraint(equalTo: host.trailingAnchor, constant: -13),
            heightAnchor.constraint(equalToConstant: 44)
        ])
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.05 else { return nil }
        let hit = super.hitTest(point, with: event)
        if hit === self { return nil }
        return hit
    }

    private func makeGlassContainer(in target: UIView) {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect(style: .regular)
            glass.isInteractive = true
            glass.tintColor = UIColor(red: 0.08, green: 0.07, blue: 0.14, alpha: 0.36)
            let ev = UIVisualEffectView(effect: glass)
            ev.translatesAutoresizingMaskIntoConstraints = false
            ev.cornerConfiguration = .capsule()
            target.cornerConfiguration = .capsule()
            target.addSubview(ev)
            NSLayoutConstraint.activate([
                ev.topAnchor.constraint(equalTo: target.topAnchor),
                ev.bottomAnchor.constraint(equalTo: target.bottomAnchor),
                ev.leadingAnchor.constraint(equalTo: target.leadingAnchor),
                ev.trailingAnchor.constraint(equalTo: target.trailingAnchor)
            ])
            return
        }
        #endif
        target.layer.masksToBounds = true
        target.layer.cornerRadius = 21
        target.layer.borderWidth = 1
        target.layer.borderColor = UIColor.white.withAlphaComponent(0.16).cgColor
        let blur = UIBlurEffect(style: .systemUltraThinMaterialDark)
        let ev = UIVisualEffectView(effect: blur)
        ev.translatesAutoresizingMaskIntoConstraints = false
        ev.contentView.backgroundColor = UIColor(red: 0.06, green: 0.05, blue: 0.11, alpha: 0.5)
        target.addSubview(ev)
        NSLayoutConstraint.activate([
            ev.topAnchor.constraint(equalTo: target.topAnchor),
            ev.bottomAnchor.constraint(equalTo: target.bottomAnchor),
            ev.leadingAnchor.constraint(equalTo: target.leadingAnchor),
            ev.trailingAnchor.constraint(equalTo: target.trailingAnchor)
        ])
    }

    private func setupView() {
        backgroundColor = .clear

        backWrap.translatesAutoresizingMaskIntoConstraints = false
        backWrap.backgroundColor = .clear
        addSubview(backWrap)
        makeGlassContainer(in: backWrap)

        backBtn.translatesAutoresizingMaskIntoConstraints = false
        backBtn.tintColor = .white
        backBtn.setImage(Self.makeChevronBackImage(), for: .normal)
        backBtn.addTarget(self, action: #selector(onBackTap), for: .touchUpInside)
        backWrap.addSubview(backBtn)

        actionsWrap.translatesAutoresizingMaskIntoConstraints = false
        actionsWrap.backgroundColor = .clear
        addSubview(actionsWrap)
        makeGlassContainer(in: actionsWrap)

        actionsStack.translatesAutoresizingMaskIntoConstraints = false
        actionsStack.axis = .horizontal
        actionsStack.alignment = .center
        actionsStack.spacing = 2
        actionsWrap.addSubview(actionsStack)

        shuffleBtn.translatesAutoresizingMaskIntoConstraints = false
        shuffleBtn.tintColor = .white
        shuffleBtn.setImage(Self.makeShuffleImage(), for: .normal)
        shuffleBtn.addTarget(self, action: #selector(onShuffleTap), for: .touchUpInside)

        downloadBtn.translatesAutoresizingMaskIntoConstraints = false
        downloadBtn.tintColor = .white
        downloadBtn.setImage(Self.makeDownloadImage(mode: "download", done: false), for: .normal)
        downloadBtn.addTarget(self, action: #selector(onDownloadTap), for: .touchUpInside)

        downloadSpinner.translatesAutoresizingMaskIntoConstraints = false
        downloadSpinner.color = .white
        downloadSpinner.hidesWhenStopped = true
        downloadBtn.addSubview(downloadSpinner)

        dividerView.translatesAutoresizingMaskIntoConstraints = false
        dividerView.backgroundColor = UIColor.white.withAlphaComponent(0.18)

        playlistBtn.translatesAutoresizingMaskIntoConstraints = false
        playlistBtn.tintColor = .white
        playlistBtn.setImage(Self.makePlaylistAddImage(mode: "menu", saved: false), for: .normal)
        playlistBtn.addTarget(self, action: #selector(onPlaylistTap), for: .touchUpInside)

        actionsStack.addArrangedSubview(shuffleBtn)
        actionsStack.addArrangedSubview(downloadBtn)
        actionsStack.addArrangedSubview(dividerView)
        actionsStack.addArrangedSubview(playlistBtn)

        NSLayoutConstraint.activate([
            backWrap.leadingAnchor.constraint(equalTo: leadingAnchor),
            backWrap.centerYAnchor.constraint(equalTo: centerYAnchor),
            backWrap.widthAnchor.constraint(equalToConstant: 42),
            backWrap.heightAnchor.constraint(equalToConstant: 42),

            backBtn.topAnchor.constraint(equalTo: backWrap.topAnchor),
            backBtn.bottomAnchor.constraint(equalTo: backWrap.bottomAnchor),
            backBtn.leadingAnchor.constraint(equalTo: backWrap.leadingAnchor),
            backBtn.trailingAnchor.constraint(equalTo: backWrap.trailingAnchor),

            actionsWrap.trailingAnchor.constraint(equalTo: trailingAnchor),
            actionsWrap.centerYAnchor.constraint(equalTo: centerYAnchor),
            actionsWrap.heightAnchor.constraint(equalToConstant: 42),

            actionsStack.topAnchor.constraint(equalTo: actionsWrap.topAnchor),
            actionsStack.bottomAnchor.constraint(equalTo: actionsWrap.bottomAnchor),
            actionsStack.leadingAnchor.constraint(equalTo: actionsWrap.leadingAnchor, constant: 6),
            actionsStack.trailingAnchor.constraint(equalTo: actionsWrap.trailingAnchor, constant: -6),

            shuffleBtn.widthAnchor.constraint(equalToConstant: 38),
            shuffleBtn.heightAnchor.constraint(equalToConstant: 42),
            downloadBtn.widthAnchor.constraint(equalToConstant: 38),
            downloadBtn.heightAnchor.constraint(equalToConstant: 42),
            downloadSpinner.centerXAnchor.constraint(equalTo: downloadBtn.centerXAnchor),
            downloadSpinner.centerYAnchor.constraint(equalTo: downloadBtn.centerYAnchor),
            dividerView.widthAnchor.constraint(equalToConstant: 1),
            dividerView.heightAnchor.constraint(equalToConstant: 18),
            playlistBtn.widthAnchor.constraint(equalToConstant: 38),
            playlistBtn.heightAnchor.constraint(equalToConstant: 42)
        ])
    }

    func applyState(
        visible: Bool,
        showBack: Bool,
        showShuffle: Bool,
        shuffleDisabled: Bool,
        downloadMode: String,
        downloadState: String,
        downloadDisabled: Bool,
        playlistMode: String,
        playlistSaved: Bool,
        playlistBusy: Bool,
        playlistDisabled: Bool,
        accentHex: String
    ) {
        if let parsed = NativeCapsuleTabBar.color(fromHex: accentHex) {
            accentColor = parsed
        }
        backWrap.isHidden = !showBack

        shuffleBtn.isHidden = !showShuffle
        shuffleBtn.isEnabled = !shuffleDisabled
        shuffleBtn.alpha = shuffleDisabled ? 0.38 : 1.0

        let hasDownload = (downloadMode == "download" || downloadMode == "add")
        downloadBtn.isHidden = !hasDownload
        downloadBtn.isEnabled = !downloadDisabled
        downloadBtn.alpha = downloadDisabled ? 0.38 : 1.0
        if downloadState == "busy" {
            downloadBtn.setImage(nil, for: .normal)
            downloadSpinner.startAnimating()
        } else {
            downloadSpinner.stopAnimating()
            let done = (downloadState == "done")
            downloadBtn.setImage(Self.makeDownloadImage(mode: downloadMode, done: done), for: .normal)
            downloadBtn.tintColor = done ? accentColor : .white
        }

        let hasPlaylist = (playlistMode == "menu" || playlistMode == "save")
        playlistBtn.isHidden = !hasPlaylist
        playlistBtn.isEnabled = !playlistDisabled && !playlistBusy
        playlistBtn.alpha = (playlistDisabled || playlistBusy) ? 0.38 : 1.0
        playlistBtn.setImage(Self.makePlaylistAddImage(mode: playlistMode, saved: playlistSaved), for: .normal)
        playlistBtn.tintColor = playlistSaved ? accentColor : .white

        let hasLeftActions = showShuffle || hasDownload
        dividerView.isHidden = !(hasLeftActions && hasPlaylist)
        actionsWrap.isHidden = !(hasLeftActions || hasPlaylist)

        let shouldShow = visible && (showBack || !actionsWrap.isHidden)
        if shouldShow != chromeVisible {
            chromeVisible = shouldShow
            if shouldShow {
                isHidden = false
                UIView.animate(withDuration: 0.2, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                    self.alpha = 1
                }
            } else {
                UIView.animate(withDuration: 0.16, delay: 0, options: [.curveEaseIn]) {
                    self.alpha = 0
                } completion: { finished in
                    if finished && !self.chromeVisible {
                        self.isHidden = true
                    }
                }
            }
        }
    }

    @objc private func onBackTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("back")
    }
    @objc private func onShuffleTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("shuffle")
    }
    @objc private func onDownloadTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("download")
    }
    @objc private func onPlaylistTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("playlist")
    }

    private static func makeChevronBackImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 13.0, y: 4.5))
            p.addLine(to: CGPoint(x: 7.0, y: 10.0))
            p.addLine(to: CGPoint(x: 13.0, y: 15.5))
            p.lineWidth = 2.0
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeShuffleImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 13.8, y: 4.5))
            p.addLine(to: CGPoint(x: 17.0, y: 4.5))
            p.addLine(to: CGPoint(x: 17.0, y: 7.7))
            p.move(to: CGPoint(x: 3.2, y: 15.5))
            p.addLine(to: CGPoint(x: 17.0, y: 4.5))
            p.move(to: CGPoint(x: 13.8, y: 15.5))
            p.addLine(to: CGPoint(x: 17.0, y: 15.5))
            p.addLine(to: CGPoint(x: 17.0, y: 12.3))
            p.move(to: CGPoint(x: 11.5, y: 11.2))
            p.addLine(to: CGPoint(x: 17.0, y: 15.5))
            p.move(to: CGPoint(x: 3.2, y: 4.5))
            p.addLine(to: CGPoint(x: 8.2, y: 8.5))
            p.lineWidth = 1.75
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeDownloadImage(mode: String, done: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            if done {
                p.move(to: CGPoint(x: 4.2, y: 10.4))
                p.addLine(to: CGPoint(x: 8.2, y: 14.4))
                p.addLine(to: CGPoint(x: 16.0, y: 6.2))
            } else if mode == "add" {
                p.move(to: CGPoint(x: 10.0, y: 4.2))
                p.addLine(to: CGPoint(x: 10.0, y: 15.8))
                p.move(to: CGPoint(x: 4.2, y: 10.0))
                p.addLine(to: CGPoint(x: 15.8, y: 10.0))
            } else {
                p.move(to: CGPoint(x: 10.0, y: 3.5))
                p.addLine(to: CGPoint(x: 10.0, y: 12.5))
                p.move(to: CGPoint(x: 6.2, y: 9.0))
                p.addLine(to: CGPoint(x: 10.0, y: 12.8))
                p.addLine(to: CGPoint(x: 13.8, y: 9.0))
                p.move(to: CGPoint(x: 4.0, y: 16.0))
                p.addLine(to: CGPoint(x: 16.0, y: 16.0))
            }
            p.lineWidth = 1.8
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makePlaylistAddImage(mode: String, saved: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            if saved {
                p.move(to: CGPoint(x: 4.2, y: 10.4))
                p.addLine(to: CGPoint(x: 8.2, y: 14.4))
                p.addLine(to: CGPoint(x: 16.0, y: 6.2))
            } else if mode == "save" {
                p.move(to: CGPoint(x: 10.0, y: 4.2))
                p.addLine(to: CGPoint(x: 10.0, y: 15.8))
                p.move(to: CGPoint(x: 4.2, y: 10.0))
                p.addLine(to: CGPoint(x: 15.8, y: 10.0))
            } else {
                p.move(to: CGPoint(x: 3.5, y: 5.5))
                p.addLine(to: CGPoint(x: 14.0, y: 5.5))
                p.move(to: CGPoint(x: 3.5, y: 10.0))
                p.addLine(to: CGPoint(x: 14.0, y: 10.0))
                p.move(to: CGPoint(x: 3.5, y: 14.5))
                p.addLine(to: CGPoint(x: 9.5, y: 14.5))
                p.move(to: CGPoint(x: 14.2, y: 11.8))
                p.addLine(to: CGPoint(x: 14.2, y: 17.2))
                p.move(to: CGPoint(x: 11.5, y: 14.5))
                p.addLine(to: CGPoint(x: 16.9, y: 14.5))
            }
            p.lineWidth = 1.75
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }
}

// MARK: - NativeFilterGlassBar (iOS 26+ Liquid Glass track filter field)

final class NativeFilterGlassBar: UIView, UITextFieldDelegate {
    var onTextChanged: ((String) -> Void)?

    private let glassWrap = UIView()
    private let iconView = UIImageView()
    private let textField = UITextField()
    private var barVisible = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        setupView()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        setupView()
    }

    private func setupView() {
        backgroundColor = .clear
        glassWrap.translatesAutoresizingMaskIntoConstraints = false
        glassWrap.backgroundColor = .clear
        addSubview(glassWrap)

        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect(style: .regular)
            glass.isInteractive = true
            glass.tintColor = UIColor(red: 0.08, green: 0.07, blue: 0.14, alpha: 0.36)
            let ev = UIVisualEffectView(effect: glass)
            ev.translatesAutoresizingMaskIntoConstraints = false
            ev.cornerConfiguration = .capsule()
            glassWrap.cornerConfiguration = .capsule()
            glassWrap.addSubview(ev)
            NSLayoutConstraint.activate([
                ev.topAnchor.constraint(equalTo: glassWrap.topAnchor),
                ev.bottomAnchor.constraint(equalTo: glassWrap.bottomAnchor),
                ev.leadingAnchor.constraint(equalTo: glassWrap.leadingAnchor),
                ev.trailingAnchor.constraint(equalTo: glassWrap.trailingAnchor)
            ])
        } else {
            setupLegacyGlass()
        }
        #else
        setupLegacyGlass()
        #endif

        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.image = Self.makeSearchImage()
        iconView.tintColor = UIColor.white.withAlphaComponent(0.68)
        iconView.contentMode = .scaleAspectFit
        glassWrap.addSubview(iconView)

        textField.translatesAutoresizingMaskIntoConstraints = false
        textField.font = UIFont.systemFont(ofSize: 15, weight: .regular)
        textField.textColor = .white
        textField.tintColor = .white
        textField.clearButtonMode = .whileEditing
        textField.returnKeyType = .search
        textField.autocorrectionType = .no
        textField.autocapitalizationType = .none
        textField.delegate = self
        textField.addTarget(self, action: #selector(onEditingChanged), for: .editingChanged)
        glassWrap.addSubview(textField)

        NSLayoutConstraint.activate([
            glassWrap.topAnchor.constraint(equalTo: topAnchor),
            glassWrap.bottomAnchor.constraint(equalTo: bottomAnchor),
            glassWrap.leadingAnchor.constraint(equalTo: leadingAnchor),
            glassWrap.trailingAnchor.constraint(equalTo: trailingAnchor),

            iconView.leadingAnchor.constraint(equalTo: glassWrap.leadingAnchor, constant: 15),
            iconView.centerYAnchor.constraint(equalTo: glassWrap.centerYAnchor),
            iconView.widthAnchor.constraint(equalToConstant: 17),
            iconView.heightAnchor.constraint(equalToConstant: 17),

            textField.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 10),
            textField.trailingAnchor.constraint(equalTo: glassWrap.trailingAnchor, constant: -10),
            textField.topAnchor.constraint(equalTo: glassWrap.topAnchor),
            textField.bottomAnchor.constraint(equalTo: glassWrap.bottomAnchor)
        ])
    }

    private func setupLegacyGlass() {
        glassWrap.layer.masksToBounds = true
        glassWrap.layer.cornerRadius = 22
        glassWrap.layer.borderWidth = 1
        glassWrap.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor
        let blur = UIBlurEffect(style: .systemUltraThinMaterialDark)
        let ev = UIVisualEffectView(effect: blur)
        ev.translatesAutoresizingMaskIntoConstraints = false
        ev.contentView.backgroundColor = UIColor(red: 0.06, green: 0.05, blue: 0.11, alpha: 0.46)
        glassWrap.addSubview(ev)
        NSLayoutConstraint.activate([
            ev.topAnchor.constraint(equalTo: glassWrap.topAnchor),
            ev.bottomAnchor.constraint(equalTo: glassWrap.bottomAnchor),
            ev.leadingAnchor.constraint(equalTo: glassWrap.leadingAnchor),
            ev.trailingAnchor.constraint(equalTo: glassWrap.trailingAnchor)
        ])
    }

    func applyState(
        visible: Bool,
        value: String,
        placeholder: String,
        alpha: Double,
        frame: [String: Any]?
    ) {
        if !textField.isFirstResponder && textField.text != value {
            textField.text = value
        }
        if textField.placeholder != placeholder {
            textField.attributedPlaceholder = NSAttributedString(
                string: placeholder,
                attributes: [.foregroundColor: UIColor.white.withAlphaComponent(0.54)]
            )
        }

        if visible, let f = frame,
           let x = (f["x"] as? NSNumber)?.doubleValue,
           let y = (f["y"] as? NSNumber)?.doubleValue,
           let w = (f["width"] as? NSNumber)?.doubleValue,
           let h = (f["height"] as? NSNumber)?.doubleValue,
           w > 40, h > 24 {
            let nextRect = CGRect(x: x, y: y, width: w, height: h)
            UIView.performWithoutAnimation {
                if self.frame != nextRect {
                    self.frame = nextRect
                    self.layoutIfNeeded()
                }
            }
        }

        let clampedAlpha = CGFloat(max(0, min(1, alpha)))
        let showNow = visible && clampedAlpha > 0.02
        if !visible && textField.isFirstResponder {
            textField.resignFirstResponder()
        }
        barVisible = showNow
        isHidden = !showNow
        isUserInteractionEnabled = showNow
        self.alpha = showNow ? clampedAlpha : 0
    }

    @objc private func onEditingChanged() {
        onTextChanged?(textField.text ?? "")
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        textField.resignFirstResponder()
        return true
    }

    private static func makeSearchImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 18, height: 18)).image { _ in
            UIColor.white.setStroke()
            let circle = UIBezierPath(ovalIn: CGRect(x: 2.5, y: 2.5, width: 10.0, height: 10.0))
            circle.lineWidth = 1.8
            circle.stroke()
            let handle = UIBezierPath()
            handle.move(to: CGPoint(x: 11.2, y: 11.2))
            handle.addLine(to: CGPoint(x: 15.5, y: 15.5))
            handle.lineWidth = 1.8
            handle.lineCapStyle = .round
            handle.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }
}

// MARK: - NativeFullPlayerOverlay (iOS 26+ Liquid Glass controls for MobileFullPlayer)

final class NativeFullPlayerOverlay: UIView {
    var onAction: ((String) -> Void)?

    private let closeWrap = UIView()
    private let closeBtn = UIButton(type: .system)

    private let topPillWrap = UIView()
    private let topPillStack = UIStackView()
    private let shuffleBtn = UIButton(type: .system)
    private let repeatBtn = UIButton(type: .system)

    private let transportWrap = UIView()
    private let prevWrap = UIView()
    private let prevBtn = UIButton(type: .system)
    private let playWrap = UIView()
    private let playBtn = UIButton(type: .system)
    private let nextWrap = UIView()
    private let nextBtn = UIButton(type: .system)

    private let likeWrap = UIView()
    private let likeBtn = UIButton(type: .system)
    private let moreWrap = UIView()
    private let moreBtn = UIButton(type: .system)

    private let sourceWrap = UIView()
    private let sourceBtn = UIButton(type: .system)
    private let sourceWaveIcon = UIImageView()
    private let sourceTopLabel = UILabel()
    private let sourceBadgeIcon = UIImageView()
    private let sourceNameLabel = UILabel()
    private let sourceChevronIcon = UIImageView()

    private var accentColor: UIColor = UIColor(red: 1.0, green: 0.18, blue: 0.33, alpha: 1.0)
    private var overlayVisible = false
    private var transportShown = false
    private var currentProvider = ""
    private var lastTransportSize: CGSize = .zero
    private var lastPlayingState: Bool?
    private var lastLikedState: Bool?
    private var lastShuffleState: Bool?
    private var lastRepeatMode: String?
    private var lastAccentHex: String?

    override init(frame: CGRect) {
        super.init(frame: frame)
        setupView()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        setupView()
    }

    func installConstraints(in host: UIView) {
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            topAnchor.constraint(equalTo: host.topAnchor),
            bottomAnchor.constraint(equalTo: host.bottomAnchor),
            leadingAnchor.constraint(equalTo: host.leadingAnchor),
            trailingAnchor.constraint(equalTo: host.trailingAnchor)
        ])
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.05 else { return nil }
        var targets: [UIView] = [closeWrap, topPillWrap, likeWrap, moreWrap, sourceWrap]
        if transportShown && transportWrap.alpha > 0.05 {
            targets.append(contentsOf: [prevWrap, playWrap, nextWrap])
        }
        for v in targets {
            guard !v.isHidden, v.alpha > 0.05 else { continue }
            let local = convert(point, to: v)
            if v.bounds.contains(local) {
                return v.hitTest(local, with: event) ?? v
            }
        }
        return nil
    }

    private func attachGlass(to target: UIView, cornerRadius: CGFloat, tintAlpha: CGFloat = 0.34, styleClear: Bool = false) {
        target.backgroundColor = .clear
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect(style: styleClear ? .clear : .regular)
            glass.isInteractive = true
            glass.tintColor = UIColor(red: 0.08, green: 0.07, blue: 0.14, alpha: tintAlpha)
            let ev = UIVisualEffectView(effect: glass)
            ev.translatesAutoresizingMaskIntoConstraints = false
            ev.cornerConfiguration = .capsule()
            target.cornerConfiguration = .capsule()
            target.addSubview(ev)
            NSLayoutConstraint.activate([
                ev.topAnchor.constraint(equalTo: target.topAnchor),
                ev.bottomAnchor.constraint(equalTo: target.bottomAnchor),
                ev.leadingAnchor.constraint(equalTo: target.leadingAnchor),
                ev.trailingAnchor.constraint(equalTo: target.trailingAnchor)
            ])
            return
        }
        #endif
        target.layer.masksToBounds = true
        target.layer.cornerRadius = cornerRadius
        target.layer.borderWidth = 1
        target.layer.borderColor = UIColor.white.withAlphaComponent(0.16).cgColor
        let blur = UIBlurEffect(style: .systemUltraThinMaterialDark)
        let ev = UIVisualEffectView(effect: blur)
        ev.translatesAutoresizingMaskIntoConstraints = false
        ev.contentView.backgroundColor = UIColor(red: 0.06, green: 0.05, blue: 0.11, alpha: 0.44)
        target.addSubview(ev)
        NSLayoutConstraint.activate([
            ev.topAnchor.constraint(equalTo: target.topAnchor),
            ev.bottomAnchor.constraint(equalTo: target.bottomAnchor),
            ev.leadingAnchor.constraint(equalTo: target.leadingAnchor),
            ev.trailingAnchor.constraint(equalTo: target.trailingAnchor)
        ])
    }

    private func setupView() {
        backgroundColor = .clear

        // 1. Close (chevron down)
        addSubview(closeWrap)
        attachGlass(to: closeWrap, cornerRadius: 21, tintAlpha: 0.32)
        closeBtn.translatesAutoresizingMaskIntoConstraints = false
        closeBtn.tintColor = .white
        closeBtn.setImage(Self.makeChevronDownImage(), for: .normal)
        closeBtn.addTarget(self, action: #selector(onCloseTap), for: .touchUpInside)
        closeWrap.addSubview(closeBtn)
        NSLayoutConstraint.activate([
            closeBtn.topAnchor.constraint(equalTo: closeWrap.topAnchor),
            closeBtn.bottomAnchor.constraint(equalTo: closeWrap.bottomAnchor),
            closeBtn.leadingAnchor.constraint(equalTo: closeWrap.leadingAnchor),
            closeBtn.trailingAnchor.constraint(equalTo: closeWrap.trailingAnchor)
        ])

        // 2. Top-right pill [Shuffle | Repeat]
        addSubview(topPillWrap)
        attachGlass(to: topPillWrap, cornerRadius: 21, tintAlpha: 0.32)
        topPillStack.translatesAutoresizingMaskIntoConstraints = false
        topPillStack.axis = .horizontal
        topPillStack.alignment = .center
        topPillStack.distribution = .fillEqually
        topPillWrap.addSubview(topPillStack)

        shuffleBtn.tintColor = .white
        shuffleBtn.setImage(Self.makeShuffleImage(), for: .normal)
        shuffleBtn.addTarget(self, action: #selector(onShuffleTap), for: .touchUpInside)
        repeatBtn.tintColor = .white
        repeatBtn.setImage(Self.makeRepeatImage(one: false), for: .normal)
        repeatBtn.addTarget(self, action: #selector(onRepeatTap), for: .touchUpInside)
        topPillStack.addArrangedSubview(shuffleBtn)
        topPillStack.addArrangedSubview(repeatBtn)
        NSLayoutConstraint.activate([
            topPillStack.topAnchor.constraint(equalTo: topPillWrap.topAnchor),
            topPillStack.bottomAnchor.constraint(equalTo: topPillWrap.bottomAnchor),
            topPillStack.leadingAnchor.constraint(equalTo: topPillWrap.leadingAnchor, constant: 4),
            topPillStack.trailingAnchor.constraint(equalTo: topPillWrap.trailingAnchor, constant: -4)
        ])

        // 3. Center auto-hiding transport [Prev | Play/Pause | Next]
        transportWrap.backgroundColor = .clear
        transportWrap.alpha = 0
        transportWrap.isHidden = true
        transportWrap.isUserInteractionEnabled = false
        addSubview(transportWrap)

        transportWrap.addSubview(prevWrap)
        attachGlass(to: prevWrap, cornerRadius: 27, tintAlpha: 0.28, styleClear: true)
        prevBtn.translatesAutoresizingMaskIntoConstraints = false
        prevBtn.tintColor = .white
        prevBtn.setImage(Self.makeSkipImage(next: false, size: 22), for: .normal)
        prevBtn.addTarget(self, action: #selector(onPrevTap), for: .touchUpInside)
        prevWrap.addSubview(prevBtn)
        NSLayoutConstraint.activate([
            prevBtn.topAnchor.constraint(equalTo: prevWrap.topAnchor),
            prevBtn.bottomAnchor.constraint(equalTo: prevWrap.bottomAnchor),
            prevBtn.leadingAnchor.constraint(equalTo: prevWrap.leadingAnchor),
            prevBtn.trailingAnchor.constraint(equalTo: prevWrap.trailingAnchor)
        ])

        transportWrap.addSubview(playWrap)
        attachGlass(to: playWrap, cornerRadius: 40, tintAlpha: 0.34, styleClear: true)
        playBtn.translatesAutoresizingMaskIntoConstraints = false
        playBtn.tintColor = .white
        playBtn.setImage(Self.makePlayPauseImage(playing: false), for: .normal)
        playBtn.addTarget(self, action: #selector(onPlayTap), for: .touchUpInside)
        playWrap.addSubview(playBtn)
        NSLayoutConstraint.activate([
            playBtn.topAnchor.constraint(equalTo: playWrap.topAnchor),
            playBtn.bottomAnchor.constraint(equalTo: playWrap.bottomAnchor),
            playBtn.leadingAnchor.constraint(equalTo: playWrap.leadingAnchor),
            playBtn.trailingAnchor.constraint(equalTo: playWrap.trailingAnchor)
        ])

        transportWrap.addSubview(nextWrap)
        attachGlass(to: nextWrap, cornerRadius: 27, tintAlpha: 0.28, styleClear: true)
        nextBtn.translatesAutoresizingMaskIntoConstraints = false
        nextBtn.tintColor = .white
        nextBtn.setImage(Self.makeSkipImage(next: true, size: 22), for: .normal)
        nextBtn.addTarget(self, action: #selector(onNextTap), for: .touchUpInside)
        nextWrap.addSubview(nextBtn)
        NSLayoutConstraint.activate([
            nextBtn.topAnchor.constraint(equalTo: nextWrap.topAnchor),
            nextBtn.bottomAnchor.constraint(equalTo: nextWrap.bottomAnchor),
            nextBtn.leadingAnchor.constraint(equalTo: nextWrap.leadingAnchor),
            nextBtn.trailingAnchor.constraint(equalTo: nextWrap.trailingAnchor)
        ])

        // 4. Like & More circles
        addSubview(likeWrap)
        attachGlass(to: likeWrap, cornerRadius: 21, tintAlpha: 0.3)
        likeBtn.translatesAutoresizingMaskIntoConstraints = false
        likeBtn.tintColor = .white
        likeBtn.setImage(Self.makeHeartImage(filled: false), for: .normal)
        likeBtn.addTarget(self, action: #selector(onLikeTap), for: .touchUpInside)
        likeWrap.addSubview(likeBtn)
        NSLayoutConstraint.activate([
            likeBtn.topAnchor.constraint(equalTo: likeWrap.topAnchor),
            likeBtn.bottomAnchor.constraint(equalTo: likeWrap.bottomAnchor),
            likeBtn.leadingAnchor.constraint(equalTo: likeWrap.leadingAnchor),
            likeBtn.trailingAnchor.constraint(equalTo: likeWrap.trailingAnchor)
        ])

        addSubview(moreWrap)
        attachGlass(to: moreWrap, cornerRadius: 21, tintAlpha: 0.3)
        moreBtn.translatesAutoresizingMaskIntoConstraints = false
        moreBtn.tintColor = .white
        moreBtn.setImage(Self.makeMoreImage(), for: .normal)
        moreBtn.addTarget(self, action: #selector(onMoreTap), for: .touchUpInside)
        moreWrap.addSubview(moreBtn)
        NSLayoutConstraint.activate([
            moreBtn.topAnchor.constraint(equalTo: moreWrap.topAnchor),
            moreBtn.bottomAnchor.constraint(equalTo: moreWrap.bottomAnchor),
            moreBtn.leadingAnchor.constraint(equalTo: moreWrap.leadingAnchor),
            moreBtn.trailingAnchor.constraint(equalTo: moreWrap.trailingAnchor)
        ])

        // 5. Bottom "Playing from <Service>" capsule
        addSubview(sourceWrap)
        attachGlass(to: sourceWrap, cornerRadius: 28, tintAlpha: 0.36)

        sourceWaveIcon.translatesAutoresizingMaskIntoConstraints = false
        sourceWaveIcon.tintColor = UIColor.white.withAlphaComponent(0.74)
        sourceWaveIcon.image = Self.makeWaveBarsImage()
        sourceWaveIcon.contentMode = .scaleAspectFit
        sourceWaveIcon.isUserInteractionEnabled = false

        sourceTopLabel.translatesAutoresizingMaskIntoConstraints = false
        sourceTopLabel.font = UIFont.systemFont(ofSize: 11, weight: .medium)
        sourceTopLabel.textColor = UIColor.white.withAlphaComponent(0.58)
        sourceTopLabel.isUserInteractionEnabled = false

        sourceBadgeIcon.translatesAutoresizingMaskIntoConstraints = false
        sourceBadgeIcon.contentMode = .scaleAspectFit
        sourceBadgeIcon.isUserInteractionEnabled = false

        sourceNameLabel.translatesAutoresizingMaskIntoConstraints = false
        sourceNameLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .semibold)
        sourceNameLabel.textColor = .white
        sourceNameLabel.lineBreakMode = .byTruncatingTail
        sourceNameLabel.isUserInteractionEnabled = false

        sourceChevronIcon.translatesAutoresizingMaskIntoConstraints = false
        sourceChevronIcon.tintColor = UIColor.white.withAlphaComponent(0.56)
        sourceChevronIcon.image = Self.makeChevronRightImage()
        sourceChevronIcon.contentMode = .scaleAspectFit
        sourceChevronIcon.isUserInteractionEnabled = false

        sourceBtn.translatesAutoresizingMaskIntoConstraints = false
        sourceBtn.backgroundColor = .clear
        sourceBtn.addTarget(self, action: #selector(onSourceTap), for: .touchUpInside)

        sourceWrap.addSubview(sourceWaveIcon)
        sourceWrap.addSubview(sourceTopLabel)
        sourceWrap.addSubview(sourceBadgeIcon)
        sourceWrap.addSubview(sourceNameLabel)
        sourceWrap.addSubview(sourceChevronIcon)
        sourceWrap.addSubview(sourceBtn)

        NSLayoutConstraint.activate([
            sourceWaveIcon.leadingAnchor.constraint(equalTo: sourceWrap.leadingAnchor, constant: 18),
            sourceWaveIcon.centerYAnchor.constraint(equalTo: sourceWrap.centerYAnchor),
            sourceWaveIcon.widthAnchor.constraint(equalToConstant: 20),
            sourceWaveIcon.heightAnchor.constraint(equalToConstant: 20),

            sourceTopLabel.leadingAnchor.constraint(equalTo: sourceWaveIcon.trailingAnchor, constant: 14),
            sourceTopLabel.topAnchor.constraint(equalTo: sourceWrap.topAnchor, constant: 10),
            sourceTopLabel.trailingAnchor.constraint(lessThanOrEqualTo: sourceChevronIcon.leadingAnchor, constant: -10),

            sourceBadgeIcon.leadingAnchor.constraint(equalTo: sourceTopLabel.leadingAnchor),
            sourceBadgeIcon.topAnchor.constraint(equalTo: sourceTopLabel.bottomAnchor, constant: 3),
            sourceBadgeIcon.widthAnchor.constraint(equalToConstant: 16),
            sourceBadgeIcon.heightAnchor.constraint(equalToConstant: 16),

            sourceNameLabel.leadingAnchor.constraint(equalTo: sourceBadgeIcon.trailingAnchor, constant: 7),
            sourceNameLabel.centerYAnchor.constraint(equalTo: sourceBadgeIcon.centerYAnchor),
            sourceNameLabel.trailingAnchor.constraint(lessThanOrEqualTo: sourceChevronIcon.leadingAnchor, constant: -10),

            sourceChevronIcon.trailingAnchor.constraint(equalTo: sourceWrap.trailingAnchor, constant: -18),
            sourceChevronIcon.centerYAnchor.constraint(equalTo: sourceWrap.centerYAnchor),
            sourceChevronIcon.widthAnchor.constraint(equalToConstant: 14),
            sourceChevronIcon.heightAnchor.constraint(equalToConstant: 14),

            sourceBtn.topAnchor.constraint(equalTo: sourceWrap.topAnchor),
            sourceBtn.bottomAnchor.constraint(equalTo: sourceWrap.bottomAnchor),
            sourceBtn.leadingAnchor.constraint(equalTo: sourceWrap.leadingAnchor),
            sourceBtn.trailingAnchor.constraint(equalTo: sourceWrap.trailingAnchor)
        ])
    }

    private static func rect(from dict: [String: Any]?, key: String) -> CGRect? {
        guard let sub = dict?[key] as? [String: Any],
              let x = (sub["x"] as? NSNumber)?.doubleValue,
              let y = (sub["y"] as? NSNumber)?.doubleValue,
              let w = (sub["width"] as? NSNumber)?.doubleValue,
              let h = (sub["height"] as? NSNumber)?.doubleValue,
              w > 4, h > 4 else { return nil }
        return CGRect(x: x, y: y, width: w, height: h)
    }

    func applyState(
        visible: Bool,
        transportVisible: Bool,
        playing: Bool,
        liked: Bool,
        shuffle: Bool,
        repeatMode: String,
        sourceProvider: String,
        sourceLabel: String,
        sourceName: String,
        accentHex: String,
        frames: [String: Any]?
    ) {
        if let parsed = NativeCapsuleTabBar.color(fromHex: accentHex) {
            accentColor = parsed
        }

        UIView.performWithoutAnimation {
            if let r = Self.rect(from: frames, key: "close"), closeWrap.frame != r {
                closeWrap.frame = r
            }
            if let r = Self.rect(from: frames, key: "topPill"), topPillWrap.frame != r {
                topPillWrap.frame = r
            }
            if let r = Self.rect(from: frames, key: "like"), likeWrap.frame != r {
                likeWrap.frame = r
            }
            if let r = Self.rect(from: frames, key: "more"), moreWrap.frame != r {
                moreWrap.frame = r
            }
            if let r = Self.rect(from: frames, key: "source"), sourceWrap.frame != r {
                sourceWrap.frame = r
            }
            if let r = Self.rect(from: frames, key: "transport") {
                // Use bounds + center instead of frame because transportWrap animates with a scale transform;
                // mutating .frame while .transform != .identity corrupts UIKit layout and causes ghost jumping.
                let newCenter = CGPoint(x: r.midX, y: r.midY)
                if transportWrap.bounds.size != r.size {
                    transportWrap.bounds = CGRect(origin: .zero, size: r.size)
                }
                if transportWrap.center != newCenter {
                    transportWrap.center = newCenter
                }
                if lastTransportSize != r.size {
                    lastTransportSize = r.size
                    let playD = min(82, max(64, r.height))
                    let sideD = min(58, max(46, playD * 0.68))
                    let gap: CGFloat = min(28, max(14, (r.width - playD - sideD * 2) / 2))
                    let totalW = sideD * 2 + playD + gap * 2
                    let startX = (r.width - totalW) / 2
                    let cy = r.height / 2
                    prevWrap.frame = CGRect(x: startX, y: cy - sideD / 2, width: sideD, height: sideD)
                    playWrap.frame = CGRect(x: startX + sideD + gap, y: cy - playD / 2, width: playD, height: playD)
                    nextWrap.frame = CGRect(x: startX + sideD + gap + playD + gap, y: cy - sideD / 2, width: sideD, height: sideD)
                }
            }
            layoutIfNeeded()
        }

        let accentChanged = (lastAccentHex != accentHex)
        lastAccentHex = accentHex

        if lastShuffleState != shuffle || accentChanged {
            lastShuffleState = shuffle
            shuffleBtn.tintColor = shuffle ? accentColor : .white
        }
        if lastRepeatMode != repeatMode || accentChanged {
            lastRepeatMode = repeatMode
            let repOne = (repeatMode == "one")
            repeatBtn.setImage(Self.makeRepeatImage(one: repOne), for: .normal)
            repeatBtn.tintColor = (repeatMode != "off") ? accentColor : .white
        }
        if lastPlayingState != playing {
            lastPlayingState = playing
            playBtn.setImage(Self.makePlayPauseImage(playing: playing), for: .normal)
        }
        if lastLikedState != liked || accentChanged {
            lastLikedState = liked
            likeBtn.setImage(Self.makeHeartImage(filled: liked), for: .normal)
            likeBtn.tintColor = liked ? accentColor : .white
        }

        if sourceTopLabel.text != sourceLabel {
            sourceTopLabel.text = sourceLabel
        }
        if sourceNameLabel.text != sourceName {
            sourceNameLabel.text = sourceName
        }
        if currentProvider != sourceProvider {
            currentProvider = sourceProvider
            sourceBadgeIcon.image = Self.makeProviderBadge(provider: sourceProvider)
        }

        if transportVisible != transportShown {
            transportShown = transportVisible
            transportWrap.layer.removeAllAnimations()
            if transportVisible {
                if transportWrap.isHidden {
                    transportWrap.alpha = 0
                    transportWrap.transform = CGAffineTransform(scaleX: 0.94, y: 0.94)
                    transportWrap.isHidden = false
                }
                transportWrap.isUserInteractionEnabled = true
                UIView.animate(withDuration: 0.22, delay: 0, options: [.beginFromCurrentState, .curveEaseOut, .allowUserInteraction]) {
                    self.transportWrap.alpha = 1
                    self.transportWrap.transform = .identity
                }
            } else {
                transportWrap.isUserInteractionEnabled = false
                UIView.animate(withDuration: 0.28, delay: 0, options: [.beginFromCurrentState, .curveEaseIn, .allowUserInteraction]) {
                    self.transportWrap.alpha = 0
                    self.transportWrap.transform = CGAffineTransform(scaleX: 0.96, y: 0.96)
                } completion: { finished in
                    if finished && !self.transportShown {
                        self.transportWrap.isHidden = true
                        self.transportWrap.transform = .identity
                    }
                }
            }
        }

        if visible != overlayVisible {
            overlayVisible = visible
            layer.removeAllAnimations()
            if visible {
                if isHidden {
                    alpha = 0
                    isHidden = false
                }
                UIView.animate(withDuration: 0.20, delay: 0, options: [.beginFromCurrentState, .curveEaseOut, .allowUserInteraction]) {
                    self.alpha = 1
                }
            } else {
                UIView.animate(withDuration: 0.16, delay: 0, options: [.beginFromCurrentState, .curveEaseIn]) {
                    self.alpha = 0
                } completion: { finished in
                    if finished && !self.overlayVisible {
                        self.isHidden = true
                    }
                }
            }
        }
    }

    @objc private func onCloseTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("close")
    }
    @objc private func onShuffleTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("shuffle")
    }
    @objc private func onRepeatTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("repeat")
    }
    @objc private func onPrevTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("prev")
    }
    @objc private func onPlayTap() {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        onAction?("play")
    }
    @objc private func onNextTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("next")
    }
    @objc private func onLikeTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("like")
    }
    @objc private func onMoreTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("more")
    }
    @objc private func onSourceTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onAction?("source")
    }

    private static func makeChevronDownImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 4.5, y: 7.5))
            p.addLine(to: CGPoint(x: 10.0, y: 13.0))
            p.addLine(to: CGPoint(x: 15.5, y: 7.5))
            p.lineWidth = 2.0
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeChevronRightImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 14, height: 14)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 5.0, y: 2.5))
            p.addLine(to: CGPoint(x: 9.5, y: 7.0))
            p.addLine(to: CGPoint(x: 5.0, y: 11.5))
            p.lineWidth = 1.7
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeShuffleImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 13.8, y: 4.5))
            p.addLine(to: CGPoint(x: 17.0, y: 4.5))
            p.addLine(to: CGPoint(x: 17.0, y: 7.7))
            p.move(to: CGPoint(x: 3.2, y: 15.5))
            p.addLine(to: CGPoint(x: 17.0, y: 4.5))
            p.move(to: CGPoint(x: 13.8, y: 15.5))
            p.addLine(to: CGPoint(x: 17.0, y: 15.5))
            p.addLine(to: CGPoint(x: 17.0, y: 12.3))
            p.move(to: CGPoint(x: 11.5, y: 11.2))
            p.addLine(to: CGPoint(x: 17.0, y: 15.5))
            p.move(to: CGPoint(x: 3.2, y: 4.5))
            p.addLine(to: CGPoint(x: 8.2, y: 8.5))
            p.lineWidth = 1.75
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeRepeatImage(one: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setStroke()
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 14.5, y: 3.5))
            p.addLine(to: CGPoint(x: 17.0, y: 6.0))
            p.addLine(to: CGPoint(x: 14.5, y: 8.5))
            p.move(to: CGPoint(x: 3.5, y: 10.0))
            p.addLine(to: CGPoint(x: 3.5, y: 8.0))
            p.addQuadCurve(to: CGPoint(x: 5.5, y: 6.0), controlPoint: CGPoint(x: 3.5, y: 6.0))
            p.addLine(to: CGPoint(x: 16.5, y: 6.0))

            p.move(to: CGPoint(x: 5.5, y: 16.5))
            p.addLine(to: CGPoint(x: 3.0, y: 14.0))
            p.addLine(to: CGPoint(x: 5.5, y: 11.5))
            p.move(to: CGPoint(x: 16.5, y: 10.0))
            p.addLine(to: CGPoint(x: 16.5, y: 12.0))
            p.addQuadCurve(to: CGPoint(x: 14.5, y: 14.0), controlPoint: CGPoint(x: 16.5, y: 14.0))
            p.addLine(to: CGPoint(x: 3.5, y: 14.0))
            p.lineWidth = 1.75
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            p.stroke()
            if one {
                let oneStr = NSAttributedString(
                    string: "1",
                    attributes: [.font: UIFont.systemFont(ofSize: 8.5, weight: .heavy), .foregroundColor: UIColor.white]
                )
                oneStr.draw(at: CGPoint(x: 8.0, y: 5.2))
            }
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeSkipImage(next: Bool, size: CGFloat) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { _ in
            UIColor.white.setFill()
            let s = size / 22.0
            let tri = UIBezierPath()
            if next {
                tri.move(to: CGPoint(x: 4 * s, y: 4 * s))
                tri.addLine(to: CGPoint(x: 15 * s, y: 11 * s))
                tri.addLine(to: CGPoint(x: 4 * s, y: 18 * s))
                tri.close()
                tri.fill()
                UIBezierPath(roundedRect: CGRect(x: 16 * s, y: 4.5 * s, width: 2.6 * s, height: 13 * s), cornerRadius: 1.2 * s).fill()
            } else {
                tri.move(to: CGPoint(x: 18 * s, y: 4 * s))
                tri.addLine(to: CGPoint(x: 7 * s, y: 11 * s))
                tri.addLine(to: CGPoint(x: 18 * s, y: 18 * s))
                tri.close()
                tri.fill()
                UIBezierPath(roundedRect: CGRect(x: 3.4 * s, y: 4.5 * s, width: 2.6 * s, height: 13 * s), cornerRadius: 1.2 * s).fill()
            }
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makePlayPauseImage(playing: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 30, height: 30)).image { _ in
            UIColor.white.setFill()
            if playing {
                UIBezierPath(roundedRect: CGRect(x: 7.5, y: 5.5, width: 5.2, height: 19), cornerRadius: 2.4).fill()
                UIBezierPath(roundedRect: CGRect(x: 17.3, y: 5.5, width: 5.2, height: 19), cornerRadius: 2.4).fill()
            } else {
                let p = UIBezierPath()
                p.move(to: CGPoint(x: 8.5, y: 5.0))
                p.addLine(to: CGPoint(x: 24.5, y: 15.0))
                p.addLine(to: CGPoint(x: 8.5, y: 25.0))
                p.close()
                p.fill()
            }
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeHeartImage(filled: Bool) -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            let p = UIBezierPath()
            p.move(to: CGPoint(x: 10.0, y: 17.0))
            p.addCurve(to: CGPoint(x: 2.5, y: 7.8), controlPoint1: CGPoint(x: 5.5, y: 13.8), controlPoint2: CGPoint(x: 2.5, y: 11.2))
            p.addArc(withCenter: CGPoint(x: 6.25, y: 7.0), radius: 3.75, startAngle: .pi, endAngle: 0, clockwise: true)
            p.addArc(withCenter: CGPoint(x: 13.75, y: 7.0), radius: 3.75, startAngle: .pi, endAngle: 0, clockwise: true)
            p.addCurve(to: CGPoint(x: 10.0, y: 17.0), controlPoint1: CGPoint(x: 17.5, y: 11.2), controlPoint2: CGPoint(x: 14.5, y: 13.8))
            p.close()
            if filled {
                UIColor.white.setFill()
                p.fill()
            } else {
                UIColor.white.setStroke()
                p.lineWidth = 1.75
                p.lineJoinStyle = .round
                p.stroke()
            }
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeMoreImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setFill()
            UIBezierPath(ovalIn: CGRect(x: 3.0, y: 8.7, width: 2.6, height: 2.6)).fill()
            UIBezierPath(ovalIn: CGRect(x: 8.7, y: 8.7, width: 2.6, height: 2.6)).fill()
            UIBezierPath(ovalIn: CGRect(x: 14.4, y: 8.7, width: 2.6, height: 2.6)).fill()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeWaveBarsImage() -> UIImage {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in
            UIColor.white.setFill()
            UIBezierPath(roundedRect: CGRect(x: 2.5, y: 8.0, width: 2.2, height: 6.0), cornerRadius: 1.1).fill()
            UIBezierPath(roundedRect: CGRect(x: 6.5, y: 4.5, width: 2.2, height: 11.5), cornerRadius: 1.1).fill()
            UIBezierPath(roundedRect: CGRect(x: 10.5, y: 6.5, width: 2.2, height: 9.0), cornerRadius: 1.1).fill()
            UIBezierPath(roundedRect: CGRect(x: 14.5, y: 9.5, width: 2.2, height: 5.0), cornerRadius: 1.1).fill()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }

    private static func makeProviderBadge(provider: String) -> UIImage {
        return UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16)).image { _ in
            switch provider {
            case "youtube":
                UIColor(red: 1.0, green: 0.14, blue: 0.22, alpha: 1.0).setFill()
                UIBezierPath(roundedRect: CGRect(x: 1, y: 2.5, width: 14, height: 11), cornerRadius: 3.2).fill()
                UIColor.white.setFill()
                let tri = UIBezierPath()
                tri.move(to: CGPoint(x: 6.4, y: 5.4))
                tri.addLine(to: CGPoint(x: 11.0, y: 8.0))
                tri.addLine(to: CGPoint(x: 6.4, y: 10.6))
                tri.close()
                tri.fill()
            case "spotify":
                UIColor(red: 0.12, green: 0.84, blue: 0.38, alpha: 1.0).setFill()
                UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: 14, height: 14)).fill()
                UIColor(red: 0.05, green: 0.1, blue: 0.07, alpha: 1.0).setStroke()
                let arc = UIBezierPath()
                arc.move(to: CGPoint(x: 4.5, y: 6.4))
                arc.addQuadCurve(to: CGPoint(x: 11.5, y: 7.1), controlPoint: CGPoint(x: 8.0, y: 5.4))
                arc.move(to: CGPoint(x: 5.0, y: 8.6))
                arc.addQuadCurve(to: CGPoint(x: 11.0, y: 9.2), controlPoint: CGPoint(x: 8.0, y: 7.8))
                arc.move(to: CGPoint(x: 5.6, y: 10.7))
                arc.addQuadCurve(to: CGPoint(x: 10.3, y: 11.2), controlPoint: CGPoint(x: 8.0, y: 10.1))
                arc.lineWidth = 1.4
                arc.lineCapStyle = .round
                arc.stroke()
            case "yandex":
                UIColor(red: 1.0, green: 0.8, blue: 0.1, alpha: 1.0).setFill()
                UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: 14, height: 14)).fill()
                UIColor(red: 0.12, green: 0.1, blue: 0.06, alpha: 1.0).setFill()
                let star = UIBezierPath()
                star.move(to: CGPoint(x: 8.2, y: 2.8))
                star.addLine(to: CGPoint(x: 9.3, y: 6.8))
                star.addLine(to: CGPoint(x: 13.0, y: 5.4))
                star.addLine(to: CGPoint(x: 10.0, y: 8.3))
                star.addLine(to: CGPoint(x: 12.6, y: 11.5))
                star.addLine(to: CGPoint(x: 8.6, y: 9.8))
                star.addLine(to: CGPoint(x: 7.3, y: 13.2))
                star.addLine(to: CGPoint(x: 6.7, y: 9.5))
                star.addLine(to: CGPoint(x: 3.1, y: 10.2))
                star.addLine(to: CGPoint(x: 6.1, y: 7.7))
                star.addLine(to: CGPoint(x: 3.7, y: 4.8))
                star.addLine(to: CGPoint(x: 7.2, y: 6.6))
                star.close()
                star.fill()
            case "soundcloud":
                UIColor(red: 1.0, green: 0.36, blue: 0.04, alpha: 1.0).setFill()
                UIBezierPath(roundedRect: CGRect(x: 1, y: 1, width: 14, height: 14), cornerRadius: 3.8).fill()
                UIColor.white.setFill()
                UIBezierPath(roundedRect: CGRect(x: 3.5, y: 7.5, width: 9.0, height: 3.5), cornerRadius: 1.75).fill()
                UIBezierPath(ovalIn: CGRect(x: 6.2, y: 5.0, width: 4.8, height: 4.8)).fill()
            default:
                UIColor(red: 0.42, green: 0.38, blue: 1.0, alpha: 1.0).setFill()
                UIBezierPath(roundedRect: CGRect(x: 1, y: 1, width: 14, height: 14), cornerRadius: 3.8).fill()
                UIColor.white.setFill()
                UIBezierPath(ovalIn: CGRect(x: 5.0, y: 5.0, width: 6.0, height: 6.0)).fill()
            }
        }
    }
}

// MARK: - NativeYtmWebPlayer (real WKWebView playback on iOS when direct InnerTube is capped/blocked)

final class NativeYtmWebPlayer: NSObject, WKNavigationDelegate {
    private weak var bridge: NativeAudioBridge?
    private var webView: WKWebView?
    private var pollTimer: Timer?
    private var activeId: String?
    private var wantPlay = false
    private var volume: Float = 1.0
    private var speed: Float = 1.0
    private var pendingSeek: Double?
    private var lastReportedPlaying: Bool?
    private var startedAt: CFTimeInterval = 0
    private var lastProgressAt: CFTimeInterval = 0
    private var lastLockSyncAt: CFTimeInterval = 0
    private var hasStartedPlaying = false
    private var reportedError = false

    var isActive: Bool { activeId != nil }
    var isCurrentlyPlaying: Bool { lastReportedPlaying == true }

    init(bridge: NativeAudioBridge) {
        self.bridge = bridge
        super.init()
    }

    private static let isolationScript = """
    (() => {
      if (window.__lpYtmHooked) return;
      window.__lpYtmHooked = true;
      try {
        const noop = () => {};
        const fakeMs = {
          metadata: null,
          playbackState: 'none',
          setActionHandler: noop,
          setPositionState: noop,
          setCameraActive: noop,
          setMicrophoneActive: noop
        };
        Object.defineProperty(navigator, 'mediaSession', {
          get: () => fakeMs,
          set: noop,
          configurable: true
        });
      } catch {}
    })();
    """

    private func ensureWebView(in host: UIView) -> WKWebView {
        if let wv = webView { return wv }
        let ucc = WKUserContentController()
        ucc.addUserScript(WKUserScript(source: Self.isolationScript, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        let cfg = WKWebViewConfiguration()
        cfg.userContentController = ucc
        cfg.allowsInlineMediaPlayback = true
        cfg.allowsPictureInPictureMediaPlayback = false
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.websiteDataStore = .default()
        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 4, height: 4), configuration: cfg)
        wv.customUserAgent = NativeAudioBridge.browserUA
        wv.alpha = 0.01
        wv.isUserInteractionEnabled = false
        wv.navigationDelegate = self
        host.insertSubview(wv, at: 0)
        webView = wv
        return wv
    }

    func load(id: String, videoId: String, in host: UIView, autoplay: Bool, volume: Float, speed: Float, seek: Double?) {
        pollTimer?.invalidate()
        pollTimer = nil
        activeId = id
        wantPlay = autoplay
        self.volume = max(0, min(1, volume))
        self.speed = max(0.5, min(2.0, speed))
        pendingSeek = seek
        lastReportedPlaying = nil
        startedAt = CACurrentMediaTime()
        lastProgressAt = startedAt
        lastLockSyncAt = 0
        hasStartedPlaying = false
        reportedError = false

        let bare = videoId.replacingOccurrences(of: "yt:", with: "")
        let wv = ensureWebView(in: host)
        if let url = URL(string: "https://m.youtube.com/watch?v=\(bare)") {
            wv.load(URLRequest(url: url))
        }
        startPolling()
    }

    func play(id: String) {
        guard activeId == id else { return }
        wantPlay = true
    }

    func pause(id: String) {
        guard activeId == id else { return }
        wantPlay = false
    }

    func playActive() {
        wantPlay = true
    }

    func pauseActive() {
        wantPlay = false
    }

    func seek(id: String, to sec: Double) {
        guard activeId == id else { return }
        pendingSeek = sec
    }

    func seekActive(to sec: Double) {
        pendingSeek = sec
    }

    func setVolume(id: String, volume: Float) {
        guard activeId == id else { return }
        self.volume = max(0, min(1, volume))
    }

    func setSpeed(id: String, speed: Float) {
        guard activeId == id else { return }
        self.speed = max(0.5, min(2.0, speed))
    }

    func setSpeedForActive(_ speed: Float) {
        self.speed = max(0.5, min(2.0, speed))
    }

    func stop(id: String) {
        guard activeId == id else { return }
        activeId = nil
        wantPlay = false
        lastReportedPlaying = nil
        pollTimer?.invalidate()
        pollTimer = nil
        webView?.evaluateJavaScript("try{var v=document.querySelector('video');if(v){v.pause();v.removeAttribute('src');v.load();}}catch{}")
        webView?.loadHTMLString("", baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleNavError(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleNavError(error)
    }

    private func handleNavError(_ error: Error) {
        let nsErr = error as NSError
        if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled { return }
        guard let id = activeId, !reportedError else { return }
        reportedError = true
        bridge?.sendEvent("ytmWebError", id: id, data: ["message": "YouTube Music: \(error.localizedDescription)"])
    }

    private func startPolling() {
        pollTimer?.invalidate()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: true) { [weak self] _ in
            guard let self = self, let id = self.activeId, let wv = self.webView else { return }
            let seekJs = self.pendingSeek != nil ? String(self.pendingSeek!) : "null"
            let js = """
            (() => {
              if (location.hostname.indexOf('consent.youtube.') !== -1) {
                const btn = document.querySelector(
                  'form button[aria-label*="Reject"], form button[aria-label*="Accept"], form button[aria-label*="Отклонить"], form button[aria-label*="Принять"], form button'
                );
                if (btn) btn.click();
                return { consent: true };
              }
              const v = document.querySelector('video');
              if (!v) {
                const st = window.ytInitialPlayerResponse?.playabilityStatus;
                return { missing: true, status: st?.status || '', reason: st?.reason || '' };
              }
              const ad = !!document.querySelector('.ad-showing');
              if (ad) {
                v.muted = true;
                try { document.querySelector('.ytp-skip-ad-button,.ytp-ad-skip-button')?.click(); } catch {}
                return { ad: true };
              }
              const wantMute = \(self.volume < 0.01 ? "true" : "false");
              v.muted = wantMute;
              try { v.volume = \(self.volume); } catch {}
              if (!wantMute) {
                try { document.querySelector('.ytp-unmute, button[aria-label*="Unmute"], button[aria-label*="Включить звук"]')?.click(); } catch {}
              }
              try { v.preservesPitch = false; v.mozPreservesPitch = false; v.webkitPreservesPitch = false; } catch {}
              if (Math.abs(v.playbackRate - \(self.speed)) > 0.01) v.playbackRate = \(self.speed);
              const wantSeek = \(seekJs);
              if (wantSeek !== null && v.readyState >= 1) {
                try { v.currentTime = wantSeek; } catch {}
              }
              const wantPlay = \(self.wantPlay ? "true" : "false");
              if (wantPlay && v.paused && !v.ended) {
                try {
                  document.querySelector('.ytp-play-button,.player-control-play-pause-icon,.ytm-player-overlay-play-button,button[aria-label="Play"],button[aria-label*="Воспроизвести"]')?.click();
                } catch {}
                try { v.play().catch(()=>{}); } catch {}
              } else if (!wantPlay && !v.paused) {
                v.pause();
              }
              return {
                t: v.currentTime || 0,
                d: (isFinite(v.duration) && v.duration > 0) ? v.duration : 0,
                p: !v.paused && !v.ended,
                ended: !!v.ended,
                rs: v.readyState || 0,
                seekApplied: wantSeek !== null && v.readyState >= 1
              };
            })()
            """
            wv.evaluateJavaScript(js) { [weak self] res, _ in
                guard let self = self, self.activeId == id,
                      let dict = res as? [String: Any] else { return }
                let now = CACurrentMediaTime()
                if (dict["consent"] as? Bool) == true || (dict["ad"] as? Bool) == true {
                    self.lastProgressAt = now
                    return
                }
                if (dict["seekApplied"] as? Bool) == true {
                    self.pendingSeek = nil
                }
                if (dict["missing"] as? Bool) == true {
                    let status = (dict["status"] as? String) ?? ""
                    let reason = (dict["reason"] as? String) ?? ""
                    if !self.reportedError,
                       (["LOGIN_REQUIRED", "UNPLAYABLE", "ERROR", "CONTENT_CHECK_REQUIRED"].contains(status) && now - self.startedAt > 5.0) ||
                       (now - self.startedAt > 18.0) {
                        self.reportedError = true
                        let msg = reason.isEmpty ? "YouTube Music stream unavailable" : reason
                        self.bridge?.sendEvent("ytmWebError", id: id, data: ["message": "YouTube Music: \(msg)"])
                    }
                    return
                }
                let t = (dict["t"] as? Double) ?? 0
                let d = (dict["d"] as? Double) ?? 0
                let rs = (dict["rs"] as? Int) ?? 0
                let p = (dict["p"] as? Bool) ?? false

                if t > 0 || rs >= 2 {
                    self.hasStartedPlaying = true
                    self.lastProgressAt = now
                } else if !self.hasStartedPlaying && !self.reportedError && self.wantPlay && now - self.startedAt > 18.0 {
                    self.reportedError = true
                    self.bridge?.sendEvent("ytmWebError", id: id, data: ["message": "YouTube Music: stream timed out"])
                    return
                }

                self.bridge?.sendEvent("ytmWebTime", id: id, data: ["position": t, "duration": d])
                let playingChanged = (p != self.lastReportedPlaying)
                if playingChanged {
                    self.lastReportedPlaying = p
                    self.bridge?.sendEvent("ytmWebPlaying", id: id, data: ["playing": p])
                }
                if self.bridge?.activePlayer == nil && (playingChanged || now - self.lastLockSyncAt >= 1.5) {
                    self.lastLockSyncAt = now
                    let safeDur = d > 0 ? d : (self.bridge?.fallbackDuration() ?? 0)
                    self.bridge?.syncPlayerProgress(position: t, playing: p, duration: safeDur)
                }
                if (dict["ended"] as? Bool) == true {
                    self.bridge?.sendEvent("ytmWebEnded", id: id, data: [:])
                }
            }
        }
    }
}

// MARK: - AppDelegate

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    static weak var shared: AppDelegate?

    var window: UIWindow?
    private var bridgeInstalled = false

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        AppDelegate.shared = self
        NativeAudioBridge.activatePlaybackSession()
        return true
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        installBridgeIfNeeded()
    }

    private func installBridgeIfNeeded() {
        guard !bridgeInstalled else { return }
        guard let webView = findWebView(in: window?.rootViewController?.view) else { return }
        bridgeInstalled = true
        NativeAudioBridge.shared.install(on: webView)
    }

    private func findWebView(in view: UIView?) -> WKWebView? {
        guard let view = view else { return nil }
        if let wv = view as? WKWebView { return wv }
        for sub in view.subviews {
            if let found = findWebView(in: sub) { return found }
        }
        return nil
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}
