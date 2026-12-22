# narvi-server

Breeze 漫画阅读系统的**服务端部署编排 + 全端定制源码**，用于飞牛 NAS 上的自托管部署。

- GitHub：https://github.com/sk20032004/narvi-server
- 当前版本：`1.0.0`（见根目录 `VERSION`）
- 网页端访问：同源反代 `/api/v1` → `breeze-server`，`/upscale/` → 超分服务

## 目录结构

```
narvi-server/
├── docker-compose.yml      # server / web(Nginx) / upscale 三容器编排
├── Dockerfile.server       # Rust 服务端多阶段构建
├── Dockerfile.web          # 网页端静态 SPA + Nginx 同源反代
├── Dockerfile.upscale      # Real-CUGAN / waifu2x 超分服务（NCNN + Vulkan）
├── nginx.conf              # /api/、/upscale/ 反向代理与 PWA MIME
├── docker/                 # offline-build.rs、cache-janitor.sh
├── web/                    # 网页端（原生 JS SPA，本项目主要定制部分）
├── upscale/server.py       # 超分任务服务
├── clients/                # 三端客户端壳
│   ├── breeze-android/     # Android WebView 壳
│   ├── breeze-desktop/     # Windows Electron 壳
│   └── breeze-ios/         # iPad Swift + WKWebView 原生壳（XcodeGen）
├── server-src/             # 相对原项目修改过的 Rust 源码（便于对照与合并）
├── .env.example            # 环境变量模板（内网地址已占位化）
└── VERSION                 # 版本号，与 web/update.js 中 APP_VERSION 一致
```

## 部署

1. 复制 `.env.example` 为 `.env`，按实际环境填写端口与代理地址。
2. 补齐两个**外部依赖**（本仓库不包含，避免体积过大与版权问题）：
   - `app/rust/`：来自上游 [breeze-project-org/Breeze](https://github.com/breeze-project-org/Breeze) 的 Rust 源码与 `Cargo.lock`，供 `Dockerfile.server` 的 `COPY app/rust/` 使用；
   - `upscale-dist/realcugan.zip`、`upscale-dist/waifu2x.zip`：NCNN 超分模型与可执行文件包，供 `Dockerfile.upscale` 使用。
3. 在仓库根目录执行 `./manage.sh build && ./manage.sh up`（或 `docker compose up -d --build`）。
4. 浏览器打开 `WEB_PORT`（默认 18083）。默认账号 `admin` / `admin`，请尽快在「设置 → 安全」修改。

> 服务端接口本身不带鉴权，请勿直接暴露到公网。

## 版本更新检查

网页端「设置 → 关于」内置更新检查：

- **GitHub 项目地址**：显示在服务信息里，可点击跳转本仓库；
- **静默检查更新**：默认开启，每次打开页面在后台请求 `https://api.github.com/repos/sk20032004/narvi-server/releases/latest`，不弹提示、不打断使用；结果缓存 6 小时，失败静默退避 30 分钟重试。可在设置里关闭；
- **立即检查**：手动触发一次检查并显示结果；
- **有更新允许用户更新**：发现新版本时，设置侧栏「关于」出现角标，关于页顶部展示更新卡片与「前往更新」按钮（打开发布页自行下载）。**程序不会自动替换文件或重启服务**，更新与否完全由用户决定。

发布新版本时：更新 `VERSION` 与 `web/update.js` 中的 `APP_VERSION`，打 tag（如 `v1.0.1`）并创建 Release，客户端即会检测到。

## 主要定制内容

网页端：设置二级菜单、登录页动态壁纸、主题色、分页与搜索、插件市场与每周检查更新、漫画墙与手动范围超分、任务队列与多线程下载、服务端详情缓存、三端阅读进度同步、iPad PWA 适配等。

服务端（见 `server-src/`）：软删除墓碑复活修复、`app_meta` 持久化下载任务、`buffer_unordered` 并发下载、详情缓存与每日章节更新等。

客户端：Android / Windows 壳均直连 NAS；iPad 原生壳走 NAS 网页并注入 iPad 适配，超分统一由 NAS 核显完成。

## 已知限制

- 内网 HTTP 地址不是浏览器安全上下文，PWA 的 Service Worker 在内网地址下不生效（离线缓存不可用）；原生壳已通过 ATS 放行 HTTP。
- 本仓库为**定制化源码与部署编排**，单独 clone 无法直接构建（需补齐上游 Rust 源码与超分模型包）；网页端静态文件可直接使用。
- iPad 原生壳需在 macOS + Xcode 环境编译，详见 `clients/breeze-ios/docs/`。

## 来源

基于 [breeze-project-org/Breeze](https://github.com/breeze-project-org/Breeze) 及其插件生态，本仓库收录的是部署编排、界面定制与客户端壳代码。
