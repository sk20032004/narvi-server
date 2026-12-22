/* Breeze Windows 客户端内置超分服务
 * - 与 NAS 端 /upscale/* 保持相同契约，前端 upscale.js 在桌面端改连此服务；
 * - 显卡检测读取本机 Windows 硬件（WMI / nvidia-smi / vulkaninfo），不再是 NAS 核显；
 * - 开启「自动超分」后，阅读器图片经 /image 用本机显卡（Vulkan · NCNN）实时增强；
 * - 列表 / 封面 / 章节数据仍由前端直接请求 NAS，服务端缓存照常生效。
 */
'use strict';
const http = require('http');
const https = require('https');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');

const DEFAULTS = { auto: false, threshold: 'p1080', concurrency: 2, tileSize: 256, mode: 'quality', noise: 'noise1' };
const THRESHOLD_PX = { p540: 540, p720: 720, p1080: 1080, p1440: 1440, p2160: 2160 };
const NOISE_MAP = { conservative: 0, noise0: -1, noise1: 1, noise2: 2, noise3: 3 };
const ENGINES = [
  { id: 'waifu2x', name: 'waifu2x-ncnn-vulkan', bin: 'waifu2x-ncnn-vulkan.exe', model: 'waifu2x/models-cunet', modelLabel: 'models-cunet', strategy: 'efficiency', strategyLabel: '效率优先', scale: 2, desc: 'waifu2x（cunet）· 效率优先，适合快速批量放大' },
  { id: 'realcugan', name: 'realcugan-ncnn-vulkan', bin: 'realcugan-ncnn-vulkan.exe', model: 'realcugan/models-se', modelLabel: 'models-se', strategy: 'quality', strategyLabel: '质量优先', scale: 2, desc: 'Real-CUGAN（models-se）· 质量优先，线条与文字更清晰' }
];

function sha1(s) { return crypto.createHash('sha1').update(s).digest('hex'); }
function nowMs() { return Date.now(); }

/** 从文件内容嗅探扩展名与宽高（仅用于阈值判断，不做解码） */
function sniff(buf) {
  if (!buf || buf.length < 16) return { ext: 'jpg', width: 0, height: 0 };
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { ext: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { ext: 'jpg', width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return { ext: 'jpg', width: 0, height: 0 };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { ext: 'webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { ext: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { ext: 'webp', width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    return { ext: 'webp', width: 0, height: 0 };
  }
  return { ext: 'jpg', width: 0, height: 0 };
}

/** 下载原始图片（只允许 NAS 同源地址，避免被当作任意代理） */
function fetchImage(url, allowHost, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('图片地址无效')); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('仅支持 http/https 图片'));
    if (u.host !== allowHost) return reject(new Error('图片地址不在 NAS 服务范围内'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { timeout: 30000, headers: { 'User-Agent': 'BreezeDesktop/1.0', 'Accept': 'image/*,*/*' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
        res.resume();
        return resolve(fetchImage(new URL(res.headers.location, u).href, allowHost, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('原图 HTTP ' + res.statusCode)); }
      const chunks = [];
      let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > 40 * 1024 * 1024) { req.destroy(new Error('原图过大')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('原图下载超时')));
    req.on('error', reject);
  });
}

function runTool(cmd, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd[0], cmd.slice(1), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    let done = false;
    const t = setTimeout(() => { if (!done) { try { p.kill(); } catch (_) {} } }, timeoutMs || 180000);
    p.stderr && p.stderr.on('data', d => { err += String(d).slice(0, 4000); });
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); reject(e); } });
    p.on('close', code => {
      if (done) return;
      done = true; clearTimeout(t);
      code === 0 ? resolve() : reject(new Error('超分引擎退出码 ' + code + (err ? '：' + err.trim().slice(-300) : '')));
    });
  });
}

/** 本机显卡检测：WMI + nvidia-smi + vulkaninfo，结果缓存 60 秒 */
function detectHardware(force) {
  const cache = detectHardware._cache;
  if (!force && cache && nowMs() - cache.at < 60000) return Promise.resolve(cache.data);
  const exec = (cmd, args, timeout) => new Promise(resolve => {
    execFile(cmd, args, { timeout: timeout || 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (e, stdout) => resolve(e ? '' : String(stdout || '')));
  });
  const ps = () => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,AdapterRAM,PNPDeviceID,VideoProcessor | ConvertTo-Json -Compress'], 20000);
  const nv = () => exec('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], 12000);
  const vk = () => exec('vulkaninfo', ['--summary'], 20000);
  return Promise.all([ps(), nv(), vk()]).then(([psOut, nvOut, vkOut]) => {
    let wmi = [];
    try { const d = JSON.parse(psOut.trim()); wmi = Array.isArray(d) ? d : [d]; } catch (_) {}
    const physical = wmi.filter(g => g && g.Name && /^PCI\\VEN_/i.test(String(g.PNPDeviceID || '')) &&
      !/virtual|idd|mirror|display adapter/i.test(String(g.Name)));
    const nvLine = (nvOut.trim().split(/\r?\n/)[0] || '');
    const nvParts = nvLine.split(',').map(s => s.trim());
    let vulkan = { available: false, instanceVersion: '', deviceCount: 0, error: '未检测到 Vulkan 运行时' };
    if (vkOut.trim()) {
      const m = vkOut.match(/Vulkan Instance Version:\s*([^\r\n]+)/i);
      const devs = (vkOut.match(/deviceName\s*=\s*([^\r\n]+)/gi) || []).map(s => s.split('=')[1].trim());
      vulkan = { available: !!m, instanceVersion: m ? m[1].trim() : '', deviceCount: devs.length, error: m ? '' : 'vulkaninfo 未返回实例版本' };
    }
    const cpus = os.cpus() || [];
    const gpus = physical.map((g, i) => {
      const isNv = /nvidia|geforce|rtx|gtx|quadro/i.test(String(g.Name));
      const usable = vulkan.available || isNv; // NCNN Vulkan 需要 Vulkan；N 卡驱动自带
      return {
        name: g.Name,
        vendor: isNv ? 'NVIDIA' : (/amd|radeon/i.test(String(g.Name)) ? 'AMD' : (/intel/i.test(String(g.Name)) ? 'Intel' : '未知')),
        driver: g.DriverVersion || '',
        vulkanDriver: isNv && nvParts[1] ? 'NVIDIA ' + nvParts[1] : (g.DriverVersion || ''),
        vulkanApi: vulkan.instanceVersion || '',
        vulkanDevice: g.Name,
        deviceType: /intel|uhd|iris|hd graphics/i.test(String(g.Name)) ? 'INTEGRATED_GPU' : 'DISCRETE_GPU',
        integrated: /intel|uhd|iris|hd graphics/i.test(String(g.Name)),
        pciId: String(g.PNPDeviceID || '').match(/VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/i)
          ? String(g.PNPDeviceID).match(/VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/i).slice(1).join(':') : '',
        vramMB: isNv && nvParts[2] ? parseInt(nvParts[2], 10) : Math.round(Number(g.AdapterRAM || 0) / 1048576),
        usable,
        renderNode: '',
        kernelModules: ''
      };
    });
    const data = {
      ok: true, native: true, platform: 'Windows 桌面客户端（本机）',
      backend: 'Vulkan · NCNN（本机）',
      supported: gpus.some(g => g.usable),
      primaryGpu: gpus.length ? gpus[0].name : '',
      summary: gpus.length
        ? '检测到本机显卡 ' + gpus.map(g => g.name).join('、') + '，' + (vulkan.available ? 'Vulkan ' + vulkan.instanceVersion : 'Vulkan 未就绪') + '，可用于本机超分'
        : '未检测到可用的物理显卡',
      gpus,
      cpu: { model: cpus.length ? cpus[0].model : '', cores: cpus.length },
      memory: { totalMB: Math.round(os.totalmem() / 1048576), availableMB: Math.round(os.freemem() / 1048576) },
      devices: { dri: false, renderNodes: [], cards: [] },
      vulkan,
      checkedAt: nowMs()
    };
    detectHardware._cache = { at: nowMs(), data };
    return data;
  });
}

function createUpscaleService(opts) {
  const userData = opts.userData;
  const binDir = path.join(opts.assetsDir, 'bin');
  const modelDir = path.join(opts.assetsDir, 'models');
  const cacheDir = path.join(userData, 'upscale-cache');
  const tmpDir = path.join(userData, 'upscale-tmp');
  const cfgFile = path.join(userData, 'upscale-config.json');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  let config = Object.assign({}, DEFAULTS);
  try { config = Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(cfgFile, 'utf8')) || {}); } catch (_) {}
  let autoSince = 0;
  try { autoSince = Number(JSON.parse(fs.readFileSync(path.join(userData, 'upscale-state.json'), 'utf8')).autoSince || 0); } catch (_) {}
  const pending = new Map();
  let running = 0;
  const waiters = [];
  let errors = [];
  let nasOrigin = opts.nasUrl || '';
  let nasHost = '';
  const setNasUrl = (raw) => {
    try { nasOrigin = raw; nasHost = new URL(raw).host; } catch (_) { nasHost = ''; }
  };
  setNasUrl(nasOrigin);

  function saveConfig() {
    try { fs.writeFileSync(cfgFile, JSON.stringify(config, null, 2)); } catch (_) {}
  }
  function engineFor() {
    return ENGINES.find(e => e.strategy === (config.mode === 'efficiency' ? 'efficiency' : 'quality')) || ENGINES[1];
  }
  function engineStatus() {
    return ENGINES.map(e => {
      const bin = path.join(binDir, e.bin);
      const mp = path.join(modelDir, e.model);
      const ok = fs.existsSync(bin) && fs.existsSync(mp);
      return {
        id: e.id, name: e.name, available: ok, desc: e.desc, model: e.modelLabel,
        scale: e.scale, strategyLabel: e.strategyLabel,
        detail: ok ? '' : '未找到本机超分引擎或模型文件'
      };
    });
  }
  function cacheCount() {
    try { return fs.readdirSync(cacheDir).filter(f => /\.(webp|jpg|png|jpeg)$/i.test(f)).length; } catch (_) { return 0; }
  }
  function completedMap() {
    const out = {};
    try {
      fs.readdirSync(cacheDir).forEach(f => { if (/\.(webp|jpg|png|jpeg)$/i.test(f)) out['img:' + f] = { at: nowMs() }; });
    } catch (_) {}
    return out;
  }
  function publicState() {
    return {
      config: Object.assign({}, config), jobs: [], rev: {}, completed: completedMap(),
      autoSince, loaded: true, native: true,
      enhanced: cacheCount(), errors: errors.slice(-5)
    };
  }
  function acquire() {
    if (running < Math.max(1, Math.min(4, Number(config.concurrency) || 2))) { running++; return Promise.resolve(); }
    return new Promise(r => waiters.push(r));
  }
  function release() { running = Math.max(0, running - 1); const w = waiters.shift(); if (w) { running++; w(); } }

  /** 核心：下载 NAS 原图 → 本机显卡超分 → 缓存结果 → 返回图片 */
  async function enhance(url) {
    const key = sha1(url);
    const cached = path.join(cacheDir, key + '.webp');
    const cachedRaw = path.join(cacheDir, key + '.orig');
    try { if (fs.existsSync(cached)) return { file: cached, type: 'image/webp', hit: true }; } catch (_) {}
    try { if (fs.existsSync(cachedRaw)) return { file: cachedRaw, type: 'image/jpeg', hit: true }; } catch (_) {}
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      await acquire();
      try {
        const buf = await fetchImage(url, nasHost);
        const info = sniff(buf);
        const limit = THRESHOLD_PX[config.threshold] || 1080;
        if (info.width && info.width >= limit) {
          try { fs.writeFileSync(cachedRaw, buf); } catch (_) {}
          return { file: cachedRaw, type: 'image/jpeg', hit: false, skipped: true };
        }
        const e = engineFor();
        const bin = path.join(binDir, e.bin);
        const mp = path.join(modelDir, e.model);
        if (!fs.existsSync(bin) || !fs.existsSync(mp)) throw new Error('本机超分引擎未安装');
        const inp = path.join(tmpDir, key + '.' + info.ext);
        const outp = path.join(tmpDir, key + '.webp');
        fs.writeFileSync(inp, buf);
        const noise = NOISE_MAP[config.noise] == null ? 1 : NOISE_MAP[config.noise];
        const tile = Number(config.tileSize) || 0;
        const cmd = [bin, '-i', inp, '-o', outp, '-s', '2', '-n', String(e.id === 'waifu2x' ? Math.max(0, noise) : noise),
          '-t', String(tile), '-m', mp, '-g', '0', '-j', '1:2:2', '-f', 'webp'];
        try {
          await runTool(cmd, 180000);
          if (!fs.existsSync(outp) || fs.statSync(outp).size < 1024) throw new Error('超分引擎未输出图片');
          fs.renameSync(outp, cached);
          return { file: cached, type: 'image/webp', hit: false };
        } finally {
          try { fs.unlinkSync(inp); } catch (_) {}
          try { fs.unlinkSync(outp); } catch (_) {}
        }
      } catch (err) {
        errors.push(String((err && err.message) || err));
        if (errors.length > 20) errors = errors.slice(-20);
        // 超分失败时回退原图，保证阅读不中断
        try {
          const buf = await fetchImage(url, nasHost);
          fs.writeFileSync(cachedRaw, buf);
          return { file: cachedRaw, type: 'image/jpeg', hit: false, failed: true };
        } catch (_) { throw err; }
      } finally { release(); }
    })().finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }

  /** 把任务类请求转发给 NAS 超分服务（漫画墙/已下载章节超分仍由服务端管理） */
  function proxyNas(method, p, body) {
    if (!nasOrigin) return Promise.resolve({ error: '未配置 NAS 地址' });
    return new Promise((resolve) => {
      const u = new URL('/upscale' + p, nasOrigin);
      const data = body === undefined ? null : JSON.stringify(body);
      const req = http.request(u, {
        method, timeout: 20000,
        headers: Object.assign({ 'Accept': 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
      }, res => {
        let s = '';
        res.on('data', c => s += c);
        res.on('end', () => { try { resolve(JSON.parse(s)); } catch (_) { resolve({ error: 'NAS 超分服务返回异常' }); } });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', e => resolve({ error: 'NAS 超分服务不可达：' + e.message }));
      if (data) req.write(data);
      req.end();
    });
  }

  function send(res, status, payload, extra) {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload || {}));
    const isJson = !Buffer.isBuffer(payload);
    res.writeHead(status, Object.assign({
      'Content-Type': isJson ? 'application/json; charset=utf-8' : (extra && extra.type) || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': isJson ? 'no-store' : 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
    }, isJson ? {} : {}));
    res.end(body);
  }
  function readBody(req) {
    return new Promise(resolve => {
      let s = '';
      req.on('data', c => { s += c; if (s.length > 1e6) req.destroy(); });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (_) { resolve({}); } });
    });
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const u = new URL(req.url, 'http://127.0.0.1');
    let p = u.pathname;
    if (p.startsWith('/upscale/')) p = p.slice('/upscale'.length);
    else if (p === '/upscale') p = '/';
    p = p.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && (p === '/' || p === '/health')) return send(res, 200, { ok: true, service: 'breeze-desktop-upscale', native: true, time: nowMs() });
      if (req.method === 'GET' && p === '/state') {
        // 合并 NAS 端的任务 / 完成记录：漫画墙的批量超分状态与服务端保持一致；
        // config.auto、enhanced 仍是桌面端本机值（阅读图片的实时增强）。
        let jobs = [], rev = {}, completed = null, pageDone = {};
        if (nasOrigin) {
          try {
            const d = await proxyNas('GET', '/state');
            if (d && !d.error) {
              jobs = Array.isArray(d.jobs) ? d.jobs : [];
              rev = d.rev || {};
              completed = d.completed || {};
              pageDone = d.pageDone || {};
            }
          } catch (_) {}
        }
        const out = publicState();
        out.jobs = jobs;
        out.rev = rev;
        if (completed) out.completed = completed;   // 章节完成记录（漫画墙 / 范围估算用）
        out.pageDone = pageDone;
        return send(res, 200, out);
      }
      if (req.method === 'GET' && p === '/system') {
        const sys = await detectHardware(u.searchParams.get('refresh') === '1');
        return send(res, 200, Object.assign({}, sys, { engines: engineStatus(), softwareDevices: [] }));
      }
      if (req.method === 'POST' && p === '/config') {
        const patch = await readBody(req);
        const allowed = ['auto', 'threshold', 'concurrency', 'tileSize', 'mode', 'noise'];
        allowed.forEach(k => { if (patch[k] !== undefined) config[k] = patch[k]; });
        if (config.auto && !autoSince) { autoSince = nowMs(); try { fs.writeFileSync(path.join(userData, 'upscale-state.json'), JSON.stringify({ autoSince })); } catch (_) {} }
        if (!config.auto) autoSince = 0;
        saveConfig();
        return send(res, 200, { ok: true, config: Object.assign({}, config) });
      }
      if (req.method === 'POST' && p === '/reset') {
        config = Object.assign({}, DEFAULTS); autoSince = 0; saveConfig();
        try { fs.readdirSync(cacheDir).forEach(f => fs.unlinkSync(path.join(cacheDir, f))); } catch (_) {}
        try { fs.readdirSync(tmpDir).forEach(f => fs.unlinkSync(path.join(tmpDir, f))); } catch (_) {}
        errors = [];
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && p === '/image') {
        const url = u.searchParams.get('url') || '';
        if (!url) return send(res, 400, { error: '缺少 url 参数' });
        const r = await enhance(url);
        return send(res, 200, fs.readFileSync(r.file), { type: r.type });
      }
      // 以下契约转发给 NAS（任务管理 / 忘记漫画），桌面端只负责阅读图片的实时增强
      if (p.startsWith('/jobs') || p === '/forget') {
        const body = req.method === 'POST' ? await readBody(req) : undefined;
        const d = await proxyNas(req.method, p + (u.search ? u.search : ''), body);
        return send(res, (d && d.error) ? 502 : 200, d);
      }
      return send(res, 404, { error: '未知接口：' + p });
    } catch (e) {
      return send(res, 500, { error: String((e && e.message) || e) });
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, setNasUrl, close: () => server.close() }));
  });
}

module.exports = { createUpscaleService };
