/* Breeze Web — 项目版本更新检查（设置 → 关于）
   - 静默检查：启动后后台请求 GitHub Releases，不弹提示、不打断使用；失败静默退避重试
   - 状态缓存：localStorage breeze.appUpdate.v1，6 小时内不重复请求
   - 用户可控：设置里可关闭静默检查、手动「立即检查」；发现新版本时提供「前往更新」入口
   - 浏览器直连 GitHub API（api.github.com 允许 CORS），不依赖 NAS 服务端出网 */
(function () {
  'use strict';

  const REPO = 'sk20032004/narvi-server';
  const REPO_URL = 'https://github.com/' + REPO;
  const RELEASES_URL = REPO_URL + '/releases';
  const API_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
  const STATE_KEY = 'breeze.appUpdate.v1';
  const SILENT_KEY = 'breeze.appUpdate.silent';
  const CHECK_MS = 6 * 3600 * 1000;   // 静默检查周期：6 小时
  const RETRY_MS = 30 * 60 * 1000;    // 失败退避：30 分钟
  const APP_VERSION = '1.0.0';        // 与仓库根目录 VERSION 保持一致

  let _st = null;
  let _running = null;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }

  function state() {
    if (!_st) {
      try {
        const s = JSON.parse(lsGet(STATE_KEY) || 'null');
        _st = (s && typeof s === 'object') ? s : {};
      } catch (_) { _st = {}; }
    }
    return _st;
  }
  function save(s) {
    _st = s;
    lsSet(STATE_KEY, JSON.stringify(s));
    refreshNav();
  }
  function silentEnabled() { return lsGet(SILENT_KEY) !== '0'; }
  function setSilent(on) { lsSet(SILENT_KEY, on ? '1' : '0'); }

  /** 语义化版本比较：>0 表示 a 更新，0 相等，<0 表示 a 更旧；忽略 v 前缀与预发布后缀 */
  function cmpVer(a, b) {
    const parse = (s) => String(s == null ? '' : s).replace(/^v/i, '').split(/[.\-+]/)
      .map(x => { const n = parseInt(x, 10); return isNaN(n) ? 0 : n; });
    const A = parse(a), B = parse(b), n = Math.max(A.length, B.length);
    for (let i = 0; i < n; i++) {
      const d = (A[i] || 0) - (B[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  async function fetchJson(url, ms) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms || 9000);
    try {
      const r = await fetch(url, {
        signal: ctl.signal, cache: 'no-store',
        headers: { 'Accept': 'application/vnd.github+json' }
      });
      if (r.status === 404) return { __404: true };
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  async function doCheck() {
    const d = await fetchJson(API_URL, 9000);
    if (d && d.__404) {
      // 仓库尚未发布任何 Release：不是错误，提示暂无正式版本
      return { ok: true, noRelease: true, latest: '', url: RELEASES_URL,
               publishedAt: '', notes: '', checkedAt: Date.now(), hasUpdate: false, error: '' };
    }
    const tag = String((d && d.tag_name) || '').trim();
    if (!tag) throw new Error('未返回版本号');
    return {
      ok: true, noRelease: false, latest: tag,
      url: (d && d.html_url) || (RELEASES_URL + '/tag/' + tag),
      publishedAt: (d && d.published_at) || '',
      notes: String((d && d.body) || '').replace(/\r/g, '').slice(0, 600),
      checkedAt: Date.now(),
      hasUpdate: cmpVer(tag, APP_VERSION) > 0,
      error: ''
    };
  }

  /** 静默确保检查完成；force=true 为用户手动「立即检查」 */
  function ensure(force) {
    const now = Date.now(), prev = state();
    if (!force && prev && prev.ok && prev.checkedAt && (now - prev.checkedAt) < CHECK_MS) return Promise.resolve(prev);
    if (!force && prev && prev.retryAt && now < prev.retryAt) return Promise.resolve(prev);
    if (_running) return _running;
    _running = (async () => {
      try {
        const s = await doCheck();
        save(s);
        return s;
      } catch (e) {
        const s = Object.assign({}, prev || {}, {
          ok: false, hasUpdate: false,
          error: (e && e.message) || String(e),
          retryAt: Date.now() + RETRY_MS
        });
        save(s);
        return s;
      } finally { _running = null; }
    })();
    return _running;
  }

  /** 刷新设置侧栏「关于」与主侧栏「设置」上的更新角标 */
  function refreshNav() {
    const s = state();
    const has = !!(s && s.ok && s.hasUpdate);
    const mark = (el) => {
      if (!el) return;
      el.classList.toggle('has-news', has);
      if (has) el.setAttribute('data-news', '1'); else el.removeAttribute('data-news');
    };
    try {
      document.querySelectorAll('.set-nav-item[data-tab="about"]').forEach(mark);
      document.querySelectorAll('.sidebar .nav-item[data-nav="settings"]').forEach(mark);
    } catch (_) {}
  }

  window.BREEZE_UPDATE = {
    REPO, REPO_URL, RELEASES_URL, APP_VERSION,
    state, cmpVer, silentEnabled, setSilent, refreshNav,
    ensure,
    checkNow: () => ensure(true),
    /** 启动入口：仅在开关打开时静默执行，绝不抛错、绝不弹提示 */
    start() {
      if (!silentEnabled()) return Promise.resolve(null);
      return ensure(false).then(() => { refreshNav(); return state(); }).catch(() => null);
    }
  };
})();
