// Light / dark theme with an animated day-night switch. The initial theme is set by a tiny inline
// script in each page's <head> (no flash); this module renders the switch and notifies listeners.
const KEY = 'vita.theme';
const listeners = new Set();

export const theme = () => document.documentElement.dataset.theme || 'light';
export function onTheme(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function setTheme(t) {
  const root = document.documentElement;
  root.classList.add('theme-anim');
  root.dataset.theme = t;
  try { localStorage.setItem(KEY, t); } catch {}
  document.querySelectorAll('.daynight').forEach((b) => { b.setAttribute('aria-checked', String(t === 'dark')); b.setAttribute('aria-label', t === 'dark' ? 'Switch to day' : 'Switch to night'); });
  listeners.forEach((f) => f(t));
  clearTimeout(setTheme._t);
  setTheme._t = setTimeout(() => root.classList.remove('theme-anim'), 900);
}

const STARS = [[18, 9, 1.1], [27, 16, 0.8], [12, 19, 0.7], [33, 8, 0.6], [23, 24, 0.6], [36, 21, 0.9]];
export function switchHTML() {
  const t = theme();
  return `<button type="button" class="daynight" role="switch" aria-checked="${t === 'dark'}" aria-label="${t === 'dark' ? 'Switch to day' : 'Switch to night'}">
    <span class="dn-sky"></span>
    <svg class="dn-stars" viewBox="0 0 56 30" aria-hidden="true">${STARS.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('')}</svg>
    <svg class="dn-clouds" viewBox="0 0 56 30" aria-hidden="true"><ellipse cx="40" cy="22" rx="9" ry="4.5"/><ellipse cx="47" cy="20" rx="6" ry="4"/><ellipse cx="34" cy="24" rx="6" ry="3.4"/></svg>
    <span class="dn-orb"><span class="dn-shade"></span><i></i><i></i><i></i></span>
  </button>`;
}

export function mountSwitch(container) {
  if (!container) return;
  container.insertAdjacentHTML('beforeend', switchHTML());
  const b = container.querySelector('.daynight:last-of-type');
  b.addEventListener('click', () => setTheme(theme() === 'dark' ? 'light' : 'dark'));
}

// follow the OS while the user has not chosen explicitly
try {
  const mq = matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener?.('change', (e) => { let saved = null; try { saved = localStorage.getItem(KEY); } catch {} if (!saved) setTheme(e.matches ? 'dark' : 'light'); });
} catch {}

/** Inline <head> snippet (kept here for reference; pasted into each HTML page). */
export const HEAD_SNIPPET = "<script>(function(){try{var t=localStorage.getItem('vita.theme');if(!t)t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='light'}})()</script>";
