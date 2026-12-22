/* Breeze Web 首页/数据缓存
 * IndexedDB 存储，带 TTL、容量上限（用户可在设置里调整）、LRU 淘汰与过期清理。
 * 只缓存插件返回的只读 JSON 数据，不缓存图片/下载资产。 */
(function () {
  'use strict';
  const DB_NAME = 'breeze-web-cache';
  const STORE = 'entries';
  const VERSION = 1;
  const MB = 1024 * 1024;
  const MAX_ITEM = 4 * MB;           // 单条最大 4MB，超大响应不进缓存
  const DEFAULTS = { limitMB: 256, ttlHours: 12, enabled: true, autoClean: true, serverLimitMB: 512 };

  let dbPromise = null;
  function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB 不可用'));
      const r = indexedDB.open(DB_NAME, VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains(STORE)) {
          const s = d.createObjectStore(STORE, { keyPath: 'key' });
          s.createIndex('at', 'at');
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }).catch(e => { dbPromise = null; throw e; });
    return dbPromise;
  }

  function cfg() {
    const n = (k, d, lo, hi) => {
      const v = Number(localStorage.getItem('breeze.cache.' + k));
      return Number.isFinite(v) && v > 0 ? Math.min(hi, Math.max(lo, v)) : d;
    };
    const flag = (k, d) => {
      const v = localStorage.getItem('breeze.cache.' + k);
      return v === null ? d : v === '1';
    };
    return {
      limitMB: n('limitMB', DEFAULTS.limitMB, 16, 8192),
      ttlHours: n('ttlHours', DEFAULTS.ttlHours, 0.1, 720),
      enabled: flag('enabled', DEFAULTS.enabled),
      autoClean: flag('autoClean', DEFAULTS.autoClean),
      serverLimitMB: n('serverLimitMB', DEFAULTS.serverLimitMB, 16, 8192)
    };
  }
  function setCfg(patch) {
    Object.keys(patch || {}).forEach(k => {
      const v = patch[k];
      localStorage.setItem('breeze.cache.' + k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    });
    if (patch && 'limitMB' in patch) prune();
  }
  const ttlMs = (hours) => (hours || cfg().ttlHours) * 3600 * 1000;
  const byteLen = (v) => {
    try { return new TextEncoder().encode(JSON.stringify(v)).length; } catch (_) { return 0; }
  };

  function tx(mode, fn) {
    return db().then(d => new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const s = t.objectStore(STORE);
      let out;
      try { out = fn(s, resolve, reject); } catch (e) { reject(e); }
      t.onerror = () => reject(t.error);
      if (out === undefined) t.oncomplete = () => resolve(null);
    }));
  }

  async function get(key) {
    if (!cfg().enabled) return null;
    try {
      return await tx('readwrite', (s, resolve) => {
        const q = s.get(key);
        q.onsuccess = () => {
          const e = q.result;
          if (!e) return resolve(null);
          if (e.expire && e.expire < Date.now()) { s.delete(key); return resolve(null); }
          e.at = Date.now();
          s.put(e);                       // 更新 LRU 访问时间
          resolve(e.value);
        };
        q.onerror = () => resolve(null);
        return q;
      });
    } catch (_) { return null; }
  }

  async function set(key, value, ttl) {
    if (!cfg().enabled || value == null) return false;
    const size = byteLen(value);
    if (!size || size > MAX_ITEM) return false;
    const now = Date.now();
    const entry = { key, value, size, at: now, ts: now, expire: now + (ttl || ttlMs()) };
    try {
      await tx('readwrite', (s, resolve) => {
        const q = s.put(entry);
        q.onsuccess = () => resolve(true);
        q.onerror = () => resolve(false);
        return q;
      });
      prune();
      return true;
    } catch (_) { return false; }
  }

  /** 清理：先删过期条目，再按 LRU 删到低于上限的 90% */
  async function prune() {
    try {
      return await tx('readwrite', (s, resolve) => {
        const all = s.getAll();
        all.onsuccess = () => {
          const now = Date.now();
          let items = (all.result || []).filter(e => {
            if (e.expire && e.expire < now) { s.delete(e.key); return false; }
            return true;
          });
          const limit = cfg().limitMB * MB;
          let total = items.reduce((a, e) => a + (e.size || 0), 0);
          let removed = 0;
          if (total > limit) {
            items.sort((a, b) => (a.at || 0) - (b.at || 0));
            const target = limit * 0.9;
            for (const e of items) {
              if (total <= target) break;
              s.delete(e.key); total -= (e.size || 0); removed++;
            }
          }
          resolve({ removed, bytes: Math.max(0, total) });
        };
        all.onerror = () => resolve(null);
        return all;
      });
    } catch (_) { return null; }
  }

  async function stats() {
    try {
      return await tx('readonly', (s, resolve) => {
        const q = s.getAll();
        q.onsuccess = () => {
          const c = cfg();
          const items = q.result || [];
          resolve({
            count: items.length,
            bytes: items.reduce((a, e) => a + (e.size || 0), 0),
            limitBytes: c.limitMB * MB,
            enabled: c.enabled,
            ttlHours: c.ttlHours,
            autoClean: c.autoClean,
            serverLimitMB: c.serverLimitMB
          });
        };
        q.onerror = () => resolve(null);
        return q;
      });
    } catch (_) { return null; }
  }

  async function clear() {
    try {
      await tx('readwrite', (s, resolve) => { const q = s.clear(); q.onsuccess = () => resolve(true); return q; });
      return true;
    } catch (_) { return false; }
  }
  async function remove(key) {
    try {
      await tx('readwrite', (s, resolve) => { const q = s.delete(key); q.onsuccess = () => resolve(true); return q; });
    } catch (_) {}
  }

  window.BREEZE_CACHE = { get, set, prune, stats, clear, remove, cfg, setCfg, ttlMs, DEFAULTS, MB };
})();
