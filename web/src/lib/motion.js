// Sliding thumb under the pressed button of every .seg (positions go to CSS variables; see motion.css),
// and a colour flash for live numbers.
const PRESSED = "button[aria-pressed='true'], button[aria-checked='true']";
let queued = false;

function place(seg) {
  if (seg.querySelector(':scope > .thumb')) return;
  const on = seg.querySelector(PRESSED);
  if (!on || !on.offsetWidth) {
    seg.removeAttribute('data-thumb');
    return;
  }
  const x = `${on.offsetLeft}px`;
  const w = `${on.offsetWidth}px`;
  if (seg.style.getPropertyValue('--thumb-x') !== x) seg.style.setProperty('--thumb-x', x);
  if (seg.style.getPropertyValue('--thumb-w') !== w) seg.style.setProperty('--thumb-w', w);
  if (!seg.dataset.thumb) {
    seg.dataset.thumb = 'set';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (seg.dataset.thumb === 'set') seg.dataset.thumb = 'ready';
    }));
  }
}

function run() {
  queued = false;
  document.querySelectorAll('.seg').forEach(place);
}

function schedule() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(run);
}

new MutationObserver(schedule).observe(document.body, {
  subtree: true,
  childList: true,
  attributes: true,
  attributeFilter: ['aria-pressed', 'aria-checked', 'hidden', 'class'],
});
window.addEventListener('resize', schedule);
document.fonts?.ready.then(schedule);
schedule();

/** Flashes an element green (dir > 0) or red (dir < 0) and lets it settle back. */
export function flash(el, dir) {
  if (!el || !dir) return;
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth;
  el.classList.add(dir > 0 ? 'flash-up' : 'flash-down');
}
