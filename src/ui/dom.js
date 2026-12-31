/** Small DOM helpers shared by the menus and flight UI. */
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export function qs(sel, root = document) { return root.querySelector(sel); }
export function qsa(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }
export function html(markup) {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstElementChild;
}

let toastTimer = null;
export function toast(message, kind = "info", ms = 2600) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  root.innerHTML = "";
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 250);
  }, ms);
}

let modalState = null;
export function openModal(markup, { className = "", dismissible = true, onClose = null } = {}) {
  const root = document.getElementById("modal-root");
  if (!root) return null;
  if (modalState) modalState.close(true);
  root.innerHTML = "";
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop active";
  const box = document.createElement("div");
  box.className = `modal-box ${className}`;
  box.innerHTML = markup;
  backdrop.appendChild(box);
  root.appendChild(backdrop);
  const state = {
    el: box, backdrop,
    close(silent = false) {
      if (!state.open) return;
      state.open = false;
      backdrop.classList.remove("active");
      setTimeout(() => { backdrop.remove(); if (modalState === state) modalState = null; }, 180);
      if (!silent && onClose) onClose();
    },
    open: true,
  };
  backdrop.addEventListener("pointerdown", (e) => { if (e.target === backdrop && dismissible) state.close(); });
  modalState = state;
  requestAnimationFrame(() => box.classList.add("show"));
  return state;
}
export function closeModal(silent = false) { if (modalState) modalState.close(silent); }
export function modalOpen() { return !!modalState; }
export function currentModal() { return modalState; }

export const ICONS = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  map: '<svg viewBox="0 0 24 24"><path d="M15 4l-6 2.2L3.6 4.3A1 1 0 0 0 2.3 5.2v13.2a1 1 0 0 0 .7 1l5.3 1.9 6-2.2 5.4 1.9a1 1 0 0 0 1.3-.9V6.7a1 1 0 0 0-.7-1L15 4zm-5.2 3.9l4.4-1.6v9.8l-4.4 1.6V7.9z"/></svg>',
  plane: '<svg viewBox="0 0 24 24"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg>',
  hangar: '<svg viewBox="0 0 24 24"><path d="M12 3L2 8v13h20V8L12 3zm0 2.2l7 3.5V19h-3v-6H8v6H5V8.7l7-3.5zM10 19v-4h4v4h-4z"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M18 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM8 4h8v2H8V4zm8 16H8v-2h8v2zm2-4H6V8h12v8z"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><path d="M19.4 13a7.9 7.9 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.7 7.7 0 0 0-1.7-1L15 3h-4l-.3 2.9c-.6.3-1.2.6-1.7 1l-2.4-1-2 3.4L6.6 11a7.9 7.9 0 0 0 0 2l-2 1.6 2 3.4 2.4-1c.5.4 1.1.8 1.7 1L11 21h4l.3-2.9c.6-.3 1.2-.6 1.7-1l2.4 1 2-3.4-2-1.7zM13 15.5A3.5 3.5 0 1 1 13 8.5a3.5 3.5 0 0 1 0 7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15.4 5.4L14 4l-8 8 8 8 1.4-1.4L8.8 12z"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M20 5h-3.2l-1.3-2H8.5L7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm-8 12.5A5.5 5.5 0 1 1 17.5 12 5.5 5.5 0 0 1 12 17.5zm0-8.5a3 3 0 1 0 3 3 3 3 0 0 0-3-3z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M18.3 5.7L12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z"/></svg>',
};
export function icon(name, cls = "") {
  return `<span class="icon ${cls}">${ICONS[name] || ""}</span>`;
}
export function fmtDate(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { day: "2-digit", month: "short" }) + " · " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  } catch { return ""; }
}
