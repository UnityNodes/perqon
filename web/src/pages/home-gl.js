// The dotted pictures behind the landing, ported from the first Vita (b20-options-desk/vita-src/web/index.html).
// The mark from /logo.png and five section pictures are painted on hidden canvases, sampled on a hex
// grid into points, and the points morph from one picture to the next in step with the scroll.
// Driven by the shared loop window.CB from home.js; draws nothing if WebGL is unavailable.
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const CB = window.CB;
const canvas = document.getElementById('gl');
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
} catch {
  renderer = null;
}

if (CB && renderer && renderer.getContext()) {
  const mobile = matchMedia('(max-width:900px)').matches;
  const N = mobile ? 8000 : 28000;
  const LOGOCOL = new Float32Array(N * 3).fill(0.6);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50);
  camera.position.set(0, 0, 7);

  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const set = (P, i, x, y, z) => { P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z; };

  /* dots on an even hex grid inside the picture, all the same size, coloured from the picture */
  function gridPts(d, w, h, sc) {
    let n = 0;
    for (let k = 3; k < d.length; k += 4) if (d[k] > 150) n++;
    const P = new Float32Array(N * 3), C = new Float32Array(N * 3);
    if (!n) return { P, C, sp: 0.03 };
    const step = Math.max(1, Math.sqrt(n / (N * 0.9) / 0.866)), pts = [];
    for (let r = 0, y = 0; y < h; r++, y = r * step * 0.866)
      for (let x = (r % 2) * step * 0.5; x < w; x += step) {
        const k = (Math.min(h - 1, Math.round(y)) * w + Math.min(w - 1, Math.round(x))) * 4;
        if (d[k + 3] > 150) pts.push(x, y, k);
      }
    const m = pts.length / 3;
    for (let i = 0; i < N; i++) {
      const j = (i < m ? i : Math.floor(rnd() * m)) * 3, k = pts[j + 2];
      set(P, i, (pts[j] - w / 2) * sc, (h / 2 - pts[j + 1]) * sc, 0);
      C[i * 3] = d[k] / 255; C[i * 3 + 1] = d[k + 1] / 255; C[i * 3 + 2] = d[k + 2] / 255;
    }
    return { P, C, sp: step * sc };
  }

  /* fallback when the logo image can't be decoded: a rounded square outline */
  function ring() {
    const c = document.createElement('canvas'); c.width = c.height = 400;
    const x = c.getContext('2d');
    x.strokeStyle = '#6470ee'; x.lineWidth = 60; x.beginPath(); x.roundRect(40, 40, 320, 320, 90); x.stroke();
    return gridPts(x.getImageData(0, 0, 400, 400).data, 400, 400, 2.7 / 400);
  }
  async function phoenix() {
    const im = new Image();
    im.src = '/logo.png';
    try { await im.decode(); } catch { return ring(); }
    const W = 520, H = Math.round((520 * im.height) / im.width);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d'); x.drawImage(im, 0, 0, W, H);
    const g = gridPts(x.getImageData(0, 0, W, H).data, W, H, 2.9 / H);
    LOGOCOL.set(g.C);
    return g;
  }

  /* section pictures in the same technique: bold silhouettes in the mark's gradient with lilac details */
  function paint(w, h, draw, size) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.lineCap = 'round'; x.lineJoin = 'round';
    const fire = x.createLinearGradient(0, 0, w * 0.35, h);
    fire.addColorStop(0, '#8f5cff'); fire.addColorStop(0.4, '#3aa6ea'); fire.addColorStop(0.75, '#25c98f'); fire.addColorStop(1, '#a4e24a');
    draw(x, w, h, fire, '#a58bff');
    return gridPts(x.getImageData(0, 0, w, h).data, w, h, size / w);
  }
  // Earn: the premium coin
  const coinPic = () => paint(520, 520, (x, w, h, fire, blue) => {
    x.fillStyle = fire; x.beginPath(); x.arc(260, 260, 236, 0, 6.2832); x.fill();
    x.globalCompositeOperation = 'destination-out';
    x.lineWidth = 12; x.beginPath(); x.arc(260, 260, 196, 0, 6.2832); x.stroke();
    x.font = '700 300px Switzer, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('$', 260, 276);
    x.globalCompositeOperation = 'source-over';
    x.strokeStyle = blue; x.lineWidth = 9;
    for (let i = 0; i < 48; i++) { const a = (i / 48) * 6.2832; x.beginPath(); x.moveTo(260 + Math.cos(a) * 246, 260 + Math.sin(a) * 246); x.lineTo(260 + Math.cos(a) * 256, 260 + Math.sin(a) * 256); x.stroke(); }
  }, 2.3);
  // Options: rising bars with an arrow
  const payoffPic = () => paint(560, 480, (x, w, h, fire, blue) => {
    x.fillStyle = blue;
    [[40, 110], [170, 170], [300, 240], [430, 320]].forEach(([bx, hh]) => { x.beginPath(); x.roundRect(bx, 460 - hh, 92, hh, 14); x.fill(); });
    x.strokeStyle = fire; x.lineWidth = 38; x.beginPath(); x.moveTo(44, 236); x.lineTo(182, 156); x.lineTo(292, 196); x.lineTo(462, 62); x.stroke();
    x.fillStyle = fire; x.beginPath(); x.moveTo(536, 6); x.lineTo(420, 26); x.lineTo(518, 122); x.closePath(); x.fill();
  }, 2.4);
  // Time: a watch face at 3:00 with the half hour after it marked as the exercise window
  const clockPic = () => paint(680, 680, (x, w, h, fire, blue) => {
    const c = 340, T = 6.2832, at = (a, r) => [c + Math.cos(a) * r, c + Math.sin(a) * r];
    const hand = (a, len, tail, w0, w1) => { x.save(); x.translate(c, c); x.rotate(a); x.beginPath(); x.moveTo(-tail, -w0 * 0.7); x.lineTo(len, -w1); x.arc(len, 0, w1, -T / 4, T / 4); x.lineTo(-tail, w0 * 0.7); x.arc(-tail, 0, w0 * 0.7, T / 4, (T * 3) / 4); x.closePath(); x.fill(); x.restore(); };
    x.strokeStyle = fire; x.lineWidth = 40; x.beginPath(); x.arc(c, c, 316, 0, T); x.stroke();
    x.strokeStyle = blue; x.lineWidth = 34; x.lineCap = 'butt'; x.beginPath(); x.arc(c, c, 232, -0.02, T / 24 + 0.02); x.stroke(); x.lineCap = 'round';
    x.strokeStyle = blue;
    for (let i = 2; i < 12; i++) { const a = (i / 12) * T, q = i % 3 === 0, [x0, y0] = at(a, q ? 200 : 224), [x1, y1] = at(a, 252); x.lineWidth = q ? 24 : 16; x.beginPath(); x.moveTo(x0, y0); x.lineTo(x1, y1); x.stroke(); }
    x.fillStyle = '#25c98f'; hand(-T / 4, 226, 50, 22, 9); x.fillStyle = '#8f5cff'; hand(0, 150, 44, 30, 14);
    x.fillStyle = blue; x.beginPath(); x.arc(c, c, 36, 0, T); x.fill();
    x.globalCompositeOperation = 'destination-out'; x.beginPath(); x.arc(c, c, 12, 0, T); x.fill(); x.globalCompositeOperation = 'source-over';
  }, 2.4);
  // On chain: collateral locked in its vault
  const lockPic = () => paint(460, 560, (x, w, h, fire, blue) => {
    x.strokeStyle = blue; x.lineWidth = 54; x.beginPath(); x.moveTo(120, 270); x.lineTo(120, 180); x.arc(230, 180, 110, Math.PI, 0); x.lineTo(340, 270); x.stroke();
    x.fillStyle = fire; x.beginPath(); x.roundRect(40, 250, 380, 290, 44); x.fill();
    x.globalCompositeOperation = 'destination-out'; x.beginPath(); x.arc(230, 365, 40, 0, 6.2832); x.fill(); x.fillRect(214, 375, 32, 92); x.globalCompositeOperation = 'source-over';
  }, 1.9);
  // Markets: rising candles
  const candlePic = () => paint(600, 460, (x, w, h, fire, blue) => {
    let p = 360;
    for (let c = 0; c < 7; c++) {
      const up = c !== 2 && c !== 5, cl = p + (up ? -(58 + ((c * 13) % 26)) : 40), top = Math.min(p, cl), bot = Math.max(p, cl), cx = 50 + c * 83;
      x.strokeStyle = up ? fire : blue; x.lineWidth = 12; x.beginPath(); x.moveTo(cx, top - 38); x.lineTo(cx, bot + 32); x.stroke();
      x.fillStyle = up ? fire : blue; x.beginPath(); x.roundRect(cx - 28, top, 56, Math.max(18, bot - top), 8); x.fill();
      p = cl;
    }
  }, 2.5);

  const PHX = await phoenix();
  const SH = [PHX, coinPic(), payoffPic(), clockPic(), lockPic(), candlePic(), PHX, PHX];
  const EXT = [1.45, 1.25, 1.75, 1.25, 1.2, 1.4, 1.45, 1.45];
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), ph = new Float32Array(N), wv = new Float32Array(N), rr = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const r = 3 + rnd() * 4, th = rnd() * 6.283, phi = Math.acos(2 * rnd() - 1);
    pos[i * 3] = r * Math.sin(phi) * Math.cos(th); pos[i * 3 + 1] = r * Math.cos(phi); pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(th) - 2;
    ph[i] = rnd() * 6.283; wv[i] = 0.35 + rnd() * 0.65;
    rr[i * 4] = rnd(); rr[i * 4 + 1] = rnd(); rr[i * 4 + 2] = rnd(); rr[i * 4 + 3] = rnd();
  }
  if (CB.RM) pos.set(SH[0].P);
  col.set(SH[0].C || LOGOCOL);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aR', new THREE.BufferAttribute(rr, 4));
  /* Every dot buzzes on its own small orbit at its own speed, a few strays wander off and come back,
     the pointer pushes dots aside, and the colours drift along the violet-to-green axis with a
     highlight sweeping across. All of it in the vertex shader, so the morph above stays cheap. */
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uPix: { value: renderer.getPixelRatio() }, uTime: { value: 0 }, uDark: { value: CB.dark ? 1 : 0 }, uDot: { value: 3 }, uAlpha: { value: 1 },
      uDrift: { value: 0.03 }, uMouse: { value: new THREE.Vector3() }, uMouseOn: { value: 0 },
    },
    vertexShader: `attribute vec3 aColor; attribute vec4 aR;
      uniform float uPix; uniform float uTime; uniform float uDark; uniform float uDot; uniform float uDrift; uniform vec3 uMouse; uniform float uMouseOn;
      varying vec3 vC; varying float vA;
      vec3 hue(vec3 c, float a){ vec3 k = vec3(.57735); return c * cos(a) + cross(k, c) * sin(a) + k * dot(k, c) * (1. - cos(a)); }
      void main(){
        float t = uTime;
        vec3 p = position;
        float R = uDrift * (.35 + aR.x * 1.5);
        p.x += R * sin(t * (.5 + aR.y * 1.7) + aR.z * 6.283 + p.y * 3.);
        p.y += R * cos(t * (.45 + aR.w * 1.6) + aR.x * 6.283 + p.x * 3.);
        p.z += R * 1.8 * sin(t * (.6 + aR.z * 1.3) + aR.y * 6.283);
        float stray = step(.94, aR.w);
        p += stray * vec3(sin(t * .21 + aR.x * 40.), cos(t * .17 + aR.y * 40.), sin(t * .13 + aR.z * 40.)) * (.18 + aR.y * .35) * (uDrift * 33.);
        vec2 dm = p.xy - uMouse.xy; float dd = length(dm);
        float push = uMouseOn * .22 * exp(-dd * dd * 14.);
        p.xy += dm / (dd + .02) * push; p.z += push * 1.2 * (aR.x - .3);
        vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = uDot * uPix * (7.0 / -mv.z) * (.62 + aR.z * .85) * (1. + .22 * sin(t * 1.7 + aR.w * 30.)) * (1. + stray * .25);
        vec3 c = hue(aColor, .5 * sin(t * .35 + position.x * 1.7 + position.y * 1.2));
        c += pow(.5 + .5 * sin(position.x * 2.4 + position.y * 1.5 - t * .9), 7.) * .35;
        vC = mix(c * vec3(.97,.92,.9), c * 1.08 + .05, uDark);
        vA = (.72 + .28 * sin(t * (1.3 + aR.y * 2.2) + aR.x * 40.)) * (1. - stray * .5);
      }`,
    fragmentShader: `varying vec3 vC; varying float vA; uniform float uAlpha; void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vC, smoothstep(0.5, 0.34, d) * uAlpha * vA); }`,
  });
  const group = new THREE.Group();
  group.add(new THREE.Points(geo, mat));

  /* far dust: sparse faint specks at several depths that drift up and sideways and shift a little
     with the pointer and the scroll, so the dark has depth behind the picture */
  const ND = mobile ? 420 : 900;
  const dgeo = new THREE.BufferGeometry();
  const dpos = new Float32Array(ND * 3), dr = new Float32Array(ND * 4);
  for (let i = 0; i < ND; i++) {
    dpos[i * 3] = (rnd() - 0.5) * 20; dpos[i * 3 + 1] = (rnd() - 0.5) * 12; dpos[i * 3 + 2] = -1 - rnd() * 7;
    dr[i * 4] = rnd(); dr[i * 4 + 1] = rnd(); dr[i * 4 + 2] = rnd(); dr[i * 4 + 3] = rnd();
  }
  dgeo.setAttribute('position', new THREE.BufferAttribute(dpos, 3));
  dgeo.setAttribute('aR', new THREE.BufferAttribute(dr, 4));
  const dmat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uPix: { value: renderer.getPixelRatio() }, uTime: { value: 0 }, uDark: { value: CB.dark ? 1 : 0 } },
    vertexShader: `attribute vec4 aR; uniform float uPix; uniform float uTime; uniform float uDark; varying vec3 vC; varying float vA;
      void main(){
        vec3 p = position;
        p.x += sin(uTime * .06 * (.4 + aR.x) + aR.y * 20.) * .7;
        p.y = mod(p.y + uTime * (.03 + aR.z * .07) + 6., 12.) - 6.;
        vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = uPix * (1.3 + aR.y * 2.3) * (7.0 / -mv.z);
        vec3 c = aR.w < .4 ? vec3(.56,.4,1.) : aR.w < .75 ? vec3(.3,.78,.95) : vec3(.3,.9,.66);
        vC = mix(c * .55, c, uDark);
        vA = (.16 + .5 * aR.y * aR.y) * (.6 + .4 * sin(uTime * (.6 + aR.x * 1.4) + aR.w * 30.)) * mix(.8, 1., uDark);
      }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vC, smoothstep(0.5, 0.2, d) * vA); }`,
  });
  const dust = new THREE.Points(dgeo, dmat);
  scene.add(dust);
  scene.add(group);

  let halfW = 4, halfH = 2.5;
  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    halfH = Math.tan(THREE.MathUtils.degToRad(20)) * camera.position.z;
    halfW = halfH * camera.aspect;
  }
  resize();
  addEventListener('resize', resize);
  canvas.classList.add('on');

  /* each picture is whole while its section is on screen and morphs into the next one in step with
     the scroll through the gap between sections, both ways */
  const stEls = [...document.querySelectorAll('[data-shape]')];
  let stops = [];
  function measure() {
    const y = scrollY;
    stops = stEls.map((el) => { const r = el.getBoundingClientRect(); return { c: r.top + y + r.height / 2, k: +el.dataset.shape, side: +el.dataset.side }; });
  }
  measure();
  addEventListener('resize', measure);
  setInterval(measure, 1200);
  function place(s) {
    const narrow = innerWidth < 900, k = s.k;
    const end = k === 6 || k === 7, low = narrow && k === 0; // on a phone the hero picture sits under the headline
    const fit = (end ? 0.6 : low ? 0.72 : k === 0 ? 1.22 : 1) * Math.min(1.15, (narrow ? halfW * 0.92 : halfW * 0.44) / EXT[k], halfH / 1.85);
    return { x: narrow ? 0 : s.side * halfW * 0.48, y: end ? halfH * 0.42 : low ? -halfH * 0.56 : k === 0 ? halfH * 0.16 : 0, s: fit, sp: SH[k].sp || 0.03, al: k === 7 ? 0 : 1 };
  }
  let ry = 0, rx = 0, last = 0, pulse = 0, born = 0, mouseOn = 0, agit = 0, lastY = scrollY;
  CB.hooks.push((t) => {
    const dt = last ? Math.min(50, t - last) : 16;
    last = t;
    if (!born) born = t;
    const f = dt / 16.667, time = t / 1000;
    const vc = scrollY + innerHeight / 2;
    let i = 0;
    while (i < stops.length - 2 && vc >= stops[i + 1].c) i++;
    const a = stops[i], b = stops[Math.min(i + 1, stops.length - 1)];
    if (!a || !b) return;
    let u = b.c > a.c ? (vc - a.c) / (b.c - a.c) : 0;
    u = Math.max(0, Math.min(1, (u - 0.26) / 0.48));
    const m = u * u * (3 - 2 * u);
    const pa = place(a), pb = place(b), SA = SH[a.k], SB = SH[b.k];
    if (CB.pulse) { pulse = 1; CB.pulse = 0; }
    pulse *= Math.pow(0.94, f);
    const coin = (a.k === 1 ? 1 - m : 0) + (b.k === 1 ? m : 0);
    const tY = CB.RM ? 0 : Math.sin(time * 0.25) * 0.12 + CB.mx * 0.14 + Math.sin(time * 0.55) * 0.5 * coin;
    const tX = CB.RM ? 0 : CB.my * 0.08;
    ry += (tY - ry) * 0.06 * f;
    rx += (tX - rx) * 0.06 * f;
    const gs = pa.s + (pb.s - pa.s) * m;
    group.position.set(pa.x + (pb.x - pa.x) * m, pa.y + (pb.y - pa.y) * m, 0);
    group.scale.setScalar(gs * (1 + pulse * 0.025));
    group.rotation.set(rx, ry, 0);
    mat.uniforms.uDot.value = Math.max(1.2, (pa.sp + (pb.sp - pa.sp) * m) * gs * (innerHeight / (2 * halfH)) * 0.86);
    mat.uniforms.uAlpha.value = pa.al + (pb.al - pa.al) * m;
    const PA = SA.P, PB = SB.P, CA = SA.C || LOGOCOL, CBc = SB.C || LOGOCOL;
    const sw = Math.sin(Math.PI * m) * 1.1, amp = CB.RM ? 0 : 0.0035;
    const e = Math.min(1, CB.RM ? 1 : (t - born < 1800 ? 0.05 : 0.3) * f);
    for (let n = 0; n < N; n++) {
      const i3 = n * 3, w = ph[n], q = sw * wv[n];
      const sa = w + m * 6.5;
      const x = PA[i3] + (PB[i3] - PA[i3]) * m + Math.cos(sa) * q + amp * Math.sin(time * 0.9 + w);
      const y = PA[i3 + 1] + (PB[i3 + 1] - PA[i3 + 1]) * m + Math.sin(sa) * q + amp * Math.cos(time * 0.7 + w * 1.3);
      const z = Math.sin(w * 2.3 + m * 4) * q * 1.5;
      pos[i3] += (x - pos[i3]) * e; pos[i3 + 1] += (y - pos[i3 + 1]) * e; pos[i3 + 2] += (z - pos[i3 + 2]) * e;
      col[i3] = CA[i3] + (CBc[i3] - CA[i3]) * m; col[i3 + 1] = CA[i3 + 1] + (CBc[i3 + 1] - CA[i3 + 1]) * m; col[i3 + 2] = CA[i3 + 2] + (CBc[i3 + 2] - CA[i3 + 2]) * m;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.aColor.needsUpdate = true;
    mat.uniforms.uTime.value = CB.RM ? 0 : time;
    mat.uniforms.uDark.value += ((CB.dark ? 1 : 0) - mat.uniforms.uDark.value) * 0.08;
    /* scrolling and presses shake the dots up; the pointer pushes them aside */
    agit += (Math.min(1, Math.abs(scrollY - lastY) * 0.02) - agit) * 0.08 * f;
    lastY = scrollY;
    mat.uniforms.uDrift.value = CB.RM ? 0 : 0.03 * (1 + agit * 1.6 + pulse * 2.2);
    mouseOn += ((!CB.RM && (CB.mx !== 0 || CB.my !== 0) ? 1 : 0) - mouseOn) * 0.05 * f;
    mat.uniforms.uMouse.value.set((CB.mx * 2 * halfW - group.position.x) / gs, (-CB.my * 2 * halfH - group.position.y) / gs, 0);
    mat.uniforms.uMouseOn.value = mouseOn;
    dmat.uniforms.uTime.value = CB.RM ? 0 : time;
    dmat.uniforms.uDark.value = mat.uniforms.uDark.value;
    dust.position.set(-CB.mx * 0.5, scrollY * 0.0007 + CB.my * 0.3, 0);
    renderer.render(scene, camera);
  });
}
