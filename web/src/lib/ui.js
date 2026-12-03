// Small DOM helpers shared by every page: queries, one requestAnimationFrame loop,
// toasts (including the transaction sequence), a modal with a focus trap, number flash
// and the 200 ms premium roll.
import { esc } from './format.js';
import { txUrl } from './env.js';

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- one rAF loop for everything that moves ---------- */
const tasks = new Set();
let rafId = 0;
function frame(t) {
  for (const fn of tasks) {
    try {
      if (fn(t) === false) tasks.delete(fn);
    } catch (e) {
      tasks.delete(fn);
      console.error(e);
    }
  }
  rafId = tasks.size ? requestAnimationFrame(frame) : 0;
}
/** Adds fn(t) to the shared loop. Return false from fn to stop. Returns a remover. */
export function loop(fn) {
  tasks.add(fn);
  if (!rafId) rafId = requestAnimationFrame(frame);
  return () => tasks.delete(fn);
}

/* ---------- number motion ---------- */

/** A changed price turns --pos or --neg for 300 ms, then back. No background flash. */
export function setNumber(el, text, value) {
  if (!el) return;
  const prev = el.dataset.v != null ? Number(el.dataset.v) : null;
  el.textContent = text;
  if (value == null || !isFinite(value)) return;
  el.dataset.v = String(value);
  if (prev == null || prev === value || reducedMotion()) return;
  el.classList.add('flashable');
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth;
  el.classList.add(value > prev ? 'flash-up' : 'flash-down');
  clearTimeout(el._flashT);
  el._flashT = setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 300);
}

/** The premium figure rolls over in 200 ms when a new quote arrives. */
export function rollText(el, text) {
  if (!el) return;
  const cur = el.querySelector(':scope > span:not(.out)');
  if (cur && cur.textContent === text) return;
  if (!cur || reducedMotion()) {
    el.classList.add('roll');
    el.innerHTML = `<span>${esc(text)}</span>`;
    return;
  }
  el.classList.add('roll');
  const next = document.createElement('span');
  next.textContent = text;
  next.style.transform = 'translateY(100%)';
  next.style.opacity = '0';
  cur.classList.add('out');
  el.appendChild(next);
  requestAnimationFrame(() => {
    cur.style.transform = 'translateY(-100%)';
    cur.style.opacity = '0';
    next.style.transform = '';
    next.style.opacity = '';
  });
  setTimeout(() => cur.remove(), 220);
}

/* ---------- toasts ---------- */
function toastRoot() {
  let r = document.getElementById('toasts');
  if (!r) {
    r = document.createElement('div');
    r.id = 'toasts';
    r.className = 'toasts';
    r.setAttribute('aria-live', 'polite');
    document.body.appendChild(r);
  }
  return r;
}

/** Shows a toast. Returns { update({title, body, link, kind}), close() }. */
export function toast({ title, body = '', link = null, kind = '', timeout = 0 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast enter';
  el.setAttribute('role', kind === 'fail' ? 'alert' : 'status');
  toastRoot().appendChild(el);
  let timer = 0;
  const api = {
    update(o) {
      Object.assign(state, o);
      render();
      return api;
    },
    close() {
      clearTimeout(timer);
      el.classList.add('enter');
      setTimeout(() => el.remove(), 250);
    },
    autoClose(ms) {
      clearTimeout(timer);
      timer = setTimeout(api.close, ms);
      return api;
    },
  };
  const state = { title, body, link, kind };
  function render() {
    el.className = `toast ${state.kind || ''}`;
    el.innerHTML = `<div class="t-row"><span class="t-title">${esc(state.title)}</span><button class="t-x" type="button" aria-label="Dismiss"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div>
      ${state.body ? `<div class="t-body">${esc(state.body)}</div>` : ''}
      ${state.link ? `<a href="${esc(state.link.href)}" target="_blank" rel="noopener">${esc(state.link.text)}</a>` : ''}`;
    el.querySelector('.t-x').onclick = api.close;
  }
  render();
  el.classList.add('enter');
  requestAnimationFrame(() => el.classList.remove('enter'));
  if (timeout) api.autoClose(timeout);
  return api;
}

/**
 * Toast that follows a transaction: Waiting for <wallet>, Sending, Confirmed with a
 * Solscan link, or Failed: <reason>. Returns { step(name, sig), fail(err), done(sig, text) }.
 */
export function txToast(walletName, what) {
  const t = toast({ title: 'Checking the transaction', body: what });
  return {
    step(name, sig) {
      if (name === 'check') t.update({ title: 'Checking the transaction' });
      if (name === 'wallet') t.update({ title: `Waiting for ${walletName}` });
      if (name === 'sending') t.update({ title: 'Sending', link: sig ? { href: txUrl(sig), text: 'View on Solscan' } : null });
      if (name === 'confirmed') t.update({ title: 'Confirmed', kind: 'ok', link: { href: txUrl(sig), text: 'View on Solscan' } }).autoClose(12000);
    },
    fail(err) {
      if (err?.cancelled) {
        t.update({ title: 'Cancelled in the wallet', kind: '' }).autoClose(4000);
        return;
      }
      t.update({ title: `Failed: ${err?.message || 'unknown error'}`, kind: 'fail', link: err?.signature ? { href: txUrl(err.signature), text: 'View on Solscan' } : null });
    },
    close: t.close,
  };
}

/* ---------- modal with focus trap ---------- */
let openCount = 0;
/**
 * Opens a modal. `render(box, close)` fills the dialog box. Returns close().
 * Escape and a click on the backdrop close it (unless `locked`).
 */
export function modal({ label, render, locked = false, onClose } = {}) {
  const prev = document.activeElement;
  const back = document.createElement('div');
  back.className = 'modal-back';
  const box = document.createElement('div');
  box.className = 'modal';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  if (label) box.setAttribute('aria-label', label);
  back.appendChild(box);
  document.body.appendChild(back);
  openCount++;
  document.documentElement.style.overflow = 'hidden';
  let closed = false;
  const close = (v) => {
    if (closed) return;
    closed = true;
    back.remove();
    document.removeEventListener('keydown', onKey, true);
    if (--openCount <= 0) document.documentElement.style.overflow = '';
    prev?.focus?.();
    onClose?.(v);
  };
  const focusables = () => $$('a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])', box);
  function onKey(e) {
    if (e.key === 'Escape' && !locked) {
      e.stopPropagation();
      close();
    }
    if (e.key === 'Tab') {
      const f = focusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', (e) => { if (e.target === back && !locked) close(); });
  render(box, close);
  (box.querySelector('[autofocus]') || focusables()[0] || box).focus?.();
  return close;
}

/** Dropdown anchored under a button. `render(menu, close)`. Closes on outside click and Escape. */
export function dropdown(anchor, render, { align = 'left' } = {}) {
  const m = document.createElement('div');
  m.className = 'menu';
  document.body.appendChild(m);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    m.style.top = `${r.bottom + 6 + scrollY}px`;
    if (align === 'right') m.style.left = `${Math.max(8, r.right - m.offsetWidth + scrollX)}px`;
    else m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8) + scrollX)}px`;
  };
  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    m.remove();
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', key, true);
    anchor.setAttribute('aria-expanded', 'false');
  };
  const outside = (e) => { if (!m.contains(e.target) && !anchor.contains(e.target)) close(); };
  const key = (e) => { if (e.key === 'Escape') { close(); anchor.focus(); } };
  document.addEventListener('mousedown', outside, true);
  document.addEventListener('keydown', key, true);
  anchor.setAttribute('aria-expanded', 'true');
  render(m, close);
  place();
  return close;
}

/** Copies text, returns true on success. */
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Skeleton block of a given size. */
export const skel = (w = '100%', h = 14) => `<span class="skel" style="width:${w};height:${h}px"></span>`;

/**
 * Static pages say "3:00 PM ET" plus the exercise window, whose length the admin sets on chain
 * (1800 to 7200 s). The HTML carries the live value at build time; this rewrites
 * [data-win-len] ("30 minutes") and [data-win-end] ("3:30 PM ET") from the Config account.
 */
export function fillWindow(cfg) {
  const s = Number(cfg?.exerciseWindowS);
  if (!Number.isFinite(s) || s <= 0) return;
  const m = Math.round(s / 60);
  const len = m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} minute${m === 1 ? '' : 's'}`;
  const end = 15 * 60 + m;
  const h = Math.floor(end / 60), mm = end % 60;
  const endTxt = `${h > 12 ? h - 12 : h}:${String(mm).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'} ET`;
  $$('[data-win-len]').forEach((el) => (el.textContent = len));
  $$('[data-win-end]').forEach((el) => (el.textContent = endTxt));
}
