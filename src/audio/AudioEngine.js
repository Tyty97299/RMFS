/**
 * Procedural sound engine (Web Audio API). No audio files are downloaded.
 * Synthesises twin jet engines, wind, ground roll, reverse roar, hydraulic/mechanical
 * one-shots and touchdown screech. Voice callouts go through the native bridge.
 */
import { Bridge } from "../native/Bridge.js";

export class AudioEngine {
  constructor() {
    this.ctx = null; this.ready = false; this.active = false; this.enabled = true; this.volume = 0.7;
    this.engines = []; this._nodes = null;
    this._last = { n1: 0, wind: 0, ground: 0, rev: 0 };
    this._reverseWas = false;
    this._lastTick = 0;
  }

  _makeNoiseBuffer(seconds = 2) {
    const ctx = this.ctx;
    const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  start() {
    if (this.ready) { if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {}); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;
      const master = ctx.createGain(); master.gain.value = 0;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16; comp.knee.value = 22; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.22;
      master.connect(comp); comp.connect(ctx.destination);
      this.master = master;

      const noiseBuf = this._makeNoiseBuffer(2.2);
      // Engine layers (2 independent channels, mixed; works for 4-engine too).
      this.engines = [];
      for (let i = 0; i < 2; i++) {
        const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
        const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 200; bp.Q.value = 0.7;
        const ng = ctx.createGain(); ng.gain.value = 0;
        src.connect(bp); bp.connect(ng); ng.connect(master);
        const osc = ctx.createOscillator(); osc.type = "sawtooth"; osc.frequency.value = 58;
        const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 420; lp.Q.value = 0.6;
        const og = ctx.createGain(); og.gain.value = 0;
        osc.connect(lp); lp.connect(og); og.connect(master);
        const whine = ctx.createOscillator(); whine.type = "sine"; whine.frequency.value = 480;
        const wg = ctx.createGain(); wg.gain.value = 0;
        whine.connect(wg); wg.connect(master);
        src.start(); osc.start(); whine.start();
        this.engines.push({ src, bp, ng, osc, lp, og, whine, wg, detune: i ? 1.012 : 1.0 });
      }
      // Wind noise.
      const wSrc = ctx.createBufferSource(); wSrc.buffer = noiseBuf; wSrc.loop = true; wSrc.playbackRate.value = 1.5;
      const wBp = ctx.createBiquadFilter(); wBp.type = "bandpass"; wBp.frequency.value = 700; wBp.Q.value = 0.45;
      const wG = ctx.createGain(); wG.gain.value = 0;
      wSrc.connect(wBp); wBp.connect(wG); wG.connect(master); wSrc.start();
      // Ground roll rumble.
      const gSrc = ctx.createBufferSource(); gSrc.buffer = noiseBuf; gSrc.loop = true; gSrc.playbackRate.value = 0.55;
      const gLp = ctx.createBiquadFilter(); gLp.type = "lowpass"; gLp.frequency.value = 140; gLp.Q.value = 0.5;
      const gG = ctx.createGain(); gG.gain.value = 0;
      gSrc.connect(gLp); gLp.connect(gG); gG.connect(master); gSrc.start();
      // Reverse / exhaust roar.
      const rSrc = ctx.createBufferSource(); rSrc.buffer = noiseBuf; rSrc.loop = true; rSrc.playbackRate.value = 0.8;
      const rBp = ctx.createBiquadFilter(); rBp.type = "bandpass"; rBp.frequency.value = 240; rBp.Q.value = 0.35;
      const rG = ctx.createGain(); rG.gain.value = 0;
      rSrc.connect(rBp); rBp.connect(rG); rG.connect(master); rSrc.start();
      this._nodes = { wBp, wG, gLp, gG, rBp, rG, noiseBuf };
      this.ready = true;
      this._applyMaster(0.15);
    } catch (err) { console.warn("Audio init failed", err); }
  }

  _applyMaster(ramp = 0.05) {
    if (!this.ready) return;
    const target = this.enabled && this.active ? this.volume * 0.9 : 0;
    try {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(target, t, Math.max(0.02, ramp));
    } catch { /* ignore */ }
  }

  setEnabled(on) { this.enabled = !!on; this._applyMaster(0.08); }
  setVolume(v) { this.volume = Math.max(0, Math.min(1, Number(v) || 0)); this._applyMaster(0.05); }
  setActive(active) { this.active = !!active; this._applyMaster(active ? 0.4 : 0.25); if (active) this.start(); }
  resume() { if (this.ctx?.state === "suspended") this.ctx.resume().catch(() => {}); }

  /** Call every animation frame with telemetry and control state. */
  update(tl, controls = {}, dt = 0.016) {
    if (!this.ready) return;
    const now = performance.now();
    if (now - this._lastTick < 33) return;
    const step = Math.min(0.2, (now - this._lastTick) / 1000 || 0.033);
    this._lastTick = now;
    const t = this.ctx.currentTime;
    const engRunning = tl.crashed ? 0 : 1;
    const n1base = (tl.n1 && tl.n1.length ? tl.n1.reduce((a, b) => a + b, 0) / tl.n1.length : 0);
    const n1 = Math.max(0.05, n1base) * engRunning;
    const rev = controls.throttle < -0.05 ? 1 : 0; // reverse throttle is negative when engaged
    const onGround = !!tl.onGround;
    const gs = Math.abs(tl.gsKt || 0);
    const ias = Math.max(0, tl.iasKt || 0);
    // Engine channels: slight L/R variation, pitch rises with N1.
    for (let i = 0; i < this.engines.length; i++) {
      const e = this.engines[i];
      const f = n1 * 100;
      const bpFreq = (150 + f * 8.5) * e.detune;
      e.bp.frequency.setTargetAtTime(Math.min(3200, bpFreq), t, 0.12);
      e.ng.gain.setTargetAtTime(0.012 + Math.pow(n1, 1.7) * 0.2, t, 0.12);
      e.osc.frequency.setTargetAtTime((48 + f * 1.15) * e.detune, t, 0.15);
      e.lp.frequency.setTargetAtTime(280 + f * 7, t, 0.12);
      e.og.gain.setTargetAtTime(0.012 + n1 * 0.075, t, 0.12);
      e.whine.frequency.setTargetAtTime((360 + f * 17) * e.detune, t, 0.12);
      e.wg.gain.setTargetAtTime(Math.pow(n1, 2) * 0.035, t, 0.12);
      e.src.playbackRate.setTargetAtTime(0.85 + n1 * 0.35, t, 0.15);
    }
    // Wind: rises with IAS; strong in flight, quieter on ground.
    const windTarget = Math.min(1, Math.pow(ias / 300, 1.6)) * (onGround ? 0.35 : 0.95) * engRunning;
    this._nodes.wG.gain.setTargetAtTime(windTarget * 0.24, t, 0.18);
    this._nodes.wBp.frequency.setTargetAtTime(420 + ias * 4.2, t, 0.18);
    // Ground rumble + touchdown screech.
    const groundTarget = onGround && !tl.crashed ? Math.min(1, gs / 130) * 0.5 : 0;
    this._nodes.gG.gain.setTargetAtTime(groundTarget * 0.5, t, 0.06);
    this._nodes.gLp.frequency.setTargetAtTime(90 + gs * 1.6, t, 0.1);
    // Reverse roar.
    const revTarget = rev && onGround ? Math.min(1, 0.35 + n1) : 0;
    this._nodes.rG.gain.setTargetAtTime(revTarget * 0.3, t, 0.1);
    this._nodes.rBp.frequency.setTargetAtTime(160 + n1 * 380, t, 0.12);
    // Detect reverse engage → one-shot clunk.
    if (rev && !this._reverseWas) this.oneShot("reverser");
    this._reverseWas = !!rev;
  }

  /** Short non-looping sound effect. */
  oneShot(kind) {
    if (!this.ready || !this.enabled || !this.active) return;
    const ctx = this.ctx, t = ctx.currentTime;
    try {
      const noise = (dur, type, freq, gain, q = 0.8, freqEnd = null) => {
        const s = ctx.createBufferSource(); s.buffer = this._nodes.noiseBuf; s.loop = true;
        const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
        if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        s.connect(f); f.connect(g); g.connect(this.master);
        s.start(t); s.stop(t + dur + 0.05);
      };
      const tone = (freq, dur, gain, type = "sine", when = 0, freqEnd = null) => {
        const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t + when);
        if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + when + dur);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t + when);
        g.gain.exponentialRampToValueAtTime(gain, t + when + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + when + dur);
        o.connect(g); g.connect(this.master); o.start(t + when); o.stop(t + when + dur + 0.05);
      };
      switch (kind) {
        case "gear": noise(0.42, "lowpass", 180, 0.38, 0.7, 70); tone(72, 0.18, 0.16, "sine", 0, 45); noise(0.14, "bandpass", 1600, 0.1, 2, 900); break;
        case "flap": noise(0.32, "bandpass", 950, 0.07, 3, 520); tone(220, 0.22, 0.02, "sawtooth", 0, 140); break;
        case "touchdown": noise(0.32, "lowpass", 130, 0.65, 0.8, 50); tone(58, 0.3, 0.3, "sine", 0, 36); noise(0.9, "bandpass", 2600, 0.12, 5, 1500); break;
        case "crash": noise(1.4, "lowpass", 700, 0.8, 0.5, 60); tone(48, 1.2, 0.5, "sawtooth", 0, 24); break;
        case "click": tone(1250, 0.035, 0.06, "square", 0, 900); break;
        case "switch": tone(640, 0.045, 0.06, "triangle", 0, 480); break;
        case "warn": tone(880, 0.16, 0.1, "square"); tone(880, 0.16, 0.1, "square", 0.22); break;
        case "chime": tone(659, 0.38, 0.12, "sine"); tone(523, 0.55, 0.11, "sine", 0.34); break;
        case "reverser": noise(0.35, "lowpass", 260, 0.3, 0.7, 90); tone(88, 0.2, 0.15, "sine", 0, 60); break;
        case "stall": tone(140, 0.08, 0.2, "square"); break;
        case "stallTick": noise(0.035, "bandpass", 2100, 0.15, 4); break;
        case "stallWarn": tone(760, 0.22, 0.12, "square"); tone(560, 0.22, 0.12, "square", 0, 420); break;
        case "autopilot": tone(1040, 0.11, 0.07, "triangle"); tone(780, 0.16, 0.07, "triangle", 0.16); break;
        default: tone(900, 0.04, 0.05, "square");
      }
    } catch (err) { /* ignore audio scheduling errors */ }
  }

  speak(text, { interrupt = false } = {}) {
    if (!text) return;
    if (interrupt) Bridge.stopSpeaking();
    Bridge.speak(text);
  }

  dispose() {
    try { this.ctx?.close(); } catch { /* ignore */ }
    this.ready = false;
  }
}
