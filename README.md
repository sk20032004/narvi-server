<img width="1280" height="640" alt="narvi-server-cover-1280x640" src="https://github.com/user-attachments/assets/887b1af5-14a1-4eb6-85be-ec584ef8a4b2" />

# narvi-server
本项目参考了https://github.com/breeze-project-org/Breeze代码，相关特性为原作者所创，本项目仅作为个人娱乐
Breeze 漫画阅读系统的**服务端部署编排 + 全端定制源码**，用于飞牛 NAS 上的自托管部署。

- GitHub：https://github.com/sk20032004/narvi-server
- 当前版本：`1.0.4`（见根目录 `VERSION`）
- 网页端访问：同源反代 `/api/v1` → `breeze-server`，`/upscale/` → 超分服务

## 项目亮点

> 在参考原版 Breeze 的基础上，本项目的定制集中在「飞牛 NAS 自托管编排」与「多端一致的使用体验」两条线上。

**一键部署与交付**
- 飞牛 fnOS `fpk` 安装包：内置 server / web / upscale 三个镜像，离线安装即用；另附完整 compose，可直接粘贴进 Docker 图形界面部署，路径映射提醒已写进文档
- 三容器编排：Rust 服务端 + Nginx 同源反代（`/api/v1`、`/upscale/`）+ 核显超分服务；发布仓库处于出厂默认态，不含 `.env`、数据卷与任何账号配置

**多端一致**
- 网页 / Android / Windows / iPad 共用同一套数据，阅读进度、书架与漫画墙跨端同步；书架删除采用墓碑机制，避免重新加入时冲突
- iPad 提供 PWA（manifest + Service Worker + 安全区适配）与 SwiftUI / WKWebView 原生壳两种形态；Windows / Android 安装包随 Release 提供

**阅读体验**
- 无缝衔接下一章、书架与漫画墙记忆阅读位置、章节收进滚动框；修复移动端横滑、底栏、滚动条与超屏问题
- 登录页动态壁纸（仅登录页）、主题色、居中放大搜索框、首页每排 11 项分页、设置二级菜单、漫画风格 logo

**媒体与超分**
- 核显 `/dev/dri` 直通，Real-CUGAN / waifu2x（NCNN + Vulkan）超分；漫画墙不自动超分，支持手动按范围超分并替换原图
- 服务端缓存与封面每日更新、更新角标；并发下载张数可在「设置 - 存储与缓存」调整（默认 8）

**下载与任务**
- 多线程下载、下载队列与「已下载」按漫画分组、任务角标按漫画数计、完成后自动消除；终态任务快照持久化，重启不丢队列
- 后台任务完成系统通知、任务二级菜单与右侧滚动；**不内置、不分发任何第三方插件或内容源**，插件由用户自行获取并手动上传，服务端仅做格式校验

**设置与更新**
- 设置内展示 GitHub 项目地址、静默检查更新（6 小时缓存、失败退避），有更新时允许用户自行前往更新
- 退出登录不自动重登、敏感信息隐藏、支持修改密码；出厂态可一键恢复默认设置并清除数据

## 网页端界面预览
<img width="1905" height="923" alt="navri01" src="https://github.com/user-attachments/assets/c5c86c45-d90a-461a-ac8c-8a34f45b3c48" />
## windows端界面预览
<img width="1341" height="891" alt="windows" src="https://github.com/user-attachments/assets/56bc9bcd-446f-440d-bb75-4da0b7098e6d" />
## 安卓端界面预览
<img width="1280" height="2772" alt="android" src="https://github.com/user-attachments/assets/171bd89d-0780-4412-aad3-14ab148a9837" />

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
├── docs/NAS部署.md          # 完整 compose 全文 + 飞牛 NAS 部署与复位说明
├── .env.example            # 环境变量模板（内网地址已占位化）
└── VERSION                 # 版本号，与 web/update.js 中 APP_VERSION 一致
```

## 飞牛 NAS 一键安装（fpk，推荐）

飞牛 fnOS（x86 架构）可直接使用 [Releases 里的 `narvi-server-v1.0.4-x86-signed.fpk`](https://github.com/sk20032004/narvi-server/releases/latest)，不必自己写 compose：

1. 飞牛桌面 →「应用中心」→ 右上角「设置」→「手动安装应用」→ 选择该 fpk（开发者证书签名）；
2. 安装向导「数据目录设置」：**不填即默认应用目录**（应用安装位置下的 `data` 目录），也可填写 NAS 绝对路径自定义；
3. 安装向导「系统代理（建议配置）」：**不填即直连**，但强烈建议先开启代理——封面 / 插件 CDN 直连常不稳定，会出现首页一直「加载中」；飞牛 NAS 可安装 [Clash for fnOS](https://github.com/chenpingonline/Clash-for-fnos)（项目地址：https://github.com/chenpingonline/Clash-for-fnos），开启后填 `http://172.18.0.1:7990`（或 NAS 局域网 IP + 7990）即可，也可填 `http://host:port` / `socks5://host:port`；安装后插件请求、图片代理与下载任务自动走该代理，之后也可在「设置 → 服务与网络」随时修改；
4. 装完打开应用，网页端 `http://<NAS IP>:18083`，API 端口 `18081`，默认账号 `admin` / `admin`，请尽快在「设置 → 安全」修改；
5. **不内置、不分发任何插件或内容源**，首次安装插件列表为空；插件由用户自行获取，到「插件」→「手动上传」导入即可，服务端只做脚本格式校验。用户需自行判断插件来源合法性与内容，开发者不对第三方插件内容负责。

- 包内**内置 `server` / `web` / `upscale` 三个 Docker 镜像**，安装过程不需要外网拉取镜像；
- **v1.0.4 起服务端统一鉴权**：登录签发会话，网页入口 18083 与直连 API 端口 18081 采用同一鉴权，插件、图片代理、WebSocket 与下载任务均需登录后访问；
- **1.0.4 起移除插件商城与云端插件目录**：应用不内置 / 不分发任何第三方插件或内容源，也不联网拉取插件列表，仅保留「已安装」管理与「手动上传」；
- v1.0.3 起下载任务完成后自动从「下载队列」消失，漫画实时出现在「已下载」；
- v1.0.2 修复「安装后 Docker 无法启动」：数据目录权限、离线镜像导入、无核显设备自动跳过 `/dev/dri` 映射、`trim-default` 网络兜底；
- 若已用下面的 compose 手动部署过，请先 `docker compose down` 再安装，否则 18083 / 18081 端口冲突会导致启动失败（即 `11000` 启动错误）；
- 超分需要核显 `/dev/dri`；无核显设备安装时会自动移除设备映射，网页与漫画功能不受影响。`group_add` 组号 44 / 105 为飞牛常见值，必要时按实际设备调整；
- Windows / Android 客户端安装包在 v1.0.0 Release 里，可直接下载。

想自己用 Docker 部署、或需要修改数据卷路径映射，看下一节「部署到 NAS」。

## 部署到 NAS

> ### ⚠️ 部署前必改：Docker 路径映射
>
> compose 里的数据卷是 `- ./data:/data`，`./data` 是**相对路径**（相对于 compose 文件所在目录）。在飞牛 NAS 的 Docker 图形界面里「新建项目 / 粘贴 compose」时，这个相对路径可能落到 Docker 内部目录，导致**数据找不到、容器重建后书架与已下载漫画全部丢失**。
>
> **请把两处 `./data:/data` 改成你 NAS 上的绝对路径**，例如：
>
> ```yaml
> volumes:
>   - /vol1/1000/narvi-server/data:/data
> ```
>
> - `server` 与 `upscale` 两个服务**必须指向宿主机同一个目录**，否则超分服务读不到已下载的图片；
> - 目录要事先建好（`mkdir -p /vol1/1000/narvi-server/data`）并让容器有读写权限；
> - 这个目录就是全部数据所在：数据库、缓存、已下载漫画、超分产物。**备份和「清除数据」都针对它**，选好位置不要随意改；
> - 另需按实际 NAS 核对 `devices: /dev/dri:/dev/dri`（核显）与 `group_add` 组号（`getent group video render`）。

### 直接复制的 compose 代码

在 NAS 的 Docker「项目 / Compose」里新建项目，粘贴下面代码即可；也可以在仓库根目录用 `docker compose up -d --build`。**以下代码与仓库根目录 `docker-compose.yml` 逐字一致**，粘贴前按上面说明改掉路径映射。

不配置 `.env` 也能直接跑：带 `:-` 的变量会用默认值（网页 18083、API 18081、缓存 512MB），`PROXY_URL` 为空即不使用构建代理。需要改端口或用代理时，复制 `.env.example` 为 `.env` 再填写。

```yaml
name: breeze-web

services:
  server:
    container_name: breeze-server
    build:
      context: .
      dockerfile: Dockerfile.server
      network: host
      args:
        HTTP_PROXY: ${PROXY_URL}
        HTTPS_PROXY: ${PROXY_URL}
        NO_PROXY: localhost,127.0.0.1,::1
    image: breeze-server:local
    restart: unless-stopped
    environment:
      BREEZE_HOST: 0.0.0.0
      BREEZE_PORT: "8080"
      BREEZE_DATA_DIR: /data
      CACHE_LIMIT_MB: ${CACHE_LIMIT_MB:-512}
      CACHE_CLEAN_INTERVAL: ${CACHE_CLEAN_INTERVAL:-600}
      RUST_LOG: ${RUST_LOG:-info,breeze_server=info,breeze_core=info}
      HTTP_PROXY: ${PROXY_URL}
      HTTPS_PROXY: ${PROXY_URL}
      NO_PROXY: localhost,127.0.0.1,::1,server,web
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      - ./data:/data
    expose:
      - "8080"
    ports:
      - "${API_PORT:-18081}:8080"
    networks:
      - breeze

  upscale:
    container_name: breeze-upscale
    build:
      context: .
      dockerfile: Dockerfile.upscale
      network: host
      args:
        HTTP_PROXY: ${PROXY_URL}
        HTTPS_PROXY: ${PROXY_URL}
        NO_PROXY: localhost,127.0.0.1,::1
    image: breeze-upscale:local
    restart: unless-stopped
    environment:
      BREEZE_DATA_DIR: /data
      BREEZE_API: http://server:8080
      UPSCALE_PORT: "8090"
      # 运行期不设置代理：容器内直连 breeze-server
      HTTP_PROXY: ""
      HTTPS_PROXY: ""
    # 飞牛 NAS 核显（Intel UHD Graphics 630 / i915）：直通 DRM 设备节点
    devices:
      - /dev/dri:/dev/dri
    # 宿主 video / render 组：下面为飞牛 NAS 常见值，部署前用 getent group video render 核对并替换
    group_add:
      - "44"
      - "105"
    volumes:
      - ./data:/data
    expose:
      - "8090"
    depends_on:
      server:
        condition: service_healthy
    networks:
      - breeze

  web:
    container_name: breeze-web
    build:
      context: .
      dockerfile: Dockerfile.web
      network: host
    image: breeze-web:local
    restart: unless-stopped
    ports:
      - "${WEB_PORT:-18083}:80"
    depends_on:
      server:
        condition: service_healthy
      upscale:
        condition: service_healthy
    networks:
      - breeze

networks:
  breeze:
    driver: bridge
    ipam:
      config:
        - subnet: 10.88.10.0/24
```

### 路径映射对照表

| compose 中的行 | 默认 | 你需要改成 | 不改 / 改错的后果 |
|---|---|---|---|
| `server.volumes: ./data:/data` | 相对 compose 目录的 `./data` | NAS 绝对路径，如 `/vol1/1000/narvi-server/data:/data` | 图形界面里可能落进 Docker 内部目录，重建容器后数据丢失 |
| `upscale.volumes: ./data:/data` | 同上 | **必须与 server 完全相同** | 两处不一致时超分读不到已下载图片 |
| `upscale.devices: /dev/dri:/dev/dri` | 直通核显 | 无核显则删除整个 `devices` 段 | 无 `/dev/dri` 时容器启动失败 |
| `upscale.group_add: "44" / "105"` | 飞牛 NAS 常见值 | 用 `getent group video render` 查出实际组 ID | 组号不对时核显超分无权限 |
| `web.ports: ${WEB_PORT:-18083}:80` | 18083 | 端口冲突时改 `.env` 里的 `WEB_PORT` | 端口被占用则容器起不来 |

> 只改冒号**左边**的宿主机路径，`: /data`（容器内路径）不要动，它由 `BREEZE_DATA_DIR=/data` 固定。

### 部署步骤

1. 把本仓库放到 NAS 目录（`git clone https://github.com/sk20032004/narvi-server.git`），或只在 Docker 图形界面粘贴上面的 compose；先 `mkdir -p` 建好数据目录。
2. **先按上表改路径映射**，再核对 `/dev/dri` 与组号；需要端口/代理时复制 `.env.example` 为 `.env` 填写。
3. 补齐两个**外部依赖**（仓库不含，需自行放置到 compose 的 `context` 目录）：
   - `app/rust/`：来自上游 [breeze-project-org/Breeze](https://github.com/breeze-project-org/Breeze) 的 Rust 源码与 `Cargo.lock`；
   - `upscale-dist/realcugan.zip`、`upscale-dist/waifu2x.zip`：NCNN 超分模型包。
4. 执行 `./manage.sh build && ./manage.sh up`（或 `docker compose up -d --build`）后浏览器打开 `http://<NAS地址>:18083`。默认账号 `admin` / `admin`，请尽快在「设置 → 安全」修改。

更详细的环境变量表、编排说明、常用命令与复位步骤见 [docs/NAS部署.md](docs/NAS部署.md)。

### 出厂默认状态

本仓库发布内容**已恢复默认设置并清除数据**：不含 `.env`、`data/` 数据卷、账号配置、备份文件、缓存、日志与真实内网地址（`.env.example` 中的 `192.168.1.100` 仅为占位示例）。默认端口 18083/18081、默认账号 `admin / admin`、主题浅白、阅读宽度 50%、并发 8、超分关闭，均为出厂值。界面偏好只存浏览器 localStorage，不随代码发布。

部署后如需复位：网页端「设置 → 通用 → 初始化程序」可恢复默认设置并清除全部数据（二次确认 + 建议先导出备份）；彻底清空 NAS 数据卷的危险步骤见部署文档第 6 节。

> 业务接口已由服务端统一鉴权（凭据保存在 NAS 数据目录），但仍仅建议局域网使用；如需公网访问，请自行套 HTTPS 与访问控制。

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

---

## 请作者喝杯咖啡

<div align="center">
  <img src="docs/sponsor-wechat.png" width="280" alt="微信打赏码" /><br/><br/>
  <b>如果这套 NAS 部署与多端定制帮你省下了一点折腾的时间，欢迎请作者喝杯咖啡。</b><br/><br/>
  微信扫码 · 金额随意 · 纯属自愿，与功能、更新和技术支持无关
</div>

打赏只是对部署编排与定制整理的一点鼓励，非强制、非收费；本项目参考 [breeze-project-org/Breeze](https://github.com/breeze-project-org/Breeze)，相关特性归原作者所有。
