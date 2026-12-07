// Live tab icon: the Perqon mark fades in on load, a dot shows the market session
// (open / extended / closed), and a bar at the bottom runs down while a firm quote is live.
const S = 64;
const COLORS = { open: '#2f9e6b', extended: '#f08a24', closed: '#8a8aa0' };
let ctx, link, img, st = { a: 1, session: null, ring: null };

function ensure() {
  if (ctx) return true;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  ctx = c.getContext('2d');
  if (!ctx) return false;
  document.querySelectorAll('link[rel~="icon"]').forEach((l) => l.remove());
  link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/png';
  document.head.appendChild(link);
  return true;
}

function render() {
  if (!ensure() || !img || !img.complete) return;
  const g = ctx;
  g.clearRect(0, 0, S, S);
  g.globalAlpha = st.a;
  const k = 0.86 + 0.14 * st.a;
  const w = S * k, h = S * k;
  g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
  g.globalAlpha = 1;
  if (st.session) {
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(S - 10, 10, 9, 0, Math.PI * 2); g.fill();
    g.fillStyle = COLORS[st.session] || COLORS.closed; g.beginPath(); g.arc(S - 10, 10, 6.5, 0, Math.PI * 2); g.fill();
  }
  if (st.ring != null) {
    g.fillStyle = 'rgba(20,20,30,.25)'; g.fillRect(4, S - 6, S - 8, 5);
    g.fillStyle = st.ring > 8 / 45 ? '#7432e6' : '#f08a24';
    g.fillRect(4, S - 6, (S - 8) * Math.max(0, Math.min(1, st.ring)), 5);
  }
  link.href = g.canvas.toDataURL('image/png');
}

export function initFavicon() {
  if (!ensure()) return;
  img = new Image();
  img.src = '/logo-128.png';
  img.onload = () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { st.a = 1; render(); return; }
    const t0 = performance.now(), D = 700;
    st.a = 0;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / D);
      st.a = 1 - Math.pow(1 - k, 3);
      render();
      if (k < 1) setTimeout(() => requestAnimationFrame(step), 40);
    };
    requestAnimationFrame(step);
  };
}
export function setFaviconSession(session) { if (st.session !== session) { st.session = session; render(); } }
export function setFaviconRing(frac) { const v = frac == null ? null : Math.round(frac * 45) / 45; if (st.ring !== v) { st.ring = v; render(); } }
