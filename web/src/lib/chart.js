// Candlestick chart on TradingView Lightweight Charts (Apache-2.0; the TradingView
// attribution logo stays on). Ported from gno-stocks deskchart.js: timeframes, static
// price lines (strike, breakeven, entry, liquidation), draggable lines (TP/SL) with pointer
// and keyboard, and a tinted band (the weekend ±5% corridor on perps).
import { createChart, CandlestickSeries } from 'lightweight-charts';
import { api } from './api.js';
import { loop } from './ui.js';
import { onTheme } from './theme.js';

export const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];
const TF_S = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const BARS = 300;

const V = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const ET = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const ETD = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', day: 'numeric', month: 'short' });
const ETH = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtP = (p) => '$' + p.toFixed(2);

/**
 * el: container. opts: { symbol, tf, tfEl (container for timeframe buttons), statusEl }
 * Returns { setSymbol, setTf, setLines, setDraggable, setBand, refresh, destroy }.
 */
export function mountChart(el, opts = {}) {
  let symbol = opts.symbol || null;
  let tf = opts.tf || '1h';
  let data = [];
  let timer = 0;
  el.classList.add('chart-box');
  const canvas = document.createElement('div');
  canvas.className = 'chart-canvas';
  el.appendChild(canvas);
  const status = document.createElement('p');
  status.className = 'chart-status meta';
  status.hidden = true;
  el.appendChild(status);

  const chart = createChart(canvas, {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: V('--meta'), fontFamily: 'Geist Mono, ui-monospace, monospace', fontSize: 12, attributionLogo: true },
    grid: { vertLines: { visible: false }, horzLines: { color: V('--rule') } },
    crosshair: { mode: 0, vertLine: { color: V('--meta'), labelBackgroundColor: V('--raised') }, horzLine: { color: V('--meta'), labelBackgroundColor: V('--raised') } },
    rightPriceScale: { borderColor: V('--rule'), scaleMargins: { top: 0.12, bottom: 0.1 } },
    timeScale: { borderColor: V('--rule'), timeVisible: true, secondsVisible: false, rightOffset: 4 },
    localization: { priceFormatter: (p) => p.toFixed(2), timeFormatter: (ts) => ET.format(new Date(ts * 1000)) + ' ET' },
  });
  chart.applyOptions({ timeScale: { tickMarkFormatter: (ts, type) => (type < 3 ? ETD : ETH).format(new Date(ts * 1000)) } });
  // candle bodies at 0.85 opacity (docs/02_ДИЗАЙН.md §2)
  const alpha = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  const series = chart.addSeries(CandlestickSeries, {
    upColor: alpha(V('--pos'), 0.85),
    downColor: alpha(V('--neg'), 0.85),
    wickUpColor: V('--pos'),
    wickDownColor: V('--neg'),
    borderVisible: false,
    priceLineColor: V('--muted'),
    priceLineStyle: 2,
  });

  /* timeframe switch */
  const tfEl = opts.tfEl;
  function renderTf() {
    if (!tfEl) return;
    tfEl.innerHTML = TIMEFRAMES.map((k) => `<button type="button" data-tf="${k}" aria-pressed="${k === tf}">${k}</button>`).join('');
  }
  tfEl?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tf]');
    if (b) api_.setTf(b.dataset.tf);
  });

  function showStatus(text) {
    status.textContent = text || '';
    status.hidden = !text;
  }

  async function load(fit) {
    clearTimeout(timer);
    if (!symbol) return;
    const to = Math.floor(Date.now() / 1000);
    const from = to - TF_S[tf] * BARS;
    if (fit) canvas.classList.add('swap');
    try {
      const rows = await api.candles({ symbol, tf, from, to });
      data = rows.sort((a, b) => a.time - b.time);
      series.setData(data);
      if (fit) chart.timeScale().fitContent();
      showStatus(data.length ? '' : 'No candles for this timeframe yet.');
      if (fit && data.length) {
        canvas.classList.remove('reveal');
        void canvas.offsetWidth;
        canvas.classList.add('reveal');
      }
    } catch {
      if (!data.length) showStatus("Chart unavailable: can't reach the desk right now.");
    }
    canvas.classList.remove('swap');
    timer = setTimeout(() => load(false), Math.max(15000, Math.min(TF_S[tf] * 1000, 60000)));
  }

  /* static lines */
  let lines = [];
  let lastList = [];
  function setLines(list) {
    lastList = list || [];
    lines.forEach((l) => { try { series.removePriceLine(l); } catch {} });
    lines = (list || [])
      .filter((l) => l && l.price > 0 && isFinite(l.price))
      .map((l) => series.createPriceLine({ price: l.price, color: l.color || V('--muted'), lineWidth: 1, lineStyle: l.style ?? 2, axisLabelVisible: true, title: l.title || '' }));
  }

  /* day/night: recolour axes, grid, candles and the static lines */
  const offTheme = onTheme(() => requestAnimationFrame(() => {
    chart.applyOptions({
      layout: { textColor: V('--meta') },
      grid: { horzLines: { color: V('--rule') } },
      crosshair: { vertLine: { color: V('--meta'), labelBackgroundColor: V('--raised') }, horzLine: { color: V('--meta'), labelBackgroundColor: V('--raised') } },
      rightPriceScale: { borderColor: V('--rule') },
      timeScale: { borderColor: V('--rule') },
    });
    series.applyOptions({ upColor: alpha(V('--pos'), 0.85), downColor: alpha(V('--neg'), 0.85), wickUpColor: V('--pos'), wickDownColor: V('--neg'), priceLineColor: V('--muted') });
    setLines(lastList);
  }));

  /* overlay for draggable handles and the band */
  const overlay = document.createElement('div');
  overlay.className = 'chart-overlay';
  el.appendChild(overlay);
  let drags = [];
  let band = null;
  let commit = null;
  const bandEl = document.createElement('div');
  bandEl.className = 'chart-band';
  bandEl.hidden = true;
  overlay.appendChild(bandEl);

  function place() {
    for (const d of drags) {
      if (d.dragging) continue;
      const y = series.priceToCoordinate(d.price);
      if (y == null) { d.el.hidden = true; continue; }
      d.el.hidden = false;
      d.el.style.transform = `translateY(${y}px) translateY(-50%)`;
    }
    if (band) {
      const a = series.priceToCoordinate(band.hi), b = series.priceToCoordinate(band.lo);
      if (a == null || b == null) bandEl.hidden = true;
      else {
        bandEl.hidden = false;
        bandEl.style.transform = `translateY(${Math.min(a, b)}px)`;
        bandEl.style.height = `${Math.abs(b - a)}px`;
      }
    }
    return drags.length > 0 || !!band;
  }
  let stopLoop = null;
  const ensureLoop = () => {
    if (!stopLoop) stopLoop = loop(() => { const go = place(); if (!go) stopLoop = null; return go; });
  };

  function bindDrag(d) {
    const moveTo = (clientY) => {
      const r = canvas.getBoundingClientRect();
      const y = Math.max(0, Math.min(r.height, clientY - r.top));
      const p = series.coordinateToPrice(y);
      if (p == null || p <= 0) return;
      d.price = p;
      d.line.applyOptions({ price: p });
      d.el.querySelector('.v').textContent = fmtP(p);
      d.el.style.transform = `translateY(${y}px) translateY(-50%)`;
    };
    d.el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      d.dragging = true;
      d.el.setPointerCapture?.(e.pointerId);
      const mv = (ev) => moveTo(ev.clientY);
      const up = () => {
        d.dragging = false;
        d.el.removeEventListener('pointermove', mv);
        d.el.removeEventListener('pointerup', up);
        d.el.removeEventListener('pointercancel', up);
        commit?.(d.id, d.price);
      };
      d.el.addEventListener('pointermove', mv);
      d.el.addEventListener('pointerup', up);
      d.el.addEventListener('pointercancel', up);
    });
    // keyboard: arrows move by 0.1% (Shift 1%), Enter commits
    d.el.addEventListener('keydown', (e) => {
      const step = d.price * (e.shiftKey ? 0.01 : 0.001);
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        d.price = Math.max(0.01, d.price + (e.key === 'ArrowUp' ? step : -step));
        d.line.applyOptions({ price: d.price });
        d.el.querySelector('.v').textContent = fmtP(d.price);
      }
      if (e.key === 'Enter') commit?.(d.id, d.price);
    });
  }

  /** items: [{ id, price, color, label }]; onCommit(id, price) after a drag or Enter. */
  function setDraggable(items, onCommit) {
    if (onCommit) commit = onCommit;
    const ids = new Set((items || []).map((i) => i.id));
    drags = drags.filter((d) => {
      if (ids.has(d.id)) return true;
      d.el.remove();
      try { series.removePriceLine(d.line); } catch {}
      return false;
    });
    for (const it of items || []) {
      let d = drags.find((x) => x.id === it.id);
      if (!d) {
        const h = document.createElement('button');
        h.type = 'button';
        h.className = 'chart-handle';
        h.innerHTML = `<span class="l"></span><span class="v num"></span>`;
        overlay.appendChild(h);
        const line = series.createPriceLine({ price: it.price, color: it.color, lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: it.label });
        d = { id: it.id, el: h, line, price: it.price, dragging: false };
        bindDrag(d);
        drags.push(d);
      }
      if (!d.dragging) {
        d.price = it.price;
        d.line.applyOptions({ price: it.price, color: it.color, title: it.label });
      }
      d.el.style.setProperty('--c', it.color);
      d.el.querySelector('.l').textContent = it.label;
      d.el.querySelector('.v').textContent = fmtP(d.price);
      d.el.setAttribute('aria-label', `${it.label} ${fmtP(d.price)}. Drag or use the arrow keys, Enter to confirm.`);
    }
    if (drags.length) ensureLoop();
  }

  /** Tinted horizontal band between two prices, or null to hide. */
  function setBand(b) {
    band = b && b.lo > 0 && b.hi > b.lo ? b : null;
    bandEl.hidden = !band;
    if (band) ensureLoop();
  }

  const api_ = {
    setSymbol(s) {
      if (s === symbol) return;
      symbol = s;
      data = [];
      series.setData([]);
      load(true);
    },
    setTf(k) {
      if (!TF_S[k] || k === tf) return;
      tf = k;
      renderTf();
      load(true);
    },
    setLines,
    setDraggable,
    setBand,
    refresh: () => load(false),
    get last() { return data[data.length - 1] || null; },
    destroy() {
      offTheme();
      clearTimeout(timer);
      stopLoop?.();
      chart.remove();
      el.innerHTML = '';
    },
  };
  renderTf();
  if (symbol) load(true);
  return api_;
}
