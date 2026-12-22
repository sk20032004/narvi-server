/* Windows 桌面客户端标记：前端据此关闭本机 IndexedDB 缓存、改连本机超分服务 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

let port = 0;
try { port = ipcRenderer.sendSync('get-upscale-port-sync') || 0; } catch (_) {}

contextBridge.exposeInMainWorld('BREEZE_DESKTOP', {
  native: true,
  platform: 'win32',
  upscaleBase: port ? 'http://127.0.0.1:' + port + '/upscale' : '/upscale',
  localUpscale: !!port
});
