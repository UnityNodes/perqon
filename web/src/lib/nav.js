// Top-bar menus: open on hover (mouse) or press (touch and keyboard), close on Escape, a click
// elsewhere, or when focus leaves. One menu is open at a time.
const CLOSE_DELAY = 140;

export function mountNav() {
  const groups = [...document.querySelectorAll('.nav-grp[data-menu]')];
  if (!groups.length) return;
  const timers = new WeakMap();

  const set = (g, open) => {
    clearTimeout(timers.get(g));
    g.toggleAttribute('data-open', open);
    g.querySelector('.nav-btn').setAttribute('aria-expanded', String(open));
  };
  const closeAll = (except) => groups.forEach((g) => g !== except && set(g, false));

  for (const g of groups) {
    const btn = g.querySelector('.nav-btn');
    btn.addEventListener('click', () => {
      const open = !g.hasAttribute('data-open');
      closeAll(g);
      set(g, open);
    });
    g.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      closeAll(g);
      set(g, true);
    });
    g.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      timers.set(g, setTimeout(() => set(g, false), CLOSE_DELAY));
    });
    g.addEventListener('focusout', (e) => {
      if (!g.contains(e.relatedTarget)) set(g, false);
    });
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && g.hasAttribute('data-open')) {
        set(g, false);
        btn.focus();
      }
      if (e.key === 'ArrowDown' && document.activeElement === btn) {
        set(g, true);
        g.querySelector('.mega a')?.focus();
        e.preventDefault();
      }
    });
  }
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest?.('.nav-grp')) closeAll();
  });
}
