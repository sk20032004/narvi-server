/* Breeze PWA Service Worker
 * 设计原则（与安卓/Windows 客户端一致：客户端只做载体，数据来自 NAS）：
 *  1. 只缓存「静态壳」(HTML/CSS/JS/图标/manifest)，让断网时仍能打开应用外壳并看到离线提示。
 *  2. 绝不缓存 /api/、/upscale/ 与图片代理 —— 登录态、动态数据、封面必须实时来自 NAS。
 *  3. 静态资源用 stale-while-revalidate：离线秒开，在线后台更新；配合 CACHE_VERSION 递增，
 *     新 SW 安装时清空旧缓存，保证重建容器后用户不会拿到陈旧 JS。
 *  4. 导航请求 network-first，失败回退缓存首页，再失败回退内置离线页。
 */
'use strict';

const CACHE_VERSION = 'breeze-shell-v1';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './cache.js',
  './api.js',
  './auth.js',
  './wallpaper.js',
  './catalog.js',
  './upscale.js',
  './views-core.js',
  './views-extra.js',
  './app.js',
  './manifest.webmanifest',
  './pwa-icon-192.png',
  './pwa-icon-512.png',
  './pwa-icon-180.png',
  './pwa-maskable-512.png',
  './logo.png'
];

const OFFLINE_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>无法连接服务器</title><style>
*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#fff;color:#1F2430;display:flex;align-items:center;justify-content:center;min-height:100vh;min-height:100dvh;padding:24px;text-align:center}
.box{max-width:420px;width:100%}.logo{width:72px;height:72px;margin:0 auto 18px;border-radius:18px;background:#10B981;color:#fff;font-size:40px;font-weight:700;display:flex;align-items:center;justify-content:center}
h1{font-size:22px;margin-bottom:12px}p{font-size:13px;color:#8A909C;line-height:1.7;margin-bottom:8px}
.addr{font-size:12px;color:#8A909C;margin:8px 0 26px;word-break:break-all}
button{width:100%;height:50px;border:0;border-radius:12px;background:#10B981;color:#fff;font-size:16px;font-weight:600;margin-top:10px}
button.ghost{background:#F4F6F8;color:#1F2430;border:1px solid #E3E7EB}
.tip{font-size:11.5px;color:#8A909C;margin-top:22px}
</style></head><body><div class="box">
<div class="logo">B</div><h1>无法连接服务器</h1>
<p>当前网络访问不到 NAS 上的 Breeze 服务。<br>请连接 NAS 所在网络（或回家的 VPN）后重试，也可检查服务器地址。</p>
<div class="addr" id="addr"></div>
<button onclick="location.reload()">重 试 连 接</button>
<script>
(function(){var h=location.href;try{var m=h.match(/^https?:\\/\\/([^\\/]+)/);var s=m?m[1]:'XXXX:XXXX';var c=s.lastIndexOf(':');var host=c>0?s.slice(0,c):s;var port=c>0?s.slice(c):'';document.getElementById('addr').textContent='当前服务器：'+(host.length>2?host.slice(0,2):'')+'XXXX'+port+'（已打码）';}catch(e){document.getElementById('addr').textContent='当前服务器：XXXX:XXXX（已打码）';}})();
</script></div></body></html>`;

/* 安装：清理旧缓存 + 预缓存静态壳（单个失败不影响整体） */
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE_VERSION && k.indexOf('breeze-shell-') === 0)
      .map(k => caches.delete(k)));
    await Promise.allSettled(SHELL.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res && res.ok) await cache.put(url, res.clone());
      } catch (_) { /* 离线安装时忽略单个失败 */ }
    }));
    await self.skipWaiting();
  })());
});

/* 激活：清理旧版本 + 立即接管 */
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE_VERSION && k.indexOf('breeze-shell-') === 0)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

/* 判断是否为静态壳资源（可缓存），其余（API/图片/超分）一律放行 */
function isShellRequest(req) {
  if (req.method !== 'GET') return false;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin) return false;
  const p = u.pathname.toLowerCase();
  // API / 超分 / 图片代理：不缓存
  if (p.indexOf('/api/') === 0 || p.indexOf('/upscale') === 0) return false;
  if (/\.(jpg|jpeg|png|webp|gif|avif|bin|param|miora)(\?|$)/i.test(p + u.search) && p.indexOf('/pwa-icon-') !== 0 && p !== '/logo.png') return false;
  // 静态壳：HTML / JS / CSS / manifest / PWA 图标
  if (req.mode === 'navigate') return true;
  return /\.(js|css|html|webmanifest|json|svg|ico)(\?|$)/i.test(p + u.search)
    || p.indexOf('/pwa-icon-') === 0 || p === '/logo.png' || p.endsWith('/');
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (!isShellRequest(req)) return; // 动态数据与图片：交给浏览器直连 NAS

  if (req.mode === 'navigate') {
    // 导航：网络优先，失败回退缓存首页，再失败回退离线页
    e.respondWith((async () => {
      const cache = await caches.open(CACHE_VERSION);
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put('./index.html', res.clone());
        return res;
      } catch (_) {
        const cached = await cache.match('./index.html') || await cache.match('./');
        return cached || new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  // 静态资源：网络优先（内网 NAS 延迟低），确保重建容器后用户立即拿到最新 JS/CSS；
  // 断网时回退缓存壳，保证 PWA 离线可打开。
  e.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (_) {
      const cached = await cache.match(req);
      return cached || new Response('', { status: 504, statusText: 'offline' });
    }
  })());
});
