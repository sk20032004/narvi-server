/* Breeze Web — 网页端主程序（克隆 Breeze 客户端 UI / 功能，新增下载管理） */
(function () {
  'use strict';

  const A = window.API;
  const $app = document.getElementById('app');

  /* 漫画 Logo：增强后的动漫女孩插画（供侧栏与登录页复用） */
  const COMIC_LOGO = '<img class="comic-logo" src="./logo.png" alt="Breeze 漫画">';

  /* ---------------- state ---------------- */
  const S = {
    plugins: [], plugin: null, info: null,
    tabs: [], tab: 0,
    view: 'home', params: {},
    ws: null, wsOnline: false,
    cache: {}, scroll: {}, history: [],
    taskSnapshot: [],
    lastError: ''
  };
  window.BREEZE_STATE = S;

  /* ---------------- utils ---------------- */
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const val = (v, d = '') => v == null || v === '' ? d : v;
  const fmtBytes = (n) => {
    if (!n && n !== 0) return '-';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; n = Number(n);
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(2)) + ' ' + u[i];
  };
  const fmtTime = (t) => { try { return new Date(Number(t)).toLocaleString('zh-CN'); } catch (_) { return val(t, '-'); } };
  const j = (o) => { try { return JSON.stringify(o); } catch (_) { return '{}'; } };

  /* ---------------- 主题（默认浅白） ---------------- */
  const THEMES = ['light', 'dark', 'system'];
  const mqDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function themePref() {
    try {
      const t = localStorage.getItem('breeze.theme') || 'light';
      return THEMES.includes(t) ? t : 'light';
    } catch (_) { return 'light'; }
  }
  function applyTheme(pref) {
    const p = THEMES.includes(pref) ? pref : 'light';
    const resolved = p === 'system' ? (mqDark && mqDark.matches ? 'dark' : 'light') : p;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = p;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#101114' : '#ffffff');
    return resolved;
  }
  function setTheme(pref) {
    const p = THEMES.includes(pref) ? pref : 'light';
    try { localStorage.setItem('breeze.theme', p); } catch (_) {}
    applyTheme(p);
    return p;
  }

  /* ---------------- 主题色（默认绿色） ---------------- */
  const ACCENTS = [
    { id: 'green', name: '绿色', color: '#10b981' },
    { id: 'blue', name: '蓝色', color: '#3b82f6' },
    { id: 'cyan', name: '青色', color: '#06b6d4' },
    { id: 'orange', name: '橙色', color: '#f59e0b' },
    { id: 'red', name: '红色', color: '#ef4444' },
    { id: 'purple', name: '紫色', color: '#8b5cf6' },
    { id: 'pink', name: '粉色', color: '#ec4899' },
    { id: 'yellow', name: '黄色', color: '#eab308' }
  ];
  function accentPref() {
    try {
      const id = localStorage.getItem('breeze.accent') || 'green';
      return ACCENTS.some(a => a.id === id) ? id : 'green';
    } catch (_) { return 'green'; }
  }
  function hexRgba(hex, alpha) {
    const h = String(hex || '#10b981').replace('#', '');
    const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }
  function applyAccent(id) {
    const a = ACCENTS.find(x => x.id === id) || ACCENTS[0];
    const r = document.documentElement;
    r.style.setProperty('--breeze-accent', a.color);
    r.style.setProperty('--breeze-accent-soft', hexRgba(a.color, 0.13));
    r.dataset.accent = a.id;
    return a;
  }
  function setAccent(id) {
    const a = applyAccent(id);
    try { localStorage.setItem('breeze.accent', a.id); } catch (_) {}
    return a;
  }
  if (mqDark) {
    const onScheme = () => { if (themePref() === 'system') applyTheme('system'); };
    if (mqDark.addEventListener) mqDark.addEventListener('change', onScheme);
    else if (mqDark.addListener) mqDark.addListener(onScheme);
  }
  applyTheme(themePref());
  applyAccent(accentPref());

  /* ---------------- 登录门禁（默认账号 admin / 密码 admin；凭据散列存当前浏览器） ---------------- */
  const AUTH = window.BREEZE_AUTH;
  function loginHtml() {
    /* 安卓客户端：不回显默认账号，也不展示默认凭据明文（用 X 占位） */
    const NATIVE = document.documentElement.classList.contains('native-android');
    const userName = NATIVE ? '' : (AUTH ? AUTH.user() : 'admin');
    const isDefault = AUTH ? AUTH.isDefault() : true;
    return '<div class="login-card" role="dialog" aria-modal="true" aria-label="登录 Breeze Web">' +
      '<div class="login-brand"><div class="login-logo">' + COMIC_LOGO + '</div>' +
        '<div><div class="login-title">Breeze Web</div><div class="login-sub">登录以继续访问漫画库</div></div></div>' +
      '<form id="loginForm" autocomplete="off" novalidate>' +
        '<div class="login-field"><label for="loginUser">账号</label>' +
          '<input id="loginUser" name="username" type="text" value="' + esc(userName) + '" autocomplete="username" placeholder="请输入账号" spellcheck="false"></div>' +
        '<div class="login-field"><label for="loginPass">密码</label><div class="pw-wrap">' +
          '<input id="loginPass" name="password" type="password" value="" autocomplete="current-password" placeholder="请输入密码">' +
          '<button type="button" class="pw-eye" id="loginEye" title="显示 / 隐藏密码" aria-label="显示或隐藏密码">' + icon('eye') + '</button>' +
        '</div></div>' +
        '<label class="login-auto" for="loginAuto"><input type="checkbox" id="loginAuto"><span class="cbx"></span>' +
          '<span>自动登录</span><em>下次打开自动进入</em></label>' +
        '<div class="login-err" id="loginErr" role="alert"></div>' +
        '<button type="submit" class="login-btn" id="loginBtn">登 录</button>' +
      '</form>' +
      (isDefault ? '<div class="login-hint" id="loginHint">' + (NATIVE
        ? '首次使用默认账号 <b>X</b> · 密码 <b>X</b>，登录后可在「设置 → 安全」中修改'
        : '首次使用默认账号 <b>admin</b> · 密码 <b>admin</b>，登录后可在「设置 → 安全」中修改') + '</div>' : '') +
      '<div class="login-foot">Breeze Web · NAS 本地服务</div>' +
      '</div>';
  }
  function showLogin() {
    if (document.getElementById('loginScreen')) return;
    if (!AUTH) return startApp();
    document.documentElement.classList.add('app-locked');
    $app.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.id = 'loginScreen';
    wrap.className = 'login-screen';
    wrap.innerHTML = loginHtml();
    document.body.appendChild(wrap);
    // 动态壁纸仅作为登录界面背景；主应用保持纯色主题背景
    if (window.BREEZE_WALLPAPER) window.BREEZE_WALLPAPER.attach(wrap);
    const card = wrap.querySelector('.login-card');
    const form = wrap.querySelector('#loginForm');
    const userEl = wrap.querySelector('#loginUser');
    const passEl = wrap.querySelector('#loginPass');
    const autoEl = wrap.querySelector('#loginAuto');
    const errEl = wrap.querySelector('#loginErr');
    const eye = wrap.querySelector('#loginEye');
    autoEl.checked = AUTH.autoPref();
    const fail = (msg) => {
      errEl.textContent = msg;
      errEl.classList.add('show');
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
      passEl.focus(); passEl.select();
    };
    eye.onclick = () => {
      const show = passEl.type === 'password';
      passEl.type = show ? 'text' : 'password';
      eye.classList.toggle('on', show);
      eye.innerHTML = icon(show ? 'eye-off' : 'eye');
      passEl.focus();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      errEl.classList.remove('show');
      const u = (userEl.value || '').trim() || AUTH.DEFAULT_USER;
      const p = passEl.value || '';
      if (!p) return fail('请输入密码');
      const btn = document.getElementById('loginBtn');
      if (btn) { btn.disabled = true; btn.textContent = '登录中…'; }
      let r;
      try { r = await AUTH.login(u, p, !!autoEl.checked); }
      catch (_) { r = { ok: false, error: '无法连接服务端，请检查 NAS 服务状态' }; }
      if (btn) { btn.disabled = false; btn.textContent = '登 录'; }
      if (!r || !r.ok) return fail((r && r.error) || '登录失败，请重试');
      if (window.BREEZE_WALLPAPER) window.BREEZE_WALLPAPER.detach();
      wrap.remove();
      document.documentElement.classList.remove('app-locked');
      startApp();
      setTimeout(() => toast('欢迎回来，' + AUTH.user()), 350);
    };
    setTimeout(() => { try { passEl.focus(); } catch (_) {} }, 80);
  }
  async function logout() {
    if (AUTH) { try { await AUTH.logout(); } catch (_) {} }
    location.reload();
  }

  function toast(msg, err) {
    document.querySelectorAll('.toast').forEach(e => e.remove());
    const d = document.createElement('div');
    d.className = 'toast' + (err ? ' err' : '');
    d.textContent = msg;
    document.body.appendChild(d);
    setTimeout(() => d.remove(), err ? 5000 : 2600);
  }
  /** 通用二次确认弹窗，返回 Promise<boolean> */
  function confirmDialog(opt) {
    const o = opt || {};
    return new Promise(resolve => {
      const mask = document.createElement('div');
      mask.className = 'modal-mask confirm-mask';
      mask.innerHTML = '<div class="modal confirm-modal" role="dialog" aria-modal="true">' +
        '<h3>' + esc(o.title || '确认操作') + '</h3>' +
        '<div class="confirm-msg">' + esc(o.message || '确定要继续吗？') + '</div>' +
        '<div class="modal-foot">' +
        '<button class="btn" data-cf="0">' + esc(o.cancelText || '取消') + '</button>' +
        '<button class="btn ' + (o.danger === false ? 'primary' : 'danger-solid') + '" data-cf="1">' + esc(o.okText || '确定') + '</button>' +
        '</div></div>';
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
      };
      const done = (v) => {
        document.removeEventListener('keydown', onKey, true);
        if (mask.parentNode) mask.remove();
        resolve(v);
      };
      mask.onclick = (e) => { if (e.target === mask) done(false); };
      mask.querySelectorAll('[data-cf]').forEach(btn => btn.onclick = () => done(btn.dataset.cf === '1'));
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(mask);
      const okBtn = mask.querySelector('[data-cf="1"]');
      if (okBtn) okBtn.focus();
    });
  }
  function icon(n) {
    const p = {
      home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
      shelf: '<path d="M4 4h6v16H4zM14 4h6v16h-6z"/><path d="M6 9h2M16 9h2"/>',
      wall: '<rect x="3" y="4" width="7.2" height="7" rx="1.6"/><rect x="13.8" y="4" width="7.2" height="7" rx="1.6"/><rect x="3" y="13" width="7.2" height="7" rx="1.6"/><rect x="13.8" y="13" width="7.2" height="7" rx="1.6"/>',
      play: '<path d="M8 5.4v13.2L19 12 8 5.4Z"/>',
      download: '<path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/>',
      user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.6 20c.8-3.6 3.8-5.4 7.4-5.4s6.6 1.8 7.4 5.4"/>',
      shield: '<path d="M12 3 5 6v5.2c0 4.3 2.9 7.6 7 9.8 4.1-2.2 7-5.5 7-9.8V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
      eye: '<path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
      'eye-off': '<path d="M4 4l16 16"/><path d="M9.9 5.9A9.4 9.4 0 0 1 12 5.8c6 0 9.5 6.2 9.5 6.2a16 16 0 0 1-2.7 3.5M6.2 7.3A16 16 0 0 0 2.5 12S6 18.2 12 18.2c1.2 0 2.3-.2 3.3-.6"/><path d="M9.8 9.8a3 3 0 0 0 4.4 4.4"/>',
      plugins: '<path d="M4 7h7V4h2v3h7v4h-3v2h3v4h-7v3h-2v-3H4v-4h3v-2H4V7Z"/>',
      more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
      settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
      refresh: '<path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 4v7h-7"/>',
      close: '<path d="M5 5l14 14M19 5 5 19"/>',
      back: '<path d="m14 5-7 7 7 7"/>',
      'skip-prev': '<path d="M19 6v12l-9-6 9-6Z"/><path d="M6 6v12"/>',
      'skip-next': '<path d="M5 6v12l9-6-9-6Z"/><path d="M18 6v12"/>',
      list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
      tune: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
      store: '<path d="M5 8h14l-1.1 11.2a1 1 0 0 1-1 .8H7.1a1 1 0 0 1-1-.8L5 8Z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>',
      globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/>',
      database: '<ellipse cx="12" cy="5.5" rx="7" ry="3"/><path d="M5 5.5v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6"/><path d="M5 11.5v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6"/>',
      archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>',
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.5h.01"/>',
      image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-4.5 4 3.2 2.5-2L20 17"/>',
      wand: '<path d="M5 19 16 8"/><path d="m14 4.5 1.2 2.3 2.3 1.2-2.3 1.2L14 11.5l-1.2-2.3L10.5 8l2.3-1.2L14 4.5Z"/><path d="m19 13 .6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4Z"/>',
      hd: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 9v6M7 12h3M10.5 9v6M14 15V9h1.8a3 3 0 0 1 0 6H14Z"/>',
      speed: '<path d="M4.5 17a8 8 0 1 1 15 0"/><path d="m12 13 4-4"/><circle cx="12" cy="13" r="1.3"/>',
      grid: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>',
      strategy: '<circle cx="12" cy="12" r="8"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
      noise: '<path d="M3.5 12c1.9-3.6 3.8-3.6 5.7 0s3.8 3.6 5.7 0 3.8-3.6 5.6 0"/><path d="M3.5 16.5c1.9-2.2 3.8-2.2 5.7 0s3.8 2.2 5.7 0 3.8-2.2 5.6 0" opacity=".55"/>',
      'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.2 2.6 2.6 5-5.4"/>',
      link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
      file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
      warn: '<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4.5"/><path d="M12 17.2h.01"/>',
      cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.6" y="9.6" width="4.8" height="4.8" rx=".8"/><path d="M9 2.5V6M15 2.5V6M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5"/>',
      trash: '<path d="M4 7h16"/><path d="M9.2 7V4.6h5.6V7"/><path d="M6.6 7l.9 12.1a1 1 0 0 0 1 .9h7a1 1 0 0 0 1-.9L17.4 7"/><path d="M10.2 11v5M13.8 11v5"/>',
      chevron: '<path d="m9 6 6 6-6 6"/>'
    }[n] || '';
    return '<svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
  }
  function loading(text) { return '<div class="loading"><div class="spinner"></div>' + esc(text || '加载中…') + '</div>'; }
  function errorBox(e) {
    return '<div class="error-box"><div style="font-size:15px;margin-bottom:8px">加载失败' +
      (S.plugin ? '（当前插件：' + esc(pluginName(S.plugin)) + '）' : '') + '</div>' +
      '<div style="max-width:820px;margin:0 auto;word-break:break-word;font-size:12.5px">' + esc(e.message || e) + '</div>' +
      '<div style="margin-top:16px;display:flex;gap:8px;justify-content:center">' +
      '<button class="btn" onclick="BREEZE.reload(true)">清除缓存并重试</button>' +
      (S.plugins.length > 1 ? '<button class="btn" onclick="BREEZE.nextPlugin()">切换插件</button>' : '') +
      '</div></div>';
  }
  function nextPlugin() {
    if (!S.plugins.length) return;
    const i = S.plugins.findIndex(p => p.uuid === (S.plugin && S.plugin.uuid));
    switchPlugin(S.plugins[(i + 1) % S.plugins.length].uuid);
  }
  function empty(text) { return '<div class="empty">' + esc(text || '暂无内容') + '</div>'; }

  /* 图片 URL：插件返回的 ImageItem / 字符串都兼容；chapterId 用于服务端反混淆章节页 */
  function imgUrl(item, uuid, chapterId) {
    if (!item) return '';
    const url = typeof item === 'string' ? item : (item.url || item.path || '');
    if (!url) return '';
    if (/^https?:\/\//.test(url) && /^https?:\/\//.test(location.origin) && !/breeze|jm|bika/i.test(url)) {
      // 外部直链仍走服务端代理，避免跨域与防盗链
    }
    return A.imageUrl(uuid || (S.plugin && S.plugin.uuid) || '', url, undefined, chapterId);
  }
  function coverHtml(item, uuid, cls) {
    const u = imgUrl(item, uuid);
    return '<div class="' + (cls || 'cover') + '">' +
      (u ? '<img loading="lazy" src="' + esc(u) + '" onerror="this.style.display=\'none\'">' : '<div class="ph">无封面</div>') +
      '</div>';
  }
  function cardHtml(item, uuid) {
    const c = item || {};
    const cid = val(c.id, val(c.comicId));
    const src = val(c.source, uuid);
    const ext = c.extern || {};
    return '<button class="card" data-action="comic" data-id="' + esc(cid) + '" data-source="' + esc(src) +
      '" data-extern="' + esc(j(ext)) + '">' + coverHtml(c.cover, src) +
      '<div class="title">' + esc(val(c.title, val(c.name, '未知'))) + '</div>' +
      '<div class="sub">' + esc(val(c.subtitle, val(c.updatedAt, ''))) + '</div></button>';
  }

  /* ---------------- shell ---------------- */
  const NAV = [
    { id: 'home', label: '首页', icon: 'home' },
    { id: 'shelf', label: '书架', icon: 'shelf' },
    { id: 'wall', label: '漫画墙', icon: 'wall' },
    { id: 'downloads', label: '任务', icon: 'download' },
    { id: 'plugins', label: '插件', icon: 'plugins' },
    { id: 'settings', label: '设置', icon: 'settings' }
  ];

  function shell() {
    return '<aside class="sidebar"><div class="brand">' + COMIC_LOGO + '</div>' + NAV.map(n =>
      '<button class="nav-item" data-nav="' + n.id + '" title="' + n.label + '">' + icon(n.icon) +
      '<span>' + n.label + '</span></button>').join('') +
      '<div class="nav-spacer"></div>' +
      '<button class="nav-item" data-nav="__refresh" title="刷新">' + icon('refresh') + '<span>刷新</span></button>' +
      '</aside><div class="main"><header class="topbar" id="topbar"></header>' +
      '<main class="content" id="content"></main></div>';
  }

  function renderTopbar() {
    const t = document.getElementById('topbar');
    if (!t) return;
    const pluginOpts = S.plugins.map(p =>
      '<option value="' + esc(p.uuid) + '"' + (S.plugin && S.plugin.uuid === p.uuid ? ' selected' : '') + '>' +
      esc(pluginName(p)) + '</option>').join('');
    const tabsHtml = S.tabs.length ? S.tabs.map((tb, i) =>
      '<button class="tab' + (i === S.tab ? ' active' : '') + '" data-tab="' + i + '">' + esc(tb.title) + '</button>').join('') : '';
    t.innerHTML =
      '<select class="plugin-select" id="pluginSel" title="选择图源/插件">' +
      (pluginOpts || '<option value="">（无插件）</option>') + '</select>' +
      '<div class="tabs">' + tabsHtml + '</div>' +
      '<div class="top-search"><div class="search-box">' + icon('search') +
      '<input id="searchInput" placeholder="搜索漫画" value="' +
      esc(S.view === 'search' ? val(S.params.keyword, '') : '') + '"></div>' +
      '<button class="icon-btn search-go" id="btnSearch" title="搜索">' + icon('search') + '</button></div>' +
      '<div class="top-actions">' +
      '<button class="icon-btn" id="btnReload" title="刷新（清除缓存并重新加载）">' + icon('refresh') + '</button>' +
      '<span class="ws-dot' + (S.wsOnline ? ' on' : '') + '" title="实时连接"></span>' +
      '<button class="top-user" id="btnUser" title="当前账号 ' + esc(AUTH ? AUTH.user() : 'admin') + ' · 点击退出登录">' +
        '<span class="ava">' + esc((AUTH ? AUTH.user() : 'admin').slice(0, 1).toUpperCase()) + '</span>' +
        '<span class="uname">' + esc(AUTH ? AUTH.user() : 'admin') + '</span></button>' +
      '</div>';
    t.querySelector('#pluginSel').onchange = (e) => switchPlugin(e.target.value);
    t.querySelector('#btnSearch').onclick = () => doSearch(t.querySelector('#searchInput').value);
    t.querySelector('#btnReload').onclick = () => BREEZE.reload(true);
    t.querySelector('#btnUser').onclick = async () => {
      const ok = await confirmDialog({
        title: '退出登录',
        message: '当前账号：' + (AUTH ? AUTH.user() : 'admin') + '。确定退出吗？退出后需要重新输入账号和密码。',
        okText: '退出登录', danger: false
      });
      if (ok) logout();
    };
    t.querySelector('#searchInput').onkeydown = (e) => { if (e.key === 'Enter') doSearch(e.target.value); };
    t.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => selectTab(+b.dataset.tab));
    t.querySelectorAll('.nav-item').forEach(() => {});
  }

  function bindNav() {
    $app.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => {
      const id = b.dataset.nav;
      if (id === '__refresh') return BREEZE.reload(true);
      setView(id, {});
    });
  }
  function markNav() {
    $app.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === S.view));
  }
  function pluginName(p) {
    if (!p) return '未选择插件';
    try {
      const info = typeof p.getInfoJson === 'string' && p.getInfoJson ? JSON.parse(p.getInfoJson) : null;
      if (info && info.name) return info.name;
    } catch (_) {}
    return val(p.name, val(p.uuid, '插件'));
  }

  /* ---------------- router ---------------- */
  function setView(view, params, fromBack) {
    if (S.view === view && j(S.params) === j(params)) return BREEZE.reload();
    S.scroll[S.view] = document.getElementById('content')?.scrollTop || 0;
    if (!fromBack) S.history.push({ view: S.view, params: S.params });
    if (S.history.length > 40) S.history.shift();
    S.view = view; S.params = params || {};
    markNav(); renderTopbar(); render();
  }
  function back() {
    const h = S.history.pop();
    if (h) setView(h.view, h.params, true);
    else setView('home', {}, true);
  }

  async function render() {
    const c = document.getElementById('content');
    if (!c) return;
    c.innerHTML = loading();
    try {
      let html = '';
      switch (S.view) {
        case 'home': html = await window.BREEZE_VIEWS.home(); break;
        case 'list': html = await window.BREEZE_VIEWS.list(S.params); break;
        case 'function': html = await window.BREEZE_VIEWS.functionPage(S.params); break;
        case 'search': html = await window.BREEZE_VIEWS.search(S.params); break;
        case 'detail': html = await window.BREEZE_VIEWS.detail(S.params); break;
        case 'downloads': html = await window.BREEZE_VIEWS.downloads(); break;
        case 'shelf': html = await window.BREEZE_VIEWS.shelf(); break;
        case 'wall': html = await window.BREEZE_VIEWS.wall(); break;
        case 'plugins': html = await window.BREEZE_VIEWS.plugins(); break;
        case 'settings': html = await window.BREEZE_VIEWS.settings(); break;
        default: html = empty('未知页面');
      }
      c.innerHTML = html;
      bindContent();
      if (window.BREEZE_VIEWS['after_' + S.view]) window.BREEZE_VIEWS['after_' + S.view](S.params);
      const sc = S.scroll[S.view]; if (sc) c.scrollTop = sc;
    } catch (e) {
      c.innerHTML = errorBox(e);
      S.lastError = String(e);
    }
  }

  function bindContent() {
    const c = document.getElementById('content');
    c.querySelectorAll('[data-action="comic"]').forEach(b => b.onclick = () => {
      const p = { comicId: b.dataset.id, source: b.dataset.source || S.plugin?.uuid, extern: parseJ(b.dataset.extern) };
      if (b.dataset.local === '1') p.local = true;
      setView('detail', p);
    });
    c.querySelectorAll('[data-action="app-action"]').forEach(b => b.onclick = () =>
      runAction(parseJ(b.dataset.value)));
    if (window.BREEZE_VIEWS && window.BREEZE_VIEWS.bindView) window.BREEZE_VIEWS.bindView(c);
  }
  function parseJ(s) { try { return JSON.parse(s || '{}'); } catch (_) { return {}; } }

  /* ---------------- actions ---------------- */
  function runAction(a) {
    if (!a || !a.type) return;
    const p = a.payload || {};
    switch (a.type) {
      case 'openComicList':
        if (p.scene) setView('list', { scene: p.scene, title: p.scene.title || '漫画列表' });
        break;
      case 'openPluginFunction':
        setView('function', { id: p.id, title: p.title || '功能页', presentation: p.presentation });
        break;
      case 'openSearch':
        setView('search', { keyword: p.keyword || '', extern: p.extern || {}, source: p.source });
        break;
      case 'openComicInfo':
        setView('detail', { comicId: p.comicId, source: p.source || S.plugin?.uuid, extern: p.extern || {} });
        break;
      case 'openWeb':
        if (p.url) window.open(p.url, '_blank', 'noopener');
        break;
      default: toast('暂不支持的操作：' + a.type, true);
    }
  }
  function doSearch(kw) { if (kw && kw.trim()) setView('search', { keyword: kw.trim() }); }
  function selectTab(i) {
    S.tab = i; renderTopbar(); render();
  }

  /* ---------------- plugin bootstrap ---------------- */
  async function loadPlugins(keep) {
    const r = await A.plugins();
    S.plugins = (r && (r.plugins || r.items || r.data)) || (Array.isArray(r) ? r : []);
    if (!Array.isArray(S.plugins)) S.plugins = [];
    S.plugins = S.plugins.filter(p => p && (p.isEnabled === undefined || p.isEnabled !== false) && !p.deletedAt);
    const preferred = (() => { try { return localStorage.getItem('breeze.plugin'); } catch (_) { return null; } })();
    const pick = (list) => list.find(p => p.uuid === preferred) ||
      list.find(p => /禁漫|jm/i.test(pluginName(p))) || list[0] || null;
    if (!keep || !S.plugins.some(p => p.uuid === (S.plugin && S.plugin.uuid))) {
      S.plugin = pick(S.plugins);
    } else {
      S.plugin = S.plugins.find(p => p.uuid === S.plugin.uuid) || pick(S.plugins);
    }
  }
  async function switchPlugin(uuid) {
    S.plugin = S.plugins.find(p => p.uuid === uuid) || null;
    try { localStorage.setItem('breeze.plugin', uuid); } catch (_) {}
    S.tabs = []; S.tab = 0; S.cache = {};
    renderTopbar();
    await loadTabs();
    render();
  }
  async function loadTabs() {
    S.tabs = [];
    if (!S.plugin) return;
    const uuid = S.plugin.uuid;
    try {
      const r = await A.callCached(uuid, 'getPluginHomePagesBundle', { core: {}, extern: { source: uuid } });
      const tabs = r && r.data && r.data.tabs;
      if (Array.isArray(tabs) && tabs.length) {
        S.tabs = tabs.map(t => ({ title: t.title || t.id, page: t.page, scene: t.scene, id: t.id }));
        return;
      }
    } catch (_) {}
    try {
      const r = await A.callCached(uuid, 'getComicListSceneBundle', { core: {}, extern: { source: uuid } });
      if (r && r.data && r.data.scene) S.tabs = [{ title: r.data.scene.title || '推荐', scene: r.data.scene }];
    } catch (_) {}
    if (!S.tabs.length) {
      try {
        const info = await A.callCached(uuid, 'getInfo', {});
        S.info = info;
        const fns = (info && info.function) || [];
        S.tabs = fns.map(f => ({ title: f.title, action: f.action, id: f.id }));
      } catch (_) {}
    }
    if (!S.tabs.length) S.tabs = [{ title: '首页' }];
  }

  /* ---------------- 缓存治理 ---------------- */
  /** 浏览器端过期/LRU 清理 + 服务端缓存超限时自动清理（用户可在设置里配置上限） */
  async function cacheJanitor() {
    const C = window.BREEZE_CACHE;
    if (!C) return;
    C.prune();
    const c = C.cfg();
    if (!c.autoClean) return;
    try {
      const s = await A.storageStats();
      if (s && s.cacheBytes > c.serverLimitMB * 1048576) {
        const r = await A.clearCache();
        toast('服务端缓存超过设定上限，已自动清理 ' + fmtBytes(r && r.clearedBytes));
      }
    } catch (_) { /* 服务端不可达时静默 */ }
  }
  function startCacheJanitor() {
    setTimeout(cacheJanitor, 2500);
    setInterval(cacheJanitor, 3 * 60 * 1000);
    window.addEventListener('breeze:cache-settings', cacheJanitor);
  }

  /* ---------------- websocket ---------------- */
  function startWs() {
    try {
      S.ws = A.ws(onWsEvent, (on) => {
        S.wsOnline = on;
        const d = document.querySelector('.ws-dot'); if (d) d.classList.toggle('on', on);
        if (!on) setTimeout(() => { if (!S.wsOnline) startWs(); }, 5000);
      });
    } catch (_) {}
  }
  function onWsEvent(ev) {
    if (!ev || !ev.kind) return;
    if (ev.kind === 'download.task' || ev.kind === 'download.progress') {
      S.taskSnapshot = [];
      if (S.view === 'downloads') window.BREEZE_VIEWS.refreshTasks();
      else if (S.view === 'wall' && ev.kind === 'download.task' && window.BREEZE_VIEWS.refreshWall) {
        // 下载完成/删除后刷新漫画墙（防抖，避免进度事件频繁重绘）
        clearTimeout(onWsEvent.__wallT);
        onWsEvent.__wallT = setTimeout(() => { if (S.view === 'wall') window.BREEZE_VIEWS.refreshWall(); }, 800);
      }
      // 任务状态变化（含完成）后，把已完成的漫画同步进「已下载」列表
      if (ev.kind === 'download.task') {
        clearTimeout(onWsEvent.__doneT);
        onWsEvent.__doneT = setTimeout(() => {
          const V = window.BREEZE_VIEWS;
          if (V && V.refreshDownloaded) V.refreshDownloaded();
        }, 600);
      }
    }
  }

  /* ---------------- 超分服务状态（NAS 核显） ---------------- */
  function onUpscaleEvent() {
    const V = window.BREEZE_VIEWS, up = window.BREEZE_UPSCALE;
    if (!V || !up) return;
    if (S.view === 'downloads' && V.refreshUpscale) V.refreshUpscale();
    if (S.view === 'wall' && V.refreshWallUpscale) {
      clearTimeout(onUpscaleEvent.__wallT);
      onUpscaleEvent.__wallT = setTimeout(() => {
        if (S.view === 'wall' && V.refreshWallUpscale) V.refreshWallUpscale();
      }, 350);
    }
    if (S.view === 'detail' && S.params && S.params.local && V.refreshLocalDetailUpscale) {
      clearTimeout(onUpscaleEvent.__detT);
      onUpscaleEvent.__detT = setTimeout(() => {
        if (S.view === 'detail' && S.params && S.params.local && V.refreshLocalDetailUpscale) V.refreshLocalDetailUpscale();
      }, 350);
    }
    // 本地阅读器正在看某一话：该话图片被超分替换后自动换图（保持当前页）
    const rd = V._reader;
    if (rd && rd.local) {
      const rev = up.revFor(rd.source, rd.comicId, rd.chapterId);
      if (rev && rd.__upRev !== rev) {
        rd.__upRev = rev;
        if (V.readerRender) V.readerRender();
      }
    }
  }

  /* ---------------- public ---------------- */
  window.BREEZE = {
    esc, val, fmtBytes, fmtTime, j, icon, toast, loading, errorBox, empty,
    imgUrl, coverHtml, cardHtml, parseJ, setView, back, render, renderTopbar,
    confirm: confirmDialog,
    runAction, loadPlugins, loadTabs, get state() { return S; },
    async reload(force) {
      if (force && window.BREEZE_CACHE) {
        await window.BREEZE_CACHE.clear();
        // 强制刷新要连服务端重新拉插件与首页 bundle，否则只是重渲染内存数据
        try {
          await loadPlugins(true); renderTopbar();
          await loadTabs(); renderTopbar();
        } catch (_) { /* 网络异常时仍尝试渲染当前页 */ }
      }
      await render();
    },
    cacheJanitor, cacheCfg: () => window.BREEZE_CACHE && window.BREEZE_CACHE.cfg(),
    cacheSet: (p) => window.BREEZE_CACHE && window.BREEZE_CACHE.setCfg(p),
    themePref, setTheme, applyTheme,
    accentPref, setAccent, applyAccent, accents: ACCENTS,
    auth: AUTH, showLogin, logout,
    pluginName, selectTab, doSearch, nextPlugin, switchPlugin
  };

  let _appStarted = false;
  async function startApp() {
    if (_appStarted) return;
    _appStarted = true;
    $app.innerHTML = shell();
    bindNav(); markNav(); renderTopbar();
    try {
      await loadPlugins();
      renderTopbar();
      await loadTabs();
      renderTopbar();
      startWs();
      startCacheJanitor();
      if (window.BREEZE_UPSCALE) {
        window.addEventListener('breeze:upscale', onUpscaleEvent);
        window.BREEZE_UPSCALE.start();
      }
      await render();
      // 静默检查项目更新：不阻塞启动、不弹提示；若正停留在「关于」页则检查结果出来后刷新一次
      if (window.BREEZE_UPDATE) {
        window.BREEZE_UPDATE.start().then(() => {
          if (S.view === 'settings' && window.BREEZE_VIEWS && window.BREEZE_VIEWS._setTab === 'about') render();
        }).catch(() => {});
      }
      if (window.BREEZE_VIEWS && window.BREEZE_VIEWS.pluginsWeeklyEnsure) {
        window.BREEZE_VIEWS.pluginsWeeklyRefreshNav();
        window.BREEZE_VIEWS.pluginsWeeklyEnsure().then(w => {
          if (w && w.ok && w.unread && S.view === 'plugins') render();
        }).catch(() => {});
      }
    } catch (e) {
      const c = document.getElementById('content');
      if (c) c.innerHTML = errorBox(e);
    }
  }
  // 服务端会话失效（改密码 / 过期 / 直连端口无凭据）→ 回到登录页，不自动重登
  window.addEventListener('breeze:unauthorized', () => {
    if (AUTH && AUTH.logoutLocal) AUTH.logoutLocal();
    document.documentElement.classList.add('app-locked');
    showLogin();
  });
  function boot() {
    if (AUTH && AUTH.isLoggedIn()) {
      document.documentElement.classList.remove('app-locked');
      // 后台校正服务端权威账号 / salt，失败不影响启动，由首个 401 兜底
      if (AUTH.serverStatus) AUTH.serverStatus().catch(() => {});
      startApp();
    } else {
      showLogin();
    }
  }
  boot();
})();
