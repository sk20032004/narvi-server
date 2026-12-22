/* Breeze Web 登录页动态背景：抽象沙丘（Canvas 实时渲染，缓慢流动）
   参考 macOS Big Sur 风格：右上蓝天 → 白色山脊 → 金黄 / 橙红 / 玫红 / 紫红流动沙丘。
   - 仅用于登录界面：由 app.js 在显示登录页时 attach(.login-screen)，登录成功后 detach() 移除并停止动画；
   - 主应用界面保持纯色主题背景，不受此动画影响；
   - 尊重 prefers-reduced-motion（仅绘制静态帧）；页面不可见时暂停；无 Canvas 时由 CSS 渐变兜底。 */
(function () {
  'use strict';
  const TAU = Math.PI * 2;
  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  let host = null, layer = null, canvas = null, ctx = null;
  let dpr = 1, W = 0, H = 0;
  let raf = 0, running = false, lastDraw = 0, t0 = 0, lastT = 0;

  function onResize() {
    resize();
    if (!running && ctx) draw(lastT);
  }

  function ensure(container) {
    if (ctx && layer && layer.parentNode === container) return;
    detach();
    host = container || document.body;
    layer = document.createElement('div');
    layer.className = 'login-bg';
    layer.id = 'loginWallpaper';
    layer.setAttribute('aria-hidden', 'true');
    canvas = document.createElement('canvas');
    layer.appendChild(canvas);
    host.insertBefore(layer, host.firstChild);
    ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (_) { ctx = null; }
    if (!ctx) return; // 无 Canvas 时保留 .login-bg 的 CSS 渐变兜底
    resize();
    window.addEventListener('resize', onResize);
  }

  function detach() {
    halt();
    window.removeEventListener('resize', onResize);
    if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
    layer = canvas = ctx = null;
    host = null;
    lastT = 0;
  }

  function resize() {
    if (!canvas) return;
    const r = layer && layer.getBoundingClientRect ? layer.getBoundingClientRect() : null;
    W = (r && r.width) || window.innerWidth || document.documentElement.clientWidth || 1280;
    H = (r && r.height) || window.innerHeight || document.documentElement.clientHeight || 800;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
  }

  /* 每个沙丘层：y(u) = base + rise * u^power + 两层正弦波（随时间缓慢漂移） */
  const LAYERS = [
    { // 白色山脊 / 浅蓝雪坡（紧贴右上天际）
      base: -0.02, rise: 0.88, power: 1.50, a1: 0.030, f1: 1.12, s1: 0.048, p1: 0.18,
      a2: 0.013, f2: 2.55, s2: -0.072, p2: 1.15, breathe: 0.008, bspeed: 0.045, bphase: 0.0,
      grad: [[0, '#ffffff'], [0.38, '#fbfdff'], [0.72, '#e8f4ff'], [1, '#d2e9ff']],
      stroke: 'rgba(255,255,255,.85)'
    },
    { // 金黄沙丘
      base: 0.13, rise: 0.86, power: 1.38, a1: 0.034, f1: 0.98, s1: 0.042, p1: 2.0,
      a2: 0.016, f2: 2.25, s2: 0.076, p2: 0.35, breathe: 0.010, bspeed: 0.040, bphase: 1.1,
      grad: [[0, '#fff4b8'], [0.34, '#ffe27c'], [0.68, '#ffcb63'], [1, '#ffb262']],
      stroke: 'rgba(255,250,214,.62)'
    },
    { // 橙红沙丘
      base: 0.30, rise: 0.80, power: 1.32, a1: 0.036, f1: 0.94, s1: 0.047, p1: 0.65,
      a2: 0.018, f2: 2.05, s2: -0.068, p2: 2.2, breathe: 0.011, bspeed: 0.043, bphase: 2.3,
      grad: [[0, '#ffc18a'], [0.4, '#ff9a80'], [1, '#ff7f9e']],
      stroke: 'rgba(255,232,206,.52)'
    },
    { // 玫红沙丘
      base: 0.47, rise: 0.72, power: 1.26, a1: 0.038, f1: 0.90, s1: 0.051, p1: 1.7,
      a2: 0.020, f2: 1.90, s2: 0.064, p2: 0.55, breathe: 0.012, bspeed: 0.046, bphase: 3.4,
      grad: [[0, '#ff92b4'], [0.42, '#ff63bd'], [1, '#f552d2']],
      stroke: 'rgba(255,212,236,.46)'
    },
    { // 紫红前景
      base: 0.65, rise: 0.64, power: 1.20, a1: 0.040, f1: 0.86, s1: 0.049, p1: 2.85,
      a2: 0.022, f2: 1.75, s2: -0.058, p2: 1.35, breathe: 0.013, bspeed: 0.050, bphase: 4.2,
      grad: [[0, '#f47bdc'], [0.34, '#d96aee'], [0.68, '#b06cec'], [1, '#8b7be6']],
      stroke: 'rgba(255,214,246,.44)'
    }
  ];
  function waveFn(o, t) {
    const breathe = o.breathe * Math.sin(TAU * (t * o.bspeed + o.bphase));
    const b = o.base + breathe;
    return function (u) {
      return b + o.rise * Math.pow(u, o.power) +
        o.a1 * Math.sin(TAU * (u * o.f1 + t * o.s1 + o.p1)) +
        o.a2 * Math.sin(TAU * (u * o.f2 + t * o.s2 + o.p2));
    };
  }

  function draw(t) {
    if (!ctx) return;
    lastT = t;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 天空底色（明亮通透的白昼蓝）
    const sky = ctx.createLinearGradient(W * 0.55, 0, W * 0.25, H * 0.95);
    sky.addColorStop(0, '#2f8df0');
    sky.addColorStop(0.35, '#5cb0f8');
    sky.addColorStop(0.7, '#9bd4ff');
    sky.addColorStop(1, '#e6f5ff');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // 右上暖白高光（阳光感，提亮整体）
    const glow = ctx.createRadialGradient(W * 0.86, H * 0.02, 0, W * 0.86, H * 0.02, Math.max(W, H) * 0.55);
    glow.addColorStop(0, 'rgba(255,255,255,.72)');
    glow.addColorStop(0.5, 'rgba(214,240,255,.30)');
    glow.addColorStop(1, 'rgba(190,228,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    const N = 140;
    LAYERS.forEach((o, idx) => {
      const fn = waveFn(o, t);
      const g = ctx.createLinearGradient(0, H * Math.min(0.9, o.base + 0.12 * idx), W, H * 0.95);
      o.grad.forEach(s => g.addColorStop(s[0], s[1]));
      ctx.beginPath();
      ctx.moveTo(-2, fn(0) * H);
      for (let i = 1; i <= N; i++) { const u = i / N; ctx.lineTo(u * W, fn(u) * H); }
      ctx.lineTo(W + 2, fn(1) * H);
      ctx.lineTo(W + 2, H + 2);
      ctx.lineTo(-2, H + 2);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
      // 沙丘脊线高光
      ctx.beginPath();
      ctx.moveTo(-2, fn(0) * H);
      for (let i = 1; i <= N; i++) { const u = i / N; ctx.lineTo(u * W, fn(u) * H); }
      ctx.strokeStyle = o.stroke || 'rgba(255,255,255,.35)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    });

    // 左下柔光 + 底部薄雾（替代原暗角，让画面更明亮通透）
    const haze = ctx.createRadialGradient(W * 0.14, H * 0.92, 0, W * 0.14, H * 0.92, Math.max(W, H) * 0.62);
    haze.addColorStop(0, 'rgba(255,236,255,.30)');
    haze.addColorStop(0.55, 'rgba(255,236,255,.10)');
    haze.addColorStop(1, 'rgba(255,236,255,0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, W, H);
  }

  function frame(ts) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    if (ts - lastDraw < 32) return;   // 约 30fps，兼顾流畅与占用
    lastDraw = ts;
    draw((ts - t0) / 1000);
  }
  function halt() {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }
  function start() {
    if (!ctx || running) return;
    if (reduceMotion) { draw(lastT); return; }
    if (document.hidden) return;
    running = true;
    t0 = performance.now() - lastT * 1000;
    raf = requestAnimationFrame(frame);
  }
  function stop() { halt(); }

  /** 把动态背景挂载到登录页容器内（作为第一层背景），并开始动画 */
  function attach(container) {
    ensure(container);
    if (ctx) start();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) halt();
    else if (ctx) start();
  });

  window.BREEZE_WALLPAPER = {
    attach, detach, start, stop,
    drawOnce(t) { if (ctx) draw(t || 0); },
    get attached() { return !!ctx; },
    get running() { return running; },
    get seconds() { return lastT; }
  };
})();
