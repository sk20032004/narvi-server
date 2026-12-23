/* breeze-server REST / WebSocket 客户端封装（同源 /api/v1，由 Nginx 反代） */
(function () {
  'use strict';
  const BASE = '/api/v1';

  async function req(path, opts = {}) {
    const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
    // 服务端统一鉴权：同源请求自动带 HttpOnly Cookie，这里再带一份 Bearer 副本，
    // 兼容 WebView / Electron 等跨源壳与直连 18081 端口的场景。
    const AU = window.BREEZE_AUTH;
    const tk = AU && AU.token ? AU.token() : null;
    if (tk) init.headers['Authorization'] = 'Bearer ' + tk;
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    if (opts.raw) { /* 二进制 / 文本上传时由调用方自行处理 */ }
    let res;
    try {
      res = await fetch(BASE + path, init);
    } catch (e) {
      throw new Error('无法连接服务端：' + e.message);
    }
    if (opts.blob) {
      if (!res.ok) throw new Error(await errText(res));
      return await res.blob();
    }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (res.status === 401) {
      try { window.dispatchEvent(new CustomEvent('breeze:unauthorized')); } catch (_) {}
    }
    if (!res.ok) {
      const msg = data && data.error && data.error.message ? data.error.message : await errText(res);
      const err = new Error(msg || ('HTTP ' + res.status));
      err.status = res.status;
      err.reason = data && data.error && data.error.reason;
      throw err;
    }
    return data;
  }
  async function errText(res) { try { return (await res.text()).slice(0, 300); } catch (_) { return 'HTTP ' + res.status; } }

  const q = (obj) => {
    const p = new URLSearchParams();
    Object.keys(obj || {}).forEach(k => {
      if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') p.set(k, obj[k]);
    });
    const s = p.toString();
    return s ? '?' + s : '';
  };

  const collections = [
    'favorites', 'histories', 'folders', 'links', 'follows',
    'read-preferences', 'read-chapters', 'search-bookmarks',
    'search-subscriptions', 'settings'
  ];

  async function call(uuid, fnPath, args = {}) {
    const r = await req('/plugins/' + encodeURIComponent(uuid) + '/call', {
      method: 'POST', body: { fnPath, args: args || { extern: {} } }
    });
    return r && r.data !== undefined ? r.data : r;
  }
  /** 稳定序列化参数，作为缓存键的一部分 */
  function stable(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  }
  /** 与 call 相同，但结果进入浏览器本地缓存（网页端首页缓存核心）
   *  Windows 桌面端不落本机 IndexedDB 缓存：直接请求 NAS，命中服务端已有缓存，
   *  避免每台客户端各自再"下载/缓存"一份列表数据。 */
  async function callCached(uuid, fnPath, args = {}, ttlMs) {
    const C = window.BREEZE_CACHE;
    if (window.BREEZE_DESKTOP || !C || !C.cfg().enabled) return call(uuid, fnPath, args);
    const key = 'call:' + uuid + ':' + fnPath + ':' + stable(args || {});
    const hit = await C.get(key);
    if (hit !== null && hit !== undefined) return hit;
    const r = await call(uuid, fnPath, args);
    await C.set(key, r, ttlMs);
    return r;
  }

  window.API = {
    BASE, collections, req, q,

    health: () => req('/health'),
    collectionsMeta: () => req('/collections'),

    // ---- 插件 ----
    plugins: (includeDeleted) => req('/plugins' + q({ includeDeleted })),
    installPlugin: (d) => req('/plugins/install', { method: 'POST', body: d }),
    patchPlugin: (uuid, d) => req('/plugins/' + encodeURIComponent(uuid), { method: 'PATCH', body: d }),
    deletePlugin: (uuid) => req('/plugins/' + encodeURIComponent(uuid), { method: 'DELETE' }),
    pluginConfig: (uuid) => req('/plugins/' + encodeURIComponent(uuid) + '/config'),
    setPluginConfig: (uuid, config) => req('/plugins/' + encodeURIComponent(uuid) + '/config', { method: 'PUT', body: { config } }),
    /** 调用插件导出函数；返回插件的 JSON 返回值（已剥掉 {source,fnPath,data} 信封） */
    call, callCached,
    /** 图片代理 URL（可直接放进 img.src）；禁漫等混淆图需带上 chapterId 反混淆 */
    imageUrl: (uuid, url, deobfuscate, chapterId) =>
      BASE + '/plugins/' + encodeURIComponent(uuid) + '/image' + q({ url, deobfuscate, chapterId, timeoutMs: 30000, v: 2 }),
    fetchUrl: (d) => req('/plugins/fetch-url', { method: 'POST', body: d }),
    cloudList: (sourceUrl) => req('/plugins/cloud-list' + q({ sourceUrl })),
    checkUpdate: (d) => req('/plugins/check-update', { method: 'POST', body: d }),
    inspectPlugin: (script) => req('/plugins/inspect', { method: 'POST', body: { script } }),

    // ---- 用户数据表 ----
    list: (collection, params) => req('/' + collection + q(params)),
    get: (collection, key) => req('/' + collection + '/' + encodeURIComponent(key)),
    put: (collection, key, data) => req('/' + collection + '/' + encodeURIComponent(key), { method: 'PUT', body: data }),
    del: (collection, key) => req('/' + collection + '/' + encodeURIComponent(key), { method: 'DELETE' }),

    // ---- 下载队列 ----
    tasks: () => req('/downloads/tasks'),
    createTask: (d) => req('/downloads/tasks', { method: 'POST', body: d }),
    cancelTask: (key) => req('/downloads/tasks/' + encodeURIComponent(key) + '/cancel', { method: 'POST' }),
    retryTask: (key) => req('/downloads/tasks/' + encodeURIComponent(key) + '/retry', { method: 'POST' }),
    removeTask: (key) => req('/downloads/tasks/' + encodeURIComponent(key), { method: 'DELETE' }),

    downloadedComics: (limit, offset) => req('/downloads/comics' + q({ limit, offset })),
    downloadedDetail: (source, comicId) =>
      req('/downloads/comics/' + encodeURIComponent(source) + '/' + encodeURIComponent(comicId)),
    downloadedChapter: (source, comicId, chapterKey) =>
      req('/downloads/comics/' + encodeURIComponent(source) + '/' + encodeURIComponent(comicId) +
          '/chapters/' + encodeURIComponent(chapterKey)),
    deleteDownloaded: (source, comicId) =>
      req('/downloads/comics/' + encodeURIComponent(source) + '/' + encodeURIComponent(comicId), { method: 'DELETE' }),
    deleteDownloadedChapter: (source, comicId, chapterKey) =>
      req('/downloads/comics/' + encodeURIComponent(source) + '/' + encodeURIComponent(comicId) +
          '/chapters/' + encodeURIComponent(chapterKey), { method: 'DELETE' }),
    assetUrl: (p) => BASE + '/downloads/assets' + q(p),
    exportUrl: (source, comicId, format, chapters) =>
      BASE + '/downloads/comics/' + encodeURIComponent(source) + '/' + encodeURIComponent(comicId) +
      '/export' + q({ format: format || 'zip', chapters }),

    // ---- 存储 / 运行时 / 同步 / 备份 ----
    storageStats: () => req('/storage/stats'),
    clearCache: () => req('/storage/clear-cache', { method: 'POST' }),
    runtimeNetwork: () => req('/runtime/network'),
    setRuntimeNetwork: (d) => req('/runtime/network', { method: 'PUT', body: d }),
    syncStatus: () => req('/sync/status'),
    syncRun: (d) => req('/sync/run', { method: 'POST', body: d || {} }),
    backupExportUrl: (includeDownloads) => BASE + '/backup/export' + q({ includeDownloads }),
    backupImport: (json, restoreDownloads) =>
      req('/backup/import' + q({ restoreDownloads }), { method: 'POST', body: json }),

    // ---- WebSocket ----
    ws(onEvent, onState) {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      // WebSocket 握手不能自定义 header：同源靠 Cookie，跨源壳补一个 token 查询参数
      const AU = window.BREEZE_AUTH;
      const tk = AU && AU.token ? AU.token() : null;
      const socket = new WebSocket(proto + '://' + location.host + BASE + '/ws' +
        (tk ? '?token=' + encodeURIComponent(tk) : ''));
      socket.onopen = () => onState && onState(true);
      socket.onclose = () => onState && onState(false);
      socket.onerror = () => onState && onState(false);
      socket.onmessage = (e) => {
        try { onEvent && onEvent(JSON.parse(e.data)); } catch (_) { /* ignore */ }
      };
      return socket;
    }
  };
})();
