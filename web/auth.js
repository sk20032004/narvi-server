/* Breeze Web 登录与密码管理（网页端访问门禁）
   - 默认账号 admin / 密码 admin；密码经加盐 SHA-256 散列后保存在当前浏览器 localStorage；
   - 纯 JS SHA-256，http 环境（无 crypto.subtle）同样可用；
   - 勾选「自动登录」→ 会话写 localStorage（下次打开免登录）；未勾选 → 会话写 sessionStorage（仅当前标签会话）；
   - 修改密码后会话 tag 随散列前缀更新，其他浏览器/旧会话自动失效。 */
(function () {
  'use strict';
  const AUTH_KEY = 'breeze.auth.v1';
  const SESSION_KEY = 'breeze.session.v1';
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
  function makeSession(rec, prevToken) {
    return { u: rec.user, t: prevToken || randHex(16), tag: rec.hash.slice(0, 16), ts: Date.now() };
  }
  function session() {
    const rec = record();
    const ok = (s) => !!(s && typeof s === 'object' && s.u === rec.user && s.tag === rec.hash.slice(0, 16));
    let s = null;
    try { s = JSON.parse(ssGet(SESSION_KEY) || 'null'); } catch (_) {}
    if (ok(s)) return s;
    if (autoPref()) {
      try { s = JSON.parse(lsGet(SESSION_KEY) || 'null'); } catch (_) {}
      if (ok(s)) return s;
    }
    return null;
  }
  function isLoggedIn() { return !!session(); }
  function login(user, pass, auto) {
    const rec = record();
    const u = String(user == null ? '' : user).trim();
    const p = String(pass == null ? '' : pass);
    if (u !== rec.user || sha256Hex(rec.salt + ':' + p) !== rec.hash) {
      return { ok: false, error: '账号或密码错误，请重试' };
    }
    const sess = makeSession(rec);
    if (auto) {
      lsSet(SESSION_KEY, JSON.stringify(sess)); ssDel(SESSION_KEY); lsSet(AUTO_KEY, '1');
    } else {
      ssSet(SESSION_KEY, JSON.stringify(sess)); lsDel(SESSION_KEY); lsSet(AUTO_KEY, '0');
    }
    return { ok: true };
  }
  function logout() { lsDel(SESSION_KEY); ssDel(SESSION_KEY); }
  function changePassword(cur, next) {
    const rec = record();
    if (sha256Hex(rec.salt + ':' + String(cur == null ? '' : cur)) !== rec.hash) {
      return { ok: false, error: '当前密码不正确' };
    }
    const np = String(next == null ? '' : next);
    if (np.length < 4) return { ok: false, error: '新密码至少需要 4 位' };
    if (np.length > 64) return { ok: false, error: '新密码不能超过 64 位' };
    if (np === String(cur == null ? '' : cur)) return { ok: false, error: '新密码不能与当前密码相同' };
    const prev = session();
    const inLocal = !!lsGet(SESSION_KEY), inSess = !!ssGet(SESSION_KEY);
    const salt = randHex(16);
    const nr = {
      user: rec.user, salt: salt, hash: sha256Hex(salt + ':' + np),
      defaultPwd: np === DEFAULT_PASS, updatedAt: Date.now()
    };
    if (!saveRecord(nr)) return { ok: false, error: '无法保存到浏览器存储（localStorage 不可用）' };
    if (prev) {
      // 当前会话换用新 tag 保持登录；其他浏览器/旧会话因 tag 不匹配自动失效
      const sess = makeSession(nr, prev.t);
      if (inLocal) lsSet(SESSION_KEY, JSON.stringify(sess));
      else if (inSess) ssSet(SESSION_KEY, JSON.stringify(sess));
    }
    return { ok: true, record: nr };
  }

  window.BREEZE_AUTH = {
    DEFAULT_USER, DEFAULT_PASS, sha256Hex,
    record, user: () => record().user, isDefault: () => !!record().defaultPwd,
    verify: (u, p) => {
      const r = record();
      return String(u == null ? '' : u).trim() === r.user && sha256Hex(r.salt + ':' + String(p == null ? '' : p)) === r.hash;
    },
    autoPref, login, logout, isLoggedIn, session, changePassword
  };
})();
