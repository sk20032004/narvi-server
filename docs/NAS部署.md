# 飞牛 NAS 服务端部署（docker compose）

本文给出在飞牛 NAS（或任意支持 Docker Compose 的 x86 主机）上部署 narvi-server 的完整编排与步骤。
**发布仓库已处于出厂默认状态**：不含 `.env`、不含 `data/` 数据卷、不含任何账号配置、备份、缓存、日志与真实内网地址。

> **另一种更省事的方式**：飞牛 fnOS 可直接安装 [Releases 中的 `narvi-server-v1.0.4-x86-signed.fpk`](https://github.com/sk20032004/narvi-server/releases/latest)，包内已内置三个镜像，无需 compose、无需外网拉取；安装向导的数据目录**留空即默认应用目录**，也可自定义绝对路径，另有「系统代理（建议配置）」地址与 [Clash for fnOS](https://github.com/chenpingonline/Clash-for-fnos) 项目链接（留空直连，但封面 / 插件 CDN 直连常不通）；应用不内置 / 不分发任何插件或内容源，插件需用户自行获取后在「插件 → 手动上传」导入；服务端统一鉴权，网页入口与 API 端口同一登录态。已手动部署过的话先 `docker compose down` 再装，避免 18083 / 18081 端口冲突。本文下面讲的是手动 Docker 部署方式。

---

## 1. 前置条件

| 项 | 要求 |
|---|---|
| 系统 | 飞牛 NAS / Linux x86_64，已安装 Docker 与 Docker Compose v2 |
| 端口 | `WEB_PORT`（默认 18083，网页端唯一入口）、`API_PORT`（默认 18081，调试用，可不对外） |
| 核显 | 超分服务需要直通 `/dev/dri`（Intel 核显 i915）；无核显可删除 `devices` 段，超分功能不可用 |
| 网络 | 构建阶段需能拉取基础镜像，可用 `PROXY_URL` 指向局域网代理 |
| 磁盘 | `./data` 存放数据库、缓存与已下载漫画，建议放在空间充足的卷 |

注意：本节是**手动 compose 源码构建**，用的是上游 Rust 源码，`breeze-server` 本身不带鉴权（服务端统一鉴权改造随 fpk 内置镜像提供，见上）。**请勿直接暴露到公网**，仅在局域网使用，或自行套一层带认证的反向代理。

---

## 2. 完整 compose 文件

以下即仓库根目录 `docker-compose.yml` 的完整内容，三个服务分别是 Rust 服务端、网页端 Nginx、超分服务：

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

### 编排要点

- **同源反代**：浏览器只访问 `web` 的 `WEB_PORT`；`nginx.conf` 把 `/api/v1/` 转发到 `server:8080`、`/upscale/` 转发到 `upscale:8090`，因此不存在跨域问题。
- **共享数据卷**：`server` 与 `upscale` 挂载同一个 `./data:/data`，超分服务才能读写已下载的漫画图片。
- **健康依赖**：`upscale`、`web` 都等 `server` 健康后才启动，`web` 还等 `upscale` 健康。
- **构建代理**：`build.network: host` + `HTTP_PROXY` 参数只作用于镜像构建；`upscale` 运行期显式清空代理，保证容器内直连 `breeze-server`。
- **固定子网**：`10.88.10.0/24` 避免与宿主局域网网段冲突；若恰好冲突，改这一行即可。

### ⚠️ 路径映射（部署前必改）

compose 中唯一的数据卷是 `- ./data:/data`，`./data` 为**相对路径**（相对 compose 文件所在目录）。用命令行 `docker compose` 时它会落在仓库目录下；但在飞牛 NAS Docker 图形界面「新建项目 / 粘贴 compose」时，相对路径可能落到 Docker 内部目录，造成**数据找不到、容器重建后书架与已下载漫画全部丢失**。

**请把 `server` 与 `upscale` 两处改成 NAS 上的绝对路径**，且两者必须指向同一个目录：

```yaml
volumes:
  - /vol1/1000/narvi-server/data:/data
```

要点：

- 只改冒号**左边**的宿主机路径；`: /data`（容器内路径）由 `BREEZE_DATA_DIR=/data` 固定，不要动；
- 目录事先建好：`mkdir -p /vol1/1000/narvi-server/data`，并确认容器有读写权限；
- 两处不一致时，`upscale` 读不到 `server` 下载的漫画图片，超分会失败；
- 这个目录存放数据库、缓存、已下载漫画与超分产物，**备份与「清除数据」都针对它**，选好位置后不要随意改；
- 同属环境相关、需按实际 NAS 核对的还有 `devices: /dev/dri:/dev/dri`（无核显则删除）与 `group_add` 组号。

| compose 中的行 | 默认 | 需改成 | 不改 / 改错的后果 |
|---|---|---|---|
| `server.volumes: ./data:/data` | 相对 `./data` | NAS 绝对路径 | 图形界面里可能落进 Docker 内部目录，重建后数据丢失 |
| `upscale.volumes: ./data:/data` | 相对 `./data` | **与 server 完全相同** | 两处不一致则超分读不到图片 |
| `upscale.devices: /dev/dri:/dev/dri` | 直通核显 | 无核显删除该段 | 无 `/dev/dri` 时容器启动失败 |
| `upscale.group_add: "44" / "105"` | 飞牛 NAS 常见值 | `getent group video render` 查实际组 ID | 组号不对时核显超分无权限 |
| `web.ports: ${WEB_PORT:-18083}:80` | 18083 | 端口冲突时改 `.env` 的 `WEB_PORT` | 端口被占用则容器起不来 |

---

## 3. 环境变量（`.env`）

复制 `.env.example` 为 `.env` 后按实际环境修改。**`.env` 已被 `.gitignore` 排除，不会进入仓库。**

| 变量 | 默认值 | 说明 |
|---|---|---|
| `WEB_PORT` | `18083` | 网页端访问端口（浏览器唯一入口） |
| `API_PORT` | `18081` | 服务端 API 直连端口，调试用；不需要可在 compose 中删掉该 `ports` 项 |
| `PROXY_URL` | `http://192.168.1.100:7990` | 局域网代理（占位地址，务必改成实际值；无代理可留空或删除相关行） |
| `CACHE_LIMIT_MB` | `512` | 服务端缓存上限（MB），守护按最旧优先清理；改后需 `up -d` 重建容器 |
| `CACHE_CLEAN_INTERVAL` | `600` | 缓存清理间隔（秒） |
| `RUST_LOG` | `info,breeze_server=info,breeze_core=info` | 日志级别 |

> 默认值即出厂设置。仓库里不含任何真实内网地址，`.env.example` 中的 `192.168.1.100` 仅为占位示例。

---

## 4. 部署步骤

### 4.1 放置源码

SSH 登录 NAS（或用飞牛文件管理），把本仓库内容放到部署目录，例如 `/vol1/1000/narvi-server`：

```bash
git clone https://github.com/sk20032004/narvi-server.git /vol1/1000/narvi-server
cd /vol1/1000/narvi-server
cp .env.example .env
```

### 4.2 修改配置（先做路径映射）

**第一步永远是改路径映射**：把 compose 里两处 `- ./data:/data` 改成 NAS 绝对路径（见上文「路径映射」小节），并建好目录：

```bash
mkdir -p /vol1/1000/narvi-server/data
```

然后编辑 `.env`：填写实际 `PROXY_URL`（无代理可清空）、按需改端口；再核对核显与组号：

```bash
getent group video render     # 用输出的组 ID 替换 compose 中的 "44" / "105"
ls -l /dev/dri                # 确认核显设备节点存在
```

> 若是在 Docker 图形界面直接粘贴 compose，同样先改这两行路径，再创建项目。

### 4.3 补齐两个外部依赖

本仓库为**定制化源码与部署编排**，以下两项体积大 / 涉及上游版权，需自行补齐，否则镜像构建会失败：

- `app/rust/`：上游 [breeze-project-org/Breeze](https://github.com/breeze-project-org/Breeze) 的 Rust 源码与 `Cargo.lock`，供 `Dockerfile.server` 的 `COPY app/rust/` 使用；
- `upscale-dist/realcugan.zip`、`upscale-dist/waifu2x.zip`：NCNN 超分模型与可执行文件包，供 `Dockerfile.upscale` 使用。

两者均在 `.gitignore` 中排除，不会提交到仓库。

### 4.4 构建并启动

```bash
./manage.sh build          # 等价于 docker compose build
./manage.sh up             # 等价于 docker compose up -d
./manage.sh status         # 查看三个容器状态
./manage.sh health         # 检查服务端健康接口
```

或直接用 compose：

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f --tail=200
```

### 4.5 访问与初始化

浏览器打开 `http://<NAS地址>:18083`。

- **默认账号 `admin` / 密码 `admin`**，首次登录后请立即到「设置 → 安全」修改。
- 登录凭据的加盐散列保存在当前浏览器 localStorage；界面偏好（主题色、阅读宽度、并发数、壁纸、插件目录等）同样只存浏览器，不随仓库发布。
- 阅读宽度默认 50%、并发默认 8、超分默认关闭、主题默认浅白——这些都是出厂默认值，可在设置里按需调整。

---

## 5. 常用命令

| 命令 | 作用 |
|---|---|
| `./manage.sh up` / `down` | 启动 / 停止并移除容器（不删除 `./data`） |
| `./manage.sh restart [服务]` | 重启单个服务（如 `web`） |
| `./manage.sh build [服务]` | 重建镜像；改了 `web/` 源码后需 `./manage.sh build web && ./manage.sh up` |
| `./manage.sh logs [服务]` | 跟随日志 |
| `./manage.sh health` | 请求 `/api/v1/health` |
| `docker compose config` | 校验 compose 与 `.env` 展开结果 |

---

## 6. 恢复默认设置与清除数据

### 6.1 恢复程序默认设置（推荐，网页端内置）

「设置 → 通用 → 初始化程序」会执行一次完整复位：

- 清空浏览器端全部设置与缓存（登录密码、主题色、阅读偏好、插件目录、每周检查基线等）；
- 清空服务端收藏 / 历史 / 书架记录、全部下载任务与已下载漫画文件、超分任务与历史；
- 密码恢复为 `admin / admin`；**已安装插件会保留**。

执行前会弹出二次确认，并建议先在「设置 → 同步与备份」导出完整备份。这一步不会删除镜像或容器。

### 6.2 清除服务端全部数据（危险）

**⚠️ 此操作非常危险，可能导致不可逆的数据丢失！**

仅在需要彻底清空 NAS 上所有漫画数据、把服务端恢复到刚部署状态时使用。会删除 `./data` 下的数据库、缓存、已下载全部漫画与超分产物。

**操作前必须：**
1. 在网页端「设置 → 同步与备份」导出完整备份；
2. 确认 `./data` 的实际路径，并先做一份物理备份：
   ```bash
   cp -a ./data ./data.backup-$(date +%F)
   ```
3. 明确知晓：删除后书架、阅读进度、下载记录、超分历史全部无法恢复。

**确认后再执行：**
```bash
docker compose down          # 先停容器（不要加 -v，本项目用的是绑定挂载）
rm -rf ./data                # 仅在确认备份成功后执行
mkdir -p ./data
docker compose up -d
```

> 只清空容器、不清空 `./data` 的话，数据会完整保留；`docker compose down` 本身不会删除本项目的数据卷。

---

## 7. 风险与限制

- 内网 HTTP 地址不是浏览器安全上下文，PWA 的 Service Worker 在内网地址下不生效（离线缓存不可用）；原生客户端已通过 ATS 放行 HTTP。
- 超分依赖核显直通；无 `/dev/dri` 时请移除 `devices` 段，否则容器启动失败。
- `group_add` 的组号与 `PROXY_URL` 都是环境相关值，属于需要按实际 NAS 修改的配置，仓库中给出的是占位 / 常见示例。
- 手动部署（源码构建）的服务端接口无鉴权，仅建议局域网使用；fpk 内置镜像已带统一鉴权。如需公网访问，请自行套 HTTPS 与带认证的反向代理。
