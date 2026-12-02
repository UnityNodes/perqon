// Live tab icon, ported from Vita: the kink mark, a dot for the market session, and a bar
// along the bottom that runs down while a firm quote is live.
const S = 64;
const COLORS = { open: '#7fd8a6', extended: '#f3c4c8', closed: '#8fa39a' };
let ctx, link;
const st = { session: null, ring: null };

function ensure() {
  if (ctx) return true;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  ctx = c.getContext('2d');
  if (!ctx) return false;
  link = document.querySelector('link[rel~="icon"]') || document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/png';
  if (!link.parentNode) document.head.appendChild(link);
  return true;
}

function render() {
  if (!ensure()) return;
  const g = ctx;
  g.clearRect(0, 0, S, S);
  const k = S / 28;
  g.save();
  g.scale(k, k);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.fillStyle = '#04120d';
  g.strokeStyle = '#f6ece6';
  g.lineWidth = 2.2;
  g.beginPath();
  g.roundRect(2, 2, 24, 24, 7);
  g.fill();
  g.stroke();
  g.strokeStyle = '#f3c4c8';
  g.lineWidth = 2.6;
  g.beginPath();
  g.moveTo(7, 18.5);
  g.lineTo(13.5, 18.5);
  g.lineTo(21, 9.5);
  g.stroke();
  g.lineWidth = 2;
  g.fillStyle = '#04120d';
  g.beginPath();
  g.arc(13.5, 18.5, 2.4, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.restore();
  if (st.session) {
    g.fillStyle = '#04120d';
    g.beginPath();
    g.arc(S - 11, 11, 10, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = COLORS[st.session] || COLORS.closed;
    g.beginPath();
    g.arc(S - 11, 11, 7, 0, Math.PI * 2);
    g.fill();
  }
  if (st.ring != null) {
    g.fillStyle = '#13291f';
    g.fillRect(4, S - 7, S - 8, 6);
    g.fillStyle = '#f6ece6';
    g.fillRect(4, S - 7, (S - 8) * Math.max(0, Math.min(1, st.ring)), 6);
  }
  link.href = g.canvas.toDataURL('image/png');
}

export function setFaviconSession(session) {
  if (st.session !== session) {
    st.session = session;
    render();
  }
}

/** frac in 0..1 while a quote is live, null to hide the bar. */
export function setFaviconRing(frac) {
  const v = frac == null ? null : Math.round(frac * 45) / 45;
  if (st.ring !== v) {
    st.ring = v;
    render();
  }
}
