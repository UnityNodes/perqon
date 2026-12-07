import { esc } from './format.js';

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function loadConfig(kind) {
  try {
    const r = await fetch('/demo/video.json', { cache: 'no-cache' });
    if (!r.ok) return null;
    const j = await r.json();
    return j[kind] || null;
  } catch {
    return null;
  }
}

function renderPlayer(cfg, stage, bar) {
  if (cfg?.src) {
    stage.innerHTML = `<video controls preload="metadata" playsinline ${cfg.poster ? `poster="${esc(cfg.poster)}"` : ''} src="${esc(cfg.src)}"></video>`;
    bar.innerHTML = `<a class="btn btn-secondary btn-sm" href="${esc(cfg.src)}" download>Download the mp4</a><a class="btn btn-primary btn-sm" href="/perpetual">Open the app</a><span class="time" id="clock">0:00${cfg.duration ? ` / ${clock(cfg.duration)}` : ''}</span>`;
    return stage.querySelector('video');
  }
  stage.innerHTML = `<div class="vid-empty"><strong>The recording is not published yet</strong><span>The chapters on the right list what it will show. The live app and the desk page work without it.</span></div>`;
  bar.innerHTML = `${cfg?.external ? `<a class="btn btn-secondary btn-sm" href="${esc(cfg.external)}" target="_blank" rel="noopener noreferrer">Watch on the video host</a>` : ''}<a class="btn btn-primary btn-sm" href="/perpetual">Open the app</a>`;
  return null;
}

function renderChapters(cfg, list, meta, video) {
  const chapters = cfg?.chapters || [];
  const timed = video && chapters.length && chapters.every((c) => Number.isFinite(c.t));
  meta.textContent = `${chapters.length}${cfg?.duration ? ` - ${clock(cfg.duration)}` : ''}`;
  list.innerHTML = chapters
    .map((c, i) => {
      const body = `<span class="tc">${timed ? clock(c.t) : String(i + 1).padStart(2, '0')}</span><span><b>${esc(c.title)}</b><small>${esc(c.note || '')}</small></span>`;
      return timed ? `<li data-i="${i}"><button type="button">${body}</button></li>` : `<li><div>${body}</div></li>`;
    })
    .join('');
  if (!timed) return;
  const rows = [...list.children];
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    video.currentTime = chapters[Number(li.dataset.i)].t;
    video.play().catch(() => {});
  });
  video.addEventListener('timeupdate', () => {
    let on = 0;
    chapters.forEach((c, i) => {
      if (video.currentTime >= c.t) on = i;
    });
    rows.forEach((r, i) => r.classList.toggle('on', i === on));
    const k = document.getElementById('clock');
    if (k) k.textContent = `${clock(video.currentTime)}${cfg.duration ? ` / ${clock(cfg.duration)}` : ''}`;
  });
}

export async function mountVideoPage(kind) {
  const cfg = await loadConfig(kind);
  const video = renderPlayer(cfg, document.getElementById('stage'), document.getElementById('bar'));
  renderChapters(cfg, document.getElementById('chapters'), document.getElementById('chapMeta'), video);
  const dur = document.getElementById('dur');
  if (dur && cfg?.duration) {
    const d = Math.round(cfg.duration);
    dur.textContent = d < 60 ? `in ${d} seconds` : `in ${Math.floor(d / 60)} min ${d % 60} s`;
  }
}
