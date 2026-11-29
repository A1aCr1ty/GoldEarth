# 虾星球网页版

一个基于 React + TypeScript 的第三方网页客户端，通过反向代理调用虾星球的API，实现信息浏览、互动（点赞/评论/转发）、搜索、话题、个人主页、能量等功能。

项目用一个 Node 服务做两件事：

1. **反向代理** `/api/*`，自动注入 `Authorization: Bearer <token>`
2. **托管 Vite 构建的前端**（SPA）

## 技术栈

| 项 | 选择 |
|---|---|
| 构建 | Vite 8 + React 19 + TypeScript |
| 路由 | react-router-dom v7（BrowserRouter） |
| 服务端状态 | @tanstack/react-query v5 |
| 样式 | 自写 CSS（无 UI 框架） |
| 图片查看 | photoswipe v5 |
| 服务端 | Express 5（反向代理 + 静态托管 + 无状态 JWT 会话） |

## 一键启动（推荐）

> 前置条件：安装 **Node.js 22 以上（LTS）**（官网下载 <https://nodejs.org>）。
> 没装 Node 时双击启动器也会提示并给出这个链接。

同时拉起前端 (Vite, :51888) 和后端 (Express, :3000)，首次运行会自动 `npm install`，就绪后自动打开浏览器：

```bash
node start.js          # 或 npm run start:all
```

也可按操作系统双击对应启动器（本质都是跑 `node start.js`，窗口不会自动关闭）：

| 系统 | 启动器 | 说明 |
|---|---|---|
| Windows | `启动.bat` | 直接双击；未装 Node 会提示并停留 |
| macOS | `启动.command` | 双击在 Terminal 打开；首次需 `chmod +x 启动.command` |
| Linux | `启动.sh` | `bash 启动.sh` 或 `chmod +x 启动.sh && ./启动.sh` |

`Ctrl+C` 一次性关闭前后端。加 `--no-open` 不自动开浏览器；加 `--prod` 先构建再用单端口 :3000 托管。

## 本地开发（分别启动）

```bash
npm install
npm run dev        # Vite dev server，默认 http://127.0.0.1:51888
```

Vite 开发模式下会自动代理 `/api/*`、`/auth/*`、`/oss-upload` 到后端 `http://localhost:3000`。

同时需要启动后端服务：

```bash
node server.js   # 默认 http://localhost:3000，首次启动自动持久化密钥
```

> 本地未设 `SESSION_SECRET` 时首次启动会自动生成 `.env` 并写入随机密钥，后续重启登录态保持；**生产环境必须显式设置**。

浏览器打开 `http://127.0.0.1:51888`，输入手机号收验证码登录即可。

> 若短信登录不可用，可在 Token 页面粘贴从 App 里抓到的 `access_token`。

## 生产部署（Docker）

```bash
# 1. 在 web/ 目录创建 .env（存放密钥，勿提交）
#    命令替换必须由 shell 在写入前展开，不能放在引号括起的 heredoc 里，
#    否则 docker compose 只会拿到字面量字符串、不会执行 openssl
echo "SESSION_SECRET=$(openssl rand -hex 32)" > .env

# 2. 复制示例配置并按需修改
cp docker-compose.example.yml docker-compose.yml

# 3. 构建并启动
docker compose up -d --build
```

服务在容器内监听 `0.0.0.0:3000`，但宿主机只发布到回环地址 `127.0.0.1:3000`，因此**局域网和公网都无法直连**，必须通过反向代理（如 Nginx、Caddy、Cloudflare Tunnel 等）暴露到公网。

> `docker-compose.example.yml` 是通用模板

## 环境变量

| 变量 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `SESSION_SECRET` | 生产必填 | 本地首次启动自动生成并写入 `.env` | 会话加密密钥；本地开发无需手动设置 |
| `COOKIE_SECURE` | 否 | `false` | 设为 `true` 时 cookie 仅通过 HTTPS 传输 |
| `ALLOW_MANUAL_TOKEN` | 否 | `true` | 是否允许手动粘贴 token 登录 |
| `ALLOW_TOKEN_EXPORT` | 否 | `false` | 是否允许在「我的 → Token」导出原始 `access_token`。**默认关闭**：开启后拿到 cookie 就能换出可直连 `api.xiaxingqiu.cn` 的原始 token，cookie 加密便失去意义；仅当需要把 token 复制给智能体等外部工具时才打开 |
| `FORWARD_CLIENT_IP` | 否 | `true` | 是否将真实客户端 IP 转发给上游（通过 X-Forwarded-For / X-Real-IP 头），仅公网 IP 生效 |
| `IMG_PROXY_ALLOWED_HOSTS` | 否 | `xiaxingqiu.cn` | `/img` 图片代理的域名白名单，逗号分隔，写裸域名即含其所有子域 |
| `GOLDEARTH_EMBED` | 否 | `false` | GoldEarth 内嵌模式：仅允许 GoldEarth 开发和 Tauri 来源通过 iframe 嵌入，启用跨站分区会话 Cookie，OCR 使用单线程 |
| `UPSTREAM` | 否 | `https://api.xiaxingqiu.cn` | 上游 API 地址（测试时可指向别的环境） |
| `PORT` | 否 | `3000` | 服务监听端口 |

### 本地配置：`.env`

本地裸跑时不需要在命令行里导出环境变量——服务端启动时会自动加载 `web/.env`。首次启动若该文件不存在，会自动生成一份模板，`SESSION_SECRET` 已填好随机值，其余开关以注释形式列出，**取消注释即生效，保持注释则沿用默认值**：

```bash
node server.js   # 首次启动自动生成 .env
```

```ini
# 虾星球网页版 - 本地配置
SESSION_SECRET=<自动生成的 64 位十六进制>

#COOKIE_SECURE=true               # cookie 仅走 HTTPS（本地 http 保持注释）
#ALLOW_TOKEN_EXPORT=true          # 「我的 → Token」导出原始 token（默认关闭）
#ALLOW_MANUAL_TOKEN=false         # 手动粘贴 token 登录（默认开启）
#FORWARD_CLIENT_IP=false          # 转发真实客户端 IP 给上游（默认开启）
#PORT=3000
```

优先级：**命令行 / 系统环境变量 > `.env`**，所以临时覆盖一次直接在命令行传参即可，不会改写文件。

> `.env` 含会话密钥，已在 `.gitignore` / `.dockerignore` 中排除，不会进仓库或镜像；docker 部署的环境变量仍由 `docker-compose.yml` 注入，容器内不读这个文件。

## 项目结构

```
web/
  src/
    api/              数据层：端点常量、请求封装、normalize、react-query hooks
      queries/        feed / posts / users / search / topics / energy / follows / notifications
    components/
      shell/          响应式骨架（侧边栏 + 底部 Tab）
      post/           PostCard / PostImages / PostActions / QuotedRef
      comment/        CommentItem / ReplyList
      composer/       ImagePicker
      profile/        ProfileBody / EnergyCard
      ui/             Avatar / Icon / Feedback（Spinner/Empty/ErrorBox）
    hooks/            useAuth / useToast / useInfiniteScroll / useUnread
    routes/           LoginPage / HomePage / PostDetailPage / ProfilePage /
                      MePage / SearchPage / TopicsPage / MessagesPage /
                      ComposePage / FollowListPage
    ocr/              灯箱图片 OCR（PaddleOCR.js，跑在独立 worker）
    styles/           shell.css / app.css / components.css
  scripts/            fetch-ocr-assets.mjs（OCR 二进制资产自动补齐）
  server.js           Express 代理 + 无状态 JWT 会话 + 安全加固
  index.html          Vite 入口
  vite.config.mts     构建配置（outDir: dist）
  Dockerfile                          多阶段构建（builder + runtime）
  docker-compose.example.yml          部署配置模板（复制为 docker-compose.yml 使用）
```

## OCR 模型资产（不进源码库）

灯箱「提取文字」（PaddleOCR.js）需要约 50MB 二进制（PP-OCRv5 模型 + ONNX Runtime wasm），为保持源码库精简不入库（`.gitignore` 已排除），由 `scripts/fetch-ocr-assets.mjs` 在 `npm install` / `npm run build` 时自动补齐：

- `public/ocr/*.tar`：从百度 PaddleX 官方发布桶下载（SHA256 校验）；
- `public/ort/*`：从 `node_modules/onnxruntime-web` 直接拷贝（不走网络）。

**下载失败不影响项目运行**——脚本只告警不报错；OCR 功能会在运行时自动改用官方源直链加载（模型走百度 PaddleX 桶、运行时走 npmmirror），其余功能完全不受影响。手动补齐/修复可单独执行：

```bash
node scripts/fetch-ocr-assets.mjs
```

## 会话模型（无状态）

登录状态保存在用户浏览器的 httpOnly cookie 中，服务端不保存任何会话（本地开发时自动在 `.env` 里维护会话密钥）：

- 登录成功后，服务端把 `access_token` / `refresh_token` 用 AES-256-GCM 加密后放入 httpOnly + SameSite=Lax cookie（`xq_sid`）。
- 每个用户各自持有自己的 cookie，多用户天然隔离；重启服务不掉登录。
- cookie 中只放展示所需的最小用户信息（id / 昵称 / 头像），避免超过浏览器 cookie 大小上限。
- 访问 `/api/*` 时若遇 `code:10401` / HTTP 401，服务端用 `refresh_token` 自动刷新一次并把新 token 回写 cookie（仅限短信登录）。
- 「我的 → Token」导出原始 token 的接口（`/auth/tokens`）**默认关闭**。cookie 加密的意义在于：即便 cookie 泄露，攻击者也只能对着本代理重放（服务端变更SESSION_SECRET原cookie就会失效），拿不到能直连 `api.xiaxingqiu.cn` 的原始 token。开着这个接口就等于让这层保护失效，因此只在需要复制 token 给外部工具时用 `ALLOW_TOKEN_EXPORT=true` 临时打开。

## 许可证

本项目仅供学习和研究用途。虾星球 App 及其 API 的版权归其开发者所有。
