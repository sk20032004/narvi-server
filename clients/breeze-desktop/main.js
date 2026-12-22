const { app, BrowserWindow, ipcMain, Menu, Tray, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { createUpscaleService } = require('./upscale-service');

const CFG_PATH = path.join(app.getPath('userData'), 'breeze-config.json');
const DEFAULT_URL = 'http://192.168.1.100:18083/';

let mainWin = null;
let configWin = null;
let tray = null;
let upscaleSvc = null;

function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
    if (c && c.url) return c;
  } catch (_) {}
  return null;
}
function saveConfig(c) {
  try { fs.mkdirSync(path.dirname(CFG_PATH), { recursive: true }); fs.writeFileSync(CFG_PATH, JSON.stringify(c, null, 2)); } catch (_) {}
}
function normalizeUrl(raw) {
  let u = (raw || '').trim();
  if (!u) return DEFAULT_URL;
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  if (!u.endsWith('/')) u += '/';
  return u;
}

function iconPath() {
  const p = path.join(__dirname, 'assets', 'icon.ico');
  return fs.existsSync(p) ? p : undefined;
}

function createMainWindow(cfg) {
  if (mainWin && !mainWin.isDestroyed()) { mainWin.focus(); return; }
  const win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 720, minHeight: 520,
    title: 'Breeze',
    icon: iconPath(),
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      spellcheck: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  mainWin = win;

  win.loadURL(normalizeUrl(cfg.url));

  // 自动登录：页面加载完成后注入账号密码并提交（已登录则无副作用）
  const inject = () => {
    const user = JSON.stringify(cfg.user || 'admin');
    const pass = JSON.stringify(cfg.pass || 'admin');
    const js = `(function(){try{
      var f=document.getElementById('loginForm');if(!f)return;
      var u=document.getElementById('loginUser'),p=document.getElementById('loginPass');
      if(u)u.value=${user};if(p)p.value=${pass};
      var a=document.getElementById('loginAuto');if(a)a.checked=true;
      f.dispatchEvent(new Event('submit',{cancelable:true,bubbles:true}));
    }catch(e){}})()`;
    win.webContents.executeJavaScript(js).catch(() => {});
  };
  win.webContents.on('did-finish-load', () => { inject(); setTimeout(inject, 400); });
  win.webContents.on('did-navigate', () => setTimeout(inject, 250));

  // 外部链接用系统浏览器打开，避免客户端被导航走
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });

  win.once('ready-to-show', () => { win.show(); win.focus(); });
  win.on('closed', () => { mainWin = null; });
}

function createConfigWindow(prefill) {
  if (configWin && !configWin.isDestroyed()) { configWin.focus(); return; }
  const win = new BrowserWindow({
    width: 460, height: 620, resizable: false, maximizable: false,
    title: 'Breeze · 连接设置',
    icon: iconPath(),
    backgroundColor: '#f6f8fb',
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });
  configWin = win;
  win.loadFile(path.join(__dirname, 'config.html'));
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('prefill', prefill || { url: DEFAULT_URL, user: 'admin', pass: 'admin' });
  });
  win.on('closed', () => { configWin = null; });
}

ipcMain.on('save-config', (e, cfg) => {
  const clean = { url: normalizeUrl(cfg.url), user: (cfg.user || '').trim(), pass: cfg.pass || '' };
  saveConfig(clean);
  if (upscaleSvc && upscaleSvc.setNasUrl) upscaleSvc.setNasUrl(clean.url);
  if (configWin && !configWin.isDestroyed()) configWin.close();
  createMainWindow(clean);
});
ipcMain.on('reconfigure', () => {
  if (mainWin && !mainWin.isDestroyed()) { mainWin.hide(); }
  createConfigWindow(loadConfig() || { url: DEFAULT_URL, user: 'admin', pass: '' });
});

function buildTray() {
  try {
    tray = new Tray(iconPath());
    tray.setToolTip('Breeze');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开 Breeze', click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } else { const c = loadConfig(); c ? createMainWindow(c) : createConfigWindow(); } } },
      { label: '连接设置', click: () => ipcMain.emit('reconfigure') },
      { type: 'separator' },
      { label: '退出', click: () => { app.isQuitting = true; app.quit(); } }
    ]));
  } catch (_) {}
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null); // 隐藏默认菜单栏，更贴近网页端观感
  // 本机超分服务：调用本机显卡（Vulkan · NCNN），前端 /upscale/* 改连这里
  const cfg0 = loadConfig();
  // asarUnpack：本机超分引擎/模型必须落在真实目录才能被 spawn 执行
  const upAssets = path.join(__dirname, 'assets', 'upscale').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  try {
    upscaleSvc = await createUpscaleService({
      userData: app.getPath('userData'),
      assetsDir: upAssets,
      nasUrl: normalizeUrl((cfg0 && cfg0.url) || DEFAULT_URL)
    });
  } catch (e) { console.error('[breeze-desktop] 本机超分服务启动失败：', e); }
  ipcMain.on('get-upscale-port-sync', (e) => { e.returnValue = upscaleSvc ? upscaleSvc.port : 0; });
  buildTray();
  const cfg = loadConfig();
  if (cfg && cfg.url) createMainWindow(cfg);
  else createConfigWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const c = loadConfig();
      c ? createMainWindow(c) : createConfigWindow();
    }
  });
});

app.on('window-all-closed', () => {
  // 有托盘时窗口关闭不退出，最小化到托盘
  if (!app.isQuitting && process.platform === 'win32') return;
  app.quit();
});
