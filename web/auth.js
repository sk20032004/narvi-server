/* Breeze Web 登录与密码管理（服务端统一鉴权，1.0.4）
   - 默认账号 admin / 密码 admin；权威凭据（加盐 SHA-256 摘要）保存在 NAS 服务端 app_meta；
   - 纯 JS SHA-256，http 环境（无 crypto.subtle）同样可用；网页只算摘要、不发明文密码；
   - 登录换取服务端会话 token：HttpOnly Cookie（同源 img / WebSocket 自动携带）+ Bearer 副本；
   - 勾选「自动登录」→ token 写 localStorage + 持久化 Cookie；未勾选 → sessionStorage + 会话 Cookie；
   - 修改密码同步服务端，其他浏览器/旧会话立即失效。 */
(function () {
  'use strict';
  const AUTH_KEY = 'breeze.auth.v1';
  const SESSION_KEY = 'breeze.session.v1';
  const TOKEN_KEY = 'breeze.token.v1';
  const AUTO_KEY = 'breeze.autoLogin';
  const DEFAULT_USER = 'admin';
  const DEFAULT_PASS = 'admin';
  const DEFAULT_SALT = 'breeze-web-default-v1';

  /* ---------- SHA-256 ---------- */
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  function utf8Bytes(str) {
    const out = [];
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const c2 = s.charCodeAt(++i);
        const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
    }
    return out;
  }
  function sha256Hex(str) {
    const bytes = utf8Bytes(str);
    const len = bytes.length;
    const total = ((len + 9 + 63) >> 6) << 6;
    const msg = new Uint8Array(total);
    for (let i = 0; i < len; i++) msg[i] = bytes[i];
    msg[len] = 0x80;
    const bits = len * 8;
    msg[total - 4] = (bits >>> 24) & 0xff;
    msg[total - 3] = (bits >>> 16) & 0xff;
    msg[total - 2] = (bits >>> 8) & 0xff;
    msg[total - 1] = bits & 0xff;
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a,
        h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = ((msg[off + i * 4] << 24) | (msg[off + i * 4 + 1] << 16) |
                (msg[off + i * 4 + 2] << 8) | msg[off + i * 4 + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(x => ('00000000' + x.toString(16)).slice(-8)).join('');
  }

  /* ---------- 存储 ---------- */
  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (_) { return false; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (_) {} }
  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (_) { return null; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); return true; } catch (_) { return false; } }
  function ssDel(k) { try { sessionStorage.removeItem(k); } catch (_) {} }
  function randHex(n) {
    const a = new Uint8Array(n);
    try { (window.crypto || window.msCrypto).getRandomValues(a); }
    catch (_) { for (let i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256); }
    return Array.prototype.map.call(a, x => ('0' + x.toString(16)).slice(-2)).join('');
  }

  /* ---------- 账号记录 ---------- */
  function defaultRecord() {
    return {
      user: DEFAULT_USER, salt: DEFAULT_SALT,
      hash: sha256Hex(DEFAULT_SALT + ':' + DEFAULT_PASS),
      defaultPwd: true, updatedAt: 0
    };
  }
  function record() {
    const raw = lsGet(AUTH_KEY);
    if (raw) {
      try {
        const r = JSON.parse(raw);
        if (r && r.user && r.salt && r.hash) {
          return {
            user: String(r.user), salt: String(r.salt), hash: String(r.hash),
            defaultPwd: !!r.defaultPwd, updatedAt: Number(r.updatedAt) || 0
          };
        }
      } catch (_) {}
    }
    return defaultRecord();
  }
  function saveRecord(r) { return lsSet(AUTH_KEY, JSON.stringify(r)); }
  function autoPref() { return lsGet(AUTO_KEY) !== '0'; }
  /* ---------- 服务端会话 token ---------- */
  function token() { return ssGet(TOKEN_KEY) || (autoPref() ? lsGet(TOKEN_KEY) : null); }
  function setToken(t, auto) {
    if (!t) return;
    if (auto) { lsSet(TOKEN_KEY, t); ssDel(TOKEN_KEY); lsSet(AUTO_KEY, '1'); }
    else { ssSet(TOKEN_KEY, t); lsDel(TOKEN_KEY); lsSet(AUTO_KEY, '0'); }
  }
  function clearToken() { lsDel(TOKEN_KEY); ssDel(TOKEN_KEY); lsDel(SESSION_KEY); ssDel(SESSION_KEY); }
  /** 旧版仅用于兼容展示，不再作为登录依据 */
  function session() {
    try { return JSON.parse(ssGet(SESSION_KEY) || lsGet(SESSION_KEY) || 'null'); } catch (_) { return null; }
  }
  function isLoggedIn() { return !!token(); }

  /** 服务端权威状态：登录态、账号、salt、是否默认密码（公开接口） */
  let _statusPromise = null;
  async function serverStatus() {
    if (_statusPromise) return _statusPromise;
    _statusPromise = (async () => {
      try {
        const r = await fetch('/api/v1/auth/status', { credentials: 'same-origin' });
        const d = await r.json();
        if (d && d.user) {
          const rec = record();
          saveRecord({ user: String(d.user), salt: String(d.salt || rec.salt),
            hash: rec.hash, defaultPwd: !!d.defaultPwd, updatedAt: rec.updatedAt });
        }
        return d || null;
      } catch (_) { return null; }
      finally { _statusPromise = null; }
    })();
    return _statusPromise;
  }
  async function login(user, pass, auto) {
    const u = String(user == null ? '' : user).trim();
    const p = String(pass == null ? '' : pass);
    const st = await serverStatus();
    const salt = (st && st.salt) || record().salt;
    let res, d = null;
    try {
      res = await fetch('/api/v1/auth/login', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user: u, passHash: sha256Hex(salt + ':' + p), remember: !!auto })
      });
      try { d = await res.json(); } catch (_) {}
    } catch (_) { return { ok: false, error: '无法连接服务端，请检查 NAS 服务状态' }; }
    if (!res.ok || !d || !d.ok || !d.token) {
      return { ok: false, error: (d && d.error && d.error.message) || '账号或密码错误，请重试' };
    }
    setToken(d.token, !!auto);
    return { ok: true };
  }
  async function logout() {
    try {
      await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch (_) {}
    clearToken();
  }
  /** 401 时本地清理，不再发请求；回到登录页且不自动重登 */
  function logoutLocal() { clearToken(); }
  async function changePassword(cur, next) {
    const np = String(next == null ? '' : next);
    if (np.length < 4) return { ok: false, error: '新密码至少需要 4 位' };
    if (np.length > 64) return { ok: false, error: '新密码不能超过 64 位' };
    if (np === String(cur == null ? '' : cur)) return { ok: false, error: '新密码不能与当前密码相同' };
    const st = await serverStatus();
    const salt = (st && st.salt) || record().salt;
    const curHash = sha256Hex(salt + ':' + String(cur == null ? '' : cur));
    const newSalt = randHex(16);
    const newHash = sha256Hex(newSalt + ':' + np);
    let res, d = null;
    try {
      res = await fetch('/api/v1/auth/password', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (token() || '') },
        body: JSON.stringify({ curHash, newSalt, newHash })
      });
      try { d = await res.json(); } catch (_) {}
    } catch (_) { return { ok: false, error: '无法连接服务端，请检查 NAS 服务状态' }; }
    if (!res.ok || !d || !d.ok) {
      return { ok: false, error: (d && d.error && d.error.message) || '修改失败' };
    }
    const rec = record();
    const nr = { user: rec.user, salt: newSalt, hash: newHash,
      defaultPwd: np === DEFAULT_PASS, updatedAt: Date.now() };
    saveRecord(nr);
    if (d.token) setToken(d.token, autoPref());
    return { ok: true, record: nr };
  }

  window.BREEZE_AUTH = {
    DEFAULT_USER, DEFAULT_PASS, sha256Hex,
    record, user: () => record().user, isDefault: () => !!record().defaultPwd,
    verify: (u, p) => {
      const r = record();
      return String(u == null ? '' : u).trim() === r.user && sha256Hex(r.salt + ':' + String(p == null ? '' : p)) === r.hash;
    },
    token, autoPref, login, logout, logoutLocal, isLoggedIn, session, changePassword, serverStatus
  };
})();
