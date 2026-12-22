/* 首页 / 功能页 / 列表 / 搜索 / 详情 / 阅读器 */
(function () {
  'use strict';
  const V = window.BREEZE_VIEWS = window.BREEZE_VIEWS || {};
  const A = window.API;
  const B = () => window.BREEZE;
  const S = () => window.BREEZE.state;
  const esc = (v) => B() ? B().esc(v) : String(v == null ? '' : v);
  const j = (o) => JSON.stringify(o == null ? {} : o);

  /* 统一事件委托：data-v="动作名" + data-* 参数 */
  V.bindView = function (root) {
    (root || document).querySelectorAll('[data-v]').forEach(el => {
      if (el.__bound) return;
      el.__bound = true;
      el.onclick = (e) => { e.preventDefault(); V.onAction(el.dataset.v, el.dataset, el); };
    });
  };

  /* ---------------- 横向卡片行分页（每页 11 个，只渲染当前页，减少 DOM / 图片数量） ---------------- */
  const RAIL_PAGE = 11;
  let _railSeq = 0;
  V._rails = {};
  V.resetRails = function () { _railSeq = 0; V._rails = {}; };
  function railRegister(items, uuid, sec) {
    const id = 'r' + (++_railSeq);
    V._rails[id] = { items: items || [], uuid, page: 0, pageSize: RAIL_PAGE };
    return id;
  }
  function railPages(st) { return Math.max(1, Math.ceil(st.items.length / st.pageSize)); }
  function railPagerHtml(id, st) {
    const pages = railPages(st);
    if (pages <= 1) return '';
    const b = B();
    return '<span class="rail-pager" data-rail-pager="' + id + '">' +
      '<button class="rail-pg" data-v="rail-prev" data-rail="' + id + '"' + (st.page <= 0 ? ' disabled' : '') + ' aria-label="上一页" title="上一页">' + b.icon('back') + '</button>' +
      '<span class="rail-pg-info">' + (st.page + 1) + ' / ' + pages + '</span>' +
      '<button class="rail-pg" data-v="rail-next" data-rail="' + id + '"' + (st.page >= pages - 1 ? ' disabled' : '') + ' aria-label="下一页" title="下一页">' + b.icon('chevron') + '</button>' +
      '</span>';
  }
  function railCardsHtml(st) {
    const bb = B();
    const start = st.page * st.pageSize;
    return st.items.slice(start, start + st.pageSize).map(it => bb.cardHtml(it, st.uuid)).join('');
  }
  V.railPage = function (id, delta) {
    const st = V._rails[id];
    if (!st) return;
    const next = Math.max(0, Math.min(railPages(st) - 1, st.page + delta));
    if (next === st.page) return;
    st.page = next;
    const sec = document.querySelector('[data-rail-sec="' + id + '"]');
    if (!sec) return;
    const b = B(), rail = sec.querySelector('.rail'), pager = sec.querySelector('.rail-pager');
    if (rail) {
      rail.innerHTML = railCardsHtml(st);
      // 新插入的卡片需要重新绑定点击（与 bindContent 保持一致）
      const defSrc = (S().plugin && S().plugin.uuid) || '';
      rail.querySelectorAll('[data-action="comic"]').forEach(x => x.onclick = () => {
        b.setView('detail', { comicId: x.dataset.id, source: x.dataset.source || defSrc, extern: b.parseJ(x.dataset.extern) });
      });
    }
    if (pager) pager.outerHTML = railPagerHtml(id, st);
    if (rail && rail.getBoundingClientRect && rail.getBoundingClientRect().top < 0) {
      try { rail.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
    }
    V.bindView(sec);
  };

  /* ---------------- 页面协议渲染 ---------------- */
  function renderNode(node, data, uuid) {
    if (!node) return '';
    const key = node.key;
    const raw = (data && data[key]) || {};
    // 插件有两种写法：data[key] 直接是数组，或 data[key] 是 { items / sections } 包装
    const block = Array.isArray(raw) ? {} : raw;
    const contents = (field) => Array.isArray(raw) ? raw : (block[field] || []);
    const bb = B();
    switch (node.type) {
      case 'comic-section-list': {
        const sections = contents('sections');
        if (!sections.length) return '';
        return sections.map(sec => {
          const items = sec.items || [];
          const rid = railRegister(items, uuid, sec);
          const rst = V._rails[rid];
          const paged = items.length > RAIL_PAGE;
          return '<div class="section" data-rail-sec="' + rid + '"><div class="section-head"><span class="bar"></span><h2>' + esc(sec.title || '') + '</h2>' +
          (sec.subtitle ? '<span style="color:var(--text-3);font-size:12px">' + esc(sec.subtitle) + '</span>' : '') +
          (sec.action ? '<button class="more" data-action="app-action" data-value="' + esc(j(sec.action)) + '">更多 ›</button>' : '') +
          (paged ? railPagerHtml(rid, rst) : '') +
          '</div><div class="rail' + (paged ? ' rail-paged' : '') + '" data-rail="' + rid + '">' + railCardsHtml(rst) + '</div></div>';
        }).join('');
      }
      case 'comic-grid': {
        const items = contents('items');
        return '<div class="section"><div class="section-head"><span class="bar"></span><h2>' + esc(block.title || node.title || '漫画列表') + '</h2>' +
          (block.action ? '<button class="more" data-action="app-action" data-value="' + esc(j(block.action)) + '">更多 ›</button>' : '') +
          '</div>' + (items.length ? '<div class="grid">' + items.map(it => bb.cardHtml(it, uuid)).join('') + '</div>' : bb.empty()) + '</div>';
      }
      case 'chip-list': {
        const items = contents('items');
        return '<div class="section"><div class="chips">' + items.map(it =>
          '<button class="chip" data-action="app-action" data-value="' + esc(j(it.action || { type: 'openSearch', payload: { keyword: it.label } })) + '">' +
          esc(it.label) + '</button>').join('') + '</div></div>';
      }
      case 'action-grid': {
        const items = contents('items');
        return '<div class="section"><div class="action-grid">' + items.map(it =>
          '<button class="action-cell" data-action="app-action" data-value="' + esc(j(it.action)) + '">' +
          bb.coverHtml(it.cover, uuid, 'cover') + '<span>' + esc(it.title) + '</span></button>').join('') + '</div></div>';
      }
      default: return '';
    }
  }
  function renderPageContract(page, uuid) {
    if (!page) return B().empty('插件未返回页面数据');
    V.resetRails();
    const scheme = page.scheme || {};
    const body = scheme.body || {};
    const children = body.children || (body.type === 'list' ? [] : []);
    const data = page.data || {};
    let html = children.length ? children.map(n => renderNode(n, data, uuid)).join('') : '';
    if (!html && Array.isArray(data.items)) html = renderNode({ type: 'comic-grid', key: 'items' }, { items: data.items }, uuid);
    if (!html) html = B().empty('该插件没有可展示的页面内容');
    if (data.hasReachedMax === false && (body.children || []).some(n => n.type === 'comic-grid')) {
      html += '<div class="load-more"><button class="btn" data-v="page-more">加载更多</button></div>';
    }
    return html;
  }
  V.renderPageContract = renderPageContract;

  /* ---------------- 首页 ---------------- */
  V.home = async function () {
    const s = S(), b = B();
    if (!s.plugin) return b.empty('尚未安装插件，请到「插件」页安装');
    const uuid = s.plugin.uuid;
    const tab = s.tabs[s.tab] || {};
    // 两种载荷：FunctionPageContract(scheme) 或 ComicListScene(body.request)，部分插件会混用字段名
    const payload = tab.page || tab.scene;
    if (payload) {
      if ((payload.body && payload.body.request) || payload.list || payload.request)
        return V.list({ scene: payload, title: tab.title || payload.title, embedded: true });
      if (payload.scheme) return '<div class="home-page">' + renderPageContract(payload, uuid) + '</div>';
    }
    if (tab.action) {
      const a = tab.action;
      if (a.type === 'openPluginFunction') return V.functionPage({ id: (a.payload || {}).id, title: tab.title });
      if (a.type === 'openComicList' && (a.payload || {}).scene)
        return V.list({ scene: a.payload.scene, title: tab.title, embedded: true });
    }
    // 兜底：插件功能入口 + 发现页默认场景
    let html = '';
    try {
      const info = await A.callCached(uuid, 'getInfo', {});
      s.info = info;
      const fns = (info && info.function) || [];
      if (fns.length) {
        html += '<div class="section"><div class="section-head"><span class="bar"></span><h2>功能入口</h2></div><div class="chips">' +
          fns.map(f => '<button class="chip" data-action="app-action" data-value="' + esc(j(f.action)) + '">' + esc(f.title || f.id) + '</button>').join('') +
          '</div></div>';
      }
      if (info) html += '<div class="panel"><h3>' + esc(info.name || uuid) + ' <span style="color:var(--text-3);font-size:12px;font-weight:400">v' + esc(info.version || '-') + '</span></h3>' +
        '<div class="desc">' + esc(info.describe || '') + '</div></div>';
    } catch (e) { html += '<div class="error-box" style="padding:14px">getInfo: ' + esc(e.message) + '</div>'; }
    try {
      const r = await A.callCached(uuid, 'getComicListSceneBundle', { core: {}, extern: { source: uuid } });
      if (r && r.data && r.data.scene) {
        html += await V.list({ scene: r.data.scene, title: r.data.scene.title || '发现', embedded: true });
      }
    } catch (_) {}
    return html || b.empty('该插件没有可用首页数据');
  };

  /* ---------------- 功能页 ---------------- */
  V.functionPage = async function (p) {
    const s = S(), b = B();
    if (!s.plugin) return b.empty('未选择插件');
    const uuid = s.plugin.uuid;
    const r = await A.call(uuid, 'getFunctionPage', { id: p.id, page: 1, core: {}, extern: { source: uuid } });
    V._lastFnPage = { uuid, id: p.id, page: 1, data: r, hasReachedMax: r && r.data && r.data.hasReachedMax };
    return '<div class="row" style="margin-bottom:14px"><button class="btn sm" data-v="back">‹ 返回</button><h2 style="margin:0;font-size:16px">' +
      esc((r && r.scheme && r.scheme.title) || p.title || '功能页') + '</h2></div>' + renderPageContract(r, uuid);
  };

  /* ---------------- 列表页 ---------------- */
  V.list = async function (p) {
    const s = S(), b = B();
    const scene = p.scene;
    // 兼容新版 scene.body.request 与旧版 scene.list
    const req = (scene && scene.body && scene.body.request) || (scene && scene.list) || (scene && scene.request);
    if (!scene || !req || !req.fnPath) return b.empty('无效列表场景');
    const uuid = val(scene.source, s.plugin && s.plugin.uuid);
    const key = 'list:' + uuid + ':' + req.fnPath;
    V._list = { uuid, req, scene, page: 1, items: [], hasReachedMax: false, extern: (req.extern || {}), key };
    const head = p.embedded ? '' :
      '<div class="row" style="margin-bottom:14px"><button class="btn sm" data-v="back">‹ 返回</button><h2 style="margin:0;font-size:16px">' + esc(p.title || scene.title || '漫画列表') + '</h2></div>';
    let filterBtn = '';
    if (scene.filter && scene.filter.fnPath) filterBtn = '<button class="btn sm" data-v="filter">筛选</button>';
    const body = await loadListPage(V._list);
    return head + '<div class="row" style="margin-bottom:12px">' + filterBtn +
      '<span style="color:var(--text-3);font-size:12px">' + esc(req.fnPath) + '</span></div>' +
      '<div id="listGrid" class="grid">' + body + '</div><div id="listMore" class="load-more"></div>';
  };
  function val(v, d) { return v == null || v === '' ? (d || '') : v; }

  async function loadListPage(st) {
    const args = Object.assign({}, st.req.core || {}, {
      page: st.page,
      extern: Object.assign({}, st.req.extern || {}, st.extern || {})
    });
    // 首页/首屏列表走缓存，翻页始终请求最新数据
    const r = st.page === 1
      ? await A.callCached(st.uuid, st.req.fnPath, args)
      : await A.call(st.uuid, st.req.fnPath, args);
    const d = (r && r.data) || {};
    const items = d.items || r.items || [];
    st.items = st.items.concat(items);
    st.hasReachedMax = d.hasReachedMax === true || (d.paging && d.paging.hasReachedMax === true);
    if (r && r.extern) st.extern = Object.assign({}, st.extern, r.extern);
    if (d.extern) st.extern = Object.assign({}, st.extern, d.extern);
    V._list = st;
    refreshListMore();
    return items.map(it => B().cardHtml(it, st.uuid)).join('') || (st.page === 1 ? B().empty('列表为空') : '');
  }
  function refreshListMore() {
    const el = document.getElementById('listMore');
    if (!el || !V._list) return;
    el.innerHTML = V._list.hasReachedMax ? '' : '<button class="btn" data-v="list-more">加载更多</button>';
    V.bindView(el);
  }
  V.loadListPage = loadListPage;

  /* ---------------- 搜索 ---------------- */
  V.search = async function (p) {
    const s = S(), b = B();
    if (!s.plugin) return b.empty('未选择插件');
    const uuid = val(p.source, s.plugin.uuid);
    const kw = p.keyword || '';
    let schemeHtml = '';
    try {
      const adv = await A.callCached(uuid, 'getAdvancedSearchScheme', {});
      if (adv && adv.scheme && Array.isArray(adv.scheme.fields) && adv.scheme.fields.length) {
        V._adv = { uuid, fields: adv.scheme.fields, values: (adv.data && adv.data.values) || {} };
        schemeHtml = '<div class="panel"><h3>高级搜索</h3><div class="row">' +
          adv.scheme.fields.map(f => {
            if (f.kind === 'choice' || f.kind === 'multiChoice') {
              return '<select class="plugin-select" data-adv="' + esc(f.key) + '"><option value="">' + esc(f.label) + '</option>' +
                (f.options || []).map(o => '<option value="' + esc(o.value) + '"' +
                  (String(V._adv.values[f.key]) === String(o.value) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('') + '</select>';
            }
            if (f.kind === 'switch') return '<label class="chip"><input type="checkbox" data-adv="' + esc(f.key) + '"> ' + esc(f.label) + '</label>';
            return '<input class="plugin-select" data-adv="' + esc(f.key) + '" placeholder="' + esc(f.label) + '">';
          }).join('') + '<button class="btn primary sm" data-v="search-apply">应用筛选</button></div></div>';
      }
    } catch (_) { /* 插件未实现高级搜索 */ }

    V._search = { uuid, keyword: kw, page: 1, extern: p.extern || {}, items: [], paging: null, advValues: {} };
    const body = await loadSearchPage(V._search);
    return '<div class="row" style="margin-bottom:14px"><button class="btn sm" data-v="back">‹ 返回</button>' +
      '<h2 style="margin:0;font-size:16px">搜索' + (kw ? '：' + esc(kw) : '') + '</h2></div>' +
      '<div class="row" style="margin-bottom:14px"><div class="search-box" style="flex:1;max-width:420px">' + B().icon('search') +
      '<input id="kwInput" style="width:100%" value="' + esc(kw) + '" placeholder="关键词"></div>' +
      '<button class="btn primary" data-v="search-go">搜索</button></div>' + schemeHtml +
      '<div id="searchGrid" class="grid">' + body + '</div><div id="searchMore" class="load-more"></div>';
  };
  async function loadSearchPage(st) {
    const args = Object.assign({ keyword: st.keyword, page: st.page }, st.advValues || {}, {
      extern: Object.assign({}, st.extern || {}, st.advExtern || {})
    });
    const r = await A.call(st.uuid, 'searchComic', args);
    const d = (r && r.data) || {};
    const items = d.items || r.items || [];
    st.items = st.items.concat(items);
    st.paging = d.paging || r.paging || null;
    if (r && r.extern) st.extern = Object.assign({}, st.extern, r.extern);
    V._search = st;
    refreshSearchMore();
    return items.map(it => B().cardHtml(it, st.uuid)).join('') || (st.page === 1 ? B().empty('没有找到结果') : '');
  }
  function refreshSearchMore() {
    const el = document.getElementById('searchMore');
    if (!el || !V._search) return;
    const st = V._search;
    const more = st.paging ? !st.paging.hasReachedMax && st.paging.page < st.paging.pages : st.items.length >= 20;
    el.innerHTML = more ? '<button class="btn" data-v="search-more">加载更多</button>' : '';
    V.bindView(el);
  }

  /* ---------------- 详情 ---------------- */
  function localCoverUrl(c, uuid) {
    let v = c && c.cover;
    if (!v) return '';
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch (_) { return /^https?:\/\//.test(v) ? B().imgUrl(v, uuid) : ''; }
    }
    const url = v && (v.url || v.path);
    return url ? B().imgUrl(url, uuid) : '';
  }
  /** 本地（已下载）漫画详情：图片全部读取本地下载文件（超分后会读到替换后的超分图） */
  async function localDetail(uuid, comicId) {
    const b = B();
    let d;
    try { d = await A.downloadedDetail(uuid, comicId); }
    catch (e) {
      return '<div class="row" style="margin-bottom:14px"><button class="btn sm" data-v="back">‹ 返回</button></div>' + b.errorBox(e);
    }
    const c = (d && d.comic) || {};
    const chapters = c.chapters || [];
    const title = c.title || c.name || comicId;
    const totalPages = chapters.reduce((n, ch) => n + Number(ch.pageCount || 0), 0);
    const up = window.BREEZE_UPSCALE;
    const stAll = up ? up.comicStats(uuid, comicId, chapters.length) : null;
    const firstKey = chapters.length ? (chapters[0].key || chapters[0].id || '') : '';
    const localResume = resumeForLocal(uuid, comicId, chapters);
    // 详情大图直接用本地章节首图：超分完成后这里带 v=rev，立即显示超分后的图片
    let hero = '', heroRev = 0;
    if (firstKey) {
      try {
        const cr = await A.downloadedChapter(uuid, comicId, firstKey);
        const pg0 = ((cr && cr.chapter && cr.chapter.pages) || [])[0];
        if (pg0 && pg0.assetUrl) {
          heroRev = up ? up.revFor(uuid, comicId, firstKey) : 0;
          hero = up ? up.withRev(pg0.assetUrl, heroRev) : pg0.assetUrl;
        }
      } catch (_) {}
    }
    if (!hero) hero = localCoverUrl(c, uuid);
    V._localFor = String(uuid) + '/' + String(comicId);
    V._localChapters = chapters;
    V._localDetail = { source: uuid, comicId: String(comicId), chapterKey: firstKey, rev: heroRev };

    const metaRaw = Array.isArray(c.metadata) ? c.metadata : [];
    const tags = metaRaw.map(m => ((m && m.value) || []).map(v =>
      '<span class="meta-tag">' + esc((m.name ? m.name + '：' : '') + ((v && (v.name || v.label)) || '')) + '</span>').join('')).join('');
    const srcName = (() => {
      try { const p = (S().plugins || []).find(x => x.uuid === uuid); return p ? b.pluginName(p) : ''; } catch (_) { return ''; }
    })();
    let srTags = '';
    if (stAll) {
      if (stAll.fully) srTags += '<span class="meta-tag sr-tag done">' + b.icon('check-circle') + '全部章节已超分</span>';
      else if (stAll.activeJob) srTags += '<span class="meta-tag sr-tag running">' + b.icon('wand') + '超分中 ' + stAll.pct + '%</span>';
      else if (stAll.done > 0) srTags += '<span class="meta-tag sr-tag">' + b.icon('wand') + '已超分 ' + stAll.done + '/' + stAll.total + ' 话</span>';
    }
    let upBtn = '';
    if (up) {
      let lbl = '超分本作', dis = false, cls = 'primary';
      if (stAll.fully) { lbl = '已超分'; cls = ''; } // 仍可点开范围弹窗继续超分新章节 / 指定页
      else if (stAll.activeJob) { lbl = '超分中 ' + stAll.pct + '%'; dis = true; cls = ''; }
      else if (stAll.done > 0) lbl = '继续超分';
      else if (stAll.lastJob && /failed|cancelled|partial/.test(stAll.lastJob.status || '')) lbl = '重试超分';
      upBtn = '<button class="btn ' + cls + ' btn-ico" data-v="wall-upscale" data-source="' + esc(uuid) + '" data-id="' + esc(comicId) +
        '" data-title="' + esc(title) + '" title="选择超分范围：全部章节 / 第几话到第几话 / 第几页到第几页"' + (dis ? ' disabled' : '') + '>' +
        b.icon('wand') + '<span>' + esc(lbl) + '</span></button>';
    }
    const chapterHtml = chapters.length ? '<div class="chapter-list">' + chapters.map(ch => {
      const key = ch.key || ch.id;
      const upDone = !!(up && up.state && up.state.completed && up.state.completed[String(uuid) + ':' + String(comicId) + ':' + String(key)]);
      return '<div class="chapter local-chapter">' +
        '<button class="chapter-main" data-v="local-read" data-source="' + esc(uuid) + '" data-id="' + esc(comicId) + '" data-key="' + esc(key) +
          '" title="阅读本话（使用本地已下载图片）">' +
          '<span class="name">' + esc(ch.title || key) + '</span>' +
          (upDone ? '<span class="badge done">已超分</span>' : '') +
          '<span class="ch-pages">' + Number(ch.pageCount || 0) + ' 页</span>' +
        '</button></div>';
    }).join('') + '</div>' : b.empty('该漫画没有已下载章节');
    return '<div class="row" style="margin-bottom:14px"><button class="btn sm" data-v="back">‹ 返回</button>' +
      '<span style="color:var(--text-3);font-size:12px">本地已下载 · ' + esc(uuid) + ' / ' + esc(comicId) + '</span></div>' +
      '<div class="detail-hero local-detail-hero"><div class="cover">' +
        (hero ? '<img src="' + esc(hero) + '" alt="' + esc(title) + '" onerror="this.style.display=\'none\'">' : '<div class="ph">无封面</div>') +
      '</div><div class="detail-info"><h1>' + esc(title) + '</h1>' +
      '<div class="meta-tags"><span class="meta-tag local-tag">' + b.icon('download') + '本地已下载</span>' +
        (srcName ? '<span class="meta-tag">' + esc(srcName) + '</span>' : '') +
        '<span class="meta-tag">' + chapters.length + ' 话 / ' + totalPages + ' 页</span>' + srTags + tags + '</div>' +
      '<div class="stat-row">' + (c.downloadedAt ? '<span>下载于 ' + esc(b.fmtTime(c.downloadedAt)) + '</span>' : '') +
        '<span>阅读与详情均使用本地图片' + (up ? '（超分后即时替换）' : '') + '</span></div>' +
      (c.description ? '<div class="desc">' + esc(c.description) + '</div>' : '') +
      '<div class="detail-actions">' +
        (firstKey ? '<button class="btn primary" data-v="local-read" data-source="' + esc(uuid) + '" data-id="' + esc(comicId) +
          '" data-key="' + esc(localResume.key) + '" data-page="' + localResume.page + '">' +
          (localResume.resume ? '继续阅读' : '开始阅读') + '</button>' : '') +
        upBtn +
      '</div></div></div>' +
      '<div class="section"><div class="section-head"><span class="bar"></span><h2>章节</h2>' +
      '<span style="color:var(--text-3);font-size:12px">共 ' + chapters.length + ' 话 · 本地 · 框内滚动</span></div>' +
      '<div class="chapter-groups">' + chapterHtml + '</div></div>';
  }

  /** 根据记忆的阅读进度，为“开始阅读”按钮生成恢复参数；章节失效时回退到第一话 */
  function resumeForOnline(uuid, comicId, eps) {
    const pos = getReadPos(uuid, comicId);
    const first = eps.length ? (eps[0].requestId || eps[0].id) : '';
    if (!pos || !pos.chapter) return { id: first, page: 1, resume: false };
    const hit = eps.find(e => String(e.requestId || e.id) === String(pos.chapter));
    if (!hit) return { id: first, page: 1, resume: false };
    return { id: String(hit.requestId || hit.id), page: pos.page || 1, resume: true };
  }
  function resumeForLocal(uuid, comicId, chapters) {
    const pos = getReadPos(uuid, comicId);
    const first = chapters.length ? (chapters[0].key || chapters[0].id || '') : '';
    if (!pos || !pos.chapter) return { key: first, page: 1, resume: false };
    const hit = chapters.find(c => String(c.key || c.id) === String(pos.chapter));
    if (!hit) return { key: first, page: 1, resume: false };
    return { key: String(hit.key || hit.id), page: pos.page || 1, resume: true };
  }

  V.detail = async function (p) {
    const s = S(), b = B();
    const uuid = val(p.source, s.plugin && s.plugin.uuid);
    const comicId = p.comicId;
    if (!comicId) return b.empty('缺少漫画 ID');
    if (p.local) return await localDetail(uuid, comicId);
    // 优先读服务端详情缓存（三端一致）；未命中才实时调用插件。
    let d = null, fromCache = false, cachedMeta = null;
    try {
      const cached = await A.comicCacheGet(uuid, comicId);
      const raw = cached && cached.detailJson;
      if (raw) { d = (typeof raw === 'string') ? JSON.parse(raw) : raw; fromCache = true; cachedMeta = cached; }
    } catch (_) {}
    if (!d) {
      const r = await A.callCached(uuid, 'getComicDetail', { comicId, extern: p.extern || {} });
      d = (r && r.data) || r || {};
    }
    const n = d.normal || d;
    const ci = n.comicInfo || {};
    const eps = n.eps || [];
    const rec = n.recommend || [];
    const onlineResume = resumeForOnline(uuid, comicId, eps);
    V._detail = {
      uuid, comicId, title: ci.title || '', normal: n, extern: p.extern || {},
      detail: d, fromCache,
      hasUpdate: !!(cachedMeta && cachedMeta.hasUpdate),
      cover: (ci.cover && (ci.cover.url || ci.cover)) || ''
    };

    const tags = (ci.metadata || []).map(m => (m.value || []).map(v =>
      '<span class="meta-tag">' + esc(m.name ? m.name + '：' : '') + esc(v.name || '') + '</span>').join('')).join('');
    const titleMeta = (ci.titleMeta || []).map(t => '<span class="meta-tag">' + esc(t.name) + '</span>').join('');
    const groups = {};
    eps.forEach(e => { const g = e.groupTitle || ''; (groups[g] = groups[g] || []).push(e); });
    const chapterHtml = Object.keys(groups).map(g =>
      (g ? '<div class="group-title">' + esc(g) + '</div>' : '') +
      '<div class="chapter-list">' + groups[g].map(e => {
        const id = e.requestId || e.id;
        return '<div class="chapter">' +
          '<button class="chapter-main" data-v="read" data-id="' + esc(id) + '" title="点击阅读本话">' +
          '<span class="name">' + esc(e.name || e.id) + '</span></button>' +
          '<button class="chapter-dl" data-v="dl-chapter" data-id="' + esc(id) + '" title="下载本话" aria-label="下载本话">' +
          B().icon('download') + '</button>' +
          '</div>';
      }).join('') + '</div>').join('');

    const updateBanner = V._detail.hasUpdate
      ? '<div class="update-banner"><span class="dot"></span><span>更新提醒：本漫画章节有新增（现共 ' + eps.length + ' 话）</span>' +
        '<button class="btn sm" data-v="clear-update" data-source="' + esc(uuid) + '" data-comic="' + esc(comicId) + '">标记已读</button></div>'
      : '';
    return '<div class="row" style="margin-bottom:14px"><button class="btn sm" data-v="back">‹ 返回</button>' +
      '<span style="color:var(--text-3);font-size:12px">' + esc(uuid) + ' / ' + esc(comicId) + '</span></div>' +
      updateBanner +
      '<div class="detail-hero">' + B().coverHtml(ci.cover, uuid) +
      '<div class="detail-info"><h1>' + esc(ci.title || '未知标题') + '</h1>' +
      '<div class="meta-tags">' + titleMeta + tags + '</div>' +
      '<div class="stat-row"><span>浏览 ' + esc(n.totalViews || 0) + '</span><span>点赞 ' + esc(n.totalLikes || 0) +
      '</span><span>评论 ' + esc(n.totalComments || 0) + '</span><span>' + eps.length + ' 章节</span></div>' +
      '<div class="desc">' + esc(ci.description || '') + '</div>' +
      '<div class="detail-actions">' +
      (eps.length ? '<button class="btn primary" data-v="read" data-id="' + esc(onlineResume.id) + '" data-page="' + onlineResume.page + '">' +
        (onlineResume.resume ? '继续阅读' : '开始阅读') + '</button>' : '') +
      '<button class="btn" data-v="fav">加入书架</button>' +
      '<button class="btn" data-v="dl-all">下载整本</button>' +
      '</div></div></div>' +
      '<div class="section"><div class="section-head"><span class="bar"></span><h2>章节</h2>' +
      '<span style="color:var(--text-3);font-size:12px">共 ' + eps.length + ' 话 · 框内滚动</span></div>' +
      '<div class="chapter-groups">' + (chapterHtml || B().empty('暂无章节')) + '</div></div>' +
      (rec.length ? '<div class="section"><div class="section-head"><span class="bar"></span><h2>相关推荐</h2></div><div class="rail">' +
        rec.map(it => B().cardHtml(it, uuid)).join('') + '</div></div>' : '');
  };

  /* ---------------- 阅读器 ----------------
   * 参照原项目 Breeze：ReadImageWidget 用 SizedBox(width: screenWidth)，ImageDisplay
   * 列模式 fit=BoxFit.fill、行模式 fit=BoxFit.contain；底部胶囊工具条 + 章节选择器 +
   * 设置面板（阅读模式 / 图片宽度 / 页间距 / 背景 / 翻页手势 / 页码角标）。
   */
  const READER_DEFAULTS = { mode: 'strip', widthPct: 50, gap: 4, bg: 'auto', hand: 'right', showPage: true, autoNext: true };
  const READER_CFG_VER = 2;
  const READER_MODES = ['strip', 'ltr', 'rtl'];
  /* ---------------- 阅读进度记忆（三端同步：服务端为准 + localStorage 即时/离线兜底）----------------
     服务端表：read-pos，uniqueKey = "<source>/<comicId>"，字段 chapter/page/local/ts。
     localStorage: breeze.readPos.v1 = { "<source>/<comicId>": { chapter, page, local, ts } } */
  const READ_POS_KEY = 'breeze.readPos.v1';
  const READ_POS_SYNC_KEY = 'breeze.readPos.syncedAt';
  function readPosId(source, comicId) { return String(source || '') + '/' + String(comicId || ''); }
  function readPosMap() {
    try { const m = JSON.parse(localStorage.getItem(READ_POS_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (_) { return {}; }
  }
  function writeReadPosMap(m) {
    try {
      const keys = Object.keys(m);
      if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(k => delete m[k]);
      localStorage.setItem(READ_POS_KEY, JSON.stringify(m));
    } catch (_) {}
  }
  function getReadPos(source, comicId) {
    try { const m = readPosMap(); return m[readPosId(source, comicId)] || null; } catch (_) { return null; }
  }
  /** 仅写本地（同步，供 UI 即时读取） */
  function writeReadPosLocal(source, comicId, chapter, page, local, ts) {
    const m = readPosMap();
    m[readPosId(source, comicId)] = {
      chapter: String(chapter), page: Math.max(1, Number(page) || 1), local: !!local, ts: ts
    };
    writeReadPosMap(m);
  }
  function saveReadPos(source, comicId, chapter, page, local) {
    if (!comicId) return;
    try {
      const prev = getReadPos(source, comicId);
      const chapterId = String(chapter == null || chapter === '' ? (prev && prev.chapter) || '' : chapter);
      if (!chapterId) return;
      const ts = Date.now();
      writeReadPosLocal(source, comicId, chapterId, page, local, ts);
      // 异步写服务端；失败静默（离线时本地仍可用，联网启动时会再合并）。
      if (window.API && API.readPosPut) {
        API.readPosPut(readPosId(source, comicId), {
          source: String(source || ''), comicId: String(comicId),
          chapter: chapterId, page: Math.max(1, Number(page) || 1),
          local: local ? 1 : 0, ts: ts, updatedAt: ts
        }).catch(() => {});
      }
    } catch (_) {}
  }
  function forgetReadPos(source, comicId) {
    try {
      const m = readPosMap(); const key = readPosId(source, comicId);
      delete m[key]; writeReadPosMap(m);
      if (window.API && API.readPosDel) API.readPosDel(key).catch(() => {});
    } catch (_) {}
  }
  /** 从服务端拉取全部阅读进度，按 ts 合并进 localStorage（三端同步核心）。
   *  返回 {changed, count}；在登录后 / 启动后调用。 */
  async function syncReadPosFromServer() {
    if (!window.API || !API.readPosList) return { changed: false, count: 0 };
    try {
      const r = await API.readPosList();
      const items = (r && r.items) || [];
      const local = readPosMap();
      let changed = false;
      items.forEach(it => {
        const key = String(it.uniqueKey || readPosId(it.source, it.comicId));
        const ts = Number(it.ts || it.updatedAt || 0);
        const prev = local[key];
        // 服务端更新则覆盖本地；本地更新则保留并把本地推回服务端（下面统一上传）。
        if (!prev || ts > Number(prev.ts || 0)) {
          local[key] = {
            chapter: String(it.chapter || ''), page: Math.max(1, Number(it.page) || 1),
            local: !!Number(it.local || 0), ts: ts
          };
          changed = true;
        }
      });
      if (changed) writeReadPosMap(local);
      // 把本地比服务端新的记录推上去（离线期间产生的进度）。
      const serverTs = {};
      items.forEach(it => {
        const key = String(it.uniqueKey || readPosId(it.source, it.comicId));
        serverTs[key] = Number(it.ts || it.updatedAt || 0);
      });
      const upload = Object.keys(local).filter(k => !serverTs[k] || Number(local[k].ts || 0) > serverTs[k]);
      await Promise.all(upload.slice(0, 200).map(k => {
        const p = local[k];
        const parts = k.split('/');
        const source = parts.length > 1 ? parts[0] : '';
        const comicId = parts.length > 1 ? parts.slice(1).join('/') : k;
        return API.readPosPut(k, {
          source, comicId, chapter: p.chapter || '', page: p.page || 1,
          local: p.local ? 1 : 0, ts: p.ts || Date.now(), updatedAt: p.ts || Date.now()
        }).catch(() => {});
      }));
      try { localStorage.setItem(READ_POS_SYNC_KEY, String(Date.now())); } catch (_) {}
      return { changed, count: items.length };
    } catch (_) { return { changed: false, count: 0 }; }
  }
  V.getReadPos = getReadPos;
  V.saveReadPos = saveReadPos;
  V.forgetReadPos = forgetReadPos;
  V.syncReadPosFromServer = syncReadPosFromServer;
  V.readPosId = readPosId;
  /* ==================== 无缝下一话：章节序列与自动衔接 ====================
   * 阅读器内可同时存在多话（条漫模式把下一话接在当前话末尾），st.pages 是展平后的页数组，
   * 每页带 __cid（所属章节）、__localPage（章内页码）等标记，保证图片地址、超分 rev、
   * 阅读进度与章节名始终对应正确的章节。 */
  function chapterIdsOf(c) {
    const out = [];
    if (!c || typeof c !== 'object') return out;
    ['id', 'requestId', 'key', 'logicalKey', 'storageChapterId', 'chapterKey'].forEach(k => {
      const v = c[k];
      if (v != null && v !== '' && out.indexOf(String(v)) < 0) out.push(String(v));
    });
    return out;
  }
  function chapterIndex(list, chapterId) {
    const cid = String(chapterId == null ? '' : chapterId);
    if (!cid) return -1;
    return (list || []).findIndex(c => chapterIdsOf(c).indexOf(cid) >= 0);
  }
  function chapterNavId(c, local) {
    if (!c) return '';
    return String(local ? (c.key || c.chapterKey || c.id || '')
      : (c.id || c.requestId || c.key || c.logicalKey || c.storageChapterId || ''));
  }
  /** 阅读器可用章节列表；在线时回退到详情页的 eps（旧代码误取 normal.chapters 恒为空） */
  function readerChapterList(st) {
    let list = st.local ? (st.localChapters || []) : (st.chapters || []);
    if (!list.length && !st.local) {
      const d = V._detail;
      if (d && d.normal) list = d.normal.eps || d.normal.chapters || [];
    }
    return list || [];
  }
  function decoratePages(pages, cid, seqIdx, start) {
    const meta = { __cid: String(cid), __seq: seqIdx };
    const arr = pages || [];
    return arr.map((pg, i) => {
      const base = (pg && typeof pg === 'object' && !Array.isArray(pg)) ? pg : { url: String(pg || '') };
      return Object.assign({}, base, meta, { __localPage: i + 1, __count: arr.length });
    });
  }
  /** 兼容旧入口（openLocalChapter 直接塞 pages）：包装成单章序列 */
  function ensureSequence(st) {
    if (st.sequence && st.sequence.length) return;
    const cid = String(st.chapterId == null ? '' : st.chapterId);
    const pages = decoratePages(st.pages || [], cid, 0, 0);
    st.pages = pages;
    st.sequence = [{ cid, chapter: st.chapter || {}, pages, count: pages.length, start: 0 }];
  }
  /** 按页所属章节生成图片地址：在线需正确 chapterId 还原切块混淆图，本地需正确超分 rev */
  function pageSrc(pg) {
    const st = V._reader;
    if (!st) return '';
    const cid = (pg && pg.__cid) || st.chapterId;
    const up = window.BREEZE_UPSCALE;
    let raw;
    if (!st.local) raw = B().imgUrl(pg, st.uuid, cid);
    else {
      const a = (pg && pg.assetUrl) || '';
      raw = (up && a) ? up.withRev(a, up.revFor(st.source, st.comicId, cid)) : a;
    }
    return (up && up.enhanceUrl) ? up.enhanceUrl(raw) : raw;
  }
  function pageImgHtml(pg, flatIdx, eager) {
    return '<img loading="' + (eager ? 'eager' : 'lazy') + '" src="' + esc(pageSrc(pg)) +
      '" alt="第' + (flatIdx + 1) + '页">';
  }
  function chapterSplitHtml(seqIdx, label) {
    const st = V._reader;
    const seq = st && st.sequence && st.sequence[seqIdx];
    const c = seq && seq.chapter;
    const name = label || (c && (c.name || c.title)) || (seq && seq.cid) || '';
    return '<div class="reader-chapter-split" data-seq="' + seqIdx + '"><span class="rcs-line"></span>' +
      '<span class="rcs-txt">下一话 · ' + esc(name || ('第 ' + (seqIdx + 1) + ' 话')) + '</span><span class="rcs-line"></span></div>';
  }

  /* 章节数据缓存：预取下一话后衔接几乎零等待，缓存按端 + 漫画 + 章节隔离 */
  const CHAPTER_CACHE = new Map();
  function chapterCacheKey(st, cid) {
    return (st.local ? 'L:' + st.source + '/' + st.comicId : 'O:' + st.uuid + '/' + st.comicId) + '/' + cid;
  }
  function fetchChapterData(st, cid) {
    const key = chapterCacheKey(st, cid);
    if (CHAPTER_CACHE.has(key)) return CHAPTER_CACHE.get(key);
    const p = (async () => {
      if (st.local) {
        const r = await A.downloadedChapter(st.source, st.comicId, cid);
        return { chapterId: cid, chapter: (r && r.chapter) || {},
          pages: ((r && r.chapter && r.chapter.pages) || []), comicTitle: r && r.comicTitle };
      }
      const r = await A.callCached(st.uuid, 'getReadSnapshot',
        { comicId: st.comicId, chapterId: cid, extern: st.extern });
      const d = (r && r.data) || {};
      const ch = d.chapter || {};
      return { chapterId: String(ch.id || cid), chapter: ch, pages: ch.pages || [], chapters: d.chapters || [] };
    })().catch(e => { if (CHAPTER_CACHE.get(key) === p) CHAPTER_CACHE.delete(key); throw e; });
    CHAPTER_CACHE.set(key, p);
    if (CHAPTER_CACHE.size > 32) CHAPTER_CACHE.delete(CHAPTER_CACHE.keys().next().value);
    return p;
  }

  /** 条漫模式：接近末尾时把下一话的图片直接接在后面（不重建已有 DOM，滚动不跳） */
  let appending = false;
  async function maybeAppendNext(prefetchOnly, depth) {
    const st = V._reader;
    if (!st || st.mode !== 'strip' || st.autoNext === false || appending || (depth || 0) > 2) return;
    ensureSequence(st);
    const list = readerChapterList(st);
    const last = st.sequence[st.sequence.length - 1];
    if (!last) return;
    const idx = chapterIndex(list, last.cid);
    if (idx < 0 || idx >= list.length - 1) return;
    const tid = chapterNavId(list[idx + 1], st.local);
    if (!tid || st.sequence.some(s => String(s.cid) === tid)) return;
    if (prefetchOnly) { fetchChapterData(st, tid).catch(() => {}); return; }
    appending = true;
    try {
      const data = await fetchChapterData(st, tid);
      if (V._reader !== st || st.mode !== 'strip') return;
      const cid = String(data.chapterId || tid);
      if (st.sequence.some(s => String(s.cid) === cid)) return;
      if (!st.local && data.chapters && data.chapters.length) st.chapters = data.chapters;
      const body = document.getElementById('readerBody');
      if (!body) return;
      const seqIdx = st.sequence.length;
      const pages = decoratePages(data.pages, cid, seqIdx, st.pages.length);
      const frag = document.createElement('div');
      const splitLabel = (data.chapter && (data.chapter.name || data.chapter.title)) ||
        (list[idx + 1] && (list[idx + 1].name || list[idx + 1].title)) || '';
      frag.innerHTML = chapterSplitHtml(seqIdx, splitLabel) +
        pages.map((pg, i) => pageImgHtml(pg, st.pages.length + i, i < 2)).join('');
      while (frag.firstChild) body.appendChild(frag.firstChild);
      st.sequence.push({ cid, chapter: data.chapter, pages, count: pages.length, start: st.pages.length });
      st.pages = st.pages.concat(pages);
      updateReaderFoot();
      // 章节很短、图片还没撑开时继续接，避免读者卡在"没到底"的空隙
      if (body.scrollHeight - (body.scrollTop + body.clientHeight) < Math.max(600, body.clientHeight * 1.2)) {
        appending = false;
        maybeAppendNext(false, (depth || 0) + 1);
      }
    } catch (e) { /* 衔接失败不影响当前阅读，之后滚动会重试 */ }
    finally { appending = false; }
  }

  /** 切换章节：只换阅读器内容，不重建阅读器框（无闪烁、键盘与手势保持） */
  async function loadChapterIntoReader(cid, opts) {
    opts = opts || {};
    const st = V._reader;
    const body = document.getElementById('readerBody');
    if (!st || !body) return;
    body.innerHTML = B().loading('加载章节…');
    try {
      const data = await fetchChapterData(st, cid);
      if (V._reader !== st) return;
      const tid = String(data.chapterId || cid);
      if (!st.local && data.chapters && data.chapters.length) st.chapters = data.chapters;
      const pages = decoratePages(data.pages, tid, 0, 0);
      st.sequence = [{ cid: tid, chapter: data.chapter, pages, count: pages.length, start: 0 }];
      st.pages = pages;
      st.chapterId = tid;
      st.chapter = data.chapter;
      const sp = Math.max(1, Number(opts.startPage) || 1);
      st.page = opts.dir < 0 ? Math.max(1, pages.length) : Math.min(sp, Math.max(1, pages.length));
      const nameEl = document.getElementById('readerChapter');
      if (nameEl) nameEl.textContent = (data.chapter && (data.chapter.name || data.chapter.title)) || tid;
      persistReaderPos();
      V.readerRender();
    } catch (e) { body.innerHTML = B().errorBox(e); }
  }
  V.loadChapterIntoReader = loadChapterIntoReader;

  /** 关闭阅读器/翻页时保存当前阅读位置（供详情页“继续阅读”恢复）*/
  function persistReaderPos() {
    const st = V._reader;
    if (!st || !st.comicId || st.chapterId == null) return;
    const source = st.local ? st.source : st.uuid;
    const pg = (st.pages || [])[(st.page || 1) - 1];
    const cid = (pg && pg.__cid) || st.chapterId;
    const localPage = (pg && pg.__localPage) || st.page || 1;
    saveReadPos(source, st.comicId, cid, localPage, !!st.local);
  }

  function readerCfg() {
    let c = {};
    try { c = JSON.parse(localStorage.getItem('breeze.reader') || '{}') || {}; } catch (_) { c = {}; }
    const out = Object.assign({}, READER_DEFAULTS, c);
    if (out.mode === 'page') out.mode = 'ltr'; // 兼容旧版配置
    if (!READER_MODES.includes(out.mode)) out.mode = READER_DEFAULTS.mode;
    // 旧版本会把默认 100% 固化进 localStorage；升级一次为 50% 默认，用户之后自定义的值不再改动
    if (c.__v !== READER_CFG_VER && c.widthPct === 100) out.widthPct = READER_DEFAULTS.widthPct;
    return out;
  }
  function saveReaderCfg(p) {
    const c = Object.assign(readerCfg(), { __v: READER_CFG_VER }, p);
    try { localStorage.setItem('breeze.reader', JSON.stringify(c)); } catch (_) {}
  }

  function closeReader() {
    const st = V._reader;
    persistReaderPos();
    if (st && st.__keyHandler) document.removeEventListener('keydown', st.__keyHandler);
    document.querySelectorAll('.reader').forEach(e => e.remove());
    V._reader = null;
    CHAPTER_CACHE.clear();
  }
  V.closeReader = closeReader;

  function readerApplyTheme(root, st) {
    if (!root) return;
    const bg = ['auto', 'black', 'white', 'grey'].includes(st.bg) ? st.bg : 'auto';
    root.classList.remove('bg-auto', 'bg-black', 'bg-white', 'bg-grey');
    root.classList.add('bg-' + bg);
  }

  function updateReaderFoot() {
    const st = V._reader; if (!st) return;
    const total = (st.pages || []).length;
    const cur = (st.pages || [])[(st.page || 1) - 1];
    // 页码显示"本章内页码"，滑块仍覆盖已衔接的全部页
    const shown = cur && cur.__localPage ? cur.__localPage : (total ? st.page : 0);
    const shownTotal = cur && cur.__count ? cur.__count : total;
    const pageEl = document.getElementById('readerPage');
    if (pageEl) pageEl.textContent = shown + ' / ' + shownTotal;
    const range = document.getElementById('readerRange');
    if (range) {
      range.max = String(Math.max(1, total));
      range.value = String(Math.min(Math.max(1, st.page), Math.max(1, total)));
      range.disabled = total <= 1;
    }
    const badge = document.getElementById('readerBadge');
    if (badge) {
      badge.textContent = total ? shown + '/' + shownTotal : '';
      badge.style.display = st.showPage === false ? 'none' : '';
    }
    // 上一话 / 下一话 可用状态（统一多字段 ID 匹配，避免按钮被误禁用）
    const list = readerChapterList(st);
    const idx = chapterIndex(list, st.chapterId);
    const prevBtn = document.getElementById('rdPrev'), nextBtn = document.getElementById('rdNext');
    if (prevBtn) prevBtn.disabled = !list.length || idx <= 0;
    if (nextBtn) nextBtn.disabled = !list.length || idx < 0 || idx >= list.length - 1;
  }

  function scrollReaderToPage(n, smooth) {
    const body = document.getElementById('readerBody'); if (!body) return;
    const imgs = body.querySelectorAll('img');
    const img = imgs[n - 1]; if (!img) return;
    const top = Math.max(0, img.offsetTop - body.offsetTop);
    if (smooth && body.scrollTo) body.scrollTo({ top, behavior: 'smooth' });
    else body.scrollTop = top;
  }

  /** 统一渲染：在线与本地阅读共用同一个阅读器框 */
  V.readerRender = function () {
    const st = V._reader;
    if (!st) return;
    const body = document.getElementById('readerBody');
    if (!body) return;
    ensureSequence(st);
    const pages = st.pages || [];
    const root = document.getElementById('readerRoot');
    readerApplyTheme(root, st);
    const keepPage = st.page || 1;
    body.className = 'reader-body mode-' + (st.mode === 'strip' ? 'strip' : 'page');
    body.style.setProperty('--reader-w', (st.widthPct || 50) + '%');
    body.style.setProperty('--reader-gap', (st.gap == null ? 4 : st.gap) + 'px');
    if (root) {
      root.classList.toggle('mode-strip', st.mode === 'strip');
      root.classList.toggle('mode-page', st.mode !== 'strip');
    }
    if (st.mode === 'strip') {
      let html = '';
      (st.sequence || []).forEach((seq, si) => {
        if (si > 0) html += chapterSplitHtml(si);
        html += seq.pages.map((pg, i) => pageImgHtml(pg, seq.start + i, si === 0 && i < 3)).join('');
      });
      body.innerHTML = html || '<div class="reader-hint">该章节没有图片</div>';
      st.page = Math.min(Math.max(1, keepPage), Math.max(1, pages.length));
      // 布局完成后定位到当前页（切换设置时保持阅读位置）
      requestAnimationFrame(() => {
        scrollReaderToPage(st.page, false);
        updateReaderFoot();
        if (st.autoNext !== false) maybeAppendNext();
      });
    } else {
      st.page = Math.min(pages.length || 1, Math.max(1, keepPage));
      const pg = pages[st.page - 1];
      body.innerHTML = pg ? '<img src="' + esc(pageSrc(pg)) + '" alt="第' + st.page + '页">' :
        '<div class="reader-hint">该章节没有图片</div>';
      // 预取相邻页，翻页不闪白；末页时预取下一话数据
      [st.page - 1, st.page + 1].forEach(n => {
        const p = pages[n - 1]; if (p) { const im = new Image(); im.src = pageSrc(p); }
      });
      if (st.autoNext !== false && st.page >= pages.length - 1) prefetchNextChapter(st);
    }
    updateReaderFoot();
    if (st.mode === 'strip' && st.autoNext !== false) maybeAppendNext(true);
  };

  /** 单页模式：临近末页时提前缓存下一话快照，翻到末页再按一次即刻切章 */
  function prefetchNextChapter(st) {
    const list = readerChapterList(st);
    const idx = chapterIndex(list, st.chapterId);
    if (idx < 0 || idx >= list.length - 1) return;
    const tid = chapterNavId(list[idx + 1], st.local);
    if (tid) fetchChapterData(st, tid).catch(() => {});
  }

  function nextReaderPage() {
    const st = V._reader; if (!st || !st.pages.length) return;
    if (st.page < st.pages.length) {
      V.readerPage(1);
    } else if (!document.getElementById('rdNext') || !document.getElementById('rdNext').disabled) {
      V.onAction('reader-next', {}, null);
    } else {
      B().toast('已经是最后一页');
    }
  }
  function prevReaderPage() {
    const st = V._reader; if (!st || !st.pages.length) return;
    if (st.page > 1) {
      V.readerPage(-1);
    } else if (!document.getElementById('rdPrev') || !document.getElementById('rdPrev').disabled) {
      V.onAction('reader-prev', {}, null);
    } else {
      B().toast('已经是第一页');
    }
  }

  V.readerPage = function (delta) {
    const st = V._reader; if (!st || !st.pages.length) return;
    const n = Math.min(st.pages.length, Math.max(1, st.page + delta));
    if (n === st.page) return;
    st.page = n;
    persistReaderPos();
    if (st.mode === 'strip') {
      scrollReaderToPage(n, true);
      updateReaderFoot();
    } else {
      V.readerRender();
    }
  };

  function setReaderMenu(on) {
    const root = document.getElementById('readerRoot');
    const st = V._reader;
    if (!root) return;
    const next = on == null ? !(st && st.menu) : !!on;
    if (st) st.menu = next;
    root.classList.toggle('ui-hidden', !next);
  }

  function openReaderBox(opt) {
    closeReader();
    const cfg = readerCfg();
    const st = V._reader = Object.assign({
      uuid: '', comicId: '', extern: {}, chapterId: null, chapter: {}, chapters: [], pages: [],
      local: false, source: '', comicTitle: '', localChapters: [], page: 1
    }, opt, { mode: cfg.mode, widthPct: cfg.widthPct, gap: cfg.gap, bg: cfg.bg, hand: cfg.hand,
      showPage: cfg.showPage, autoNext: cfg.autoNext !== false, menu: true });
    if (!READER_MODES.includes(st.mode)) st.mode = 'strip';
    const b = B();
    const box = document.createElement('div');
    box.className = 'reader';
    box.id = 'readerRoot';
    readerApplyTheme(box, st);
    box.innerHTML =
      '<div class="reader-bar">' +
        '<button class="icon-btn" data-v="reader-close" title="退出阅读 (Esc)">' + b.icon('close') + '</button>' +
        '<span class="t" id="readerTitle">' + esc(opt.comicTitle || opt.title || '阅读') + '</span>' +
        '<span class="sub" id="readerChapter"></span>' +
      '</div>' +
      '<div class="reader-body" id="readerBody">' + b.loading('加载章节…') + '</div>' +
      '<div class="reader-badge" id="readerBadge"></div>' +
      '<div class="reader-ui" id="readerUi">' +
        '<div class="reader-dock">' +
          '<button class="rd-btn" id="rdPrev" data-v="reader-prev" title="上一话">' + b.icon('skip-prev') + '</button>' +
          '<span class="rd-sep"></span>' +
          '<button class="rd-btn" id="rdHome" data-v="reader-close" title="返回（退出阅读）">' + b.icon('home') + '</button>' +
          '<button class="rd-btn" id="rdChapters" data-v="reader-chapters" title="选择章节">' + b.icon('list') + '</button>' +
          '<button class="rd-btn" id="rdSettings" data-v="reader-settings" title="阅读设置">' + b.icon('tune') + '</button>' +
          '<span class="rd-sep"></span>' +
          '<button class="rd-btn" id="rdNext" data-v="reader-next" title="下一话">' + b.icon('skip-next') + '</button>' +
        '</div>' +
        '<div class="reader-slider">' +
          '<span class="pg" id="readerPage">0 / 0</span>' +
          '<input type="range" id="readerRange" min="1" max="1" value="1" title="跳转页码">' +
        '</div>' +
      '</div>';
    document.body.appendChild(box);
    V.bindView(box);

    const range = box.querySelector('#readerRange');
    if (range) {
      range.oninput = () => {
        st.page = Math.max(1, Number(range.value));
        persistReaderPos();
        if (st.mode === 'strip') {
          scrollReaderToPage(st.page, false);
          updateReaderFoot();
        } else {
          V.readerRender();
        }
      };
      range.onclick = (e) => e.stopPropagation();
    }
    const body = box.querySelector('#readerBody');
    body.onclick = (e) => {
      if (st.mode === 'strip') { setReaderMenu(); return; }
      const r = body.getBoundingClientRect();
      const x = (e.clientX - r.left) / Math.max(1, r.width);
      if (x > 0.3 && x < 0.7) { setReaderMenu(); return; }
      // 右手模式：点右侧下一页；左手模式：点左侧下一页
      const forwardOnRight = (st.hand || 'right') === 'right';
      const goNext = (x >= 0.7) === forwardOnRight;
      if (goNext) nextReaderPage(); else prevReaderPage();
    };
    body.onscroll = () => {
      const cur = V._reader;
      if (!cur || cur.mode !== 'strip' || !cur.pages.length) return;
      const imgs = body.querySelectorAll('img');
      if (!imgs.length) return;
      const line = body.scrollTop + 100;
      let idx = 1;
      for (let i = 0; i < imgs.length; i++) {
        if (imgs[i].offsetTop - body.offsetTop <= line) idx = i + 1; else break;
      }
      idx = Math.min(idx, imgs.length);
      const pg = cur.pages[idx - 1];
      const cid = pg && pg.__cid;
      const chapterChanged = !!(cid && String(cid) !== String(cur.chapterId));
      // 滚过章节边界：更新当前章节名、上一话/下一话按钮状态
      if (chapterChanged) {
        cur.chapterId = cid;
        const seq = (cur.sequence || []).find(s => String(s.cid) === String(cid));
        if (seq) cur.chapter = seq.chapter;
        const nameEl = document.getElementById('readerChapter');
        if (nameEl) nameEl.textContent = (cur.chapter && (cur.chapter.name || cur.chapter.title)) || cid;
      }
      const pageChanged = idx !== cur.page;
      if (pageChanged) { cur.page = idx; persistReaderPos(); }
      if (chapterChanged || pageChanged) updateReaderFoot();
      // 接近末尾时自动衔接下一话（预取已提前完成，通常无需等待）
      if (cur.autoNext !== false &&
          body.scrollHeight - (body.scrollTop + body.clientHeight) < Math.max(600, body.clientHeight * 1.5)) {
        maybeAppendNext();
      }
    };
    st.__keyHandler = (e) => {
      if (document.querySelector('.modal-mask, .reader-sheet-mask, .reader-picker-mask')) return;
      const tag = ((e.target && e.target.tagName) || '').toUpperCase();
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
      if (e.key === 'Escape') { e.preventDefault(); closeReader(); return; }
      if (st.mode === 'strip') {
        if (e.key === ' ') { e.preventDefault(); setReaderMenu(); }
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prevReaderPage(); }
      else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); nextReaderPage(); }
    };
    document.addEventListener('keydown', st.__keyHandler);
    const nameEl = document.getElementById('readerChapter');
    if (nameEl) nameEl.textContent = (st.chapter && (st.chapter.name || st.chapter.title)) || st.chapterId || '';
    return box;
  }
  V.openReaderBox = openReaderBox;

  V.openReader = async function (chapterId, extern, startPage) {
    const d = V._detail;
    if (!d) return;
    openReaderBox({
      uuid: d.uuid, comicId: d.comicId,
      extern: Object.assign({}, d.extern, extern || {}),
      comicTitle: d.title, chapters: (d.normal && (d.normal.chapters || d.normal.eps)) || []
    });
    await loadReader(d.uuid, d.comicId, chapterId, Object.assign({}, d.extern, extern || {}), startPage);
  };

  async function loadReader(uuid, comicId, chapterId, extern, startPage) {
    const st = V._reader;
    if (!st) return;
    Object.assign(st, { uuid, comicId, extern });
    await loadChapterIntoReader(String(chapterId), { startPage });
  }
  V.loadReader = loadReader;

  async function jumpChapter(dir) {
    const r = V._reader, b = B(); if (!r) return;
    const list = readerChapterList(r);
    const idx = chapterIndex(list, r.chapterId);
    if (idx < 0) return b.toast('章节导航不可用（插件未返回章节列表）', true);
    const next = list[idx + dir];
    if (!next) return b.toast(dir > 0 ? '已经是最后一话' : '已经是第一话', true);
    const cid = chapterNavId(next, r.local);
    if (!cid) return b.toast('章节导航不可用', true);
    await loadChapterIntoReader(cid, { dir });
  }

  /* ---------------- 章节选择弹窗（参照 Breeze 章节选择器） ---------------- */
  function openReaderChapters() {
    const st = V._reader, b = B(); if (!st) return;
    const list = st.local ? (st.localChapters || []) : (st.chapters || []);
    if (!list.length) return b.toast('章节列表为空（可能需要重新打开详情页）', true);
    document.querySelectorAll('.reader-picker-mask').forEach(e => e.remove());
    let reversed = false;
    try { reversed = JSON.parse(localStorage.getItem('breeze.readerRev') || 'false') === true; } catch (_) {}
    const curId = String(st.chapterId == null ? '' : st.chapterId);
    const mask = document.createElement('div');
    mask.className = 'reader-picker-mask';
    mask.innerHTML = '<div class="reader-picker">' +
      '<div class="rp-head"><span class="ttl">选择章节</span><span class="count">共 ' + list.length + ' 话</span>' +
      '<button class="btn sm" id="rpReverse"></button>' +
      '<button class="icon-btn" id="rpClose" title="关闭">' + b.icon('close') + '</button></div>' +
      '<div class="rp-list" id="rpList"></div></div>';
    const root = document.getElementById('readerRoot') || document.body;
    root.appendChild(mask);
    const listEl = mask.querySelector('#rpList');
    const revBtn = mask.querySelector('#rpReverse');
    const renderList = () => {
      revBtn.textContent = reversed ? '倒序 ↓' : '正序 ↑';
      const ordered = list.map((c, i) => ({ c, i })).reverse();
      const items = reversed ? ordered : ordered.reverse();
      let lastGroup = null;
      listEl.innerHTML = items.map(({ c }) => {
        const id = st.local ? (c.key || c.id) : c.id;
        const name = st.local ? (c.title || c.key || c.id) : (c.name || c.id);
        const active = String(id) === curId || (!st.local && String(c.requestId) === curId);
        const group = c.groupTitle || '';
        let head = '';
        if (group && group !== lastGroup) { head = '<div class="rp-group">' + esc(group) + '</div>'; lastGroup = group; }
        else if (!group) lastGroup = null;
        return head + '<button class="rp-item' + (active ? ' active' : '') + '" data-id="' + esc(id) + '">' +
          '<span class="n">' + esc(name) + '</span>' +
          (active ? '<span style="font-size:11px">当前</span>' : '') + '</button>';
      }).join('') || b.empty('暂无章节');
      const act = listEl.querySelector('.rp-item.active');
      if (act) requestAnimationFrame(() => act.scrollIntoView({ block: 'center' }));
      listEl.querySelectorAll('.rp-item').forEach(btn => btn.onclick = async () => {
        const id = btn.dataset.id;
        mask.remove();
        if (String(id) === curId) return;
        const target = list.find(c => String(st.local ? (c.key || c.id) : c.id) === String(id));
        if (!target) return;
        if (st.local) await V.openLocalChapter(st.source, st.comicId, target.key || target.id, st.localChapters);
        else await loadReader(st.uuid, st.comicId, target.id, st.extern);
      });
    };
    revBtn.onclick = () => {
      reversed = !reversed;
      try { localStorage.setItem('breeze.readerRev', JSON.stringify(reversed)); } catch (_) {}
      renderList();
    };
    mask.querySelector('#rpClose').onclick = () => mask.remove();
    mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
    renderList();
  }

  /* ---------------- 阅读设置面板（参照 Breeze showReaderSettingsSheet） ---------------- */
  function openReaderSettings() {
    const st = V._reader, b = B(); if (!st) return;
    document.querySelectorAll('.reader-sheet-mask').forEach(e => e.remove());
    const mask = document.createElement('div');
    mask.className = 'reader-sheet-mask';
    mask.innerHTML = '<div class="reader-sheet">' +
      '<div class="rs-head"><div class="rs-tabs">' +
        '<button class="rs-tab active" data-rtab="read">阅读</button>' +
        '<button class="rs-tab" data-rtab="gesture">手势</button>' +
      '</div><button class="icon-btn" id="rsClose" title="关闭">' + b.icon('close') + '</button></div>' +
      '<div class="rs-body" data-rpane="read">' +
        '<div class="rs-section"><div class="rs-label">阅读模式</div><div class="rs-chips">' +
          '<button class="rs-chip" data-mode="strip">连续（条漫）</button>' +
          '<button class="rs-chip" data-mode="ltr">单页从左到右</button>' +
          '<button class="rs-chip" data-mode="rtl">单页从右到左</button>' +
        '</div></div>' +
        '<div class="rs-section rs-strip-only"><div class="rs-label"><span>图片宽度</span><span id="rsWidthVal">' + st.widthPct + '%</span></div>' +
          '<input type="range" id="rsWidth" min="40" max="100" step="5" value="' + st.widthPct + '"></div>' +
        '<div class="rs-section rs-strip-only"><div class="rs-label"><span>页间距</span><span id="rsGapVal">' + (st.gap || 0) + 'px</span></div>' +
          '<input type="range" id="rsGap" min="0" max="24" step="2" value="' + (st.gap || 0) + '"></div>' +
        '<div class="rs-section"><div class="rs-label">背景</div><div class="rs-chips">' +
          '<button class="rs-chip" data-bg="auto">自动</button>' +
          '<button class="rs-chip" data-bg="black">纯黑</button>' +
          '<button class="rs-chip" data-bg="white">浅色</button>' +
          '<button class="rs-chip" data-bg="grey">灰色</button>' +
        '</div></div>' +
        '<div class="rs-section"><label class="rs-switch"><input type="checkbox" id="rsShowPage"' + (st.showPage !== false ? ' checked' : '') + '> 显示左下角页码</label></div>' +
        '<div class="rs-section"><label class="rs-switch"><input type="checkbox" id="rsAutoNext"' + (st.autoNext !== false ? ' checked' : '') + '> 自动衔接下一话（看完直接继续，无需手动选章）</label></div>' +
      '</div>' +
      '<div class="rs-body hidden" data-rpane="gesture">' +
        '<div class="rs-section"><div class="rs-label">翻页手势（单页模式）</div><div class="rs-chips">' +
          '<button class="rs-chip" data-hand="right">右手模式（点右侧下一页）</button>' +
          '<button class="rs-chip" data-hand="left">左手模式（点左侧下一页）</button>' +
        '</div></div>' +
        '<div class="rs-section rs-tips">点击屏幕中间：显示 / 隐藏工具栏<br>点击左右两侧：翻页（到本章末尾自动进入下一话）<br>连续（条漫）模式：滑到末尾自动接上下一话<br>键盘：← → / 空格 翻页，Esc 退出阅读<br>底部滑块：拖动跳转页码</div>' +
      '</div>' +
      '<div class="rs-foot"><button class="btn sm" id="rsReset">恢复默认</button><button class="btn primary sm" id="rsDone">完成</button></div>' +
      '</div>';
    const root = document.getElementById('readerRoot') || document.body;
    root.appendChild(mask);

    const sync = () => {
      mask.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('active', x.dataset.mode === st.mode));
      mask.querySelectorAll('[data-bg]').forEach(x => x.classList.toggle('active', x.dataset.bg === st.bg));
      mask.querySelectorAll('[data-hand]').forEach(x => x.classList.toggle('active', x.dataset.hand === (st.hand || 'right')));
      mask.querySelectorAll('.rs-strip-only').forEach(x => x.classList.toggle('hidden', st.mode !== 'strip'));
      const w = mask.querySelector('#rsWidth'); if (w) w.value = String(st.widthPct || 50);
      const g = mask.querySelector('#rsGap'); if (g) g.value = String(st.gap == null ? 4 : st.gap);
      const wv = mask.querySelector('#rsWidthVal'); if (wv) wv.textContent = (st.widthPct || 50) + '%';
      const gv = mask.querySelector('#rsGapVal'); if (gv) gv.textContent = (st.gap == null ? 4 : st.gap) + 'px';
      const sp = mask.querySelector('#rsShowPage'); if (sp) sp.checked = st.showPage !== false;
      const an = mask.querySelector('#rsAutoNext'); if (an) an.checked = st.autoNext !== false;
    };
    sync();

    mask.querySelectorAll('[data-rtab]').forEach(tab => tab.onclick = () => {
      mask.querySelectorAll('[data-rtab]').forEach(x => x.classList.toggle('active', x === tab));
      mask.querySelectorAll('[data-rpane]').forEach(p => p.classList.toggle('hidden', p.dataset.rpane !== tab.dataset.rtab));
    });
    mask.querySelectorAll('[data-mode]').forEach(btn => btn.onclick = () => {
      st.mode = btn.dataset.mode;
      saveReaderCfg({ mode: st.mode });
      sync();
      V.readerRender();
    });
    mask.querySelectorAll('[data-bg]').forEach(btn => btn.onclick = () => {
      st.bg = btn.dataset.bg;
      saveReaderCfg({ bg: st.bg });
      readerApplyTheme(document.getElementById('readerRoot'), st);
      sync();
    });
    mask.querySelectorAll('[data-hand]').forEach(btn => btn.onclick = () => {
      st.hand = btn.dataset.hand;
      saveReaderCfg({ hand: st.hand });
      sync();
    });
    const w = mask.querySelector('#rsWidth');
    if (w) {
      w.oninput = () => {
        st.widthPct = Number(w.value);
        const wv = mask.querySelector('#rsWidthVal'); if (wv) wv.textContent = st.widthPct + '%';
        document.getElementById('readerBody').style.setProperty('--reader-w', st.widthPct + '%');
      };
      w.onchange = () => saveReaderCfg({ widthPct: st.widthPct });
    }
    const g = mask.querySelector('#rsGap');
    if (g) {
      g.oninput = () => {
        st.gap = Number(g.value);
        const gv = mask.querySelector('#rsGapVal'); if (gv) gv.textContent = st.gap + 'px';
        document.getElementById('readerBody').style.setProperty('--reader-gap', st.gap + 'px');
      };
      g.onchange = () => saveReaderCfg({ gap: st.gap });
    }
    const sp = mask.querySelector('#rsShowPage');
    if (sp) sp.onchange = () => { st.showPage = sp.checked; saveReaderCfg({ showPage: st.showPage }); updateReaderFoot(); };
    const an = mask.querySelector('#rsAutoNext');
    if (an) an.onchange = () => {
      st.autoNext = an.checked;
      saveReaderCfg({ autoNext: st.autoNext });
      if (st.autoNext) V.readerRender();
    };
    mask.querySelector('#rsReset').onclick = () => {
      Object.assign(st, READER_DEFAULTS);
      saveReaderCfg(READER_DEFAULTS);
      sync();
      V.readerRender();
    };
    mask.querySelector('#rsDone').onclick = () => mask.remove();
    mask.querySelector('#rsClose').onclick = () => mask.remove();
    mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  }

  /* ---------------- 动作分发 ---------------- */
  V.onAction = async function (name, ds, el) {
    const b = B();
    try {
      switch (name) {
        case 'back': b.back(); break;
        case 'rail-prev': V.railPage(ds.rail, -1); break;
        case 'rail-next': V.railPage(ds.rail, 1); break;
        case 'modal-close': document.querySelectorAll('.modal-mask').forEach(e => e.remove()); break;
        case 'filter-apply': await V.applyFilter(); break;
        case 'list-more': {
          const st = V._list; if (!st) break;
          st.page++;
          el.disabled = true; el.textContent = '加载中…';
          const html = await loadListPage(st);
          const g = document.getElementById('listGrid');
          if (g) g.insertAdjacentHTML('beforeend', html);
          document.getElementById('content').querySelectorAll('[data-action="comic"]').forEach(x => {
            x.onclick = () => b.setView('detail', { comicId: x.dataset.id, source: x.dataset.source, extern: b.parseJ(x.dataset.extern) });
          });
          const more = document.getElementById('listMore');
          if (more) { more.innerHTML = ''; refreshListMore(); }
          break;
        }
        case 'search-more': {
          const st = V._search; if (!st) break;
          st.page++; el.disabled = true; el.textContent = '加载中…';
          const html = await loadSearchPage(st);
          const g = document.getElementById('searchGrid');
          if (g) {
            g.insertAdjacentHTML('beforeend', html);
            g.querySelectorAll('[data-action="comic"]').forEach(x => {
              x.onclick = () => b.setView('detail', { comicId: x.dataset.id, source: x.dataset.source, extern: b.parseJ(x.dataset.extern) });
            });
          }
          const more = document.getElementById('searchMore');
          if (more) { more.innerHTML = ''; refreshSearchMore(); }
          break;
        }
        case 'search-go': {
          const kw = (document.getElementById('kwInput') || {}).value || '';
          b.setView('search', { keyword: kw.trim() });
          break;
        }
        case 'search-apply': {
          const st = V._search; if (!st || !V._adv) break;
          const values = {};
          document.querySelectorAll('[data-adv]').forEach(x => {
            if (x.type === 'checkbox') values[x.dataset.adv] = x.checked;
            else if (x.value !== '') values[x.dataset.adv] = x.value;
          });
          st.advExtern = Object.assign({}, st.advExtern, values);
          st.page = 1; st.items = [];
          b.render();
          break;
        }
        case 'page-more': {
          const f = V._lastFnPage;
          if (!f) break;
          f.page++;
          const r = await A.call(f.uuid, 'getFunctionPage', { id: f.id, page: f.page, core: {}, extern: { source: f.uuid } });
          el.closest('.load-more')?.remove();
          document.getElementById('content').insertAdjacentHTML('beforeend', renderPageContract(r, f.uuid));
          V.bindView(document.getElementById('content'));
          break;
        }
        case 'filter': await openFilter(); break;
        case 'read': await V.openReader(ds.id, undefined, Number(ds.page) || 1); break;
        case 'local-read': if (V.openLocalChapter) await V.openLocalChapter(ds.source, ds.id, ds.key, undefined, Number(ds.page) || 1); break;
        case 'reader-close': closeReader(); break;
        case 'reader-page-prev': prevReaderPage(); break;
        case 'reader-page-next': nextReaderPage(); break;
        case 'reader-settings': openReaderSettings(); break;
        case 'reader-chapters': openReaderChapters(); break;
        case 'reader-prev': await jumpChapter(-1); break;
        case 'reader-next': await jumpChapter(1); break;
        case 'fav': await addFavorite(); break;
        case 'clear-update': {
          if (A.comicCacheClearUpdate) {
            try { await A.comicCacheClearUpdate(ds.source, ds.comic); } catch (_) {}
          }
          if (V._detail) V._detail.hasUpdate = false;
          await b.render(); b.toast('已标记为已读');
          break;
        }
        case 'dl-all': await createDownload(null); break;
        case 'dl-chapter': await createDownload([ds.id]); break;
        default: if (V.onActionExtra) V.onActionExtra(name, ds, el);
      }
    } catch (e) { b.toast(e.message || String(e), true); }
  };

  async function openFilter() {
    const st = V._list, b = B();
    if (!st || !st.req) return;
    const scene = st.scene || (S().params || {}).scene;
    const filter = scene && scene.filter;
    if (!filter) return;
    const r = await A.call(st.uuid, filter.fnPath, Object.assign({}, filter.core || {}, { extern: filter.extern || {} }));
    const fields = (r && r.scheme && r.scheme.fields) || [];
    const values = (r && r.data && r.data.values) || {};
    let html = '<div class="modal-mask" data-v="modal-close"><div class="modal" onclick="event.stopPropagation()">' +
      '<h3>' + esc((r.scheme && r.scheme.title) || '筛选') + '</h3>';
    fields.forEach(f => {
      html += '<div class="field"><label>' + esc(f.label) + '</label><select data-filter="' + esc(f.key) + '">' +
        '<option value="">（默认）</option>' +
        (f.options || []).map(o => '<option value="' + esc(o.value) + '"' +
          (String(values[f.key]) === String(o.value) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('') + '</select></div>';
    });
    html += '<div class="modal-foot"><button class="btn" data-v="modal-close">取消</button>' +
      '<button class="btn primary" data-v="filter-apply">应用</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', html);
    V._filter = { fields, fnPath: filter.fnPath, uuid: st.uuid };
    V.bindView(document.body.lastElementChild);
  }
  V.applyFilter = async function () {
    const picks = {};
    document.querySelectorAll('[data-filter]').forEach(x => { if (x.value !== '') picks[x.dataset.filter] = x.value; });
    const f = V._filter, st = V._list, b = B();
    if (!f) return;
    const all = [];
    f.fields.forEach(fd => (fd.options || []).forEach(o => {
      if (String(o.value) === String(picks[fd.key]) && o.result) all.push(o.result);
    }));
    const core = Object.assign({}, st.req.core || {});
    const extern = Object.assign({}, st.req.extern || {}, st.extern || {});
    all.forEach(res => { Object.assign(core, res.core || {}); Object.assign(extern, res.extern || {}); });
    st.req.core = core; st.extern = extern; st.page = 1; st.items = []; st.hasReachedMax = false;
    document.querySelectorAll('.modal-mask').forEach(e => e.remove());
    await b.render();
    b.toast('筛选已应用');
  };

  async function addFavorite() {
    const d = V._detail, b = B();
    if (!d) return;
    const key = d.uuid + ':' + d.comicId;
    const ci = (d.normal && d.normal.comicInfo) || {};
    const cover = (ci.cover && (ci.cover.url || ci.cover)) || '';
    await A.put('favorites', key, {
      uniqueKey: key, source: d.uuid, comicId: d.comicId, title: d.title || '',
      cover: cover || '', updatedAt: Date.now(), deleted: 0
    });
    // 加入书架即在服务端缓存详情，三端读取同一份。
    if (A.comicCachePut) {
      A.comicCachePut(d.uuid, d.comicId, {
        title: d.title, cover: cover,
        detail: d.detail || d.normal || {},
        chapterCount: ((d.normal && (d.normal.eps || d.normal.chapters)) || []).length
      }).catch(() => {});
    }
    b.toast('已加入书架');
  }

  async function createDownload(chapters) {
    const d = V._detail, b = B();
    if (!d) return;
    await A.createTask({
      source: d.uuid, comicId: d.comicId, title: d.title,
      chapters: chapters && chapters.length ? chapters : undefined
    });
    b.toast('已加入下载队列');
  }
})();
