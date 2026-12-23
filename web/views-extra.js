/* 下载管理（新增）/ 漫画墙（已下载漫画本地观看）/ 书架 / 插件商城 / 设置（含安全） */
(function () {
  'use strict';
  const V = window.BREEZE_VIEWS;
  const A = window.API;
  const B = () => window.BREEZE;
  const S = () => window.BREEZE.state;
  const esc = (v) => B().esc(v);
  const j = (o) => JSON.stringify(o == null ? {} : o);

  function statusBadge(st) {
    const map = {
      queued: ['排队中', ''],
      running: ['下载中', 'running'],
      completed: ['已完成', 'done'],
      failed: ['失败', 'failed'],
      cancelled: ['已取消', 'cancel']
    };
    const m = map[st] || [st || '未知', ''];
    return '<span class="badge ' + m[1] + '">' + esc(m[0]) + '</span>';
  }
  function pct(t) {
    if (!t) return 0;
    if (t.status === 'completed') return 100;
    if (t.totalChapters > 0) return Math.min(99, Math.round(t.doneChapters / t.totalChapters * 100));
    return t.status === 'running' ? 8 : 0;
  }
  /** 下载队列只展示未完成任务：完成后的任务从队列消失，漫画出现在「已下载」 */
  function queueTasks(tasks) {
    return (tasks || []).filter(t => t.status !== 'completed');
  }

  /* ==================== 超分任务展示（NAS 核显图片超分） ==================== */
  const UP_STATUS = {
    queued: ['排队中', ''],
    running: ['超分中', 'running'],
    done: ['已完成', 'done'],
    skipped: ['已跳过', 'done'],
    partial: ['部分完成', 'cancel'],
    failed: ['失败', 'failed'],
    cancelled: ['已取消', 'cancel']
  };
  function upBadge(st) {
    const m = UP_STATUS[st] || [st || '未知', ''];
    return '<span class="badge ' + m[1] + '">' + esc(m[0]) + '</span>';
  }
  function upJobPct(job) {
    const up = window.BREEZE_UPSCALE;
    return up ? up.jobPct(job) : (job && job.status === 'done' ? 100 : 0);
  }
  function upJobsCounts(jobs) {
    const list = jobs || [];
    let active = 0, finished = 0;
    list.forEach(j => { if (j.status === 'queued' || j.status === 'running') active++; else finished++; });
    return { total: list.length, active: active, finished: finished };
  }
  function upCountText(jobs) {
    const c = upJobsCounts(jobs);
    return '共 ' + c.total + ' 个' + (c.active ? ' · 进行中 ' + c.active : '') + (c.finished ? ' · 已结束 ' + c.finished : '');
  }
  function upClearHtml(jobs) {
    return upJobsCounts(jobs).finished ? '<button class="btn sm" data-v="up-clear">清除已完成</button>' : '';
  }
  function upServiceWarn() {
    const b = B();
    const up = window.BREEZE_UPSCALE;
    if (!up) return '<div class="up-warn">' + b.icon('warn') + '<span>超分客户端未加载</span></div>';
    const st = up.state || {};
    if (st.error) return '<div class="up-warn">' + b.icon('warn') + '<span>超分服务暂不可用：' + esc(st.error) + '</span></div>';
    if (!st.loaded) return '<div class="up-warn">' + b.icon('refresh') + '<span>正在连接超分服务…</span></div>';
    return '';
  }
  function renderUpChapters(job, open) {
    const b = B();
    const chs = job.chapters || [];
    if (!chs.length) return '';
    const rows = chs.map(c => {
      const cs = c.status || 'queued';
      const total = Number(c.pageCount || 0);
      const done = Number(c.donePages || 0);
      let cp = 0;
      if (cs === 'done' || cs === 'skipped') cp = 100;
      else if (total > 0) cp = Math.min(cs === 'running' ? 99 : 100, Math.round(done / total * 100));
      const dims = (c.widthBefore && c.heightBefore)
        ? (c.widthBefore + '×' + c.heightBefore + (c.widthAfter && c.heightAfter ? ' → ' + c.widthAfter + '×' + c.heightAfter : '')) : '';
      return '<div class="up-ch' + (cs === 'running' ? ' is-running' : '') + '" data-ch-state="' + esc(cs) + '">' +
        '<div class="up-ch-top">' +
          '<span class="up-ch-name">' + esc(c.title || c.key) + '</span>' + upBadge(cs) +
          '<span class="up-ch-pages">' + esc(done + '/' + total + ' 页') + '</span>' +
          (dims ? '<span class="up-ch-dims">尺寸 ' + esc(dims) + '</span>' : '') +
        '</div>' +
        '<div class="progress sm"><i style="width:' + cp + '%"></i></div>' +
        (c.error ? '<div class="utask-err">' + esc(c.error) + '</div>' : '') +
        ((c.beforeBytes && c.afterBytes)
          ? '<div class="up-ch-bytes">' + esc(b.fmtBytes(c.beforeBytes) + ' → ' + b.fmtBytes(c.afterBytes)) + '</div>' : '') +
        '</div>';
    }).join('');
    return '<div class="up-chapters' + (open ? ' open' : '') + '"' + (open ? '' : ' hidden') + '>' + rows + '</div>';
  }
  function renderUpJobs(jobs) {
    const b = B();
    if (!jobs || !jobs.length) {
      return '<div class="up-empty">' + b.icon('wand') +
        '<div><div class="t">还没有超分任务</div>' +
        '<div class="d">在「漫画墙」或本地详情页点漫画的「超分」按钮，可选择超分全部章节、第几话到第几话，或指定第几页到第几页；由 NAS 核显处理后替换原图，漫画墙与阅读器立即显示超分后的图片。</div></div></div>';
    }
    const openMap = V._upOpen = V._upOpen || {};
    return jobs.map(job => {
      const st = job.status || '';
      const p = upJobPct(job);
      const active = st === 'queued' || st === 'running';
      const open = !!openMap[job.id];
      const chs = job.chapters || [];
      return '<div class="task up-task' + (active ? ' is-active' : '') + '" data-up-job="' + esc(job.id) + '">' +
        '<div class="utask-head">' +
          '<button class="utask-toggle' + (open ? ' open' : '') + '" data-v="up-toggle" data-id="' + esc(job.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '" title="展开 / 收起章节超分进度">' +
            '<span class="utask-caret">' + b.icon('chevron') + '</span>' +
            '<span class="utask-name">' + esc(job.title || job.comicId || '未命名漫画') + '</span>' +
          '</button>' + upBadge(st) +
          (job.auto ? '<span class="badge">自动</span>' : '') +
          (job.engine ? '<span class="utask-engine">' + esc(job.engine) + '</span>' : '') +
        '</div>' +
        '<div class="progress"><i style="width:' + p + '%"></i></div>' +
        '<div class="utask-meta">' +
          '<span>章节 ' + esc(String(job.doneChapters || 0) + '/' + String(job.totalChapters || 0)) + ' 话</span>' +
          '<span>图片 ' + esc(String(job.donePages || 0) + '/' + String(job.totalPages || 0)) + ' 页</span>' +
          '<span class="utask-pct">' + p + '%</span>' +
          (job.currentChapter && active ? '<span>当前章节 ' + esc(job.currentChapter) + '</span>' : '') +
          (job.createdAt ? '<span>创建于 ' + esc(b.fmtTime(job.createdAt)) + '</span>' : '') +
          (job.finishedAt && !active ? '<span>结束于 ' + esc(b.fmtTime(job.finishedAt)) + '</span>' : '') +
        '</div>' +
        (job.error ? '<div class="utask-err">' + esc(job.error) + '</div>' : '') +
        '<div class="task-actions">' +
          (active ? '<button class="btn sm danger" data-v="up-cancel" data-id="' + esc(job.id) + '">取消</button>' : '') +
          (!active && /^(failed|cancelled|partial)$/.test(st) ? '<button class="btn sm primary" data-v="up-retry" data-id="' + esc(job.id) + '">重试</button>' : '') +
          (!active ? '<button class="btn sm" data-v="up-remove" data-id="' + esc(job.id) + '">移除</button>' : '') +
          '<span class="utask-hint">' + esc(open ? '点击漫画标题可收起章节进度' : '点击漫画标题展开 ' + chs.length + ' 个章节的超分进度') + '</span>' +
        '</div>' +
        renderUpChapters(job, open) +
      '</div>';
    }).join('');
  }
  function upSectionHtml(jobs) {
    return '<div class="section flush" id="upSection"><div class="section-head"><span class="bar"></span><h2>超分任务</h2>' +
      '<span class="up-count" id="upCount">' + esc(upCountText(jobs)) + '</span><span style="flex:1"></span>' +
      '<span id="upClearWrap">' + upClearHtml(jobs) + '</span></div>' +
      '<div id="upWarn">' + upServiceWarn() + '</div>' +
      '<div class="task-list" id="upJobList">' + renderUpJobs(jobs) + '</div></div>';
  }
  function queueSectionHtml(tasks) {
    const list = queueTasks(tasks);
    return '<div class="section flush"><div class="section-head"><span class="bar"></span><h2>下载队列</h2>' +
      '<span style="color:var(--text-3);font-size:12px">' + list.length + ' 个任务</span></div>' +
      '<div class="task-list" id="taskList">' + renderTasks(list) + '</div></div>';
  }
  function doneSectionHtml(comics) {
    return '<div class="section flush"><div class="section-head"><span class="bar"></span><h2>已下载</h2>' +
      '<span style="color:var(--text-3);font-size:12px">' + (comics || []).length + ' 本</span></div>' +
      '<div id="dlComics" class="dl-list">' + renderDlComics(comics) + '</div></div>';
  }
  /** 任务页超分区域原地刷新（轮询事件触发，不打断下载队列与已展开的章节状态） */
  V.refreshUpscale = function () {
    if (S().view !== 'downloads') return;
    const up = window.BREEZE_UPSCALE; if (!up) return;
    const jobs = (up.state && up.state.jobs) || [];
    const counts = upJobsCounts(jobs);
    const list = document.getElementById('upJobList');
    if (list) { list.innerHTML = renderUpJobs(jobs); V.bindView(list); }
    const cnt = document.getElementById('upCount');
    if (cnt) cnt.textContent = upCountText(jobs);
    const clr = document.getElementById('upClearWrap');
    if (clr) { clr.innerHTML = upClearHtml(jobs); V.bindView(clr); }
    const warn = document.getElementById('upWarn');
    if (warn) warn.innerHTML = upServiceWarn();
    if (V._dlSections) V._dlSections.upscale = upSectionHtml(jobs);
    const navCnt = document.querySelector('.dl-nav-item[data-tab="upscale"] .dl-nav-count');
    if (navCnt) navCnt.textContent = String(counts.total);
    const setStat = (k, v) => { const el = document.querySelector('[data-stat="' + k + '"]'); if (el) el.textContent = String(v); };
    setStat('up-jobs', counts.total);
    setStat('up-done', Object.keys((up.state && up.state.completed) || {}).length);
  };

  /* ==================== 下载管理 ==================== */
  V.downloads = async function () {
    const b = B();
    let tasks = [], comics = [], stats = null;
    try { const r = await A.tasks(); tasks = (r && r.items) || []; } catch (e) { /* 显示错误 */ }
    try { const r = await A.downloadedComics(100, 0); comics = (r && r.items) || []; } catch (_) {}
    try { stats = await A.storageStats(); } catch (_) {}
    const up = window.BREEZE_UPSCALE;
    if (up && !up.state.loaded) { try { await up.load(); } catch (_) {} }
    const upJobs = (up && up.state.jobs) || [];
    const upCounts = upJobsCounts(upJobs);
    const upDone = up ? Object.keys(up.state.completed || {}).length : 0;
    S().taskSnapshot = tasks;
    V._dlComics = comics;

    const queued = queueTasks(tasks);
    const running = queued.filter(t => t.status === 'running' || t.status === 'queued').length;
    const done = tasks.filter(t => t.status === 'completed').length;
    const cards = [
      ['下载任务', tasks.length, ''],
      ['进行中', running, ''],
      ['已完成', done, ''],
      ['已下载漫画', comics.length, 'dl-comics'],
      ['超分任务', upCounts.total, 'up-jobs'],
      ['已超分章节', upDone, 'up-done'],
      ['下载占用', stats ? b.fmtBytes(stats.downloadsBytes) : '-', ''],
      ['总占用', stats ? b.fmtBytes(stats.totalBytes) : '-', '']
    ].map(c => '<div class="stat-card"><div class="k">' + esc(c[0]) + '</div><div class="v"' +
      (c[2] ? ' data-stat="' + c[2] + '"' : '') + '>' + esc(c[1]) + '</div></div>').join('');

    const tab = ['upscale', 'queue', 'done'].includes(V._dlTab) ? V._dlTab : 'upscale';
    V._dlTab = tab;
    const navItems = [
      ['upscale', '超分任务', 'wand', upCounts.total, upCounts.active ? '进行中 ' + upCounts.active : ''],
      ['queue', '下载队列', 'download', queued.length, running ? '进行中 ' + running : ''],
      ['done', '已下载', 'shelf', comics.length, '']
    ];
    const nav = navItems.map(n => '<button class="set-nav-item dl-nav-item' + (n[0] === tab ? ' active' : '') +
      '" data-v="dl-tab" data-tab="' + n[0] + '">' + b.icon(n[2]) +
      '<span class="n">' + esc(n[1]) + '</span><span class="dl-nav-count">' + esc(n[3]) + '</span></button>').join('');
    const sections = {
      upscale: upSectionHtml(upJobs),
      queue: queueSectionHtml(queued),
      done: doneSectionHtml(comics)
    };
    V._dlSections = sections;

    return '<div class="row" style="margin-bottom:14px"><h2 style="margin:0;font-size:17px">任务</h2>' +
      '<span style="color:var(--text-3);font-size:12px">下载队列 · 超分任务 · 本地已下载 · 实时进度</span></div>' +
      '<div class="dl-stats">' + cards + '</div>' +
      '<div class="dl-toolbar"><button class="btn primary" data-v="dl-new">＋ 新建下载任务</button>' +
      '<button class="btn" data-v="dl-refresh">刷新</button>' +
      '<button class="btn" data-v="dl-clear-cache">清理缓存</button>' +
      '<span style="color:var(--text-3);font-size:12px">WS 实时事件：' + (S().wsOnline ? '已连接' : '未连接') + '</span></div>' +
      '<div class="settings-page tasks-page">' +
        '<aside class="set-nav"><div class="set-nav-head"><div class="set-nav-title">任务</div>' +
          '<div class="set-nav-sub">' + esc(location.host) + '</div></div>' +
          '<div class="set-nav-list">' + nav + '</div>' +
          '<div class="set-nav-foot">滚轮可滚动右侧任务列表</div></aside>' +
        '<section class="set-main tasks-main" id="dlMain">' + sections[tab] + '</section>' +
      '</div>';
  };

  function renderTasks(tasks) {
    const b = B();
    if (!tasks || !tasks.length) return b.empty('队列为空，可从漫画详情页或上方按钮创建任务');
    return tasks.map(t => {
      const p = pct(t);
      const active = t.status === 'running' || t.status === 'queued';
      return '<div class="task" data-task="' + esc(t.key) + '">' +
        '<div class="task-top"><span class="name">' + esc(t.title || t.comicId) + '</span>' + statusBadge(t.status) + '</div>' +
        '<div class="progress"><i style="width:' + p + '%"></i></div>' +
        '<div class="task-meta"><span>' + esc(t.source) + ' / ' + esc(t.comicId) + '</span>' +
        '<span>章节 ' + (t.doneChapters || 0) + '/' + (t.totalChapters || 0) + '</span>' +
        '<span>图片 ' + (t.pagesDone || 0) + '</span>' +
        '<span>' + (t.createdAt ? b.fmtTime(t.createdAt) : '') + '</span>' +
        (t.error ? '<span style="color:var(--danger)">' + esc(t.error) + '</span>' : '') + '</div>' +
        '<div class="task-actions">' +
        (active ? '<button class="btn sm danger" data-v="dl-cancel" data-key="' + esc(t.key) + '">取消</button>' : '') +
        (!active ? '<button class="btn sm" data-v="dl-retry" data-key="' + esc(t.key) + '">重试</button>' : '') +
        (!active ? '<button class="btn sm" data-v="dl-remove" data-key="' + esc(t.key) + '">移除</button>' : '') +
        '</div></div>';
    }).join('');
  }

  function renderDlComics(items) {
    const b = B();
    if (!items || !items.length) return b.empty('还没有已下载的漫画');
    return items.map(c => {
      const cover = parseCover(c.cover);
      const src = c.source || '';
      const cid = c.comicId || '';
      const title = c.title || cid || '未命名漫画';
      const ch = Number(c.chapterCount || 0);
      const pg = Number(c.pageCount || 0);
      const srcName = wallSourceName(src);
      const dlAt = c.downloadedAt ? b.fmtTime(c.downloadedAt) : '';
      return '<div class="dl-row">' +
        '<button class="dl-row-cover" title="查看详情《' + esc(title) + '》" data-action="comic" data-local="1" data-id="' + esc(cid) +
          '" data-source="' + esc(src) + '" data-extern="{}">' +
          (cover ? '<img loading="lazy" src="' + esc(cover) + '" alt="' + esc(title) + '" onerror="this.remove()">' : '') +
          '<span>' + esc(title.slice(0, 1)) + '</span>' +
        '</button>' +
        '<div class="dl-row-main">' +
          '<button class="dl-row-title" data-action="comic" data-local="1" data-id="' + esc(cid) +
            '" data-source="' + esc(src) + '" data-extern="{}" title="查看本地详情《' + esc(title) + '》">' + esc(title) + '</button>' +
          '<div class="dl-row-meta">' +
            '<span class="badge done">' + ch + ' 话</span>' +
            '<span class="badge">' + pg + ' 页</span>' +
            (srcName ? '<span class="dl-row-srcname">' + esc(srcName) + '</span>' : '') +
            (dlAt ? '<span>下载于 ' + esc(dlAt) + '</span>' : '') +
          '</div>' +
          '<div class="dl-row-src" title="' + esc(src) + '">' + esc(src) + '</div>' +
        '</div>' +
        '<div class="dl-row-ops">' +
          '<button class="btn sm primary" data-v="dl-local" data-source="' + esc(src) + '" data-id="' + esc(cid) + '">阅读</button>' +
          '<button class="btn sm" data-v="dl-export" data-source="' + esc(src) + '" data-id="' + esc(cid) + '" data-format="zip">ZIP</button>' +
          '<button class="btn sm" data-v="dl-export" data-source="' + esc(src) + '" data-id="' + esc(cid) + '" data-format="cbz">CBZ</button>' +
          '<button class="btn sm danger" data-v="dl-del" data-source="' + esc(src) + '" data-id="' + esc(cid) +
          '" data-title="' + esc(title) + '">删除</button>' +
        '</div></div>';
    }).join('');
  }
  function parseCover(c) {
    if (!c) return '';
    let v = c;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { return v.startsWith('http') ? v : ''; } }
    const url = v && (v.url || v.path);
    if (!url) return '';
    const s = S();
    const uuid = (s.plugin && s.plugin.uuid) || '';
    return B().imgUrl(url, uuid);
  }

  V.refreshTasks = async function () {
    if (S().view !== 'downloads') return;
    try {
      const r = await A.tasks();
      const items = queueTasks((r && r.items) || []);
      if (V._dlSections) V._dlSections.queue = queueSectionHtml(items);
      const navCnt = document.querySelector('.dl-nav-item[data-tab="queue"] .dl-nav-count');
      if (navCnt) navCnt.textContent = String(items.length);
      const el = document.getElementById('taskList');
      if (el) { el.innerHTML = renderTasks(items); V.bindView(el); }
    } catch (_) {}
  };

  /** 任务状态变化（含完成）时刷新「已下载」列表与计数，漫画从队列移到已下载 */
  V.refreshDownloaded = async function () {
    if (S().view !== 'downloads') return;
    try {
      const r = await A.downloadedComics(100, 0);
      const comics = (r && r.items) || [];
      V._dlComics = comics;
      if (V._dlSections) V._dlSections.done = doneSectionHtml(comics);
      const navCnt = document.querySelector('.dl-nav-item[data-tab="done"] .dl-nav-count');
      if (navCnt) navCnt.textContent = String(comics.length);
      const stat = document.querySelector('[data-stat="dl-comics"]');
      if (stat) stat.textContent = String(comics.length);
      const el = document.getElementById('dlComics');
      if (el) { el.innerHTML = renderDlComics(comics); V.bindView(el); }
    } catch (_) {}
  };

  function openNewTaskModal() {
    const s = S();
    const opts = s.plugins.map(p => '<option value="' + esc(p.uuid) + '"' +
      (s.plugin && p.uuid === s.plugin.uuid ? ' selected' : '') + '>' + esc(B().pluginName(p)) + '</option>').join('');
    const html = '<div class="modal-mask" data-v="modal-close"><div class="modal" onclick="event.stopPropagation()">' +
      '<h3>新建下载任务</h3>' +
      '<div class="field"><label>插件 / 图源</label><select id="dlSource">' + opts + '</select></div>' +
      '<div class="field"><label>漫画 ID（必填）</label><input id="dlComicId" placeholder="例如 123456"></div>' +
      '<div class="field"><label>标题（可选）</label><input id="dlTitle"></div>' +
      '<div class="field"><label>指定章节（可选，逗号分隔；留空下载整本）</label><input id="dlChapters" placeholder="chapterKey1,chapterKey2"></div>' +
      '<div class="modal-foot"><button class="btn" data-v="modal-close">取消</button>' +
      '<button class="btn primary" data-v="dl-create">加入队列</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', html);
    V.bindView(document.body.lastElementChild);
  }

  async function refreshDownloadsView() {
    await B().render();
  }

  /* ==================== 漫画墙（展示已下载漫画 · 点击封面即可本地观看） ==================== */
  const LOCAL_LAST_KEY = 'breeze.localLast.v1';
  function lastReadMap() {
    try { const m = JSON.parse(localStorage.getItem(LOCAL_LAST_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (_) { return {}; }
  }
  function lastReadId(source, comicId) { return String(source || '') + '/' + String(comicId || ''); }
  function rememberLocalChapter(source, comicId, key) {
    try {
      const m = lastReadMap();
      m[lastReadId(source, comicId)] = String(key || '');
      const keys = Object.keys(m);
      if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(k => delete m[k]);
      localStorage.setItem(LOCAL_LAST_KEY, JSON.stringify(m));
    } catch (_) {}
  }
  function forgetLocalComic(source, comicId) {
    try { const m = lastReadMap(); delete m[lastReadId(source, comicId)]; localStorage.setItem(LOCAL_LAST_KEY, JSON.stringify(m)); } catch (_) {}
    if (B() && B().forgetReadPos) B().forgetReadPos(source, comicId);
  }
  function wallUuid(source) {
    const s = S();
    if (source && (s.plugins || []).some(p => p.uuid === source)) return source;
    return (s.plugin && s.plugin.uuid) || source || '';
  }
  /** 漫画墙封面优先用本地章节首图（超分替换后带 v=rev 立即显示超分后的图片），失败再退回在线封面 */
  function wallCoverUrl(c) {
    const b = B();
    const src = c && c.source || '';
    const cid = c && c.comicId || '';
    const hero = V._wallHero && V._wallHero[String(src) + '/' + String(cid)];
    if (hero && hero.url) {
      const up = window.BREEZE_UPSCALE;
      const rev = up ? up.revFor(src, cid, hero.chapterKey) : 0;
      return up && rev ? up.withRev(hero.url, rev) : hero.url;
    }
    let v = c && c.cover;
    if (!v) return '';
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch (_) { return v.startsWith('http') ? b.imgUrl(v, wallUuid(c.source)) : ''; }
    }
    const url = v && (v.url || v.path);
    return url ? b.imgUrl(url, wallUuid(c.source)) : '';
  }
  /** 预取已下载漫画的本地首图地址（每本 2 个轻量 JSON 请求，4 路并发） */
  async function loadWallHeroes(items) {
    const map = V._wallHero = V._wallHero || {};
    const queue = (items || []).filter(c => {
      const key = String((c && c.source) || '') + '/' + String((c && c.comicId) || '');
      return c && c.comicId && !map[key] && !map['!' + key];
    });
    if (!queue.length) return;
    const one = async (c) => {
      const src = c.source || '', cid = c.comicId || '';
      const key = src + '/' + cid;
      try {
        const d = await A.downloadedDetail(src, cid);
        const chs = (d && d.comic && d.comic.chapters) || [];
        if (!chs.length) { map['!' + key] = 1; return; }
        const ck = chs[0].key || chs[0].id || '';
        const r = await A.downloadedChapter(src, cid, ck);
        const p0 = ((r && r.chapter && r.chapter.pages) || [])[0];
        if (p0 && p0.assetUrl) map[key] = { url: p0.assetUrl, chapterKey: ck };
        else map['!' + key] = 1;
      } catch (_) { /* 失败时退回在线封面 */ }
    };
    for (let i = 0; i < queue.length; i += 4) {
      await Promise.all(queue.slice(i, i + 4).map(one));
    }
  }
  function wallSourceName(src) {
    const p = (S().plugins || []).find(x => x.uuid === src);
    return p ? B().pluginName(p) : '';
  }
  function renderWallItems(items) {
    const b = B();
    if (!items || !items.length) {
      return '<div class="wall-empty"><div class="wall-empty-ico">' + b.icon('wall') + '</div>' +
        '<div class="wall-empty-t">还没有已下载的漫画</div>' +
        '<div class="wall-empty-d">在漫画详情页点击下载章节或整本下载，完成后漫画会出现在这里，点击封面即可查看详情。</div>' +
        '<button class="btn primary" data-v="wall-go-downloads">前往下载管理</button></div>';
    }
    return '<div class="wall-grid">' + items.map(c => {
      const src = c.source || '';
      const cid = c.comicId || '';
      const title = c.title || cid || '未命名漫画';
      const cover = wallCoverUrl(c);
      const localCover = !!(V._wallHero && V._wallHero[String(src) + '/' + String(cid)]);
      const chapters = Number(c.chapterCount || 0);
      const pages = Number(c.pageCount || 0);
      const srcName = wallSourceName(src);
      const dlAt = c.downloadedAt ? String(b.fmtTime(c.downloadedAt)).split(' ')[0] : '';
      const up = window.BREEZE_UPSCALE;
      const stt = up ? up.comicStats(src, cid, chapters) : null;
      let srBadge = '', upLabel = '超分', upOn = true, upPrimary = true;
      if (stt) {
        if (stt.fully) {
          srBadge = '<span class="badge done wall-sr">已超分</span>';
          // 仍可点开范围弹窗：新下载章节 / 指定页码范围可由此继续超分
          upLabel = '已超分'; upOn = true; upPrimary = false;
        } else if (stt.activeJob) {
          srBadge = '<span class="badge running wall-sr">超分中 ' + stt.pct + '%</span>';
          upLabel = '超分中 ' + stt.pct + '%'; upOn = false; upPrimary = false;
        } else if (stt.done > 0) {
          srBadge = '<span class="badge running wall-sr">已超分 ' + stt.done + '/' + stt.total + '</span>';
          upLabel = '继续超分';
        } else if (stt.lastJob && /^(failed|cancelled)$/.test(stt.lastJob.status || '')) {
          srBadge = '<span class="badge failed wall-sr">超分' + (stt.lastJob.status === 'failed' ? '失败' : '中断') + '</span>';
          upLabel = '重试超分';
        }
      }
      return '<div class="wall-item" data-wall-item="' + esc(src + ':' + cid) + '">' +
        '<div class="wall-cover-wrap">' +
          '<button class="wall-cover' + (cover ? '' : ' noimg') + '" data-v="wall-open" data-source="' + esc(src) + '" data-id="' + esc(cid) + '" title="查看详情《' + esc(title) + '》（本地图片，超分后即时生效）">' +
            (cover ? '<img loading="lazy" src="' + esc(cover) + '" alt="' + esc(title) + '"' +
              (localCover ? ' class="wall-local-cover" data-local-cover="1"' : '') +
              ' onerror="this.parentNode.classList.add(\'noimg\');this.remove()">' : '') +
            '<span class="wall-ph">' + esc(title.slice(0, 1)) + '</span>' +
            (chapters ? '<span class="wall-badge">' + chapters + ' 话</span>' : '') +
            (stt && stt.fully ? '<span class="wall-sr-flag">' + b.icon('check-circle') + '已超分</span>' : '') +
          '</button>' +
          (chapters > 1 ? '<button class="wall-pick" data-v="wall-chapters" data-source="' + esc(src) + '" data-id="' + esc(cid) + '" title="选择章节" aria-label="选择章节">' + b.icon('list') + '</button>' : '') +
        '</div>' +
        '<button class="wall-title" data-v="wall-open" data-source="' + esc(src) + '" data-id="' + esc(cid) + '" title="' + esc(title) + '">' + esc(title) + '</button>' +
        '<div class="wall-meta"><span>' + pages + ' 页</span>' +
          (srcName ? '<i class="dot"></i><span class="src">' + esc(srcName) + '</span>' : '') +
          (dlAt ? '<i class="dot"></i><span>' + esc(dlAt) + '</span>' : '') +
          (srBadge ? '<span class="wall-sr-slot">' + srBadge + '</span>' : '') +
        '</div>' +
        '<div class="wall-ops">' +
          (stt ? '<button class="btn sm wall-up-btn' + (upPrimary ? ' primary' : '') + (upOn ? '' : ' is-busy') +
            '" data-v="wall-upscale" data-source="' + esc(src) + '" data-id="' + esc(cid) + '" data-title="' + esc(title) + '"' +
            (upOn ? '' : ' disabled') + ' title="' +
            (upOn ? (stt && stt.fully ? '已全部超分；点击仍可选择话数 / 页码范围继续超分' : '选择超分范围：全部章节 / 第几话到第几话 / 第几页到第几页（调用 NAS 核显）') : esc(upLabel)) + '">' +
            b.icon(upOn ? 'wand' : (stt.fully ? 'check-circle' : 'refresh')) + '<span>' + esc(upLabel) + '</span></button>' : '') +
          '<button class="btn sm danger wall-del-btn" data-v="wall-del" data-source="' + esc(src) + '" data-id="' + esc(cid) +
            '" data-title="' + esc(title) + '" title="删除本地下载（含已超分替换后的图片）">' + b.icon('trash') + '<span>删除</span></button>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';
  }
  function wallHeadHtml(items) {
    const b = B();
    const ch = items.reduce((n, c) => n + Number(c.chapterCount || 0), 0);
    const pg = items.reduce((n, c) => n + Number(c.pageCount || 0), 0);
    return '<div class="wall-head"><div class="wall-head-main">' +
        '<div class="wall-head-row"><h2>漫画墙</h2><span class="wall-count" id="wallCount">' + items.length + ' 本</span></div>' +
        '<div class="wall-sub">已下载 ' + items.length + ' 本 · 共 ' + ch + ' 话 / ' + pg + ' 页 · 不自动超分，点每本漫画的「超分」可全章节或按话数 / 页码范围处理（超分后即时显示超分图片）</div>' +
      '</div>' +
      '<button class="btn sm" data-v="wall-refresh">' + b.icon('refresh') + '刷新</button></div>';
  }
  V.wall = async function () {
    const b = B();
    let items = [], err = '';
    try { const r = await A.downloadedComics(200, 0); items = (r && r.items) || []; } catch (e) { err = e.message || String(e); }
    V._wallComics = items;
    if (!err) { try { await loadWallHeroes(items); } catch (_) {} }
    if (err) return '<div class="wall-head"><div class="wall-head-main"><div class="wall-head-row"><h2>漫画墙</h2></div></div></div>' + b.errorBox(new Error(err));
    return wallHeadHtml(items) + '<div id="wallBody">' + renderWallItems(items) + '</div>';
  };
  V.refreshWall = async function () {
    if (S().view !== 'wall') return;
    try {
      const r = await A.downloadedComics(200, 0);
      const items = (r && r.items) || [];
      V._wallComics = items;
      try { await loadWallHeroes(items); } catch (_) {}
      const head = document.querySelector('.wall-head');
      if (head) head.outerHTML = wallHeadHtml(items);
      const body = document.getElementById('wallBody');
      if (body) {
        body.innerHTML = renderWallItems(items);
        const content = document.getElementById('content');
        if (content) V.bindView(content);
      }
    } catch (_) {}
  };
  /* ==================== 超分范围弹窗（每本漫画手动选范围，不自动超分） ==================== */
  /** 从漫画墙卡片或本地详情页的「超分」按钮打开：全书 / 第几话到第几话 / 第几页到第几页 */
  async function openUpscaleDialog(source, comicId, title) {
    const b = B();
    document.querySelectorAll('.modal-mask').forEach(e => e.remove());
    let chapters = [];
    try { const d = await A.downloadedDetail(source, comicId); chapters = (d && d.comic && d.comic.chapters) || []; }
    catch (e) { return b.toast((e && e.message) || '读取章节失败', true); }
    if (!chapters.length) return b.toast('该漫画没有已下载章节', true);
    const totalPages = chapters.reduce((n, c) => n + Number(c.pageCount || 0), 0);
    V._upDlg = { source, comicId, title: title || comicId, chapters, totalPages };
    const n = chapters.length;
    const html = '<div class="modal-mask" data-v="modal-close"><div class="modal up-dlg" onclick="event.stopPropagation()">' +
      '<h3>超分《' + esc(title || comicId) + '》</h3>' +
      '<div class="up-dlg-meta">共 ' + n + ' 话 / ' + totalPages + ' 页 · 由 NAS 核显（Vulkan · NCNN）2x 放大并替换原图；已超分过的页会自动跳过，不会二次放大。</div>' +
      '<div class="field"><label>章节范围</label>' +
        '<div class="up-dlg-row"><label class="up-dlg-radio"><input type="radio" name="upScope" id="upScopeAll" checked onchange="window.BREEZE_VIEWS.upDlgUpdate()"> 全部章节</label>' +
        '<label class="up-dlg-radio"><input type="radio" name="upScope" id="upScopeRange" onchange="window.BREEZE_VIEWS.upDlgUpdate()"> 指定话数</label></div>' +
        '<div class="up-dlg-range" id="upDlgChRange" hidden>第 <input type="number" id="upChFrom" min="1" max="' + n + '" value="1" oninput="window.BREEZE_VIEWS.upDlgUpdate()"> 话 ' +
        '到 第 <input type="number" id="upChTo" min="1" max="' + n + '" value="' + n + '" oninput="window.BREEZE_VIEWS.upDlgUpdate()"> 话' +
        '<span class="up-dlg-tip">按章节列表顺序（1 ~ ' + n + '）</span></div>' +
      '</div>' +
      '<div class="field"><label>页码范围（可选，留空 = 所选章节的全部页）</label>' +
        '<div class="up-dlg-range">第 <input type="number" id="upPgFrom" min="1" placeholder="1" oninput="window.BREEZE_VIEWS.upDlgUpdate()"> 页 ' +
        '到 第 <input type="number" id="upPgTo" min="1" placeholder="' + totalPages + '" oninput="window.BREEZE_VIEWS.upDlgUpdate()"> 页' +
        '<span class="up-dlg-tip">按所选章节顺序连续计页（1 ~ ' + totalPages + '）</span></div>' +
      '</div>' +
      '<div class="up-dlg-est">预计超分 <b id="upDlgEstimate">—</b>（已超分页自动跳过）</div>' +
      '<div class="modal-foot"><button class="btn" data-v="modal-close">取消</button>' +
      '<button class="btn primary" data-v="up-dlg-submit" data-source="' + esc(source) + '" data-id="' + esc(comicId) +
        '" data-title="' + esc(title || comicId) + '">加入超分队列</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', html);
    V.bindView(document.body.lastElementChild);
    V.upDlgUpdate();
  }
  V.openUpscaleDialog = openUpscaleDialog;

  /** 读取弹窗当前输入，返回提交给服务端的范围参数 + 预计页数 */
  V.upDlgRead = function () {
    const d = V._upDlg;
    if (!d) return null;
    const val = (id, def) => { const e = document.getElementById(id); const v = parseInt(e && e.value, 10); return (isFinite(v) && v > 0) ? v : def; };
    const n = d.chapters.length, total = Math.max(1, d.totalPages);
    const ranged = !!(document.getElementById('upScopeRange') || {}).checked;
    const cf = ranged ? Math.min(n, val('upChFrom', 1)) : 1;
    const ct = ranged ? Math.min(n, val('upChTo', n)) : n;
    const lo = Math.min(cf, ct), hi = Math.max(cf, ct);
    const pf = val('upPgFrom', 0), pt = val('upPgTo', 0);
    const up = window.BREEZE_UPSCALE;
    const st = (up && up.state) || {};
    let count = 0, cursor = 0;
    d.chapters.forEach((c, i) => {
      const pages = Number(c.pageCount || 0);
      const a = cursor, z = cursor + pages; cursor = z;
      if (i + 1 < lo || i + 1 > hi) return;
      const from = Math.max(a, pf ? pf - 1 : a);
      const to = Math.min(z, pt || z);
      if (from >= to) return;
      const key = c.key || c.id;
      const dk = String(d.source) + ':' + String(d.comicId) + ':' + String(key);
      if (st.completed && st.completed[dk]) return;
      const done = new Set((st.pageDone && st.pageDone[dk]) || []);
      for (let p = from - a + 1; p <= to - a; p++) if (!done.has(p)) count++;
    });
    const opts = {};
    if (ranged) { opts.chapterFrom = lo; opts.chapterTo = hi; }
    if (pf) opts.pageFrom = pf;
    if (pt) opts.pageTo = pt;
    return { opts, count, label: ranged ? ('第 ' + lo + '~' + hi + ' 话') : '全部章节', pageLabel: (pf || pt) ? ('第 ' + (pf || 1) + '~' + (pt || total) + ' 页') : '' };
  };
  V.upDlgUpdate = function () {
    const r = V.upDlgRead();
    if (!r) return;
    const chBox = document.getElementById('upDlgChRange');
    if (chBox) chBox.hidden = !(document.getElementById('upScopeRange') || {}).checked;
    const est = document.getElementById('upDlgEstimate');
    if (est) est.textContent = r.count + ' 页';
  };

  /** 仅刷新漫画墙卡片上的超分状态（超分任务进度变化时由主程序触发） */
  V.refreshWallUpscale = function () {
    if (S().view !== 'wall') return;
    const items = V._wallComics;
    if (!items) return;
    const body = document.getElementById('wallBody');
    if (body) { body.innerHTML = renderWallItems(items); V.bindView(body); }
  };
  /** 本地详情页：某章超分完成（rev 变化）后重绘，立即显示超分后的本地图片 */
  V.refreshLocalDetailUpscale = async function () {
    if (S().view !== 'detail' || !S().params || !S().params.local) return;
    const st = V._localDetail; if (!st) return;
    const up = window.BREEZE_UPSCALE; if (!up) return;
    const rev = up.revFor(st.source, st.comicId, st.chapterKey);
    if (rev === st.rev) return;
    const html = await V.detail(S().params);
    const c = document.getElementById('content');
    if (c) { c.innerHTML = html; V.bindView(c); }
  };
  /* 本地章节阅读 */
  async function openLocalComic(source, comicId) {
    const b = B();
    let d;
    try { d = await A.downloadedDetail(source, comicId); } catch (e) { return b.toast(e.message, true); }
    const comic = d.comic || {};
    const chapters = comic.chapters || [];
    V._localFor = String(source) + '/' + String(comicId);
    V._localChapters = chapters;
    if (!chapters.length) return b.toast('该漫画没有已下载章节', true);
    const html = '<div class="modal-mask" data-v="modal-close"><div class="modal" onclick="event.stopPropagation()">' +
      '<h3>' + esc(comic.title || comicId) + ' · 选择章节</h3><div class="chapter-list">' +
      chapters.map(c => '<button class="chapter" style="width:100%;text-align:left" data-v="dl-local-chapter" ' +
        'data-source="' + esc(source) + '" data-id="' + esc(comicId) + '" data-chapter="' + esc(c.key) + '">' +
        '<span class="name">' + esc(c.title || c.key) + '</span><span style="color:var(--text-3);font-size:11px">' + (c.pageCount || 0) + ' 页</span></button>').join('') +
      '</div><div class="modal-foot"><button class="btn" data-v="modal-close">关闭</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', html);
    V.bindView(document.body.lastElementChild);
  }

  async function openLocalChapter(source, comicId, key, chapters, startPage) {
    const b = B();
    document.querySelectorAll('.modal-mask').forEach(e => e.remove());
    const localFor = String(source) + '/' + String(comicId);
    let list = chapters || (V._localFor === localFor ? V._localChapters : null);
    if (!list) {
      try { const d = await A.downloadedDetail(source, comicId); list = (d.comic && d.comic.chapters) || []; }
      catch (_) { list = []; }
    }
    V._localFor = localFor;
    V._localChapters = list;
    let r;
    try { r = await A.downloadedChapter(source, comicId, key); }
    catch (e) { return b.toast(e.message, true); }
    rememberLocalChapter(source, comicId, key);
    const pages = (r.chapter && r.chapter.pages) || [];
    const sp = Math.max(1, Number(startPage) || 1);
    V.openReaderBox({
      local: true, source, comicId, chapterId: key, chapter: r.chapter || {},
      pages, page: Math.min(sp, Math.max(1, pages.length)),
      localChapters: list,
      comicTitle: r.comicTitle || comicId
    });
    const up = window.BREEZE_UPSCALE;
    if (V._reader && up) V._reader.__upRev = up.revFor(source, comicId, key);
    if (V.saveReadPos) V.saveReadPos(source, comicId, key, V._reader ? V._reader.page : sp, true);
    V.readerRender();
  }
  V.openLocalChapter = openLocalChapter;

  /* ==================== 书架 ==================== */
  const SHELF_TABS = [
    ['favorites', '收藏'], ['histories', '历史'], ['follows', '追更'],
    ['folders', '文件夹'], ['search-bookmarks', '搜索书签'], ['search-subscriptions', '订阅']
  ];
  V.shelf = async function () {
    const b = B();
    const cur = V._shelfTab || 'favorites';
    let items = [];
    try { const r = await A.list(cur, { limit: 200 }); items = (r && r.items) || []; } catch (e) { /* 忽略 */ }
    const tabs = SHELF_TABS.map(t => '<button class="tab' + (t[0] === cur ? ' active' : '') +
      '" style="position:static" data-v="shelf-tab" data-tab="' + t[0] + '">' + t[1] + '</button>').join('');
    const cards = items.length ? '<div class="grid">' + items.map(it => {
      const cover = parseCover(it.cover);
      const cid = it.comicId || '';
      const src = it.source || (S().plugin && S().plugin.uuid) || '';
      const open = 'data-action="comic" data-id="' + esc(cid) + '" data-source="' + esc(src) + '" data-extern="{}"';
      return '<div class="shelf-card">' +
        (cid ? '<button class="cover-btn" title="点击进入详情页" ' + open + '>' : '<div class="cover-btn">') +
        (cover ? '<img class="cover" loading="lazy" src="' + esc(cover) + '">' : '<div class="cover ph">无封面</div>') +
        (cid ? '</button>' : '</div>') +
        (cid ? '<button class="shelf-title" title="点击进入详情页" ' + open + '>' +
          esc(it.title || it.name || it.uniqueKey || it.keyword) + '</button>'
          : '<div class="shelf-title">' + esc(it.title || it.name || it.uniqueKey || it.keyword) + '</div>') +
        '<div class="info">' + esc(src) + '</div>' +
        '<div class="ops">' +
        (cid ? '<button class="btn sm" ' + open + '>详情</button>' : '') +
        '<button class="btn sm danger" data-v="shelf-del" data-key="' + esc(it.uniqueKey || it.id) +
        '" data-title="' + esc(it.title || it.name || it.uniqueKey || '') + '">删除</button>' +
        '</div></div>';
    }).join('') + '</div>' : b.empty('这里还是空的');
    return '<div class="row" style="margin-bottom:16px"><h2 style="margin:0;font-size:17px">书架</h2></div>' +
      '<div class="row" style="margin-bottom:16px;border-bottom:1px solid var(--line);padding-bottom:8px">' + tabs + '</div>' + cards;
  };

  /* ==================== 插件商城 / 插件管理 ==================== */
  /* 目录：内置快照 catalog.js + 服务端 /plugins/cloud-list 联网刷新（本地缓存 6 小时）
     安装：服务端代下脚本（npm/jsDelivr 镜像链、GitHub Release 走 gh-proxy 链并解 brotli）→ inspect → install */
  const JSDELIVR_MIRRORS = [
    'https://jsdelivr.topthink.com/', 'https://cdn.jsdmirror.com/', 'https://cdn.jsdmirror.cn/',
    'https://www.webcache.cn/', 'https://jsd.onmicrosoft.cn/', 'https://cdn.jsdelivr.net/'
  ];
  const GH_PROXIES = ['https://v4.gh-proxy.org/', 'https://gh-proxy.org/', 'https://v6.gh-proxy.org/', 'https://cdn.gh-proxy.org/'];
  const CATALOG_KEY = 'breeze.pluginCatalog.v2';
  const CATALOG_TTL = 6 * 3600 * 1000;
  let _catalog = null;
  let _plInstalled = [];
  let _plTab = 'installed';
  let _plFilter = 'all';
  let _plQuery = '';
  let _insFilter = 'all';
  let _insQuery = '';
  let _plBusy = '';

  function withTimeout(p, ms, msg) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(msg || '请求超时')), ms);
      Promise.resolve(p).then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
    });
  }
  function cmpVer(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split(/[.\-+_]/), pb = String(b || '').replace(/^v/i, '').split(/[.\-+_]/);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = parseInt(pa[i], 10), y = parseInt(pb[i], 10);
      const nx = Number.isFinite(x) ? x : 0, ny = Number.isFinite(y) ? y : 0;
      if (nx !== ny) return nx > ny ? 1 : -1;
    }
    return 0;
  }
  /** 兼容云端原始结构 {repo, manifest:{...}} 与本地快照的扁平结构 */
  function catNormalize(it) {
    if (!it) return null;
    const m = it.manifest || it;
    const repo = String(it.repo || '').trim();
    const owner = repo.indexOf('/') > 0 ? repo.split('/')[0] : '';
    const creator = m.creator && typeof m.creator === 'object' ? String(m.creator.name || '').trim() : String(m.creator || '').trim();
    const repoUrl = String(m['breeze-plugin-github-repository'] || m.repoUrl || (repo ? 'https://github.com/' + repo : '')).trim();
    return {
      repo: repo,
      uuid: String(m.uuid || '').trim(),
      name: String(m.name || repo || '').trim(),
      version: String(m.version || '').trim(),
      describe: String(m.describe || it.describe || '').replace(/\s+/g, ' ').trim(),
      iconUrl: String(m.iconUrl || '').trim(),
      home: String(m.home || '').trim(),
      updateUrl: String(m.updateUrl || '').trim(),
      npmName: String(m.npmName || '').trim(),
      repoUrl: repoUrl,
      author: owner || String(it.author || '').trim(),
      creator: creator
    };
  }
  function seedCatalog() {
    const raw = Array.isArray(window.BREEZE_PLUGIN_CATALOG) ? window.BREEZE_PLUGIN_CATALOG : [];
    return raw.map(catNormalize).filter(x => x && x.uuid);
  }
  function mergeCatalog(live) {
    const seen = {};
    const out = [];
    (live || []).forEach(x => { if (x && x.uuid && !seen[x.uuid]) { seen[x.uuid] = 1; out.push(x); } });
    seedCatalog().forEach(x => { if (x && x.uuid && !seen[x.uuid]) { seen[x.uuid] = 1; out.push(x); } });
    return out;
  }
  function getCatalog() { return _catalog || { items: mergeCatalog([]), source: 'builtin', live: false, ts: Date.now(), error: '' }; }
  function catalogByUuid(uuid) { return getCatalog().items.filter(x => x.uuid === uuid)[0] || null; }
  function installedByUuid(uuid) { return _plInstalled.filter(p => p.uuid === uuid)[0] || null; }

  function readCachedCatalog() {
    try {
      const c = JSON.parse(localStorage.getItem(CATALOG_KEY) || 'null');
      if (c && Array.isArray(c.items) && c.items.length && Date.now() - Number(c.ts || 0) < CATALOG_TTL) return c;
    } catch (_) {}
    return null;
  }
  async function loadCatalog(force) {
    if (!force && _catalog && Date.now() - (_catalog.ts || 0) < 5 * 60 * 1000) return _catalog;
    if (!force) {
      const cached = readCachedCatalog();
      if (cached) {
        _catalog = { items: mergeCatalog(cached.items.map(catNormalize)), source: cached.source || 'cloud', live: true, ts: Number(cached.ts) || Date.now(), error: '' };
        return _catalog;
      }
    }
    const fallback = _catalog || { items: mergeCatalog([]), source: 'builtin', live: false, ts: 0, error: '' };
    try {
      const r = await withTimeout(A.cloudList(), 12000, '请求超时');
      const raw = r && r.payload;
      const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const live = (Array.isArray(arr) ? arr : []).map(catNormalize).filter(x => x && x.uuid);
      if (!live.length) throw new Error('云端插件列表为空');
      _catalog = { items: mergeCatalog(live), source: (r && r.url) || 'cloud', live: true, ts: Date.now(), error: '' };
      try { localStorage.setItem(CATALOG_KEY, JSON.stringify({ ts: _catalog.ts, source: _catalog.source, items: live })); } catch (_) {}
    } catch (e) {
      _catalog = { items: fallback.items, source: fallback.source, live: fallback.live, ts: Date.now(), error: (e && e.message) || String(e) };
    }
    return _catalog;
  }
  async function fetchInstalled() {
    let all = [];
    try { const r = await A.plugins(); all = (r && (r.plugins || r.items)) || (Array.isArray(r) ? r : []); } catch (_) {}
    if (!Array.isArray(all)) all = [];
    _plInstalled = all.filter(p => p && p.uuid);
    return _plInstalled;
  }

  /* ---------- 每周检查 Breeze 原项目插件列表：发现新增插件 / 插件更新时在插件商城最前提示 ----------
     记录：lastCheck（上次检查时间，7 天一次）、baseline（上周版本基线）、added / updated（本次差异）、unread（侧栏红点） */
  const WEEKLY_KEY = 'breeze.pluginWeekly.v1';
  const WEEK_MS = 7 * 24 * 3600 * 1000;
  const WEEKLY_RETRY = 3600 * 1000;
  let _weekly = null;
  let _weeklyRunning = null;

  function catMapOf(items) {
    const m = {};
    (items || []).forEach(x => { if (x && x.uuid) m[x.uuid] = String(x.version || ''); });
    return m;
  }
  function readWeekly() {
    try {
      const w = JSON.parse(localStorage.getItem(WEEKLY_KEY) || 'null');
      if (w && typeof w === 'object' && w.baseline && typeof w.baseline === 'object') {
        if (!Array.isArray(w.added)) w.added = [];
        if (!Array.isArray(w.updated)) w.updated = [];
        return w;
      }
    } catch (_) {}
    return null;
  }
  function saveWeekly(w) {
    _weekly = w;
    try { localStorage.setItem(WEEKLY_KEY, JSON.stringify(w)); } catch (_) {}
    updatePluginNavDot();
  }
  function weeklyState() {
    if (!_weekly) _weekly = readWeekly();
    return _weekly;
  }
  function weeklyMarks() {
    const w = weeklyState();
    const added = {}, updated = {};
    if (w && w.ok) {
      (w.added || []).forEach(x => { if (x && x.uuid) added[x.uuid] = x; });
      (w.updated || []).forEach(x => { if (x && x.uuid) updated[x.uuid] = x; });
    }
    return { added: added, updated: updated, w: w };
  }
  async function fetchLivePluginList() {
    const r = await withTimeout(A.cloudList(), 15000, '请求超时');
    const raw = r && r.payload;
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const items = (Array.isArray(arr) ? arr : []).map(catNormalize).filter(x => x && x.uuid);
    if (!items.length) throw new Error('云端插件列表为空');
    return { items: items, source: (r && r.url) || 'cloud' };
  }
  function diffWeekly(liveItems, baseline) {
    const added = [], updated = [];
    liveItems.forEach(it => {
      if (!Object.prototype.hasOwnProperty.call(baseline, it.uuid)) {
        added.push({ uuid: it.uuid, name: it.name || it.uuid, version: it.version || '', repo: it.repo || '' });
      } else if (cmpVer(it.version, baseline[it.uuid]) > 0) {
        updated.push({ uuid: it.uuid, name: it.name || it.uuid, version: it.version || '', from: baseline[it.uuid] || '', repo: it.repo || '' });
      }
    });
    return { added: added, updated: updated };
  }
  async function weeklyCheck(force) {
    const now = Date.now();
    const prev = weeklyState();
    if (!force && prev && prev.lastCheck && (now - prev.lastCheck) < WEEK_MS) return prev;
    if (!force && prev && prev.retryAt && now < prev.retryAt) return prev;
    if (_weeklyRunning) return _weeklyRunning;
    _weeklyRunning = (async () => {
      const baseline = (prev && prev.baseline) ? prev.baseline : catMapOf(seedCatalog());
      try {
        const live = await fetchLivePluginList();
        const d = diffWeekly(live.items, baseline);
        const w = {
          lastCheck: now, checkedAt: now, ok: true, error: '', retryAt: 0, source: live.source,
          baseline: catMapOf(live.items), added: d.added, updated: d.updated,
          total: live.items.length, unread: (d.added.length + d.updated.length) > 0
        };
        saveWeekly(w);
        return w;
      } catch (e) {
        const w = Object.assign({}, prev || {
          lastCheck: 0, checkedAt: 0, added: [], updated: [], total: 0, unread: false, baseline: baseline
        }, { ok: false, error: (e && e.message) || String(e), retryAt: Date.now() + WEEKLY_RETRY });
        saveWeekly(w);
        return w;
      } finally { _weeklyRunning = null; }
    })();
    return _weeklyRunning;
  }
  function weeklyUnreadCount(w) {
    if (!w || !w.ok || !w.unread) return 0;
    return ((w.added || []).length + (w.updated || []).length);
  }
  function updatePluginNavDot() {
    const n = weeklyUnreadCount(weeklyState());
    document.querySelectorAll('.sidebar .nav-item[data-nav="plugins"]').forEach(btn => {
      btn.classList.toggle('has-news', n > 0);
      if (n > 0) btn.setAttribute('data-news', String(n)); else btn.removeAttribute('data-news');
    });
  }
  function weeklyBannerHtml(w) {
    if (!w || !w.ok) return '';
    const added = w.added || [], updated = w.updated || [];
    if (!added.length && !updated.length) return '';
    const b = B();
    const chip = (x, kind) => '<button class="pl-week-item ' + kind + '" data-v="pl-weekly-focus" data-uuid="' + esc(x.uuid) + '" title="定位到「' + esc(x.name || x.uuid) + '」">' +
      '<span class="pl-week-name">' + esc(x.name || x.uuid) + '</span>' +
      (kind === 'new'
        ? '<span class="pl-week-ver">v' + esc(x.version || '-') + '</span>'
        : '<span class="pl-week-ver">v' + esc(x.from || '-') + ' → v' + esc(x.version || '-') + '</span>') +
      '</button>';
    return '<div class="pl-weekly" id="plWeekly">' +
      '<div class="pl-weekly-head">' +
        '<span class="pl-weekly-ico">' + b.icon('store') + '</span>' +
        '<div class="pl-weekly-title"><b>本周 Breeze 插件动态</b>' +
          '<span>每周自动检查原项目插件列表 · 上次检查 ' + esc(b.fmtTime(w.checkedAt || w.lastCheck)) + '</span></div>' +
        '<div class="pl-weekly-counts">' +
          (added.length ? '<span class="badge new">新增 ' + added.length + ' 款</span>' : '') +
          (updated.length ? '<span class="badge upd">更新 ' + updated.length + ' 款</span>' : '') +
        '</div>' +
        '<button class="btn sm" data-v="pl-weekly-check">' + b.icon('refresh') + '立即检查</button>' +
      '</div>' +
      '<div class="pl-weekly-lists">' +
        (added.length ? '<div class="pl-week-group"><span class="pl-week-tag new">新增插件</span><div class="pl-week-items">' + added.map(x => chip(x, 'new')).join('') + '</div></div>' : '') +
        (updated.length ? '<div class="pl-week-group"><span class="pl-week-tag upd">插件更新</span><div class="pl-week-items">' + updated.map(x => chip(x, 'upd')).join('') + '</div></div>' : '') +
      '</div>' +
      '<div class="pl-weekly-foot">以上为原项目本周新增 / 更新的插件，已置顶显示在下方列表最前；点击条目可定位到对应插件。</div>' +
    '</div>';
  }
  function weeklySourceSuffix(w) {
    if (!w) return '';
    if (w.ok && w.lastCheck) {
      const left = w.lastCheck + WEEK_MS - Date.now();
      return ' · 每周检查原项目：上次 ' + B().fmtTime(w.lastCheck) + (left > 0 ? '（约 ' + Math.max(1, Math.ceil(left / 86400000)) + ' 天后再次检查）' : '');
    }
    if (w.error) return ' · 每周检查失败：' + w.error;
    return '';
  }

  /* ---------- 插件脚本下载（全部经服务端代理，解决 CORS / 代理 / brotli） ---------- */
  function ghCandidates(url) { return GH_PROXIES.map(p => p + url).concat([url]); }
  function isHtmlDoc(t) {
    const s = String(t || '').trimLeft().toLowerCase();
    return !s || s.indexOf('<!doctype html') === 0 || s.indexOf('<html') === 0 || s.indexOf('<head') === 0 || s.indexOf('<body') === 0;
  }
  async function fetchValidText(urls, ok) {
    let queue = urls.slice();
    let lastErr = '';
    for (let round = 0; round < 8 && queue.length; round++) {
      let r;
      try { r = await A.fetchUrl({ urls: queue, timeoutMs: 30000 }); }
      catch (e) { lastErr = (e && e.message) || String(e); break; }
      const text = String((r && r.text) || '').trim();
      if (ok(text)) return text;
      lastErr = '远端返回了网页或空内容，不是有效的插件文件';
      const bad = r && r.url;
      if (bad && queue.indexOf(bad) >= 0) queue = queue.filter(u => u !== bad); else break;
    }
    throw new Error(lastErr || '下载失败');
  }
  function fetchValidScript(urls) { return fetchValidText(urls, t => !isHtmlDoc(t) && t.length > 20); }
  async function fetchReleaseInfo(cat) {
    const text = await fetchValidText(ghCandidates(cat.updateUrl), t => {
      try { const v = JSON.parse(t); return !!(v && typeof v === 'object' && Array.isArray(v.assets)); } catch (_) { return false; }
    });
    return JSON.parse(text);
  }
  async function downloadCatalogScript(cat) {
    const errors = [];
    if (cat.npmName) {
      const npm = cat.npmName, ver = cat.version || 'latest';
      const br = [], plain = [];
      JSDELIVR_MIRRORS.forEach(m => {
        br.push(m + 'npm/' + npm + '@' + ver + '/dist/' + npm + '.bundle.cjs.br');
        plain.push(m + 'npm/' + npm + '@' + ver + '/dist/' + npm + '.bundle.cjs');
      });
      try { return await fetchValidScript(br); } catch (e) { errors.push('NPM(jsDelivr .br)：' + e.message); }
      try { return await fetchValidScript(plain); } catch (e) { errors.push('NPM(jsDelivr .cjs)：' + e.message); }
    }
    if (cat.updateUrl) {
      try {
        const rel = await fetchReleaseInfo(cat);
        const assets = (rel.assets || []).filter(a => a && a.browser_download_url);
        const asset = assets.filter(a => /\.cjs\.br$/i.test(a.name || ''))[0] || assets.filter(a => /\.cjs$/i.test(a.name || ''))[0];
        if (!asset) throw new Error('Release 中没有 .cjs / .cjs.br 资源');
        return await fetchValidScript(ghCandidates(asset.browser_download_url));
      } catch (e) { errors.push('GitHub Release：' + e.message); }
    }
    throw new Error(errors.length ? errors.join('；') : '该插件未提供可用的下载地址');
  }
  async function refreshAfterPluginChange() {
    const b = B();
    const before = S().plugin && S().plugin.uuid;
    await b.loadPlugins(true);
    const now = S().plugin && S().plugin.uuid;
    if (now && now !== before) { try { await b.loadTabs(); } catch (_) {} }
    b.renderTopbar();
  }
  async function installCatalogPlugin(cat) {
    const b = B();
    const name = cat.name || cat.uuid;
    b.toast('正在下载「' + name + '」…');
    const script = await downloadCatalogScript(cat);
    b.toast('正在解析插件信息…');
    const r = await A.inspectPlugin(script);
    const info = (r && r.info) || {};
    if (!info.uuid) throw new Error('插件脚本缺少 uuid（getInfo 未返回有效信息）');
    if (String(info.uuid).trim() !== cat.uuid) throw new Error('插件 ID 不一致（目录 ' + cat.uuid + '，脚本 ' + info.uuid + '）');
    b.toast('正在安装「' + (info.name || name) + '」…');
    await A.installPlugin({ uuid: cat.uuid, name: info.name || name, version: info.version || cat.version || '', script: script, isEnabled: true });
    await refreshAfterPluginChange();
    b.toast('「' + (info.name || name) + '」安装成功');
  }

  /* ---------- 渲染 ---------- */
  function iconTile(item) {
    const name = String((item && item.name) || '?').trim();
    const ch = (name[0] || '?').toUpperCase();
    const img = item && item.iconUrl ? '<img src="' + esc(item.iconUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onload="this.classList.add(\'ok\')" onerror="this.remove()">' : '';
    return '<div class="pl-icon"><span>' + esc(ch) + '</span>' + img + '</div>';
  }
  function storeCard(item, inst) {
    const i = inst || null;
    const hasUpdate = !!(i && item.version && (!i.version || cmpVer(item.version, i.version) > 0));
    const busy = _plBusy === item.uuid;
    const wm = weeklyMarks();
    const wkNew = !!wm.added[item.uuid];
    const wkUpd = wm.updated[item.uuid] || null;
    let actions = '';
    if (busy) actions += '<button class="btn sm primary" disabled>处理中…</button>';
    else if (!i) actions += '<button class="btn sm primary" data-v="pl-install-catalog" data-uuid="' + esc(item.uuid) + '">安装</button>';
    else if (hasUpdate) actions += '<button class="btn sm primary" data-v="pl-install-catalog" data-uuid="' + esc(item.uuid) + '">更新到 v' + esc(item.version) + '</button>';
    else actions += '<button class="btn sm" disabled>已安装</button>';
    if (i) actions += '<button class="btn sm danger" data-v="pl-del" data-uuid="' + esc(item.uuid) + '" data-name="' + esc(item.name) + '">卸载</button>';
    if (item.repoUrl) actions += '<a class="btn sm ghost" href="' + esc(item.repoUrl) + '" target="_blank" rel="noopener">仓库</a>';
    const author = item.author ? (item.author === 'breeze-project-org' ? 'Breeze 官方' : '@' + item.author) : '';
    const txt = ((item.name || '') + ' ' + (item.describe || '') + ' ' + (item.author || '') + ' ' + (item.repo || '') + ' ' + (item.uuid || '')).toLowerCase();
    return '<div class="pl-card' + (i ? ' installed' : '') + (wkNew ? ' wk-new' : (wkUpd ? ' wk-upd' : '')) + '" data-pl-uuid="' + esc(item.uuid) + '" data-pl-state="' + (i ? 'installed' : 'uninstalled') + '" data-pl-update="' + (hasUpdate ? '1' : '0') + '" data-pl-text="' + esc(txt) + '">' +
      '<div class="pl-top">' + iconTile(item) +
        '<div class="pl-main"><div class="pl-title"><span class="pl-name">' + esc(item.name) + '</span>' +
          '<span class="badge">v' + esc(item.version || '-') + '</span>' +
          (i ? '<span class="badge done">' + (hasUpdate ? '可更新' : '已安装') + '</span>' : '') +
          (wkNew ? '<span class="badge new">本周新增</span>' : (wkUpd ? '<span class="badge upd">本周更新</span>' : '')) +
        '</div>' +
        '<div class="pl-desc" title="' + esc(item.describe) + '">' + esc(item.describe || '暂无简介') + '</div></div>' +
      '</div>' +
      '<div class="pl-foot"><div class="pl-meta">' +
        (wkUpd ? '<span class="pl-wk-from">v' + esc(wkUpd.from || '-') + ' → v' + esc(wkUpd.version || '-') + '</span>' : '') +
        (author ? '<span>' + esc(author) + '</span>' : '') +
        (i ? '<span>' + (i.version ? '已装 v' + esc(i.version) : '已装内置版') + '</span>' : '<span>' + esc(item.repo || '') + '</span>') +
      '</div><div class="pl-actions">' + actions + '</div></div>' +
    '</div>';
  }
  function installedCard(p) {
    const b = B();
    const cat = catalogByUuid(p.uuid);
    const name = b.pluginName(p);
    const enabled = p.isEnabled !== false && !p.deletedAt;
    const hasUpd = !!(cat && cat.version && (!p.version || cmpVer(cat.version, p.version) > 0));
    // 与商城 storeCard 一致的按钮结构：更新/已安装 + 卸载 + 仓库；再附已安装页特有管理动作
    const busy = _plBusy === p.uuid;
    let actions = '';
    if (busy) actions += '<button class="btn sm primary" disabled>处理中…</button>';
    else if (!hasUpd) actions += '<button class="btn sm" disabled>已安装</button>';
    // 管理动作（启用/停用、配置、检查更新）作为轻量 ghost 按钮，保持与商城同款样式
    actions += '<button class="btn sm" data-v="pl-toggle" data-uuid="' + esc(p.uuid) + '" data-on="' + (enabled ? '0' : '1') + '">' + (enabled ? '停用' : '启用') + '</button>';
    actions += '<button class="btn sm" data-v="pl-config" data-uuid="' + esc(p.uuid) + '">配置</button>';
    if (cat) actions += '<button class="btn sm" data-v="pl-update" data-uuid="' + esc(p.uuid) + '">检查更新</button>';
    if (hasUpd) actions += '<button class="btn sm primary" data-v="pl-install-catalog" data-uuid="' + esc(p.uuid) + '">更新到 v' + esc(cat.version) + '</button>';
    actions += '<button class="btn sm danger" data-v="pl-del" data-uuid="' + esc(p.uuid) + '" data-name="' + esc(name) + '">卸载</button>';
    if (cat && cat.repoUrl) actions += '<a class="btn sm ghost" href="' + esc(cat.repoUrl) + '" target="_blank" rel="noopener">仓库</a>';
    const author = cat && cat.author ? (cat.author === 'breeze-project-org' ? 'Breeze 官方' : '@' + cat.author) : '';
    const txt = (name + ' ' + ((cat && cat.describe) || '') + ' ' + (cat && cat.author || '') + ' ' + p.uuid).toLowerCase();
    return '<div class="pl-card installed" data-pl-uuid="' + esc(p.uuid) + '" data-pl-state="installed" data-pl-update="' + (hasUpd ? '1' : '0') + '" data-pl-enable="' + (enabled ? '1' : '0') + '" data-pl-text="' + esc(txt) + '">' +
      '<div class="pl-top">' + iconTile({ name: name, iconUrl: cat ? cat.iconUrl : '' }) +
        '<div class="pl-main"><div class="pl-title"><span class="pl-name">' + esc(name) + '</span>' +
          '<span class="badge">v' + esc(p.version || (cat && cat.version) || '-') + '</span>' +
          (enabled ? '<span class="badge done">已安装</span>' : '<span class="badge cancel">已停用</span>') +
          (hasUpd ? '<span class="badge running">可更新</span>' : '') +
        '</div>' +
        '<div class="pl-desc" title="' + esc((cat && cat.describe) || '手动安装或内置脚本的插件') + '">' + esc((cat && cat.describe) || '手动安装或内置脚本的插件') + '</div></div>' +
      '</div>' +
      '<div class="pl-foot"><div class="pl-meta">' +
        (author ? '<span>' + esc(author) + '</span>' : '') +
        '<span>' + esc(p.uuid) + '</span>' +
        (p.debug ? '<span>调试：' + esc(p.debugUrl || '') + '</span>' : '') +
      '</div><div class="pl-actions">' + actions + '</div></div>' +
    '</div>';
  }

  function applyStoreFilter() {
    const grid = document.getElementById('plGrid');
    if (!grid) return;
    const q = _plQuery.trim().toLowerCase();
    let shown = 0;
    grid.querySelectorAll('.pl-card').forEach(card => {
      const st = card.dataset.plState, up = card.dataset.plUpdate === '1', txt = card.dataset.plText || '';
      let ok = _plFilter === 'all' ||
        (_plFilter === 'installed' && st === 'installed') ||
        (_plFilter === 'uninstalled' && st === 'uninstalled') ||
        (_plFilter === 'updatable' && up);
      if (ok && q) ok = txt.indexOf(q) >= 0;
      card.classList.toggle('hidden', !ok);
      if (ok) shown++;
    });
    const em = document.getElementById('plEmpty');
    if (em) em.classList.toggle('hidden', shown > 0);
  }
  function applyInstalledFilter() {
    const grid = document.getElementById('plInsGrid');
    if (!grid) return;
    const q = _insQuery.trim().toLowerCase();
    let shown = 0;
    grid.querySelectorAll('.pl-card').forEach(card => {
      const en = card.dataset.plEnable === '1', up = card.dataset.plUpdate === '1', txt = card.dataset.plText || '';
      let ok = _insFilter === 'all' ||
        (_insFilter === 'enabled' && en) ||
        (_insFilter === 'disabled' && !en) ||
        (_insFilter === 'updatable' && up);
      if (ok && q) ok = txt.indexOf(q) >= 0;
      card.classList.toggle('hidden', !ok);
      if (ok) shown++;
    });
    const em = document.getElementById('plInsEmpty');
    if (em) em.classList.toggle('hidden', shown > 0);
  }
  V.after_plugins = function () {
    const input = document.getElementById('plSearch');
    if (input) input.oninput = () => { _plQuery = input.value || ''; applyStoreFilter(); };
    applyStoreFilter();
    const insInput = document.getElementById('plInsSearch');
    if (insInput) insInput.oninput = () => { _insQuery = insInput.value || ''; applyInstalledFilter(); };
    applyInstalledFilter();
    const fileInput = document.getElementById('plUploadFile');
    if (fileInput) fileInput.onchange = () => { if (fileInput.files && fileInput.files[0]) loadUploadFile(fileInput.files[0]); };
    const zone = document.querySelector('.pl-upload-drop');
    if (zone) {
      zone.ondragover = (e) => { e.preventDefault(); zone.classList.add('over'); };
      zone.ondragleave = () => zone.classList.remove('over');
      zone.ondrop = (e) => {
        e.preventDefault(); zone.classList.remove('over');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) loadUploadFile(e.dataTransfer.files[0]);
      };
    }
  };

  function storeTabHtml(cat, instMap) {
    const b = B();
    const items = (cat && cat.items) || [];
    const wk = weeklyMarks();
    const w = wk.w;
    const rank = (it) => wk.added[it.uuid] ? 0 : (wk.updated[it.uuid] ? 1 : 2);
    const ordered = items.map((it, i) => ({ it: it, i: i })).sort((x, y) => (rank(x.it) - rank(y.it)) || (x.i - y.i)).map(o => o.it);
    const instCount = items.filter(x => instMap[x.uuid]).length;
    const updCount = items.filter(x => { const i = instMap[x.uuid]; return !!(i && x.version && (!i.version || cmpVer(x.version, i.version) > 0)); }).length;
    const filters = [['all', '全部', items.length], ['uninstalled', '未安装', items.length - instCount], ['installed', '已安装', instCount], ['updatable', '可更新', updCount]];
    const chips = filters.map(f => '<button class="pl-chip' + (_plFilter === f[0] ? ' active' : '') + '" data-v="pl-filter" data-filter="' + f[0] + '">' + f[1] + '<i>' + f[2] + '</i></button>').join('');
    const src = cat && cat.live ? '目录来源：Breeze 官方插件列表（已联网刷新）' : '目录来源：内置插件目录快照（离线）';
    return weeklyBannerHtml(w) + '<div class="pl-tool">' +
      '<div class="pl-search">' + b.icon('search') + '<input id="plSearch" placeholder="搜索插件名称 / 作者 / 简介" value="' + esc(_plQuery) + '" autocomplete="off" spellcheck="false"></div>' +
      '<div class="pl-filters">' + chips + '</div>' +
      '<button class="btn sm" data-v="pl-catalog-refresh">' + b.icon('refresh') + '刷新目录</button>' +
      '</div>' +
      '<div class="pl-source">' + esc(src) + ' · 共 ' + items.length + ' 款' + esc(weeklySourceSuffix(w)) +
        (cat && cat.error ? ' · <span style="color:var(--warn)">在线刷新失败：' + esc(cat.error) + '</span>' : '') + '</div>' +
      '<div class="pl-grid" id="plGrid">' + ordered.map(it => storeCard(it, instMap[it.uuid])).join('') + '</div>' +
      '<div id="plEmpty" class="empty hidden">没有找到匹配的插件，换个关键词或筛选条件试试</div>';
  }
  function installedTabHtml(installed) {
    const b = B();
    const enCount = installed.filter(p => p.isEnabled !== false && !p.deletedAt).length;
    const disCount = installed.length - enCount;
    const updCount = installed.filter(p => { const cat = catalogByUuid(p.uuid); return !!(cat && cat.version && (!p.version || cmpVer(cat.version, p.version) > 0)); }).length;
    const filters = [['all', '全部', installed.length], ['enabled', '已启用', enCount], ['disabled', '已停用', disCount], ['updatable', '可更新', updCount]];
    const chips = filters.map(f => '<button class="pl-chip' + (_insFilter === f[0] ? ' active' : '') + '" data-v="pl-ins-filter" data-filter="' + f[0] + '">' + f[1] + '<i>' + f[2] + '</i></button>').join('');
    const tool = '<div class="pl-tool">' +
      '<div class="pl-search">' + b.icon('search') + '<input id="plInsSearch" placeholder="搜索插件名称 / 作者 / 简介" value="' + esc(_insQuery) + '" autocomplete="off" spellcheck="false"></div>' +
      '<div class="pl-filters">' + chips + '</div>' +
      '<span class="pl-tool-actions"><button class="btn sm primary" data-v="pl-install">＋ 手动安装插件</button>' +
      '<button class="btn sm" data-v="pl-refresh">' + b.icon('refresh') + '刷新</button></span></div>' +
      '<div class="pl-source">共 ' + installed.length + ' 款已安装插件 · 支持启用 / 停用、配置、检查更新与卸载</div>';
    if (!installed.length) return tool + b.empty('尚未安装任何插件，切到「插件商城」挑选需要的图源，或用「手动上传」安装本地插件脚本');
    return tool + '<div class="pl-grid" id="plInsGrid">' + installed.map(installedCard).join('') + '</div>' +
      '<div id="plInsEmpty" class="empty hidden">没有找到匹配的插件，换个关键词或筛选条件试试</div>' +
      '<div class="pl-tip">提示：支持通过脚本 URL、粘贴 bundle.cjs 内容或「手动上传」本地脚本安装第三方插件；「检查更新」会按插件的 npm / GitHub 发布通道查询最新版本。</div>';
  }
  function uploadTabHtml() {
    const b = B();
    return '<div class="pl-upload">' +
      '<div class="pl-upload-drop" data-v="pl-upload-pick" role="button" tabindex="0" title="点击选择插件脚本文件">' +
        b.icon('file') +
        '<div class="pl-upload-t">点击选择，或将插件脚本文件拖到这里</div>' +
        '<div class="pl-upload-d">支持 .js / .cjs / .mjs / .txt 纯文本脚本（原项目 npm 包中的 dist/*.bundle.cjs）</div>' +
      '</div>' +
      '<input type="file" id="plUploadFile" accept=".js,.cjs,.mjs,.txt,text/javascript,application/javascript" hidden>' +
      '<div id="plUploadInfo" class="pl-upload-info"></div>' +
      '<div class="pl-upload-actions">' +
        '<button class="btn" data-v="pl-upload-inspect">解析信息</button>' +
        '<button class="btn primary" data-v="pl-upload-install">安装插件</button>' +
      '</div>' +
      '<div class="pl-tip">插件格式：原 Breeze 插件的 CommonJS bundle，导出对象的 <code>getInfo()</code> 需返回 <code>{ uuid, name, version, describe, ... }</code>。服务端会在隔离运行时中执行 getInfo 校验，解析成功后才会安装；同一 uuid 再次上传会覆盖更新。暂不支持直接上传 .br 压缩文件，请先解压为 .cjs。</div>' +
    '</div>';
  }
  async function loadUploadFile(file) {
    const b = B();
    if (!file) return;
    if (/\.br$/i.test(file.name || '')) return b.toast('暂不支持 .br 压缩文件，请上传解压后的 .cjs 脚本', true);
    if (file.size > 10 * 1024 * 1024) return b.toast('文件过大，请选择小于 10 MB 的插件脚本', true);
    let text = '';
    try { text = await file.text(); } catch (e) { return b.toast('读取文件失败：' + (e && e.message ? e.message : e), true); }
    if (!text.trim()) return b.toast('文件为空或不是有效的脚本文本', true);
    V._uploadScript = text;
    V._uploadName = file.name;
    V._uploadInfo = null;
    const box = document.getElementById('plUploadInfo');
    if (box) box.innerHTML = '<div class="pl-up-file">' + b.icon('file') +
      '<span class="pl-up-name">' + esc(file.name) + '</span>' +
      '<span class="pl-up-size">' + esc(b.fmtBytes(file.size)) + '</span>' +
      '<span class="badge done">已读取</span></div>' +
      '<div class="pl-up-hint">已读取脚本，点击「解析信息」确认插件信息后再安装。</div>';
    b.toast('已选择「' + file.name + '」');
  }

  V.plugins = async function () {
    const b = B();
    const installed = await fetchInstalled();
    const tab = ['installed', 'store', 'upload'].includes(_plTab) ? _plTab : 'installed';
    let cat = null, weekly = null;
    const weeklyPromise = weeklyCheck(false);
    if (tab === 'store') {
      const res = await Promise.all([weeklyPromise, loadCatalog(false)]);
      weekly = res[0];
      cat = res[1];
      if (weekly && weekly.ok && weekly.unread) {
        weekly.unread = false;
        saveWeekly(weekly);
      }
      updatePluginNavDot();
    } else {
      // 默认进入「已安装」时也要做每周检查，红点保留到用户打开商城后再清除
      weekly = await weeklyPromise;
      updatePluginNavDot();
    }
    const instMap = {};
    installed.forEach(p => { instMap[p.uuid] = p; });
    const tabs = '<div class="pl-tabs">' +
      '<button class="pl-tab' + (tab === 'installed' ? ' active' : '') + '" data-v="pl-tab" data-tab="installed">' + b.icon('plugins') + '已安装<span class="pl-count">' + installed.length + '</span></button>' +
      '<button class="pl-tab' + (tab === 'store' ? ' active' : '') + '" data-v="pl-tab" data-tab="store">' + b.icon('store') + '插件商城</button>' +
      '<button class="pl-tab' + (tab === 'upload' ? ' active' : '') + '" data-v="pl-tab" data-tab="upload">' + b.icon('file') + '手动上传</button>' +
      '</div>';
    const head = '<div class="pl-head"><div><h2>' +
      ({ installed: '已安装插件', store: '插件商城', upload: '手动上传插件' }[tab]) + '</h2>' +
      '<div class="pl-sub">' + (tab === 'store'
        ? 'Breeze 内置图源目录（共 ' + ((cat && cat.items) || []).length + ' 款），按需安装；每周自动检查原项目是否新增插件或有更新，发现后会在商城最前展示。'
        : tab === 'upload'
          ? '上传原 Breeze 插件的 bundle.cjs 脚本文件，服务端解析 getInfo 校验后即可安装，支持覆盖更新。'
          : '管理已安装的图源插件：启用 / 停用、配置、检查更新与卸载。') + '</div></div>' + tabs + '</div>';
    if (tab === 'installed') return head + installedTabHtml(installed);
    if (tab === 'upload') return head + uploadTabHtml();
    return head + storeTabHtml(cat, instMap);
  };

  V.pluginsWeeklyEnsure = function (force) { return weeklyCheck(!!force); };
  V.pluginsWeeklyState = function () { return weeklyState(); };
  V.pluginsWeeklyRefreshNav = function () { updatePluginNavDot(); };

  function openInstallModal() {
    const html = '<div class="modal-mask" data-v="modal-close"><div class="modal" onclick="event.stopPropagation()">' +
      '<h3>安装插件</h3>' +
      '<div class="field"><label>脚本 URL（.cjs / .cjs.br，服务端代为抓取）</label><input id="plUrl" placeholder="https://cdn.jsdelivr.net/npm/.../dist/xxx.bundle.cjs"></div>' +
      '<div class="field"><label>或直接粘贴脚本内容</label><textarea id="plScript" placeholder="粘贴 bundle.cjs 内容"></textarea></div>' +
      '<div id="plInspect" style="color:var(--text-3);font-size:12px"></div>' +
      '<div class="modal-foot"><button class="btn" data-v="modal-close">取消</button>' +
      '<button class="btn" data-v="pl-inspect">解析信息</button>' +
      '<button class="btn primary" data-v="pl-do-install">安装</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', html);
    V.bindView(document.body.lastElementChild);
  }

  /* ==================== 设置（二级菜单：左侧分类 + 右侧内容） ==================== */
  const SET_TABS = [
    { id: 'general', label: '通用', icon: 'tune' },
    { id: 'security', label: '安全', icon: 'shield' },
    { id: 'network', label: '服务与网络', icon: 'globe' },
    { id: 'storage', label: '存储与缓存', icon: 'database' },
    { id: 'sync', label: '同步与备份', icon: 'archive' },
    { id: 'upscale', label: '图片增强', icon: 'image' },
    { id: 'gpu', label: '显卡支持', icon: 'cpu' },
    { id: 'about', label: '关于', icon: 'info' }
  ];

  /* ---------- 图片增强（NAS 核显超分）/ 显卡支持情况（对接 /upscale 服务） ---------- */
  const SR_THRESHOLDS = [['p540', '< 540p'], ['p720', '< 720p'], ['p1080', '< 1080p'], ['p1440', '< 1440p'], ['p2160', '< 2160p']];
  const SR_CONCURRENCY = [['1', '1'], ['2', '2'], ['4', '4'], ['6', '6'], ['8', '8'], ['0', '不限制']];
  const SR_TILE = [['0', '0'], ['128', '128'], ['256', '256'], ['512', '512'], ['1024', '1024']];
  const SR_MODES = [['efficiency', '效率优先'], ['quality', '质量优先']];
  const SR_NOISE = [['conservative', '保守'], ['noise0', '无降噪'], ['noise1', '降噪 1'], ['noise2', '降噪 2'], ['noise3', '降噪 3']];
  function srSelect(key, opts, cur) {
    return '<span class="sr-select-wrap"><select class="sr-select" data-sr="' + key + '" aria-label="' + key + '" onchange="window.BREEZE_VIEWS.onUpscaleChange(this)">' +
      opts.map(o => '<option value="' + esc(String(o[0])) + '"' + (String(cur) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') +
      '</select></span>';
  }
  V.onUpscaleChange = async function (el) {
    const key = el && el.dataset ? el.dataset.sr : '';
    if (!key) return;
    const up = window.BREEZE_UPSCALE, b = B();
    if (!up) return b.toast('超分服务未加载', true);
    const val = (key === 'concurrency' || key === 'tileSize') ? Number(el.value) : el.value;
    el.disabled = true;
    try {
      await up.saveConfig({ [key]: val });
      b.toast('图片增强设置已保存');
    } catch (e) {
      b.toast((e && e.message) || '保存失败', true);
      if (S().view === 'settings') await b.render();
    } finally { el.disabled = false; }
  };
  function srRowHtml(ico, title, desc, ctrl, descId, rowAttrs) {
    const cls = rowAttrs && rowAttrs.cls ? ' ' + rowAttrs.cls : '';
    const attrs = rowAttrs && rowAttrs.attrs ? ' ' + rowAttrs.attrs : '';
    return '<div class="sr-row' + cls + '"' + attrs + '><span class="sr-ico">' + B().icon(ico) + '</span>' +
      '<div class="sr-row-main"><div class="set-label">' + esc(title) + '</div>' +
      (desc ? '<div class="set-desc"' + (descId ? ' id="' + esc(descId) + '"' : '') + '>' + esc(desc) + '</div>' : '') +
      '</div><div class="sr-ctrl">' + ctrl + '</div></div>';
  }
  function srBlockHtml(title, rows, first) {
    return '<div class="set-block sr-sec' + (first ? ' flush' : '') + '"><div class="set-block-title">' + esc(title) + '</div>' +
      '<div class="sr-card">' + rows.join('') + '</div></div>';
  }
  function srEngineRow(e) {
    const ok = !!(e && e.available);
    const desc = ((e && e.desc) || '') + (e && e.model ? ' · 模型 ' + e.model : '') + (e && e.scale ? ' · ' + e.scale + 'x' : '') +
      (!ok && e && e.detail ? ' · ' + e.detail : '');
    return srRowHtml(ok ? 'wand' : 'warn', (e && e.name) || '超分引擎', desc,
      ok ? '<span class="badge done">可用</span>' : '<span class="badge failed">不可用</span>');
  }

  const isDesktop = () => !!(window.BREEZE_DESKTOP && window.BREEZE_DESKTOP.native);
  const isAndroid = () => !!(window.BREEZE_ANDROID && window.BREEZE_ANDROID.native);
  const gpuOwner = () => isDesktop() ? '本机显卡' : 'NAS 核显';
  const gpuPurpose = () => isDesktop() ? '本机 Windows 电脑' : '飞牛 NAS';

  function upscaleSectionHtml(UP, sys) {
    const b = B();
    const loaded = !!(UP && UP.state && UP.state.loaded);
    const svcErr = !UP ? '超分客户端未加载' : (UP.state.error || (loaded ? '' : '正在连接超分服务…'));
    const cfg = UP ? (UP.state.config || UP.cachedConfig()) : { auto: false, threshold: 'p1080', concurrency: 8, tileSize: 256, mode: 'quality', noise: 'noise1' };
    const st = (UP && UP.state) || { jobs: [], completed: {}, autoSince: 0 };
    const supported = !!(sys && sys.supported);
    const autoDesc = isAndroid()
      ? (cfg.auto
          ? '已开启：阅读漫画时图片由手机 GPU（Vulkan · NCNN）本地实时增强，不调用服务器；漫画墙的批量超分任务仍由 NAS 核显完成'
          : '默认关闭；开启后阅读图片由手机 GPU 本地增强，不调用服务器超分（批量超分仍走 NAS 核显）')
      : (!isDesktop()
          ? (cfg.auto
              ? '已开启：此开关用于 Windows / 安卓客户端阅读图片的本地实时增强；网页端已下载的漫画不会自动超分，请在「漫画墙」点每本漫画的「超分」按钮手动选范围'
              : '默认关闭；网页端已下载的漫画一律不自动超分，批量超分请在「漫画墙」点每本漫画的「超分」按钮手动选范围（此开关仅用于桌面 / 安卓客户端阅读增强）')
          : (cfg.auto
              ? '已开启：阅读漫画时图片由本机显卡（Vulkan · NCNN）实时增强' + (st.autoSince ? '（自 ' + b.fmtTime(st.autoSince) + ' 起生效）' : '')
              : '默认关闭；开启后阅读图片由本机显卡实时增强，漫画墙的批量超分仍需在漫画上手动触发'));
    const autoRow = srRowHtml('wand', '自动超分', autoDesc,
      '<button class="switch' + (cfg.auto ? ' on' : '') + '" role="switch" aria-checked="' + (cfg.auto ? 'true' : 'false') +
      '" aria-label="自动超分" data-v="sr-toggle" data-on="' + (cfg.auto ? '1' : '0') + '"><i></i></button>', 'srAutoDesc');
    const warn = svcErr ? '<div class="up-warn" style="margin-bottom:14px">' + b.icon('warn') + '<span>' + esc(svcErr) + '</span></div>' : '';
    const hwRow = srRowHtml('cpu', '硬件加速（ ' + gpuOwner() + ' ）',
      sys ? (sys.summary || '') + (sys.primaryGpu ? ' · 设备 ' + sys.primaryGpu : '') + ' · 后端 ' + (sys.backend || 'Vulkan · NCNN')
        : '无法获取显卡信息（超分服务不可达）',
      '<span class="badge ' + (supported ? 'done' : 'failed') + '">' + (supported ? '支持超分' : '不支持') + '</span>' +
      '<span class="sr-link">显卡详情 ›</span>', 'srAutoDesc',
      { cls: 'sr-hw-link', attrs: 'role="button" tabindex="0" data-v="set-tab" data-tab="gpu" title="查看显卡支持详情"' });
    const engines = (sys && sys.engines) || [];
    const engineRows = engines.length ? engines.map(srEngineRow)
      : [srRowHtml('warn', '超分引擎', '无法获取超分引擎状态（超分服务不可达）', '<span class="badge failed">未知</span>')];
    let running = 0, queued = 0;
    (st.jobs || []).forEach(j => { if (j.status === 'running') running++; else if (j.status === 'queued') queued++; });
    const doneCount = isDesktop() ? Number(st.localEnhanced || 0) : Object.keys(st.completed || {}).length;
    const svcStatus = svcErr ? '<span class="badge failed">离线</span>'
      : '<span class="badge done">在线</span> <span style="color:var(--text-3);font-size:11.5px">运行中 ' + running + ' · 排队 ' + queued + '</span>';
    const svcRows = srRowHtml('link', '超分服务 ' + (isDesktop() ? '本机' : '/upscale'),
      isDesktop() ? '桌面客户端内置的超分服务（Vulkan · NCNN），直接调用本机显卡处理阅读图片，数据仍来自 NAS 服务端缓存'
        : (isAndroid()
          ? '同源反向代理到 NAS 上的 breeze-upscale 容器（Vulkan · NCNN，用于批量超分任务）；阅读图片改由客户端内置的手机 GPU 服务处理'
          : '同源反向代理到 NAS 上的 breeze-upscale 容器（Vulkan · NCNN，直接调用核显）'), svcStatus) +
      srRowHtml('check-circle', isDesktop() ? '已增强图片' : '已超分章节',
        isDesktop() ? '本机实时增强并缓存的图片数量' : '已完成超分并替换原图的章节数量（累计）',
        '<span class="badge ' + (doneCount ? 'done' : '') + '">' + doneCount + (isDesktop() ? ' 张' : ' 话') + '</span>');
    return setHead('图片增强',
      isDesktop() ? '图片超分：开启后由本机显卡（Vulkan · NCNN）实时增强阅读中的漫画图片，封面与列表数据始终直读 NAS 服务端缓存。'
        : (isAndroid()
          ? '图片超分：安卓端阅读图片由手机 GPU（Vulkan · NCNN）本地实时增强，不调用服务器；漫画墙 / 书架的批量超分仍由 NAS 核显完成并替换原图。'
          : '图片超分：已下载的漫画统一放在「漫画墙」，不会自动超分；点每本漫画的「超分」按钮，可超分全部章节、第几话到第几话，或指定第几页到第几页，由飞牛 NAS 核显处理后替换原图。')) +
      warn +
      srBlockHtml('硬件状态', [hwRow].concat(engineRows), true) +
      srBlockHtml('自动超分', [autoRow], false) +
      srBlockHtml('超分条件', [
        srRowHtml('hd', '分辨率阈值', '仅当图片宽度小于该值时才在阅读时实时增强（漫画墙手动超分不受此限制，始终按 2x 放大）', srSelect('threshold', SR_THRESHOLDS, cfg.threshold))
      ], false) +
      srBlockHtml('性能', [
        srRowHtml('speed', '并发数量', '同时处理的图片并发数（0 为不限制：服务端按 2 路并行执行）；核显建议保持默认，过高会占用更多内存', srSelect('concurrency', SR_CONCURRENCY, cfg.concurrency)),
        srRowHtml('grid', '分块大小', '遇到显存不足或崩溃可调小分块；0 为不分块', srSelect('tileSize', SR_TILE, cfg.tileSize))
      ], false) +
      srBlockHtml('模型', [
        srRowHtml('strategy', '超分策略', '效率优先使用 waifu2x（速度快）；质量优先使用 Real-CUGAN（线条与文字更清晰）', srSelect('mode', SR_MODES, cfg.mode)),
        srRowHtml('noise', '降噪级别', '保守适合普通漫画，降噪级别越高涂抹感越强', srSelect('noise', SR_NOISE, cfg.noise))
      ], false) +
      srBlockHtml('超分服务', [svcRows], false);
  }

  function gpuSectionHtml(sys) {
    const b = B();
    if (!sys) {
      return setHead('显卡支持情况', '检测' + gpuPurpose() + '的显卡与 Vulkan 支持，用于图片超分（Real-CUGAN / waifu2x）。') +
        '<div class="up-warn">' + b.icon('warn') + '<span>无法获取显卡信息：超分服务不可达</span></div>';
    }
    const supported = !!sys.supported;
    const gpus = sys.gpus || [];
    const engines = sys.engines || [];
    const cpu = sys.cpu || {}, mem = sys.memory || {}, dev = sys.devices || {}, vk = sys.vulkan || {};
    const head = setHead('显卡支持情况', '检测' + gpuPurpose() + '的显卡、Vulkan 驱动与超分引擎状态（Real-CUGAN / waifu2x），用于图片超分。点击「重新检测」可刷新硬件信息。');
    const hero = '<div class="gpu-hero ' + (supported ? 'ok' : 'bad') + '">' +
      '<div class="gpu-hero-ico">' + b.icon(supported ? 'check-circle' : 'warn') + '</div>' +
      '<div class="gpu-hero-main"><div class="gpu-hero-title">' + (supported ? '支持硬件超分' : '暂不支持硬件超分') + '</div>' +
      '<div class="gpu-hero-sub">' + esc(sys.summary || sys.reason || '') + '</div>' +
      '<div class="gpu-hero-tags">' +
        '<span class="badge ' + (supported ? 'done' : 'failed') + '">' + (supported ? '可开启超分' : '不可用') + '</span>' +
        '<span class="badge">后端 ' + esc(sys.backend || 'Vulkan · NCNN') + '</span>' +
        (vk.available ? '<span class="badge done">Vulkan ' + esc(vk.instanceVersion || '可用') + '</span>' : '<span class="badge failed">Vulkan 不可用</span>') +
        '<span class="badge">超分倍数 2x</span>' +
        (sys.primaryGpu ? '<span class="badge running">' + esc(sys.primaryGpu) + '</span>' : '') +
      '</div></div>' +
      '<button class="btn sm" data-v="set-gpu-refresh">' + b.icon('refresh') + '<span>重新检测</span></button>' +
    '</div>';

    const gpuCards = gpus.length ? gpus.map((g, i) => {
      const ok = !!g.usable;
      const typ = g.integrated ? '核显（集成显卡）' : (g.deviceType ? '独立显卡 / 其他' : '显卡');
      const kvRows = [
        ['设备名称', g.name],
        ['Vulkan 设备', g.vulkanDevice || '未通过 Vulkan 识别'],
        ['厂商', g.vendor],
        ['PCI ID', g.pciId],
        ['内核驱动', g.driver ? (g.driver + (g.kernelModules ? '（模块：' + g.kernelModules + '）' : '')) : ''],
        ['Vulkan 驱动', g.vulkanDriver ? (g.vulkanDriver + (g.vulkanDriverInfo ? ' · ' + g.vulkanDriverInfo : '')) : ''],
        ['Vulkan API 版本', g.vulkanApi],
        ['设备类型', g.deviceType],
        ['渲染节点', g.renderNode]
      ].filter(x => x[1]).map(x => '<div class="k">' + esc(x[0]) + '</div><div class="v">' + esc(x[1]) + '</div>').join('');
      return '<div class="gpu-card' + (ok ? ' ok' : '') + '">' +
        '<div class="gpu-card-head"><span class="gpu-card-ico">' + b.icon('cpu') + '</span>' +
          '<div class="gpu-card-title"><div class="gpu-card-name">' + esc(g.name || ('显卡 ' + (i + 1))) + '</div>' +
          '<div class="gpu-card-sub">' + esc(typ) + (g.pciId ? ' · PCI ' + esc(g.pciId) : '') + '</div></div>' +
          (ok ? '<span class="badge done">可用于超分</span>' : '<span class="badge failed">不可用于超分</span>') +
        '</div><div class="kv gpu-kv">' + kvRows + '</div></div>';
    }).join('') : '<div class="empty" style="padding:26px 10px">' + (isDesktop()
      ? '未检测到显卡设备（请确认已安装显卡驱动，并启用 Vulkan 支持）'
      : '未检测到显卡设备（容器可能未挂载 /dev/dri，或系统缺少显卡驱动）') + '</div>';

    const engineCards = engines.length ? engines.map(e => {
      const ok = !!e.available;
      return '<div class="gpu-engine' + (ok ? ' ok' : '') + '">' +
        '<span class="gpu-card-ico">' + b.icon('wand') + '</span>' +
        '<div class="gpu-engine-main"><div class="gpu-engine-name">' + esc(e.name || e.id) +
          ' <span class="badge">' + esc(e.strategyLabel || '') + '</span></div>' +
        '<div class="gpu-engine-desc">' + esc(e.desc || '') + ' · 模型 ' + esc(e.model || '-') + ' · ' + esc(String(e.scale || 2)) + 'x' +
          (!ok && e.detail ? ' · <span style="color:var(--danger)">' + esc(e.detail) + '</span>' : '') + '</div></div>' +
        (ok ? '<span class="badge done">可用</span>' : '<span class="badge failed">不可用</span>') +
      '</div>';
    }).join('') : '<div class="empty" style="padding:26px 10px">无法获取超分引擎状态</div>';

    const soft = sys.softwareDevices || [];
    const envKv = [
      ['CPU', (cpu.model || '-') + (cpu.cores ? ' · ' + cpu.cores + ' 核' : '')],
      ['内存', mem.totalMB ? ('总计 ' + (mem.totalMB / 1024).toFixed(1) + ' GB · 可用 ' + ((mem.availableMB || 0) / 1024).toFixed(1) + ' GB') : ''],
      ['运行平台', isDesktop() ? (sys.platform || 'Windows 桌面客户端（本机超分服务）') : '飞牛 NAS 容器'],
      ['/dev/dri', isDesktop() ? '' : (dev.dri ? '已挂载' : '未挂载')],
      ['渲染节点', (dev.renderNodes || []).join('、')],
      ['显卡节点', (dev.cards || []).join('、')],
      ['Vulkan 实例', vk.available ? ((vk.instanceVersion || '可用') + (vk.deviceCount ? ' · ' + vk.deviceCount + ' 个设备' : '')) : (vk.error || '不可用')],
      ['软件渲染设备', soft.length ? (soft.join('、') + '（已忽略，不计入硬件超分）') : ''],
      ['检测时间', sys.checkedAt ? b.fmtTime(sys.checkedAt) : '']
    ].filter(x => x[1]).map(x => '<div class="k">' + esc(x[0]) + '</div><div class="v">' + esc(x[1]) + '</div>').join('');

    return head + hero +
      '<div class="set-block flush"><div class="set-block-title">显卡设备（' + gpus.length + '）</div>' + gpuCards + '</div>' +
      '<div class="set-block"><div class="set-block-title">超分引擎（' + engines.filter(e => e.available).length + '/' + engines.length + ' 可用）</div>' +
      '<div class="gpu-engines">' + engineCards + '</div></div>' +
      '<div class="set-block"><div class="set-block-title">运行环境</div><div class="flat-card"><div class="kv gpu-kv">' + envKv + '</div></div></div>' +
      '<div class="set-desc" style="margin-top:14px">' + (isDesktop()
        ? '说明：Windows 客户端的超分由本机 Vulkan（NCNN）调用上表中「可用于超分」的显卡实时完成，图片数据仍直接读取 NAS 服务端缓存；若不可用，请检查显卡驱动是否支持 Vulkan。'
        : '说明：超分由容器内的 Vulkan（NCNN）直接调用上表中「可用于超分」的显卡完成；若不支持，请检查 NAS 是否在 BIOS 中启用核显、容器是否挂载 /dev/dri 以及 mesa-vulkan-drivers 驱动是否正常。') + '</div>';
  }
  function fmtUptime(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '-';
    const d = Math.floor(n / 86400), h = Math.floor((n % 86400) / 3600), m = Math.floor((n % 3600) / 60);
    if (d > 0) return d + ' 天 ' + h + ' 小时';
    if (h > 0) return h + ' 小时 ' + m + ' 分钟';
    return Math.max(1, m) + ' 分钟';
  }
  function readerSummary() {
    const def = { mode: 'strip', widthPct: 100, gap: 4, bg: 'auto', hand: 'right', showPage: true };
    let c = {};
    try { c = JSON.parse(localStorage.getItem('breeze.reader') || '{}') || {}; } catch (_) { c = {}; }
    const r = Object.assign({}, def, c);
    if (r.mode === 'page') r.mode = 'ltr';
    const modes = { strip: '连续条漫', ltr: '单页从左到右', rtl: '单页从右到左' };
    const bgs = { auto: '自动', black: '纯黑', white: '浅色', grey: '灰色' };
    const w = Number(r.widthPct); const g = Number(r.gap);
    return '当前默认：' + (modes[r.mode] || modes.strip) + ' · 图片宽度 ' + (Number.isFinite(w) ? Math.round(w) : 100) + '% · 页间距 ' +
      (Number.isFinite(g) ? Math.round(g) : 4) + 'px · 背景 ' + (bgs[r.bg] || '自动') + '。可在阅读界面底部工具条「阅读设置」中调整。';
  }
  function setHead(title, desc) {
    return '<div class="set-head"><h3>' + esc(title) + '</h3><p>' + esc(desc) + '</p></div>';
  }

  V.settings = async function () {
    const b = B();
    const kv = (k, v) => '<div class="k">' + esc(k) + '</div><div class="v">' +
      esc(v == null || v === '' ? '-' : v) + '</div>';
    let health = null, net = null, stats = null, sync = null, cols = null;
    let cacheStats = null;
    const UP = window.BREEZE_UPSCALE;
    let system = null;
    if (UP) {
      try { await UP.load(); } catch (_) {}
      try { system = await UP.systemInfo(); } catch (_) { system = null; }
    }
    try { cacheStats = window.BREEZE_CACHE ? await window.BREEZE_CACHE.stats() : null; } catch (_) {}
    const cc = (window.BREEZE_CACHE && window.BREEZE_CACHE.cfg()) || {};
    try { health = await A.health(); } catch (_) {}
    try { net = await A.runtimeNetwork(); } catch (_) {}
    net = (net && net.network) || net || {};
    try { stats = await A.storageStats(); } catch (_) {}
    try { sync = await A.syncStatus(); } catch (_) {}
    try { cols = await A.collectionsMeta(); } catch (_) {}
    net = net || {};
    health = health || {};
    const s = sync && sync.status ? sync.status : {};
    const tp = (b.themePref && b.themePref()) || 'light';
    const themeOpt = (id, label, desc) =>
      '<button class="theme-opt' + (tp === id ? ' active' : '') + '" data-v="set-theme" data-theme="' + id + '" title="' + esc(desc) + '">' +
      '<span class="theme-swatch ' + id + '"></span>' + esc(label) + '</button>';
    const healthDetail = Object.keys(health).length
      ? Object.keys(health).map(k => kv(k, typeof health[k] === 'object' ? JSON.stringify(health[k]) : health[k])).join('')
      : kv('-', '无法获取');

    const sections = {};

    /* ---------- 通用 ---------- */
    const ac = (b.accentPref && b.accentPref()) || 'green';
    const accentList = (b.accents && b.accents.length) ? b.accents : [{ id: 'green', name: '绿色', color: '#10b981' }];
    const curAccent = accentList.find(a => a.id === ac) || accentList[0];
    const accentPicker = accentList.map(a =>
      '<button class="accent-opt' + (ac === a.id ? ' active' : '') + '" data-v="set-accent" data-accent="' + esc(a.id) +
      '" title="' + esc(a.name) + (a.id === 'green' ? '（默认）' : '') + '" aria-label="' + esc(a.name) + '" aria-pressed="' + (ac === a.id ? 'true' : 'false') +
      '" style="--sw:' + esc(a.color) + '"><span class="accent-dot"></span></button>').join('');
    sections.general = setHead('通用', '外观与界面显示设置，修改后立即生效并保存在当前浏览器。') +
      '<div class="set-block flush"><div class="set-row"><div><div class="set-label">主题外观</div>' +
      '<div class="set-desc">选择界面配色方案，默认「浅白」；设置仅保存在当前浏览器。</div></div>' +
      '<div class="theme-picker">' +
        themeOpt('light', '浅白', '浅色界面（默认）') +
        themeOpt('dark', '深色', '暗色界面') +
        themeOpt('system', '跟随系统', '跟随系统深浅色自动切换') +
      '</div></div>' +
      '<div class="set-row accent-row"><div><div class="set-label">主题色</div>' +
      '<div class="set-desc">按钮、选中项、标签、进度条等强调色，默认绿色（当前：' + esc(curAccent.name) + '）。点击色块即时生效并保存在当前浏览器。</div></div>' +
      '<div class="accent-picker" role="group" aria-label="主题色">' + accentPicker + '</div></div></div>' +
      '<div class="set-block"><div class="set-row"><div><div class="set-label">阅读器偏好</div>' +
      '<div class="set-desc">' + esc(readerSummary()) + '</div></div>' +
      '<button class="btn sm" data-v="set-reader-reset">恢复默认阅读设置</button></div></div>';

    /* ---------- 服务与网络 ---------- */
    sections.network = setHead('服务与网络', '查看服务端运行状态，配置插件请求、图片代理与下载任务使用的网络通道。') +
      '<div class="set-block flush"><div class="set-block-title">服务端状态</div><div class="kv">' +
        kv('服务地址', location.host) +
        kv('运行状态', health.status || (Object.keys(health).length ? '-' : '无法获取')) +
        kv('服务版本', health.version) +
        kv('已运行', fmtUptime(health.uptimeSecs)) +
      '</div></div>' +
      '<div class="set-block"><div class="set-block-title">网络与代理（服务端持久化）</div>' +
      '<div class="row">' +
      '<input class="plugin-select" style="flex:1;min-width:220px" id="netProxy" placeholder="http://host:port" value="' + esc(net.proxy || '') + '">' +
      '<input class="plugin-select" id="netSocks" placeholder="socks5 代理" value="' + esc(net.socks5Proxy || '') + '">' +
      '</div><div class="row" style="margin-top:10px">' +
      '<label class="chip"><input type="checkbox" id="netDoh"' + (net.dohEnabled ? ' checked' : '') + '> DoH</label>' +
      '<label class="chip"><input type="checkbox" id="netTls"' + (net.tlsVerify ? ' checked' : '') + '> 校验证书</label>' +
      '<label class="chip"><input type="checkbox" id="netPrivate"' + (net.allowPrivateNetwork ? ' checked' : '') + '> 允许内网</label>' +
      '<button class="btn primary sm" data-v="set-net">保存网络设置</button></div>' +
      '<div class="set-desc">代理、DoH 与证书校验对插件请求、图片代理与下载任务生效。<b>代理留空时跟随服务端容器的系统代理</b>（安装向导里可指定 HTTP_PROXY 环境变量）；也可在此显式填写 http / socks5 地址即时生效，重启后保留。图源 CDN 访问不畅时优先检查这里。</div></div>' +
      '<details class="set-more"><summary>查看服务端完整健康状态</summary><div class="kv">' + healthDetail + '</div></details>';

    /* ---------- 存储与缓存 ---------- */
    sections.storage = setHead('存储与缓存', isDesktop()
      ? '查看磁盘占用。Windows 客户端的首页 / 书架 / 漫画墙数据直接读取 NAS 服务端缓存，本机不再缓存一份列表数据。'
      : '查看磁盘占用，管理首页缓存的有效期、容量上限与垃圾清理策略。') +
      '<div class="set-block flush"><div class="set-block-title">当前占用</div><div class="kv">' +
        kv('网页缓存占用', isDesktop() ? '桌面端未启用（直读 NAS 服务端缓存）'
          : (cacheStats ? b.fmtBytes(cacheStats.bytes) + ' / ' + b.fmtBytes(cacheStats.limitBytes) + '（' + cacheStats.count + ' 条）' : '不可用')) +
        kv('服务端缓存占用', b.fmtBytes(stats && stats.cacheBytes)) +
        kv('下载资产', b.fmtBytes(stats && stats.downloadsBytes)) +
        kv('数据库', b.fmtBytes(stats && stats.databaseBytes)) +
        kv('合计占用', b.fmtBytes(stats && stats.totalBytes)) +
      '</div></div>' +
      '<div class="set-block"><div class="set-block-title">首页缓存与垃圾清理</div>' +
      '<div class="row">' +
      '<div class="field" style="flex:1;min-width:150px"><label>网页缓存上限（MB）</label>' +
        '<input type="number" id="cacheLimit" min="16" max="8192" value="' + esc(cc.limitMB || 256) + '"></div>' +
      '<div class="field" style="flex:1;min-width:150px"><label>缓存有效期（小时）</label>' +
        '<input type="number" id="cacheTtl" min="0.1" max="720" step="0.5" value="' + esc(cc.ttlHours || 12) + '"></div>' +
      '<div class="field" style="flex:1;min-width:150px"><label>服务端缓存上限（MB）</label>' +
        '<input type="number" id="cacheServerLimit" min="16" max="8192" value="' + esc(cc.serverLimitMB || 512) + '"></div>' +
      '</div>' +
      '<div class="row" style="margin-top:4px">' +
      '<label class="chip"><input type="checkbox" id="cacheEnabled"' + (cc.enabled !== false ? ' checked' : '') + '> 启用首页缓存</label>' +
      '<label class="chip"><input type="checkbox" id="cacheAuto"' + (cc.autoClean !== false ? ' checked' : '') + '> 自动垃圾清理</label>' +
      '<button class="btn primary sm" data-v="set-cache-save">保存缓存设置</button>' +
      '<button class="btn sm" data-v="set-cache-clear">清空网页缓存</button>' +
      '<button class="btn sm" data-v="set-clear-cache">清理服务端缓存</button>' +
      '</div>' +
      '<div class="set-desc">过期条目自动删除，超出上限按最久未使用（LRU）淘汰；服务端缓存超限时自动清理，不会触碰下载文件与数据库。' +
      (isDesktop() ? ' Windows 客户端不写入本机网页缓存，以下缓存设置仅影响 NAS 服务端与其他网页端。' : '') +
      '</div>' +
      '</div>';

    /* ---------- 同步与备份 ---------- */
    sections.sync = setHead('同步与备份', '配置云同步，并导出 / 导入书架、收藏、设置与插件配置。') +
      '<div class="set-block flush"><div class="set-block-title">云同步</div>' +
      '<div class="kv">' +
        kv('状态', s.running ? '运行中' : (s.lastStatus || '-')) +
        kv('服务', s.service || '未配置') +
        kv('自动同步', s.autoSync ? '开启（每 ' + (s.intervalSeconds || 600) + ' 秒）' : '关闭') +
      '</div><div class="row" style="margin-top:12px">' +
      '<button class="btn sm" data-v="set-sync">立即同步</button>' +
      '<button class="btn sm" data-v="set-sync-test">测试连接</button></div></div>' +
      '<div class="set-block"><div class="set-block-title">数据备份</div><div class="row">' +
      '<a class="btn sm" href="' + esc(A.backupExportUrl(false)) + '" download>导出（不含下载）</a>' +
      '<a class="btn sm" href="' + esc(A.backupExportUrl(true)) + '" download>导出完整备份</a>' +
      '<button class="btn sm" data-v="set-import">导入备份</button></div>' +
      '<div class="set-desc">导出包含收藏、书架、设置与插件配置；完整备份会额外包含已下载的漫画文件。</div></div>' +
      '<div class="set-block"><div class="set-block-title">初始化</div>' +
      '<div class="row"><button class="btn sm danger-solid" data-v="set-reset">' + b.icon('warn') + '初始化程序</button>' +
      '<span style="color:var(--text-3);font-size:12px">将程序恢复到最初状态，清空数据（不可恢复）</span></div>' +
      '<div class="set-desc">清空浏览器端全部设置与缓存、服务端收藏 / 历史 / 书架记录、下载任务与全部已下载漫画文件、超分任务与历史，并恢复默认账号 admin / admin。已安装插件会保留。执行前请先导出完整备份。</div></div>';

    /* ---------- 图片增强（对接 NAS 核显超分服务） / 显卡支持情况 ---------- */
    sections.upscale = upscaleSectionHtml(UP, system);
    sections.gpu = gpuSectionHtml(system);

    /* ---------- 安全 ---------- */
    const AU = window.BREEZE_AUTH;
    const rec = AU ? AU.record() : { user: 'admin', defaultPwd: true, updatedAt: 0 };
    const autoOn = AU ? AU.autoPref() : false;
    sections.security = setHead('安全', '管理网页端登录账号与密码。账号信息保存在当前浏览器，清除浏览器站点数据会恢复默认账号 admin / admin。') +
      '<div class="set-block flush"><div class="set-block-title">当前账号</div><div class="kv">' +
        kv('登录账号', rec.user) +
        kv('密码状态', rec.defaultPwd ? '默认密码（admin）· 建议立即修改' : '已修改' + (rec.updatedAt ? '（' + b.fmtTime(rec.updatedAt) + '）' : '')) +
        kv('自动登录', autoOn ? '开启（下次打开自动进入）' : '关闭（每次打开需登录）') +
        kv('当前状态', '已登录') +
      '</div><div class="row" style="margin-top:14px">' +
        '<button class="btn sm danger" data-v="set-logout">退出登录</button>' +
        '<span class="set-desc" style="margin:0">退出后回到登录界面，需要重新输入账号密码。</span>' +
      '</div></div>' +
      '<div class="set-block"><div class="set-block-title">修改密码</div>' +
        '<div class="sec-grid">' +
          '<div class="field"><label for="secCur">当前密码</label><input type="password" id="secCur" placeholder="请输入当前密码" autocomplete="current-password"></div>' +
          '<div class="field"><label for="secNew">新密码</label><input type="password" id="secNew" placeholder="至少 4 位" autocomplete="new-password"></div>' +
          '<div class="field"><label for="secNew2">确认新密码</label><input type="password" id="secNew2" placeholder="再次输入新密码" autocomplete="new-password"></div>' +
        '</div>' +
        '<div class="row" style="margin-top:2px">' +
          '<button class="btn primary sm" data-v="set-pwd-save">保存新密码</button>' +
          '<span class="set-desc" style="margin:0">修改成功后，其他已登录的浏览器需使用新密码重新登录。</span>' +
        '</div></div>' +
      '<div class="set-block"><div class="set-block-title">登录说明</div><div class="sec-notes">' +
        '<div>· 默认账号 <b>admin</b>，默认密码 <b>admin</b>；首次使用后请尽快在「修改密码」中更换。</div>' +
        '<div>· 登录页勾选「自动登录」后，下次打开页面自动进入，无需再次输入密码；取消勾选则仅在当前标签页会话内保持登录。</div>' +
        '<div>· 若忘记密码：在「设置 → 通用 → 初始化程序」可恢复默认账号 admin / admin（会同时清空全部数据，建议先导出备份）；凭据保存在 NAS 服务端，清除浏览器数据不会重置密码。</div>' +
        '<div>· 登录由 breeze-server 统一鉴权：网页入口 18083 与 API 端口 18081 均需登录后访问，插件、图片代理、WebSocket 与下载任务同受保护；请勿将服务直接暴露到公网。</div>' +
      '</div></div>';

    /* ---------- 关于（含 GitHub 项目地址与版本更新） ---------- */
    const U = window.BREEZE_UPDATE;
    const u = U ? U.state() : {};
    const silentOn = U ? U.silentEnabled() : true;
    const uTime = u.checkedAt ? b.fmtTime(u.checkedAt) : '尚未检查';
    const uStatus = (!u.ok && u.error) ? '检查失败（' + u.error + '）'
      : u.noRelease ? '暂无正式发布版本'
      : u.hasUpdate ? '发现新版本 ' + u.latest
      : (u.latest ? '已是最新版本 ' + u.latest : '等待检查');
    const uPub = u.publishedAt ? (function () { try { return b.fmtTime(new Date(u.publishedAt).getTime()); } catch (_) { return ''; } })() : '';
    const updCard = (u.ok && u.hasUpdate && U)
      ? '<div class="app-upd-card">' +
          '<div class="app-upd-ico">' + b.icon('download') + '</div>' +
          '<div class="app-upd-main">' +
            '<div class="app-upd-title">发现新版本 ' + esc(u.latest) + '</div>' +
            '<div class="app-upd-sub">当前版本 v' + esc(U.APP_VERSION) + (uPub ? ' · 发布于 ' + esc(uPub) : '') + '</div>' +
            (u.notes ? '<div class="app-upd-notes">' + esc(u.notes) + '</div>' : '') +
          '</div>' +
          '<a class="btn primary sm" href="' + esc(u.url || U.RELEASES_URL) + '" target="_blank" rel="noopener">前往更新</a>' +
        '</div>'
      : '';
    const updRows = srRowHtml('refresh', '静默检查更新',
      '开启后每次打开页面在后台自动检查 GitHub 项目是否发布新版本，不弹提示、不影响使用；关闭后仍可点「立即检查」手动查询',
      '<button class="switch' + (silentOn ? ' on' : '') + '" role="switch" aria-checked="' + (silentOn ? 'true' : 'false') +
      '" aria-label="静默检查更新" data-v="set-update-silent" data-on="' + (silentOn ? '1' : '0') + '"><i></i></button>') +
      srRowHtml('info', '检查状态',
        '当前版本 v' + esc(U ? U.APP_VERSION : '-') + ' · ' + uStatus + ' · 上次检查 ' + uTime,
        '<button class="btn sm" data-v="set-update-check">立即检查</button>');
    sections.about = setHead('关于', 'Breeze Web 是 Breeze 漫画阅读器的网页端：复用官方 Rust 服务端（breeze-server）的插件运行时、图片代理、下载队列、同步与备份能力，界面偏好保存在当前浏览器。') +
      '<div class="set-block flush"><div class="set-block-title">服务信息</div><div class="kv">' +
        kv('服务名称', 'Breeze Web') +
        kv('服务版本', health.version) +
        kv('服务地址', location.host) +
        kv('已运行', fmtUptime(health.uptimeSecs)) +
        kv('数据目录', health.dataDir) +
        kv('下载目录', health.downloadsRoot) +
        kv('GitHub 项目', U ? U.REPO_URL : '-') +
      '</div>' +
      '<div class="row" style="margin-top:14px">' +
      '<a class="btn sm" href="' + esc(U ? U.REPO_URL : '#') + '" target="_blank" rel="noopener">GitHub 项目主页</a>' +
      '<a class="btn sm" href="https://github.com/breeze-project-org/Breeze-plugin-list" target="_blank" rel="noopener">官方插件目录</a>' +
      '</div></div>' +
      '<div class="set-block"><div class="set-block-title">版本更新</div>' +
        updCard +
        '<div class="sr-card">' + updRows + '</div>' +
        '<div class="set-desc" style="margin-top:10px">更新由你自行决定：发现新版本后点「前往更新」打开 GitHub 发布页下载，程序不会自动替换文件或重启服务。</div>' +
      '</div>' +
      '<details class="set-more"><summary>高级信息 · 数据表结构</summary>' +
      '<div style="color:var(--text-3);font-size:12px;margin-top:8px;word-break:break-all">' +
      esc(JSON.stringify(cols || A.collections).slice(0, 1200)) + '</div></details>';

    const cur = SET_TABS.some(t => t.id === V._setTab) ? V._setTab : 'general';
    V._setSections = sections;
    const nav = SET_TABS.map(t => '<button class="set-nav-item' + (t.id === cur ? ' active' : '') + '" data-v="set-tab" data-tab="' + t.id + '">' +
      b.icon(t.icon) + '<span class="n">' + t.label + '</span></button>').join('');
    if (U && U.refreshNav) setTimeout(() => U.refreshNav(), 0);
    return '<div class="settings-page">' +
      '<aside class="set-nav">' +
        '<div class="set-nav-head"><div class="set-nav-title">设置</div><div class="set-nav-sub">' + esc(location.host) + '</div></div>' +
        '<div class="set-nav-list">' + nav + '</div>' +
        '<div class="set-nav-foot">Breeze Web' + (health.version ? ' · v' + esc(health.version) : '') + '</div>' +
      '</aside>' +
      '<section class="set-main" id="setMain">' + sections[cur] + '</section>' +
    '</div>';
  };

  /* ---------------- 初始化：清空所有应用数据，恢复到最初状态 ---------------- */
  async function resetAllData() {
    const b = B();
    b.toast('正在初始化，请勿关闭页面…');
    const step = async (label, fn) => { try { await fn(); } catch (_) { /* 单步失败不影响后续清理 */ } };

    // 1. 超分服务：恢复默认配置，清空任务 / 历史 / 版本记录
    await step('upscale', () => fetch('/upscale/reset', { method: 'POST' }));
    // 2. 服务端缓存与下载任务
    await step('cache', () => A.clearCache());
    await step('tasks', async () => {
      const r = await A.tasks();
      for (const t of ((r && r.items) || [])) {
        try { await A.removeTask(t.key || t.id); } catch (_) {}
      }
    });
    // 3. 已下载漫画（含超分替换后的图片文件）
    await step('downloads', async () => {
      const r = await A.downloadedComics(1000, 0);
      for (const c of ((r && r.items) || [])) {
        try { await A.deleteDownloaded(c.source, c.comicId); } catch (_) {}
      }
    });
    // 4. 服务端用户数据表：收藏 / 历史 / 书架 / 阅读记录 / 设置等
    for (const col of (A.collections || [])) {
      await step('collection:' + col, async () => {
        const r = await A.list(col, { limit: 1000 });
        for (const it of ((r && r.items) || [])) {
          const key = it.id != null ? it.id : (it.key != null ? it.key : it.uuid);
          if (key != null) { try { await A.del(col, key); } catch (_) {} }
        }
      });
    }
    // 5. 浏览器端：IndexedDB 缓存、所有本地存储（登录凭据 / 主题 / 主题色 / 阅读偏好 / 插件目录 / 每周检查基线等）
    await step('web-cache', () => window.BREEZE_CACHE && window.BREEZE_CACHE.clear());
    // 5.1 服务端权威凭据恢复默认 admin/admin，并让所有会话失效
    await step('auth', () => {
      const AU = window.BREEZE_AUTH;
      return fetch('/api/v1/auth/reset', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Authorization': 'Bearer ' + ((AU && AU.token && AU.token()) || '') }
      });
    });
    try { localStorage.clear(); sessionStorage.clear(); } catch (_) {}
    // 6. 回到最初的登录页
    try { location.replace(location.pathname); } catch (_) { location.reload(); }
  }

  /* ==================== 动作分发（扩展） ==================== */
  const baseOnAction = V.onAction;
  V.onAction = async function (name, ds, el) {
    const dlActions = [
      'dl-new', 'dl-refresh', 'dl-clear-cache', 'dl-tab', 'dl-cancel', 'dl-retry', 'dl-remove',
      'dl-create', 'dl-export', 'dl-del', 'dl-local', 'dl-local-chapter',
      'wall-open', 'wall-chapters', 'wall-refresh', 'wall-go-downloads', 'wall-upscale', 'wall-del',
      'up-dlg-submit',
      'up-toggle', 'up-cancel', 'up-retry', 'up-remove', 'up-clear',
      'shelf-tab', 'shelf-del',
      'pl-install', 'pl-refresh', 'pl-toggle', 'pl-config', 'pl-update', 'pl-del',
      'pl-inspect', 'pl-do-install', 'pl-save-cfg', 'pl-tab', 'pl-filter', 'pl-ins-filter', 'pl-catalog-refresh', 'pl-install-catalog',
      'pl-upload-pick', 'pl-upload-inspect', 'pl-upload-install',
      'pl-weekly-check', 'pl-weekly-focus',
      'set-net', 'set-clear-cache', 'set-sync', 'set-sync-test', 'set-import', 'set-do-import',
      'set-cache-save', 'set-cache-clear', 'set-theme', 'set-accent', 'set-tab', 'set-reader-reset',
      'set-pwd-save', 'set-logout', 'set-gpu-refresh', 'set-reset',
      'set-update-silent', 'set-update-check',
      'sr-toggle'
    ];
    if (!dlActions.includes(name)) return baseOnAction(name, ds, el);
    const b = B();
    try {
      switch (name) {
        case 'dl-tab': {
          const id = ds.tab;
          const secs = V._dlSections || {};
          if (!secs[id]) break;
          V._dlTab = id;
          document.querySelectorAll('.dl-nav-item').forEach(x => x.classList.toggle('active', x.dataset.tab === id));
          const main = document.getElementById('dlMain');
          if (main) {
            main.innerHTML = secs[id];
            main.scrollTop = 0;
            main.classList.remove('set-anim'); void main.offsetWidth; main.classList.add('set-anim');
            V.bindView(main);
            main.querySelectorAll('[data-action="comic"]').forEach(btn => btn.onclick = () => {
              const p = { comicId: btn.dataset.id, source: btn.dataset.source || S().plugin?.uuid, extern: b.parseJ(btn.dataset.extern) };
              if (btn.dataset.local === '1') p.local = true;
              b.setView('detail', p);
            });
          }
          break;
        }
        case 'dl-new': openNewTaskModal(); break;
        case 'dl-refresh': await refreshDownloadsView(); break;
        case 'dl-clear-cache': {
          const r = await A.clearCache();
          b.toast('已清理 ' + b.fmtBytes(r && r.clearedBytes));
          await refreshDownloadsView(); break;
        }
        case 'dl-cancel': await A.cancelTask(ds.key); await V.refreshTasks(); b.toast('已请求取消'); break;
        case 'dl-retry': await A.retryTask(ds.key); await V.refreshTasks(); b.toast('已重新入队'); break;
        case 'dl-remove': await A.removeTask(ds.key); await refreshDownloadsView(); break;
        case 'dl-create': {
          const source = document.getElementById('dlSource').value;
          const comicId = document.getElementById('dlComicId').value.trim();
          const title = document.getElementById('dlTitle').value.trim();
          const chapters = document.getElementById('dlChapters').value.split(',').map(s => s.trim()).filter(Boolean);
          if (!comicId) return b.toast('请填写漫画 ID', true);
          await A.createTask({ source, comicId, title: title || undefined, chapters });
          document.querySelectorAll('.modal-mask').forEach(e => e.remove());
          await refreshDownloadsView();
          b.toast('任务已加入队列');
          break;
        }
        case 'dl-export': {
          const url = A.exportUrl(ds.source, ds.id, ds.format);
          b.toast('正在生成 ' + ds.format.toUpperCase() + ' …');
          window.location.href = url;
          break;
        }
        case 'dl-del': {
          const ok = await b.confirm({
            title: '删除已下载漫画',
            message: '确定删除《' + (ds.title || ds.id) + '》的本地下载吗？已下载的图片文件会被一并删除，且无法恢复。',
            okText: '删除'
          });
          if (!ok) break;
          if (window.BREEZE_UPSCALE) { try { await window.BREEZE_UPSCALE.forget(ds.source, ds.id); } catch (_) {} }
          await A.deleteDownloaded(ds.source, ds.id); forgetLocalComic(ds.source, ds.id);
          await refreshDownloadsView(); b.toast('已删除'); break;
        }
        case 'dl-local': await openLocalComic(ds.source, ds.id); break;
        case 'dl-local-chapter': await openLocalChapter(ds.source, ds.id, ds.chapter, V._localChapters); break;
        case 'wall-open': b.setView('detail', { comicId: ds.id, source: ds.source, local: true }); break;
        case 'wall-upscale': {
          // 每本漫画的「超分」按钮：弹窗选择全章节 / 第几话到第几话 / 第几页到第几页，不自动超分
          await V.openUpscaleDialog(ds.source, ds.id, ds.title || '');
          break;
        }
        case 'up-dlg-submit': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          const r = V.upDlgRead();
          if (!r) return b.toast('超分范围已失效，请重新打开', true);
          if (r.count <= 0) return b.toast('所选范围内的图片均已超分', true);
          if (el) el.disabled = true;
          try {
            const res = await up.enqueue(ds.source, ds.id, ds.title || '', r.opts);
            document.querySelectorAll('.modal-mask').forEach(e => e.remove());
            if (res && res.existing) b.toast('该漫画已有超分任务正在进行，可在「任务」页查看进度');
            else b.toast('已加入超分队列：' + r.label + (r.pageLabel ? ' · ' + r.pageLabel : '') + '（约 ' + r.count + ' 页）');
          } catch (e) {
            const msg = (e && e.message) || String(e);
            b.toast(msg, true);
            if (el) el.disabled = false;
            break;
          }
          if (S().view === 'wall') await V.refreshWall();
          else if (S().view === 'detail' && S().params && S().params.local) await b.render();
          break;
        }
        case 'wall-del': {
          const ok = await b.confirm({
            title: '删除已下载漫画',
            message: '确定删除《' + (ds.title || ds.id) + '》的本地下载吗？已下载的图片文件（包括超分替换后的图片）与超分记录会一并删除，且无法恢复。',
            okText: '删除'
          });
          if (!ok) break;
          if (window.BREEZE_UPSCALE) { try { await window.BREEZE_UPSCALE.forget(ds.source, ds.id); } catch (_) {} }
          await A.deleteDownloaded(ds.source, ds.id);
          forgetLocalComic(ds.source, ds.id);
          await V.refreshWall();
          b.toast('已删除');
          break;
        }
        case 'up-toggle': {
          const id = ds.id;
          const open = !(V._upOpen && V._upOpen[id]);
          V._upOpen = V._upOpen || {};
          V._upOpen[id] = open;
          const card = document.querySelector('[data-up-job="' + String(id).replace(/"/g, '') + '"]');
          if (card) {
            const btn = card.querySelector('[data-v="up-toggle"]');
            if (btn) { btn.classList.toggle('open', open); btn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
            const box = card.querySelector('.up-chapters');
            if (box) { box.hidden = !open; box.classList.toggle('open', open); }
            const hint = card.querySelector('.utask-hint');
            if (hint) hint.textContent = open ? '点击漫画标题可收起章节进度' : '点击漫画标题展开章节进度';
          }
          break;
        }
        case 'up-cancel': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          await up.cancel(ds.id);
          b.toast('已请求取消，当前页处理完成后停止');
          V.refreshUpscale();
          break;
        }
        case 'up-retry': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          await up.retry(ds.id);
          b.toast('已重新加入超分队列');
          V.refreshUpscale();
          break;
        }
        case 'up-remove': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          const job = ((up.state && up.state.jobs) || []).find(j => j.id === ds.id);
          if (job && (job.status === 'queued' || job.status === 'running')) {
            const ok = await b.confirm({
              title: '移除超分任务',
              message: '该任务仍在进行中，移除会取消超分；已完成并替换的章节不受影响。确定移除吗？',
              okText: '移除'
            });
            if (!ok) break;
          }
          await up.remove(ds.id);
          if (V._upOpen) delete V._upOpen[ds.id];
          b.toast('已移除超分任务');
          V.refreshUpscale();
          break;
        }
        case 'up-clear': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          const r = await up.clearFinished();
          b.toast('已清除 ' + ((r && r.removed) || 0) + ' 个已结束的超分任务');
          V.refreshUpscale();
          break;
        }
        case 'wall-chapters': await openLocalComic(ds.source, ds.id); break;
        case 'wall-refresh': await b.render(); break;
        case 'wall-go-downloads': b.setView('downloads', {}); break;
        case 'shelf-tab': V._shelfTab = ds.tab; await b.render(); break;
        case 'shelf-del': {
          const tabName = (SHELF_TABS.find(t => t[0] === (V._shelfTab || 'favorites')) || [])[1] || '书架';
          const ok = await b.confirm({
            title: '从' + tabName + '移除',
            message: '确定将《' + (ds.title || ds.key || '该漫画') + '》从' + tabName + '中移除吗？',
            okText: '移除'
          });
          if (!ok) break;
          await A.del(V._shelfTab || 'favorites', ds.key); await b.render(); b.toast('已移除'); break;
        }
        case 'pl-install': openInstallModal(); break;
        case 'pl-upload-pick': {
          const inp = document.getElementById('plUploadFile');
          if (inp) inp.click();
          break;
        }
        case 'pl-upload-inspect': {
          const script = V._uploadScript || '';
          if (!script.trim()) return b.toast('请先选择插件脚本文件', true);
          const r = await A.inspectPlugin(script);
          const info = (r && r.info) || {};
          if (!info.uuid) throw new Error('插件脚本未提供 uuid（getInfo 未返回有效信息）');
          V._uploadInfo = info;
          const box = document.getElementById('plUploadInfo');
          if (box) box.innerHTML = '<div class="pl-up-file">' + b.icon('check-circle') +
            '<span class="pl-up-name">' + esc(info.name || V._uploadName || '插件') + '</span>' +
            '<span class="badge done">解析成功</span></div>' +
            '<div class="pl-up-meta">UUID：' + esc(info.uuid) + '</div>' +
            '<div class="pl-up-meta">版本：' + esc(info.version || '-') + '　作者：' + esc((info.creator && info.creator.name) || info.author || '-') + '</div>' +
            (info.describe ? '<div class="pl-up-meta">简介：' + esc(String(info.describe).replace(/\s+/g, ' ')) + '</div>' : '');
          b.toast('解析成功：' + (info.name || info.uuid));
          break;
        }
        case 'pl-upload-install': {
          const script = V._uploadScript || '';
          if (!script.trim()) return b.toast('请先选择插件脚本文件', true);
          let info = V._uploadInfo;
          if (!info) {
            const r = await A.inspectPlugin(script);
            info = (r && r.info) || {};
            V._uploadInfo = info;
          }
          if (!info.uuid) throw new Error('插件脚本未提供 uuid，无法安装');
          const exists = installedByUuid(info.uuid);
          if (exists) {
            const ok = await b.confirm({
              title: '覆盖插件',
              message: '已安装插件「' + (b.pluginName(exists) || info.name || info.uuid) + '」，确定用上传的脚本覆盖更新吗？已有配置会保留。',
              okText: '覆盖更新'
            });
            if (!ok) break;
          }
          b.toast('正在安装「' + (info.name || info.uuid) + '」…');
          await A.installPlugin({ uuid: info.uuid, name: info.name || info.uuid, version: info.version || '', script: script, isEnabled: true });
          V._uploadScript = ''; V._uploadInfo = null; V._uploadName = '';
          await refreshAfterPluginChange();
          _plTab = 'installed';
          await b.render();
          b.toast('插件「' + (info.name || info.uuid) + '」安装成功');
          break;
        }
        case 'pl-refresh': await b.render(); break;
        case 'pl-tab':
          _plTab = ['installed', 'store', 'upload'].includes(ds.tab) ? ds.tab : 'installed';
          await b.render(); break;
        case 'pl-filter':
          _plFilter = ds.filter || 'all';
          document.querySelectorAll('[data-v="pl-filter"]').forEach(x => x.classList.toggle('active', x.dataset.filter === _plFilter));
          applyStoreFilter();
          break;
        case 'pl-ins-filter':
          _insFilter = ds.filter || 'all';
          document.querySelectorAll('[data-v="pl-ins-filter"]').forEach(x => x.classList.toggle('active', x.dataset.filter === _insFilter));
          applyInstalledFilter();
          break;
        case 'pl-weekly-focus': {
          const uuid = ds.uuid || '';
          _plFilter = 'all';
          _plQuery = '';
          const input = document.getElementById('plSearch');
          if (input) input.value = '';
          document.querySelectorAll('[data-v="pl-filter"]').forEach(x => x.classList.toggle('active', x.dataset.filter === 'all'));
          applyStoreFilter();
          const card = document.querySelector('.pl-card[data-pl-uuid="' + String(uuid).replace(/"/g, '') + '"]');
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.remove('pl-flash');
            void card.offsetWidth;
            card.classList.add('pl-flash');
          }
          break;
        }
        case 'pl-weekly-check': {
          if (el) el.disabled = true;
          b.toast('正在检查原项目 Breeze 插件列表…');
          const w = await weeklyCheck(true);
          if (w && w.ok) {
            const n = (w.added || []).length, u = (w.updated || []).length;
            b.toast((n || u) ? ('检查完成：发现新增 ' + n + ' 款、更新 ' + u + ' 款') : '检查完成：原项目暂无新增或更新插件');
          } else {
            b.toast('检查失败：' + ((w && w.error) || '网络异常'), true);
          }
          await b.render();
          break;
        }
        case 'pl-catalog-refresh': {
          if (el) el.disabled = true;
          b.toast('正在刷新插件目录…');
          await loadCatalog(true);
          await b.render();
          b.toast((_catalog && !_catalog.error) ? '插件目录已刷新（共 ' + _catalog.items.length + ' 款）' : '在线刷新失败，继续使用内置目录', !!(_catalog && _catalog.error));
          break;
        }
        case 'pl-install-catalog': {
          const cat = catalogByUuid(ds.uuid);
          if (!cat) return b.toast('目录中没有该插件：' + ds.uuid, true);
          _plBusy = ds.uuid;
          if (el) { el.disabled = true; el.textContent = '处理中…'; }
          try {
            await installCatalogPlugin(cat);
            _plBusy = '';
            await b.render();
          } catch (e) {
            _plBusy = '';
            await b.render();
            throw e;
          }
          break;
        }
        case 'pl-toggle': {
          const on = ds.on === '1';
          await A.patchPlugin(ds.uuid, { isEnabled: on });
          await refreshAfterPluginChange();
          b.toast(on ? '插件已启用' : '插件已停用');
          await b.render();
          break;
        }
        case 'pl-config': {
          const r = await A.pluginConfig(ds.uuid);
          const html = '<div class="modal-mask" data-v="modal-close"><div class="modal" onclick="event.stopPropagation()">' +
            '<h3>插件配置 · ' + esc(ds.uuid) + '</h3><div class="field"><label>配置 JSON</label>' +
            '<textarea id="plCfg">' + esc(JSON.stringify((r && r.config) || {}, null, 2)) + '</textarea></div>' +
            '<div class="modal-foot"><button class="btn" data-v="modal-close">取消</button>' +
            '<button class="btn primary" data-v="pl-save-cfg" data-uuid="' + esc(ds.uuid) + '">保存</button></div></div></div>';
          document.body.insertAdjacentHTML('beforeend', html);
          V.bindView(document.body.lastElementChild);
          break;
        }
        case 'pl-save-cfg':
          await A.setPluginConfig(ds.uuid, JSON.parse(document.getElementById('plCfg').value || '{}'));
          document.querySelectorAll('.modal-mask').forEach(e => e.remove()); b.toast('已保存'); break;
        case 'pl-update': {
          const cat = catalogByUuid(ds.uuid);
          const inst = installedByUuid(ds.uuid);
          const nm = (inst && b.pluginName(inst)) || (cat && cat.name) || ds.uuid;
          if (!cat || (!cat.npmName && !cat.updateUrl)) return b.toast('目录中没有该插件的更新通道信息', true);
          const cur = (inst && inst.version) || '';
          if (el) { el.disabled = true; el.textContent = '检查中…'; }
          let r;
          try { r = await A.checkUpdate(cat.npmName ? { npmName: cat.npmName } : { updateUrl: cat.updateUrl }); }
          finally { if (el) { el.disabled = false; el.textContent = '检查更新'; } }
          const latest = (r && r.version) || '';
          if (!latest) return b.toast('未获取到最新版本号', true);
          if (cur && cmpVer(latest, cur) <= 0) return b.toast('「' + nm + '」已是最新版本 v' + cur);
          const ok = await b.confirm({
            title: '发现新版本',
            message: '「' + nm + '」最新版本为 v' + latest + (cur ? '（当前 v' + cur + '）' : '（当前为内置版本）') + '，是否立即更新？',
            okText: '立即更新', danger: false
          });
          if (!ok) break;
          _plBusy = ds.uuid;
          try {
            await installCatalogPlugin(Object.assign({}, cat, { version: latest }));
            _plBusy = '';
            await b.render();
          } catch (e) {
            _plBusy = '';
            await b.render();
            throw e;
          }
          break;
        }
        case 'pl-del': {
          const inst = installedByUuid(ds.uuid);
          const cat = catalogByUuid(ds.uuid);
          const nm = ds.name || (inst && b.pluginName(inst)) || (cat && cat.name) || ds.uuid;
          const ok = await b.confirm({
            title: '卸载插件',
            message: '确定卸载「' + nm + '」吗？插件脚本会被移除并释放运行时；已有的书架收藏、下载文件与插件配置不受影响。',
            okText: '卸载'
          });
          if (!ok) break;
          await A.deletePlugin(ds.uuid);
          await refreshAfterPluginChange();
          b.toast('已卸载「' + nm + '」');
          await b.render();
          break;
        }
        case 'pl-inspect': {
          const script = await getInstallScript();
          const r = await A.inspectPlugin(script);
          const info = (r && r.info) || {};
          const box = document.getElementById('plInspect');
          if (box) box.textContent = 'uuid=' + (info.uuid || '?') + ' name=' + (info.name || '?') + ' version=' + (info.version || '?');
          V._inspect = info;
          break;
        }
        case 'pl-do-install': {
          const script = await getInstallScript();
          const info = V._inspect || {};
          const uuid = info.uuid;
          if (!uuid) return b.toast('请先点「解析信息」获取插件 uuid', true);
          await A.installPlugin({ uuid, name: info.name, version: info.version, script });
          document.querySelectorAll('.modal-mask').forEach(e => e.remove());
          await refreshAfterPluginChange();
          await b.render();
          b.toast('插件已安装');
          break;
        }
        case 'set-net': {
          await A.setRuntimeNetwork({
            proxy: document.getElementById('netProxy').value,
            socks5Proxy: document.getElementById('netSocks').value,
            dohEnabled: document.getElementById('netDoh').checked,
            tlsVerify: document.getElementById('netTls').checked,
            allowPrivateNetwork: document.getElementById('netPrivate').checked
          });
          b.toast('网络配置已保存'); break;
        }
        case 'set-clear-cache': {
          const r = await A.clearCache(); b.toast('已清理 ' + b.fmtBytes(r && r.clearedBytes)); await b.render(); break;
        }
        case 'set-cache-save': {
          const num = (id, d) => { const v = Number((document.getElementById(id) || {}).value); return Number.isFinite(v) && v > 0 ? v : d; };
          b.cacheSet({
            limitMB: Math.min(8192, Math.max(16, num('cacheLimit', 256))),
            ttlHours: Math.min(720, Math.max(0.1, num('cacheTtl', 12))),
            serverLimitMB: Math.min(8192, Math.max(16, num('cacheServerLimit', 512))),
            enabled: (document.getElementById('cacheEnabled') || {}).checked !== false,
            autoClean: (document.getElementById('cacheAuto') || {}).checked !== false
          });
          window.dispatchEvent(new Event('breeze:cache-settings'));
          b.toast('缓存设置已保存'); await b.render(); break;
        }
        case 'set-theme': {
          const t = ds.theme || 'light';
          if (b.setTheme) b.setTheme(t);
          document.querySelectorAll('[data-v="set-theme"]').forEach(x => x.classList.toggle('active', x.dataset.theme === t));
          b.toast('主题已切换为' + ({ light: '浅白', dark: '深色', system: '跟随系统' }[t] || '浅白'));
          break;
        }
        case 'set-accent': {
          const a = (b.setAccent && b.setAccent(ds.accent)) || null;
          if (!a) break;
          document.querySelectorAll('[data-v="set-accent"]').forEach(x => {
            const on = x.dataset.accent === a.id;
            x.classList.toggle('active', on);
            x.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
          const desc = document.querySelector('.accent-row .set-desc');
          if (desc) desc.textContent = '按钮、选中项、标签、进度条等强调色，默认绿色（当前：' + a.name + '）。点击色块即时生效并保存在当前浏览器。';
          b.toast('主题色已切换为' + a.name + (a.id === 'green' ? '（默认）' : ''));
          break;
        }
        case 'set-cache-clear': {
          await window.BREEZE_CACHE.clear();
          b.toast('网页缓存已清空'); await b.render(); break;
        }
        case 'set-sync': case 'set-sync-test': {
          const r = await A.syncRun(name === 'set-sync-test' ? { mode: 'test' } : { mode: 'auto' });
          b.toast('同步结果：' + ((r && r.status && r.status.lastStatus) || '完成'));
          await b.render(); break;
        }
        case 'set-import': {
          const html = '<div class="modal-mask" data-v="modal-close"><div class="modal" onclick="event.stopPropagation()">' +
            '<h3>导入备份</h3><div class="field"><label>粘贴备份 JSON</label><textarea id="importJson"></textarea></div>' +
            '<div class="modal-foot"><button class="btn" data-v="modal-close">取消</button>' +
            '<button class="btn primary" data-v="set-do-import">导入</button></div></div></div>';
          document.body.insertAdjacentHTML('beforeend', html);
          V.bindView(document.body.lastElementChild);
          break;
        }
        case 'set-do-import': {
          const data = JSON.parse(document.getElementById('importJson').value);
          await A.backupImport(data, false);
          document.querySelectorAll('.modal-mask').forEach(e => e.remove());
          b.toast('备份已恢复'); await b.render(); break;
        }
        case 'set-tab': {
          const id = ds.tab;
          const secs = V._setSections || {};
          if (!secs[id]) break;
          V._setTab = id;
          document.querySelectorAll('.set-nav-item').forEach(x => x.classList.toggle('active', x.dataset.tab === id));
          const main = document.getElementById('setMain');
          if (main) {
            main.innerHTML = secs[id];
            main.classList.remove('set-anim'); void main.offsetWidth; main.classList.add('set-anim');
            V.bindView(main);
          }
          const c = document.getElementById('content'); if (c) c.scrollTop = 0;
          break;
        }
        case 'set-reader-reset': {
          try { localStorage.removeItem('breeze.reader'); localStorage.removeItem('breeze.readerRev'); } catch (_) {}
          b.toast('阅读器设置已恢复默认');
          await b.render();
          break;
        }
        case 'set-pwd-save': {
          const cur = (document.getElementById('secCur') || {}).value || '';
          const n1 = (document.getElementById('secNew') || {}).value || '';
          const n2 = (document.getElementById('secNew2') || {}).value || '';
          if (!cur) return b.toast('请输入当前密码', true);
          if (!n1) return b.toast('请输入新密码', true);
          if (n1 !== n2) return b.toast('两次输入的新密码不一致', true);
          const AU = window.BREEZE_AUTH;
          if (!AU) return b.toast('登录模块不可用', true);
          const r = await AU.changePassword(cur, n1);
          if (!r || !r.ok) return b.toast((r && r.error) || '修改失败', true);
          b.toast('密码已修改，请妥善保管新密码');
          await b.render();
          break;
        }
        case 'set-logout': {
          const ok = await b.confirm({
            title: '退出登录',
            message: '确定退出当前账号吗？退出后需要重新输入账号和密码。',
            okText: '退出登录', danger: false
          });
          if (ok && b.logout) b.logout();
          break;
        }
        case 'set-update-silent': {
          const U = window.BREEZE_UPDATE;
          if (!U) return;
          const on = ds.on !== '1';
          U.setSilent(on);
          b.toast(on ? '已开启静默检查更新' : '已关闭静默检查更新');
          await b.render();
          break;
        }
        case 'set-update-check': {
          const U = window.BREEZE_UPDATE;
          if (!U) return;
          if (el) el.disabled = true;
          try {
            const s = await U.checkNow();
            b.toast(s && s.ok
              ? (s.hasUpdate ? '发现新版本 ' + s.latest : (s.noRelease ? '暂无正式发布版本' : '已是最新版本'))
              : '检查失败：' + ((s && s.error) || '网络不可用'), !(s && s.ok));
          } finally { if (el) el.disabled = false; }
          if (U.refreshNav) U.refreshNav();
          await b.render();
          break;
        }
        case 'sr-toggle': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          const on = ds.on !== '1';
          if (el) el.disabled = true;
          try {
            await up.saveConfig({ auto: on });
            b.toast(on ? '已开启客户端阅读实时增强（漫画墙仍手动超分）' : '已关闭客户端阅读实时增强');
          } catch (e) {
            b.toast((e && e.message) || '保存失败', true);
          }
          await b.render();
          break;
        }
        case 'set-gpu-refresh': {
          const up = window.BREEZE_UPSCALE;
          if (!up) return b.toast('超分服务未加载', true);
          if (el) { el.disabled = true; const sp = el.querySelector('span'); if (sp) sp.textContent = '检测中…'; }
          const info = await up.refreshSystem();
          b.toast((info && info.supported) ? '检测完成：支持硬件超分' : '检测完成：暂不支持硬件超分', !(info && info.supported));
          await b.render();
          break;
        }
        case 'set-reset': {
          const ok = await b.confirm({
            title: '初始化程序',
            message: '确定将程序恢复到最初状态吗？将清空：浏览器端全部设置与缓存（登录密码、主题色、阅读偏好、插件目录与每周检查基线等）、服务端收藏 / 历史 / 书架记录、全部下载任务与已下载漫画文件、超分任务与历史；密码恢复为 admin / admin，已安装插件保留。此操作不可撤销，建议先导出完整备份。',
            okText: '确认初始化'
          });
          if (!ok) break;
          await resetAllData();
          break;
        }
      }
    } catch (e) { b.toast(e.message || String(e), true); }
  };

  async function getInstallScript() {
    const script = (document.getElementById('plScript') || {}).value || '';
    if (script.trim()) return script.trim();
    const url = (document.getElementById('plUrl') || {}).value || '';
    if (!url.trim()) throw new Error('请填写脚本 URL 或粘贴脚本内容');
    const r = await A.fetchUrl({ url: url.trim(), timeoutMs: 30000 });
    if (!r || !r.text) throw new Error('服务端抓取失败');
    return r.text;
  }
})();
