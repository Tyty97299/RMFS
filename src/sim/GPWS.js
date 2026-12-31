/**
 * Ground Proximity Warning System callouts.
 * Returns callout strings to be voiced by the audio engine (native AVSpeechSynthesizer or Web Speech).
 */
const CALLOUTS = [2500, 1000, 500, 400, 300, 200, 100, 50, 40, 30, 20, 10];

export class GPWS {
  constructor() {
    this.reset();
  }
  reset() {
    this._said = new Set();
    this._lastSink = -99;
    this._lastPull = -99;
    this._lastBank = -99;
    this._lastMin = -99;
    this._lastRetard = -99;
    this._armed = true;
    this._wasAirborne = false;
  }

  /** Returns an array of %{ text, priority } callouts for this frame. */
  update(tl, dt, ctx = {}) {
    const out = [];
    const t = ctx.time ?? 0;
    const call = (text, priority = 1) => {
      if (this._said.has(text)) return;
      this._said.add(text);
      out.push({ text, priority });
    };
    if (tl.crashed) return out;

    // Approach / landing altitude callouts
    if (tl.onGround) {
      this._wasAirborne = false;
      // Reset callouts after rollout so a go-around or next approach starts fresh.
      if (tl.gsKt < 25) this._said.clear();
      return out;
    }
    this._wasAirborne = true;
    const agl = tl.aglFt;
    const descending = tl.vsFpm < -120;
    if (descending) {
      for (const h of CALLOUTS) {
        if (agl <= h && agl > h - 160 && !this._said.has(String(h))) {
          // Avoid a burst when starting already below 1000 ft.
          if (h >= 100 || agl > h - 90) {
            call(String(h), h <= 50 ? 3 : 2);
          }
        }
      }
    }
    // Minimums (200 ft radio altimeter)
    if (ctx.approach && descending && agl <= 210 && agl > 120 && t - this._lastMin > 8) {
      this._lastMin = t;
      call("Minimums", 2);
    }
    // Retard callout
    if (ctx.approach && descending && agl <= 32 && agl > 4 && t - this._lastRetard > 6) {
      this._lastRetard = t;
      call("Retard, Retard", 3);
    }
    // Sink rate
    const sinkLimit = agl < 500 ? -1400 : agl < 1500 ? -1900 : -2600;
    if (agl < 2500 && tl.vsFpm < sinkLimit && t - this._lastSink > 3.2) {
      this._lastSink = t;
      out.push({ text: "Sink Rate", priority: 4 });
    }
    // Pull up: terrain closure proxy (steep sink or stall close to ground)
    const pullLimit = agl < 800 ? -2100 : agl < 1800 ? -3000 : -4200;
    if (agl < 2200 && (tl.vsFpm < pullLimit || (tl.stallWarning && agl < 900)) && t - this._lastPull > 2.4) {
      this._lastPull = t;
      out.push({ text: "Pull Up", priority: 5 });
    }
    // Bank angle
    if (agl < 1800 && Math.abs(tl.rollDeg) > 36 && t - this._lastBank > 4) {
      this._lastBank = t;
      out.push({ text: "Bank Angle", priority: 4 });
    }
    return out;
  }
}
