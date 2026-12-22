/* Breeze 图片超分服务客户端：/upscale/*（Nginx 同源反代到 breeze-upscale 容器，调用飞牛 NAS 核显）
 * Windows 桌面端由 Electron preload 注入 BREEZE_DESKTOP.upscaleBase，改连客户端内置的本机超分服务（调用本机显卡）。 */
(function () {
  'use strict';
  const NATIVE = window.BREEZE_DESKTOP || null;
  const BASE = (NATIVE && NATIVE.upscaleBase) || '/upscale';
  let ANDROID = null; // 由安卓 WebView 在页面加载完成后注入（本地手机 GPU 超分服务）
  const CFG_KEY = 'breeze.upscale.v2';
  const DEFAULTS = { auto: false, threshold: 'p1080', concurrency: 8, tileSize: 256, mode: 'quality', noise: 'noise1' };
  const NOISE_NUM = { conservative: 0, noise0: -1, noise1: 1, noise2: 2, noise3: 3 };

  const st = {
    config: null, jobs: [], rev: {}, completed: {}, pageDone: {}, localEnhanced: 0, autoSince: 0,
    loaded: false, error: '', active: 0
  };
  let system = null, systemAt = 0, systemPromise = null;
  let timer = null, started = false, loadingPromise = null, lastSig = '';

  async function req(path, opts) {
    const o = opts || {};
    const init = { method: o.method || 'GET', headers: {} };
    if (o.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
    }
    let res;
    try { res = await fetch(BASE + path, init); }
    catch (e) { throw new Error('无法连接超分服务：' + (e && e.message ? e.message : e)); }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || ('超分服务返回 HTTP ' + res.status));
    return data;
  }

  function emit() {
    try { window.dispatchEvent(new CustomEvent('breeze:upscale', { detail: st })); } catch (_) {}
  }
  function mirrorConfig(cfg) {
    try { if (cfg) localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (_) {}
  }
  function applyState(d) {
    if (!d || typeof d !== 'object') return false;
    const cfg = Object.assign({}, DEFAULTS, d.config || {});
    st.config = cfg;
    st.jobs = Array.isArray(d.jobs) ? d.jobs : [];
    st.rev = d.rev && typeof d.rev === 'object' ? d.rev : {};
    st.completed = d.completed && typeof d.completed === 'object' ? d.completed : {};
    st.pageDone = d.pageDone && typeof d.pageDone === 'object' ? d.pageDone : {};
    st.localEnhanced = Number(d.enhanced || 0); // 桌面端本机实时增强缓存张数（设置页展示）
    st.autoSince = Number(d.autoSince || 0);
    st.loaded = true;
    st.error = '';
    st.active = st.jobs.filter(j => j.status === 'queued' || j.status === 'running').length;
    mirrorConfig(cfg);
    let sig = '';
    try { sig = JSON.stringify([cfg, st.jobs, st.rev, st.completed]); } catch (_) { sig = String(Date.now()); }
    const changed = sig !== lastSig;
    lastSig = sig;
    return changed;
  }

  async function load(opts) {
    const o = opts || {};
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      try {
        const d = await req('/state');
        const changed = applyState(d);
        if (changed || o.force) emit();
      } catch (e) {
        const msg = (e && e.message) || String(e);
        const was = st.error;
        st.error = msg;
        if (was !== msg || o.force) emit();
      } finally {
        loadingPromise = null;
      }
      return st;
    })();
    return loadingPromise;
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    let delay = 6000;
    if (st.active > 0) delay = 1200;
    else if (document.hidden) delay = 20000;
    else if (!st.loaded) delay = 3000;
    timer = setTimeout(async () => {
      timer = null;
      await load({ silent: true });
      schedule();
    }, delay);
  }
  function start() {
    if (started) return;
    started = true;
    load({ silent: true }).then(schedule, schedule);
  }

  async function saveConfig(patch) {
    const body = Object.assign({}, patch || {});
    const d = await req('/config', { method: 'POST', body });
    if (d && d.config) {
      st.config = Object.assign({}, DEFAULTS, d.config);
      mirrorConfig(st.config);
      emit();
    }
    return st.config;
  }

  /** opts: { chapterFrom, chapterTo, pageFrom, pageTo, force } —— 不传即超分全部章节 */
  async function enqueue(source, comicId, title, opts) {
    const body = Object.assign({ source, comicId, title: title || '' }, opts || {});
    const d = await req('/jobs', { method: 'POST', body });
    await load({ silent: true });
    emit();
    return d || {};
  }
  async function cancel(id) { const d = await req('/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }); await load({ silent: true }); emit(); return d; }
  async function retry(id) { const d = await req('/jobs/' + encodeURIComponent(id) + '/retry', { method: 'POST', body: {} }); await load({ silent: true }); emit(); return d; }
  async function remove(id) { const d = await req('/jobs/' + encodeURIComponent(id), { method: 'DELETE' }); await load({ silent: true }); emit(); return d; }
  async function clearFinished() { const d = await req('/jobs/clear', { method: 'POST', body: {} }); await load({ silent: true }); emit(); return d; }
  async function forget(source, comicId) {
    try {
      await req('/forget', { method: 'POST', body: { source, comicId } });
      await load({ silent: true });
      emit();
    } catch (_) { /* 超分服务不可用时忽略 */ }
  }

  async function systemInfo(refresh) {
    if (!refresh && system && Date.now() - systemAt < 60000) return system;
    if (systemPromise) return systemPromise;
    systemPromise = (async () => {
      try {
        const d = await req('/system' + (refresh ? '?refresh=1' : ''));
        system = d || {};
        systemAt = Date.now();
        return system;
      } catch (e) {
        const msg = (e && e.message) || String(e);
        if (refresh || !system) {
          system = {
            ok: false, supported: false, summary: '无法获取显卡信息：' + msg, reason: msg,
            gpus: [], engines: [], cpu: {}, memory: {}, devices: {}, vulkan: {}, error: msg
          };
          systemAt = Date.now();
        }
        return system;
      } finally {
        systemPromise = null;
      }
    })();
    return systemPromise;
  }

  function revFor(source, comicId, chapterKey) {
    const c = st.rev[String(source || '') + ':' + String(comicId || '')];
    if (!c) return 0;
    return Number(c[String(chapterKey == null ? '' : chapterKey)] || c._comic || 0) || 0;
  }
  function withRev(url, rev) {
    if (!url || !rev) return url || '';
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + encodeURIComponent(String(rev));
  }
  function jobPct(job) {
    if (!job) return 0;
    if (job.status === 'done') return 100;
    const total = Number(job.totalPages || 0);
    const done = Number(job.donePages || 0);
    if (total > 0) {
      const p = Math.floor(done / total * 100);
      return job.status === 'running' ? Math.min(99, p) : Math.min(100, p);
    }
    return job.status === 'running' ? 2 : 0;
  }
  function comicStats(source, comicId, chapterCount) {
    const prefix = String(source || '') + ':' + String(comicId || '') + ':';
    let done = 0;
    Object.keys(st.completed || {}).forEach(k => { if (k.indexOf(prefix) === 0) done++; });
    const total = Number(chapterCount || 0);
    let activeJob = null, lastJob = null;
    (st.jobs || []).forEach(j => {
      if (j.source === source && String(j.comicId) === String(comicId)) {
        if (!lastJob) lastJob = j;
        if ((j.status === 'queued' || j.status === 'running') && !activeJob) activeJob = j;
      }
    });
    return {
      done: done, total: total,
      fully: total > 0 && done >= total && !activeJob,
      activeJob: activeJob, lastJob: lastJob,
      pct: activeJob ? jobPct(activeJob) : (total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0)
    };
  }
  function cachedConfig() {
    try {
      const o = JSON.parse(localStorage.getItem(CFG_KEY) || '{}') || {};
      return Object.assign({}, DEFAULTS, o);
    } catch (_) { return Object.assign({}, DEFAULTS); }
  }

  /** 安卓 WebView 注入本地超分服务地址（比脚本加载晚，故用 setter 而不是启动时读取）。 */
  function setAndroidNative(o) {
    if (!o || !o.upscaleBase) return;
    ANDROID = o;
  }

  /** 桌面端 / 安卓端：开启「自动超分」后把阅读器图片转到本机超分服务，
   *  用本机显卡（Windows）或手机 GPU（Android）实时增强；网页端一律返回原 URL。
   *  安卓端的批量超分任务仍走 NAS /upscale，只有阅读图片走手机本地。 */
  function enhanceUrl(raw) {
    const local = ANDROID && ANDROID.upscaleBase;
    if ((!NATIVE && !local) || !raw) return raw || '';
    const cfg = st.config || cachedConfig();
    if (!cfg || !cfg.auto) return raw;
    let abs;
    try { abs = new URL(raw, window.location.href).href; } catch (_) { return raw; }
    let out = (local || BASE) + '/image?url=' + encodeURIComponent(abs);
    if (local) {
      const noise = NOISE_NUM[cfg.noise] == null ? 1 : NOISE_NUM[cfg.noise];
      const tile = Math.min(400, Math.max(0, Number(cfg.tileSize) || 0));
      out += '&n=' + noise + '&t=' + tile + '&s=2';
    }
    return out;
  }

  window.BREEZE_UPSCALE = {
    BASE, NATIVE, CFG_KEY, DEFAULTS, state: st,
    load, start, saveConfig, systemInfo, refreshSystem: () => systemInfo(true),
    enqueue, cancel, retry, remove, clearFinished, forget,
    revFor, withRev, jobPct, comicStats, cachedConfig, enhanceUrl, setAndroidNative
  };
  if (window.BREEZE_ANDROID) setAndroidNative(window.BREEZE_ANDROID);
})();
