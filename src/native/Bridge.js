/**
 * JS ↔ Swift bridge. On iOS the native shell injects window.__RMFS_NATIVE__ and
 * registers a "rmfsNative" WKScriptMessageHandler. In a desktop browser these calls
 * fall back to Web APIs so the whole simulator still works.
 */
const nativeInfo = (typeof window !== "undefined" && window.__RMFS_NATIVE__) || null;
const fetchPending = new Map();
let fetchSeq = 0;

/** Called by the Swift bridge when a native URLSession fetch finishes. */
if (typeof window !== "undefined") {
  window.__RMFS_NATIVE_FETCH__ = (id, ok, status, body) => {
    const p = fetchPending.get(id);
    if (!p) return;
    fetchPending.delete(id);
    clearTimeout(p.timer);
    if (ok && status >= 200 && status < 300) p.resolve(String(body ?? ""));
    else p.reject(new Error(`HTTP ${status}`));
  };
}

function post(action, payload = {}) {
  try {
    const handler = window.webkit?.messageHandlers?.rmfsNative;
    if (handler) { handler.postMessage({ action, ...payload }); return true; }
  } catch (err) { console.warn("Native bridge post failed", err); }
  return false;
}

export const Bridge = {
  isNative: !!nativeInfo || !!(typeof window !== "undefined" && window.webkit?.messageHandlers?.rmfsNative),
  platform: nativeInfo?.platform || "web",
  version: nativeInfo?.version || "1.0.0",
  nativeStorage: nativeInfo?.storage || null,

  haptic(kind = "light") {
    const ok = post("haptic", { kind });
    if (!ok && typeof navigator !== "undefined" && navigator.vibrate) {
      const ms = { light: 8, medium: 18, heavy: 35, success: [12, 40, 20], warning: [22, 30, 22], click: 5 }[kind] ?? 8;
      try { navigator.vibrate(ms); } catch { /* ignore */ }
    }
  },

  speak(text) {
    if (!text) return;
    if (post("speak", { text })) return;
    try {
      if (typeof speechSynthesis === "undefined") return;
      const u = new SpeechSynthesisUtterance(String(text).replace(/,/g, " "));
      u.lang = "en-US"; u.rate = 1.08; u.pitch = 1.0; u.volume = 1.0;
      const voices = speechSynthesis.getVoices();
      const v = voices.find((x) => /en-(US|GB)/i.test(x.lang) && /google|samantha|daniel|alex|microsoft/i.test(x.name)) || voices.find((x) => /^en/i.test(x.lang));
      if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch { /* speech unavailable */ }
  },

  stopSpeaking() {
    if (post("stopSpeak")) return;
    try { speechSynthesis?.cancel(); } catch { /* ignore */ }
  },

  /** Persistent storage mirror in UserDefaults so data survives WebView cache resets. */
  persist(key, value) {
    post("storeSet", { key, value: typeof value === "string" ? value : JSON.stringify(value) });
  },

  setOrientation(mode) { post("orientation", { mode }); },
  setKeepAwake(on) { post("keepAwake", { on: !!on }); },
  setStatusBarDark(dark) { post("statusBar", { dark: !!dark }); },
  exitApp() { if (!post("exit")) { /* browser */ } },
  openExternal(url) { if (!post("openUrl", { url })) window.open(url, "_blank", "noopener"); },
  notify(title, body) { post("notify", { title, body }); },

  /**
   * Native URLSession text fetch (no CORS in WKWebView). Resolves with the response body.
   * Swift replies with webView.evaluateJavaScript("window.__RMFS_NATIVE_FETCH__(id, ok, status, body)").
   */
  fetchText(url, timeoutMs = 9000) {
    if (!Bridge.isNative) return Promise.reject(new Error("Native fetch unavailable"));
    const id = `f${++fetchSeq}_${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { fetchPending.delete(id); reject(new Error("Native fetch timeout")); }, timeoutMs + 1500);
      fetchPending.set(id, { resolve, reject, timer });
      if (!post("fetch", { id, url, timeoutMs })) {
        clearTimeout(timer); fetchPending.delete(id); reject(new Error("Native fetch unavailable"));
      }
    });
  },
};

export function readPersisted(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw != null) return raw;
  } catch { /* private mode */ }
  try {
    const ns = Bridge.nativeStorage;
    if (ns && ns[key] != null) {
      localStorage.setItem(key, ns[key]);
      return ns[key];
    }
  } catch { /* ignore */ }
  return null;
}

export function writePersisted(key, value) {
  const str = typeof value === "string" ? value : JSON.stringify(value);
  try { localStorage.setItem(key, str); } catch { /* quota */ }
  Bridge.persist(key, str);
}
