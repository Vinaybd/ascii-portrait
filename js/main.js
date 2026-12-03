/* A thousand pieces. One portrait.
 * Particles sampled from assets/MYPIC.jpeg fly in from all directions and assemble into the photo.
 * Rendering: software-plotted glowing dots into a pixel buffer, plus a cheap bloom and trails. */
(function () {
  'use strict';

  var IMG_SRC = 'assets/MYPIC.jpeg';
  var GAIN = 0.95;         // brightness of a settled particle
  var DOT_K = 0.68;        // settled dot radius relative to particle spacing
  var MAX_PIXELS = 2.4e6;  // cap on the internal render buffer

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('stage'), ctx = canvas.getContext('2d');
  var btnReplay = $('btnReplay'), btnDisperse = $('btnDisperse'), btnPause = $('btnPause'), btnTune = $('btnTune');
  var tune = $('tune'), rngDensity = $('rngDensity'), rngSize = $('rngSize');
  var outDensity = $('outDensity'), outSize = $('outSize'), note = $('note');
  var reduceMotion = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ------------------------------------------------------------------ state
  var view = { W: 0, H: 0, rs: 1, rect: { x: 0, y: 0, w: 1, h: 1, s: 1 } };
  var S = 1;                                   // motion scale (screen width / 1000)
  var src = null;                              // { w, h, data, fg, area }
  var cfg = { count: 0, size: 1 };
  var T = 0, last = 0, raf = 0, paused = false, pendingAt = -1, burstUntil = -1, frac = 0;

  var n = 0;
  var U, V, TX, TY, PX, PY, VX, VY, OX, OY, ST, START, DUR, CURVE, PH, Z, BA, R0, CR, CG, CB, AP, ARR, FA, FR, FREQ;
  var step = 4;                                // sample spacing in source pixels
  var lineA = null, lineB = null, lineBuckets = null, lineCount = [0, 0, 0, 0];

  // render buffers
  var layer, lctx, imgData, d8, d32, bgCanvas, bloom = [];

  // ------------------------------------------------------------------ helpers
  function rnd() { return Math.random(); }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function easeInOut(u) { return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; }

  function showNote(msg) { note.textContent = msg; note.hidden = false; }

  // ------------------------------------------------------------------ image -> pixels
  function loadImage(url) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error('Could not load ' + url.slice(0, 40))); };
      im.src = url;
    });
  }
  function readPixels(im) {
    var c = document.createElement('canvas');
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    var x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(im, 0, 0);
    return x.getImageData(0, 0, c.width, c.height);   // throws SecurityError for file:// images
  }
  function getPixels() {
    return loadImage(IMG_SRC).then(readPixels).catch(function () {
      if (!window.PORTRAIT_DATA_URI) throw new Error('missing');
      return loadImage(window.PORTRAIT_DATA_URI).then(readPixels);
    });
  }

  // Foreground mask: flood-fill the white backdrop from the borders, then erode a little to drop the halo.
  function buildMask(id) {
    var w = id.width, h = id.height, d = id.data, N = w * h;
    var bg = new Uint8Array(N), q = new Int32Array(N), qh = 0, qt = 0, i, x, y;
    function isBg(p) {
      var r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
      return Math.min(r, g, b) >= 224 && Math.max(r, g, b) - Math.min(r, g, b) < 40;
    }
    function push(p) { if (!bg[p] && isBg(p)) { bg[p] = 1; q[qt++] = p; } }
    for (x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (qh < qt) {
      i = q[qh++]; x = i % w; y = (i - x) / w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (y > 0) push(i - w);
      if (y < h - 1) push(i + w);
    }
    var fg = new Uint8Array(N), area = 0;
    for (i = 0; i < N; i++) fg[i] = bg[i] ? 0 : 1;
    for (var pass = 0; pass < 2; pass++) {            // erode 2px
      var nx = fg.slice();
      for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
        i = y * w + x;
        if (fg[i] && (!fg[i - 1] || !fg[i + 1] || !fg[i - w] || !fg[i + w])) nx[i] = 0;
      }
      fg = nx;
    }
    for (i = 0; i < N; i++) area += fg[i];
    return { w: w, h: h, data: d, fg: fg, area: area };
  }

  function tone(r, g, b) {
    r = 255 * Math.pow(r / 255, 0.92); g = 255 * Math.pow(g / 255, 0.92); b = 255 * Math.pow(b / 255, 0.92);
    var L = 0.299 * r + 0.587 * g + 0.114 * b;
    var m = (r + g + b) / 3;                          // gentle saturation lift
    r = m + (r - m) * 1.12; g = m + (g - m) * 1.12; b = m + (b - m) * 1.12;
    if (L < 55) {                                     // keep dark hair readable on black
      var k = Math.min(2.2, 55 / Math.max(L, 8));
      r = r * k + 4; g = g * k + 5; b = b * k + 8;
    }
    return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
  }

  // ------------------------------------------------------------------ particles
  function build(count) {
    var w = src.w, h = src.h, d = src.data, fg = src.fg;
    step = Math.sqrt(src.area / count);
    var list = [], gx, gy, j = 0;
    for (gy = step * 0.5; gy < h; gy += step) {
      for (gx = step * 0.5; gx < w; gx += step) {
        var x = gx + (rnd() - 0.5) * step * 0.75, y = gy + (rnd() - 0.5) * step * 0.75;
        var xi = clamp(Math.round(x), 0, w - 1), yi = clamp(Math.round(y), 0, h - 1);
        if (!fg[yi * w + xi]) continue;
        var v = yi / h, u = xi / w;
        // fade the cropped shirt at the bottom and sides so the portrait dissolves instead of ending in a box
        var ba = 1 - smooth(0.84, 1.0, v);
        ba *= smooth(0.0, 0.07, u) * (1 - smooth(0.93, 1.0, u));
        if (ba < 0.04) continue;
        var rr = 0, gg = 0, bb = 0, o = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
        for (j = 0; j < 5; j++) {
          var sx = clamp(Math.round(x + o[j][0] * step * 0.4), 0, w - 1), sy = clamp(Math.round(y + o[j][1] * step * 0.4), 0, h - 1);
          var p = (sy * w + sx) * 4;
          rr += d[p]; gg += d[p + 1]; bb += d[p + 2];
        }
        var c = tone(rr / 5, gg / 5, bb / 5);
        list.push([u, v, c[0], c[1], c[2], ba]);
      }
    }
    n = list.length;
    var F = function () { return new Float32Array(n); };
    U = F(); V = F(); TX = F(); TY = F(); PX = F(); PY = F(); VX = F(); VY = F(); OX = F(); OY = F();
    START = F(); DUR = F(); CURVE = F(); PH = F(); Z = F(); BA = F(); R0 = F(); AP = F(); ARR = F(); FA = F(); FR = F(); FREQ = F();
    CR = new Uint8Array(n); CG = new Uint8Array(n); CB = new Uint8Array(n); ST = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      var e = list[i];
      U[i] = e[0]; V[i] = e[1]; CR[i] = e[2]; CG[i] = e[3]; CB[i] = e[4]; BA[i] = e[5];
      var lum = (0.299 * e[2] + 0.587 * e[3] + 0.114 * e[4]) / 255;
      Z[i] = rnd(); PH[i] = rnd() * 6.2832; AP[i] = rnd() * 1.3;
      R0[i] = step * DOT_K * (0.82 + rnd() * 0.36) * (1 + (1 - lum) * 0.18);
      FA[i] = 0.6 + rnd() * 0.9; FR[i] = 0.5 + rnd() * 0.9; FREQ[i] = 1.2 + rnd() * 2.2;
    }
    buildLines();
    layoutTargets();
  }

  // a sparse mesh: link each node to a couple of nearby nodes (in portrait space)
  function buildLines() {
    var nodes = Math.min(1700, Math.floor(n / 9)), stride = Math.max(1, Math.floor(n / nodes)), idx = [], i;
    for (i = 0; i < n; i += stride) idx.push(i);
    var spacing = step * Math.sqrt(stride), maxD = spacing * 1.75, cell = maxD, grid = {}, a = [], b = [];
    function key(cx, cy) { return cx * 4096 + cy; }
    idx.forEach(function (p, k) {
      var kk = key(Math.floor(U[p] * src.w / cell), Math.floor(V[p] * src.h / cell));
      (grid[kk] = grid[kk] || []).push(k);
    });
    idx.forEach(function (p, k) {
      var px = U[p] * src.w, py = V[p] * src.h, cx = Math.floor(px / cell), cy = Math.floor(py / cell), cand = [];
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) {
        var cl = grid[key(cx + dx, cy + dy)]; if (!cl) continue;
        for (var m = 0; m < cl.length; m++) {
          var k2 = cl[m]; if (k2 <= k) continue;
          var q = idx[k2], ex = U[q] * src.w - px, ey = V[q] * src.h - py, dd = ex * ex + ey * ey;
          if (dd < maxD * maxD) cand.push([dd, q]);
        }
      }
      cand.sort(function (u, v) { return u[0] - v[0]; });
      for (var t = 0; t < Math.min(2, cand.length); t++) { a.push(p); b.push(cand[t][1]); }
    });
    lineA = Int32Array.from(a); lineB = Int32Array.from(b);
    lineBuckets = [0, 1, 2, 3].map(function () { return new Float32Array(a.length * 4); });
  }

  function layoutTargets() {
    var r = view.rect;
    for (var i = 0; i < n; i++) { TX[i] = r.x + U[i] * r.w; TY[i] = r.y + V[i] * r.h; }
  }

  function scatter() {
    for (var i = 0; i < n; i++) {
      PX[i] = rnd() * view.W; PY[i] = rnd() * view.H;
      var a = rnd() * 6.2832, s = (10 + rnd() * 50) * S;
      VX[i] = Math.cos(a) * s; VY[i] = Math.sin(a) * s;
      ST[i] = 0;
    }
  }

  function assemble() {
    var r = view.rect, cx = r.x + r.w * 0.5, cy = r.y + r.h * 0.42, maxd = Math.hypot(r.w, r.h) * 0.5;
    for (var i = 0; i < n; i++) {
      var dist = Math.hypot(TX[i] - cx, TY[i] - cy) / maxd;
      START[i] = T + 0.05 + rnd() * 1.1 + dist * 1.0;
      DUR[i] = 2.0 + rnd() * 1.7;
      CURVE[i] = (rnd() - 0.5) * 0.9;
      ST[i] = 4;
    }
  }

  function disperse() {
    var r = view.rect, cx = r.x + r.w * 0.5, cy = r.y + r.h * 0.45;
    for (var i = 0; i < n; i++) {
      var dx = PX[i] - cx, dy = PY[i] - cy, d = Math.hypot(dx, dy) || 1, sp = (500 + rnd() * 1300) * S;
      VX[i] = dx / d * sp + (rnd() - 0.5) * 260 * S;
      VY[i] = dy / d * sp + (rnd() - 0.5) * 260 * S;
      ST[i] = 0;
    }
    burstUntil = T + 1.5;
  }

  function formInstant() {
    for (var i = 0; i < n; i++) { PX[i] = TX[i]; PY[i] = TY[i]; ST[i] = 2; ARR[i] = -10; }
    T = 6; frac = 1;
  }

  // ------------------------------------------------------------------ simulation
  var A, Rd;   // per-particle intensity and radius for the renderer
  function update(dt) {
    T += dt;
    if (pendingAt >= 0 && T >= pendingAt) { pendingAt = -1; assemble(); }
    var W = view.W, H = view.H, r = view.rect, cxr = r.x + r.w * 0.5, cyr = r.y + r.h * 0.5;
    var burst = Math.max(0, (burstUntil - T) / 1.5), drag = Math.exp(-(0.9 + 2.4 * burst) * dt);
    var breath = 1 + 0.0035 * Math.sin(T * 0.9), idle = r.w * 0.0011;
    var introG = smooth(0, 1.2, T), formed = 0, intro = T < 3.5, shimmerT = T * 1.3;
    var sizeK = cfg.size, rs = r.s;
    for (var i = 0; i < n; i++) {
      var st = ST[i], f, x = PX[i], y = PY[i], boost = 0, z = Z[i], ph = PH[i];
      if (st === 0 || st === 4) {
        var ax = Math.sin(y * 0.006 + T * 0.35 + ph) * 30 + Math.cos(x * 0.004 - T * 0.22 + ph * 1.7) * 20;
        var ay = Math.cos(x * 0.006 + T * 0.30 + ph * 1.3) * 30 + Math.sin(y * 0.004 + T * 0.20 + ph * 0.7) * 20;
        var vx = VX[i] + ax * S * dt, vy = VY[i] + ay * S * dt;
        if (x < -30) vx += 160 * S * dt; else if (x > W + 30) vx -= 160 * S * dt;
        if (y < -30) vy += 160 * S * dt; else if (y > H + 30) vy -= 160 * S * dt;
        vx *= drag; vy *= drag; VX[i] = vx; VY[i] = vy;
        x += vx * dt; y += vy * dt; f = 0;
        if (st === 4 && T >= START[i]) { ST[i] = 1; OX[i] = x; OY[i] = y; }
      } else if (st === 1) {
        var u = (T - START[i]) / DUR[i];
        if (u >= 1) { ST[i] = 2; ARR[i] = T; x = TX[i]; y = TY[i]; f = 1; }
        else {
          var e = easeInOut(u), ox = OX[i], oy = OY[i], tx = TX[i], ty = TY[i], k = CURVE[i];
          var mx = (ox + tx) * 0.5 - (ty - oy) * k, my = (oy + ty) * 0.5 + (tx - ox) * k, a = 1 - e;
          x = a * a * ox + 2 * a * e * mx + e * e * tx;
          y = a * a * oy + 2 * a * e * my + e * e * ty;
          f = smooth(0.35, 1, u); boost = 0.3 * Math.sin(3.1416 * u);
        }
      } else {
        var amp = idle * (0.5 + z) * FA[i];
        x = cxr + (TX[i] + Math.sin(T * FR[i] + ph) * amp - cxr) * breath;
        y = cyr + (TY[i] + Math.cos(T * FR[i] * 0.83 + ph * 1.3) * amp - cyr) * breath;
        f = 1; formed++;
        boost = Math.exp(-(T - ARR[i]) * 3.2) * 0.5;                       // little flash on arrival
        var sh = Math.sin((U[i] + V[i]) * 7 - shimmerT);                    // slow light sweep across the portrait
        if (sh > 0.8) boost += (sh - 0.8) * 1.4;
      }
      PX[i] = x; PY[i] = y;
      var tw = 0.92 + 0.08 * Math.sin(T * FREQ[i] + ph);
      var scatA = (0.7 + 0.5 * z) * tw, setA = GAIN * (1 - f + f * BA[i]) * tw;
      var intensity = (scatA * (1 - f) + setA * f) * (1 + boost);
      if (intro) intensity *= introG * smooth(0, 0.8, T - AP[i]);
      A[i] = intensity;
      var rScatter = (0.9 + 1.5 * z * z) * sizeK * (view.W < 760 ? 0.85 : 1);
      var rSet = R0[i] * rs * sizeK;
      Rd[i] = (rScatter * (1 - f) + rSet * f) * (1 + boost * 0.25);
    }
    frac = formed / Math.max(1, n);
  }

  // ------------------------------------------------------------------ rendering
  function resizeBuffers() {
    var W = view.W, H = view.H, rs = view.rs, cw = Math.round(W * rs), ch = Math.round(H * rs);
    canvas.width = cw; canvas.height = ch;
    layer = document.createElement('canvas'); layer.width = cw; layer.height = ch;
    lctx = layer.getContext('2d');
    imgData = lctx.createImageData(cw, ch);
    d8 = imgData.data; d32 = new Uint32Array(d8.buffer);
    bloom = [];
    var w = cw, h = ch, prev = layer;
    for (var k = 1; k <= 4; k++) {                    // halve repeatedly: 1/2, 1/4, 1/8, 1/16
      w = Math.max(2, Math.ceil(w / 2)); h = Math.max(2, Math.ceil(h / 2));
      var c = document.createElement('canvas'); c.width = w; c.height = h;
      bloom.push({ c: c, x: c.getContext('2d'), src: prev });
      prev = c;
    }
    // backdrop: faint cool glow behind the portrait on near-black
    bgCanvas = document.createElement('canvas'); bgCanvas.width = cw; bgCanvas.height = ch;
    var b = bgCanvas.getContext('2d'), r = view.rect;
    var g = b.createRadialGradient(0, 0, 0, 0, 0, 1);
    b.fillStyle = '#020204'; b.fillRect(0, 0, cw, ch);
    b.save();
    b.translate((r.x + r.w / 2) * rs, (r.y + r.h * 0.45) * rs);
    b.scale(r.w * 0.95 * rs, r.h * 0.8 * rs);
    g = b.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, 'rgba(34,42,66,0.85)'); g.addColorStop(0.55, 'rgba(14,17,28,0.6)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    b.fillStyle = g; b.fillRect(-3, -3, 6, 6);
    b.restore();
  }

  function plot() {
    var cw = layer.width, ch = layer.height, rs = view.rs;
    d32.fill(0xFF000000);
    for (var i = 0; i < n; i++) {
      var a = A[i]; if (a < 0.01) continue;
      var cx = PX[i] * rs, cy = PY[i] * rs, r = Math.max(0.9, Rd[i] * rs), r2 = r * r, inv = 1 / r2;
      var x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(cw - 1, Math.ceil(cx + r));
      var y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(ch - 1, Math.ceil(cy + r));
      var cr = CR[i] * a, cg = CG[i] * a, cb = CB[i] * a;
      for (var y = y0; y <= y1; y++) {
        var dy = y + 0.5 - cy, dy2 = dy * dy, p = (y * cw + x0) * 4;
        for (var x = x0; x <= x1; x++, p += 4) {
          var dx = x + 0.5 - cx, d2 = dx * dx + dy2;
          if (d2 >= r2) continue;
          var w = 1 - d2 * inv;
          d8[p] += cr * w; d8[p + 1] += cg * w; d8[p + 2] += cb * w;
        }
      }
    }
    lctx.putImageData(imgData, 0, 0);
  }

  function drawLines(alpha) {
    var m = lineA.length, c = lineCount, i, Lmax = 110 * S * Math.max(0.7, view.rect.s * 1.6);
    c[0] = c[1] = c[2] = c[3] = 0;
    var gain = alpha * (0.55 - 0.42 * smooth(0.4, 0.95, frac));
    for (i = 0; i < m; i++) {
      var p = lineA[i], q = lineB[i], dx = PX[q] - PX[p], dy = PY[q] - PY[p], d = Math.sqrt(dx * dx + dy * dy);
      if (d >= Lmax) continue;
      var t = 1 - d / Lmax, al = t * t * Math.min(A[p], A[q], 1);
      var b = Math.min(3, (al * 4) | 0), arr = lineBuckets[b], o = c[b]; c[b] += 4;
      arr[o] = PX[p]; arr[o + 1] = PY[p]; arr[o + 2] = PX[q]; arr[o + 3] = PY[q];
    }
    ctx.lineWidth = 0.6; ctx.strokeStyle = 'rgb(150,190,255)';
    for (var b2 = 0; b2 < 4; b2++) {
      if (!c[b2]) continue;
      ctx.globalAlpha = gain * (b2 + 0.6) / 4;
      ctx.beginPath();
      var arr2 = lineBuckets[b2];
      for (i = 0; i < c[b2]; i += 4) { ctx.moveTo(arr2[i], arr2[i + 1]); ctx.lineTo(arr2[i + 2], arr2[i + 3]); }
      ctx.stroke();
    }
  }

  function render() {
    plot();
    var cw = canvas.width, ch = canvas.height, rs = view.rs;
    var trail = 0.26 + 0.74 * smooth(0.55, 0.95, frac);          // motion trails while flying, crisp when formed
    var bl = 0.62 - 0.4 * frac;                                   // bloom is strongest in flight
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = trail;
    ctx.drawImage(bgCanvas, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = trail;
    ctx.drawImage(layer, 0, 0);
    for (var k = 0; k < bloom.length; k++) {
      bloom[k].x.clearRect(0, 0, bloom[k].c.width, bloom[k].c.height);
      bloom[k].x.drawImage(bloom[k].src, 0, 0, bloom[k].c.width, bloom[k].c.height);
    }
    ctx.globalAlpha = trail * bl * 0.55; ctx.drawImage(bloom[3].c, 0, 0, cw, ch);   // wide halo
    ctx.globalAlpha = trail * bl * 0.45; ctx.drawImage(bloom[1].c, 0, 0, cw, ch);   // tight glow
    ctx.setTransform(rs, 0, 0, rs, 0, 0);
    drawLines(trail * smooth(0, 1.5, T));
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }

  // ------------------------------------------------------------------ loop (one rAF at a time)
  var slow = 0, frames = 0;
  function loop(now) {
    raf = 0;
    var dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    update(dt); render();
    if (++frames > 40 && frames < 160) {                       // adaptive quality: lower resolution on slow devices
      slow += dt > 0.026 ? 1 : 0;
      if (frames === 159 && slow > 70 && view.rs > 1) { view.rs = Math.max(1, view.rs * 0.75); resizeBuffers(); }
    }
    if (!paused && !document.hidden) raf = requestAnimationFrame(loop);
  }
  function start() { if (raf || paused || document.hidden) return; last = performance.now(); raf = requestAnimationFrame(loop); }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }
  function once() { update(0); render(); }

  // ------------------------------------------------------------------ layout / resize
  function computeRect() {
    var W = view.W, H = view.H, narrow = W < 760, top = narrow ? 118 : 48, bot = narrow ? 92 : 78;
    var aw = W * (narrow ? 0.97 : 0.9), ah = H - top - bot;
    var s = Math.min(aw / src.w, ah / src.h), w = src.w * s, h = src.h * s;
    view.rect = { x: (W - w) / 2, y: top + (ah - h) / 2, w: w, h: h, s: s };
  }
  function measure() {
    var oldW = view.W, oldH = view.H;
    view.W = window.innerWidth; view.H = window.innerHeight;
    var rs = Math.min(window.devicePixelRatio || 1, 2);
    var px = view.W * view.H * rs * rs;
    if (px > MAX_PIXELS) rs = Math.max(1, Math.sqrt(MAX_PIXELS / (view.W * view.H)));
    view.rs = rs; S = clamp(view.W / 1000, 0.6, 1.6);
    return [oldW, oldH];
  }
  var resizeTimer = 0;
  function onResize() {
    if (!src) return;
    var prev = measure(), W = view.W, H = view.H;
    if (!n) return;
    computeRect(); resizeBuffers(); layoutTargets();
    if (prev[0] && prev[1]) {
      for (var i = 0; i < n; i++) if (ST[i] !== 2) { PX[i] *= W / prev[0]; PY[i] *= H / prev[1]; OX[i] *= W / prev[0]; OY[i] *= H / prev[1]; }
    }
    if (!raf) once();
  }

  // ------------------------------------------------------------------ controls
  function setPaused(p) {
    paused = p;
    btnPause.textContent = p ? 'Resume' : 'Pause';
    btnPause.setAttribute('aria-pressed', String(p));
    if (p) stop(); else start();
  }
  function replay() {
    if (paused) setPaused(false);
    if (frac > 0.02 || anyAssembling()) { disperse(); pendingAt = T + 1.25; }
    else { pendingAt = T + 0.25; }
    start();
  }
  function anyAssembling() { for (var i = 0; i < n; i += 7) if (ST[i] === 1 || ST[i] === 4) return true; return false; }
  function doDisperse() {
    if (paused) setPaused(false);
    pendingAt = -1; disperse(); start();
  }
  function rebuild(count) {
    cfg.count = count; outDensity.textContent = count.toLocaleString('en-US');
    build(count); Rd = new Float32Array(n); A = new Float32Array(n);
    scatter(); T = Math.max(T, 3.6); frac = 0; pendingAt = T + 0.3;
    if (paused) setPaused(false);
    start();
  }

  btnReplay.addEventListener('click', replay);
  btnDisperse.addEventListener('click', doDisperse);
  btnPause.addEventListener('click', function () { setPaused(!paused); });
  btnTune.addEventListener('click', function () {
    var open = tune.hidden; tune.hidden = !open; btnTune.setAttribute('aria-expanded', String(open));
  });
  var densityTimer = 0;
  rngDensity.addEventListener('input', function () {
    outDensity.textContent = Number(rngDensity.value).toLocaleString('en-US');
    clearTimeout(densityTimer);
    densityTimer = setTimeout(function () { rebuild(Number(rngDensity.value)); }, 280);
  });
  rngSize.addEventListener('input', function () {
    cfg.size = Number(rngSize.value); outSize.textContent = cfg.size.toFixed(2) + '\u00d7';
    if (!raf) once();
  });
  window.addEventListener('keydown', function (e) {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') { e.preventDefault(); setPaused(!paused); }
    else if (e.key === 'r' || e.key === 'R') replay();
    else if (e.key === 'd' || e.key === 'D') doDisperse();
  });
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(onResize, 120); });
  window.addEventListener('orientationchange', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(onResize, 250); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });

  // ------------------------------------------------------------------ boot
  getPixels().then(function (id) {
    src = buildMask(id);
    measure(); computeRect();
    var small = view.W * view.H < 600000 || view.W < 760;
    var count = small ? 11000 : 22000;
    rngDensity.value = count; outSize.textContent = '1.00\u00d7';
    resizeBuffers();
    cfg.count = count; outDensity.textContent = count.toLocaleString('en-US');
    build(count); Rd = new Float32Array(n); A = new Float32Array(n);
    scatter();
    if (reduceMotion) { formInstant(); once(); }          // no animation unless the person presses Replay
    else { pendingAt = 1.7; start(); }
    window.__portrait = { get count() { return n; }, get formed() { return frac; }, get time() { return T; } };
  }).catch(function () {
    showNote('The portrait image could not be loaded. Keep assets/MYPIC.jpeg in place, then run python serve.py and open http://localhost:8000.');
  });
})();
