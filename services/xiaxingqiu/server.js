// 虾星球网页版 - 本地代理 + 静态托管（无状态 JWT 会话）
// 作用：
//  1. 托管 dist/ 下的静态前端（Vite 构建产物）
//  2. 反向代理 /api/* -> https://api.xiaxingqiu.cn/api/* ，自动注入 Bearer token
//  3. 处理短信登录 / 手机登录 / 登出 / 状态查询
//
// 会话模型：**无状态**。登录成功后把 access/refresh token 用 **AES-256-GCM 加密**
// 后放进 httpOnly + Secure cookie 下发给浏览器；服务端不保存任何会话、不写任何文件。
// 每个用户各自持有自己的登录态（多用户天然隔离），重启服务不掉登录，关浏览器重开仍在。
// 加密密钥临时从 SESSION_SECRET 派生，生产环境必须设置该环境变量。
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { isIP } = require('net');
const { Readable, Transform } = require('node:stream');
const dns = require('dns').promises;
const fs = require('fs');

// ---- 配置加载：本地 .env ----
// docker 部署由 compose 注入环境变量、容器内无 .env（.dockerignore 已排除）；
// 本地裸跑时由服务端自动加载 .env，免去在命令行里导出一堆变量。
// 优先级：命令行/系统环境变量 > .env 文件，显式设置永不被文件覆盖。
const ENV_FILE = path.join(__dirname, '.env');
const LEGACY_SECRET_FILE = path.join(__dirname, '.session_secret'); // 旧版密钥文件，启动时并入 .env

// 极简 .env 解析（不引入第三方依赖）：支持 # 注释、空行、引号包裹的值。
function loadDotenv() {
  let text;
  try { text = fs.readFileSync(ENV_FILE, 'utf8'); } catch { return; } // 无 .env，直接跳过
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue; // 没有键名或没有 =，跳过
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

// 生成本地 .env 模板：SESSION_SECRET 必须写明文（要被加载），其余开关以注释形式列出，
// 取消注释即生效，保持注释则沿用代码里的默认值。已存在的 .env 只补缺失的密钥行，
// 用户改过的其它内容原样保留。
function ensureLocalEnv(secret) {
  let existing = '';
  try { existing = fs.readFileSync(ENV_FILE, 'utf8'); } catch { /* 尚未生成 */ }
  if (existing.trim()) {
    if (/^SESSION_SECRET\s*=/m.test(existing)) return; // 已有密钥行，不动用户的文件
    fs.writeFileSync(ENV_FILE, `SESSION_SECRET=${secret}\n\n${existing}`, { encoding: 'utf8', mode: 0o600 });
    return;
  }
  const body = [
    '# 虾星球网页版 - 本地配置',
    '# 服务端启动时自动加载本文件；命令行或系统里已设的环境变量优先于此文件。',
    '# docker 部署不读本文件（.dockerignore 已排除），环境变量由 docker-compose 注入。',
    '',
    '# 会话加密密钥：自动生成，请勿泄露。删掉这行（或整个文件）会生成新密钥，所有人需重新登录',
    `SESSION_SECRET=${secret}`,
    '',
    '# cookie 仅通过 HTTPS 传输（本地一般是 http，保持注释即可）',
    '#COOKIE_SECURE=true',
    '',
    '# 「我的 → Token」导出原始 access_token：默认关闭，开启后 cookie 加密便挡不住 token 外泄',
    '#ALLOW_TOKEN_EXPORT=true',
    '',
    '# 手动粘贴 token 登录（默认开启，设 false 关闭）',
    '#ALLOW_MANUAL_TOKEN=false',
    '',
    '# 转发真实客户端 IP 给上游（默认开启，设 false 关闭）',
    '#FORWARD_CLIENT_IP=false',
    '',
    '# 服务监听端口 / 绑定地址',
    '#PORT=3000',
    '#HOST=0.0.0.0',
    '',
  ].join('\n');
  fs.writeFileSync(ENV_FILE, body, { encoding: 'utf8', mode: 0o600 });
}

loadDotenv();

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
// 可用 UPSTREAM 环境变量指向测试上游（默认生产地址，行为不变）
const UPSTREAM = process.env.UPSTREAM || 'https://api.xiaxingqiu.cn';
const GOLDEARTH_EMBED = process.env.GOLDEARTH_EMBED === 'true';
const FRAME_ANCESTORS = GOLDEARTH_EMBED
  ? "'self' http://127.0.0.1:1420 http://localhost:1420 http://tauri.localhost https://tauri.localhost tauri://localhost"
  : "'none'";

// ---- JWT 签名密钥 ----
// 优先级：环境变量 > .env > 本地首次自动生成（写入 .env）。生产环境必须显式提供。
const SESSION_SECRET = process.env.SESSION_SECRET || (() => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('生产环境必须设置 SESSION_SECRET 环境变量（或提供 .env）');
  }
  // 迁移旧版 .session_secret 的密钥，老用户重启后登录态保持
  let secret = '';
  let migrated = false;
  try {
    secret = fs.readFileSync(LEGACY_SECRET_FILE, 'utf8').trim();
    if (secret) migrated = true;
  } catch { /* 无旧文件 */ }
  if (!secret) secret = crypto.randomBytes(32).toString('hex');
  ensureLocalEnv(secret);
  console.log('[info] 已生成本地配置 → .env（含会话密钥，重启后登录态保持）。');
  if (migrated) console.log('[info] 旧版 .session_secret 的密钥已并入 .env，该文件现已无用，可删除。');
  return secret;
})();

const COOKIE = 'xq_sid';
const COOKIE_MAX_AGE = 30 * 24 * 3600; // 30 天
const SECURE_TRANSPORT = process.env.COOKIE_SECURE === 'true';
const COOKIE_SECURE = SECURE_TRANSPORT || GOLDEARTH_EMBED; // 内嵌跨站 Cookie 必须使用 SameSite=None + Secure
const COOKIE_SAME_SITE = GOLDEARTH_EMBED ? 'None' : 'Lax';
const COOKIE_PARTITIONED = GOLDEARTH_EMBED ? '; Partitioned' : '';
const ALLOW_MANUAL_TOKEN = process.env.ALLOW_MANUAL_TOKEN !== 'false'; // 手动粘贴 token 兜底，默认开启，可设 false 关闭
// 导出原始 access_token（/auth/tokens）。默认关闭：该接口会把加密 cookie 保护的
// 原始 token 明文交还给浏览器——偷到 cookie 的人本只能对着本代理重放，开了它
// 就能直接换出打 api.xiaxingqiu.cn 的原始 token，等于让 cookie 加密失去意义。
// 只有需要把 token 复制给 hermes 等外部工具时才显式设 ALLOW_TOKEN_EXPORT=true。
const ALLOW_TOKEN_EXPORT = process.env.ALLOW_TOKEN_EXPORT === 'true';
const FORWARD_CLIENT_IP = process.env.FORWARD_CLIENT_IP !== 'false'; // 转发真实客户端 IP 给上游，默认开启，可设 false 关闭

// 位于 Cloudflare Tunnel 之后，信任代理头（X-Forwarded-For / CF-Connecting-IP）
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

// ---- cookie 解析 ----
function parseCookies(header) {
  const o = {};
  if (!header) return o;
  header.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i <= -1) return;
    try {
      o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
    } catch { /* 畸形 % 序列：这个 cookie 按未带处理，别把整个请求打成 500 */ }
  });
  return o;
}
app.use((req, _res, next) => {
  req.cookies = parseCookies(req.headers.cookie);
  next();
});

// ---- 安全响应头 ----
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!GOLDEARTH_EMBED) res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  // HSTS：只在 Secure cookie（HTTPS 部署）时下发，纯 HTTP 内网部署不误锁。
  if (SECURE_TRANSPORT) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  // 跨域隔离：解锁 worker 里的 SharedArrayBuffer，让灯箱 OCR 的 ONNX Runtime
  // 能跑多线程 wasm。用 credentialless 而非 require-corp：本站展示的 OSS 图片
  // 是跨域且不带 CORP 头的，credentialless 下它们作为不透明响应仍能正常显示
  // （前端只在灯箱里显示图片、从不读取像素，污染与否无所谓；OSS 鉴权走 URL
  // 里的 auth_key 查询参数，不依赖 cookie，credentialless 也不会影响图片加载）。
  // 独立运行时通过跨域隔离启用 OCR 多线程 wasm。GoldEarth 内嵌模式不能假设
  // 嵌入方也开启 COOP/COEP，因此由 OCR 运行时退回单线程，避免整个 iframe 被 WebView 拒绝。
  if (!GOLDEARTH_EMBED) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  }
  // CSP：只允许加载同源脚本/样式，图片允许 HTTPS 和 data URI，API 只连自有域名。
  // xiaxingqiu.cn 下的所有子域（api. / img. 等）都是同一业务，统一放行裸域名 + 通配。
  // 'wasm-unsafe-eval'：灯箱 OCR（PaddleOCR.js → ONNX Runtime Web / OpenCV.js）
  // 的 WebAssembly 编译需要；模型 tar 与 ORT wasm 默认同源自托管（scripts/
  // fetch-ocr-assets.mjs 补齐，不进源码库），资产缺失时才走官方源兜底：
  // bcebos 是百度 PaddleX 官方模型桶，npmmirror 是 onnxruntime-web 的 npm 镜像，
  // connect-src 对这两个域放行即为此兜底。
  // 'unsafe-eval'：opencv-js 内部用 new Function 序列化消息处理器，不放开则启动即报错。
  // connect-src 的 data: 为内联 base64 wasm 让路——OpenCV.js 把 wasm 打成
  // base64 data-URI 用 fetch() 拉取，不放行则 instantiate 卡在 CSP 上。
  // data: 只能承载内联数据、不能发起网络请求，放开它不会扩大 SSRF/外发面。
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' https: data:; connect-src 'self' data: https://xiaxingqiu.cn https://*.xiaxingqiu.cn " +
    "https://paddle-model-ecology.bj.bcebos.com https://registry.npmmirror.com; " +
    `font-src 'self'; frame-ancestors ${FRAME_ANCESTORS}`);
  next();
});

// ---- 会话加密（AES-256-GCM），无第三方依赖 ----
// 载荷（含 access_token/refresh_token）整体加密，拿到 cookie 也解不出原始 token；
// GCM 认证标签同时保证完整性（防篡改）。
// 密钥派生：每份 cookie 带随机盐，HKDF-SHA256(SESSION_SECRET, salt) 派生数据密钥，
// 密文前缀 4 字节 magic 'ses2'。旧格式（单步 sha256(SESSION_SECRET)、无盐）只在
// 解密时兼容读取，会话续期重签时自动升级成新格式——不保留旧读法的话，改派生方式
// 会让所有已登录会话当场失效。magic 4 字节让旧密文误判成新格式的概率是 2^-32。
if (process.env.NODE_ENV === 'production' && String(SESSION_SECRET).length < 32) {
  console.warn('警告：SESSION_SECRET 过短（建议 32 字节以上随机串），会话加密强度不足');
}
const LEGACY_ENC_KEY = crypto.createHash('sha256').update(SESSION_SECRET).digest();
const V2_MAGIC = Buffer.from('ses2');

function deriveEncKey(salt) {
  return Buffer.from(crypto.hkdfSync('sha256', SESSION_SECRET, salt, 'xiaxingqiu-web-session', 32));
}

function encryptSession(s) {
  const salt = crypto.randomBytes(16);
  const key = deriveEncKey(salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(s), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([V2_MAGIC, salt, iv, tag, enc]).toString('base64url');
}

function decryptGcm(key, iv, tag, data) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(decipher.update(data, null, 'utf8') + decipher.final('utf8'));
}

function decryptSession(tok) {
  try {
    const buf = Buffer.from(tok, 'base64url');
    let s;
    if (buf.length > 4 && buf.subarray(0, 4).equals(V2_MAGIC)) {
      // v2：magic(4) + salt(16) + iv(12) + tag(16) + data
      if (buf.length < 4 + 16 + 12 + 16) return null;
      s = decryptGcm(deriveEncKey(buf.subarray(4, 20)), buf.subarray(20, 32), buf.subarray(32, 48), buf.subarray(48));
    } else {
      // 旧格式：iv(12) + tag(16) + data
      if (buf.length < 12 + 16) return null;
      s = decryptGcm(LEGACY_ENC_KEY, buf.subarray(0, 12), buf.subarray(12, 28), buf.subarray(28));
    }
    if (typeof s.exp !== 'number' || s.exp * 1000 < Date.now()) return null; // 缺 exp / 已过期
    delete s.exp;
    return s;
  } catch { return null; }
}
// 注意：这些 helper 一律用 res.append——一次响应要下多个 Set-Cookie（扫码登录成功时
// 会话 cookie 和 qr cookie 清除同响应），setHeader 会互相覆盖（踩过：会话被 qr 清除
// 覆盖，登录“成功”却始终不生效）。
function setSessionCookie(res, s) {
  const token = encryptSession({ ...s, exp: Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE });
  res.append('Set-Cookie',
    `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=${COOKIE_SAME_SITE}${COOKIE_SECURE ? '; Secure' : ''}${COOKIE_PARTITIONED}`);
}
function getSession(req) {
  const t = req.cookies[COOKIE];
  if (!t) return null;
  return decryptSession(t); // parseCookies 已解码过一次，再解一次遇到字面 % 会抛
}
function clearSessionCookie(res) {
  res.append('Set-Cookie',
    `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=${COOKIE_SAME_SITE}${COOKIE_SECURE ? '; Secure' : ''}${COOKIE_PARTITIONED}`);
}

// cookie 里只放展示所需的最小用户信息，避免 JWT 超过浏览器 cookie 大小上限（~4KB）
function slimUser(u) {
  if (!u) return null;
  return {
    id: u.user_id ?? u.id ?? u.userId,
    nickname: u.nickname ?? u.name,
    avatar: u.avatar,
  };
}

// 从任意响应里找出「当前用户 id」。上游大量响应里带 user_id/uid，用它反查比猜路径更稳。
const USER_ID_KEY_RE = /^(user_id|userId|uid|owner_id|creator_id)$/;
function findUserId(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 3) return null;
  if (Array.isArray(node)) {
    for (const it of node.slice(0, 3)) {
      const r = findUserId(it, depth + 1);
      if (r) return r;
    }
    return null;
  }
  for (const [k, v] of Object.entries(node)) {
    if (USER_ID_KEY_RE.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v)) return String(v);
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') {
      const r = findUserId(v, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

// 尝试推断 token 对应的用户（仅 GET，绝不写）。用于手动粘贴 token 时补齐会话里的用户快照。
// 判定必须经过 /api/v1/users/{id} 回查确认，避免把别人的 id 当成自己。
async function resolveSessionUser(token, cip) {
  const candidates = [];
  // 1) JWT 载荷里的 sub / user_id / uid
  const seg = String(token).split('.')[1];
  if (seg && String(token).split('.').length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      for (const k of ['sub', 'user_id', 'userId', 'uid', 'id']) {
        if (payload && payload[k]) candidates.push(String(payload[k]));
      }
    } catch { /* 不是 JWT，忽略 */ }
  }
  for (const c of candidates) {
    const u = await fetchUserById(c, token, cip);
    if (u) return u;
  }
  // 2) 只读接口响应里出现过的 user_id
  for (const p of ['/api/v1/users/me/settings', '/api/v1/wallet/balance', '/api/v1/interest-tags']) {
    try {
      const r = await callUpstream(p, { method: 'GET', token, clientIp: cip });
      if (r.json && r.json.code === 0) {
        const id = findUserId(r.json.data);
        if (id) {
          const u = await fetchUserById(id, token, cip);
          if (u) return u;
        }
      }
    } catch { /* 忽略 */ }
  }
  return null;
}

async function fetchUserById(id, token, cip) {
  try {
    const r = await callUpstream('/api/v1/users/' + encodeURIComponent(id), { method: 'GET', token, clientIp: cip });
    if (r.json && r.json.code === 0 && r.json.data) {
      const u = slimUser(r.json.data);
      // 回查确认：响应带了 id 且与请求不一致，说明猜错了，弃用
      if (u && u.id && String(u.id) !== String(id)) return null;
      // 响应缺 id 字段（结构差异）时用请求的 id 补上：请求的就是 /users/{id} 且业务码为 0，
      // 这份数据就归属该 id。不补的话会话里会挂上没有 id 的用户快照，/auth/status 每次都重试补齐
      if (u && u.nickname) return { ...u, id: u.id || String(id) };
    }
  } catch { /* 忽略 */ }
  return null;
}

// ---- 简易内存限流（单实例足够）：短信发送/登录按 IP + 手机号限频，防轰炸 ----
const rateBuckets = new Map();
const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets) if (b.reset <= now) rateBuckets.delete(k);
}, 10 * 60 * 1000);
pruneTimer.unref();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const b = rateBuckets.get(key);
  if (!b || b.reset <= now) { rateBuckets.set(key, { count: 1, reset: now + windowMs }); return true; }
  if (b.count >= limit) return false;
  b.count++;
  return true;
}
function clientIp(req) {
  // 只有当直连对端是内网/回环（cloudflared、同机反代）时才采信代理头；
  // 端口直接暴露公网时任何人都能伪造 CF-Connecting-IP / X-Forwarded-For
  // 来绕过 IP 限流（短信防轰炸就靠它）并污染发往上游的 XFF。
  const peer = req.socket.remoteAddress || '';
  const peerTrusted = !peer || isPrivateIp(peer);
  if (peerTrusted && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']);
  if (peerTrusted && req.ip) return req.ip;
  return peer || 'unknown';
}

// ---- 上游请求封装 ----
function upstreamHeaders(token, extraHeaders = {}, accept = 'application/json') {
  const headers = {
    'User-Agent': 'okhttp/4.12.0',
    Accept: accept,
    'Accept-Language': 'zh-CN',
    // 1.0.4 起 content 类接口要求 X-Content-API-Version=2，否则返回 “X-Content-API-Version must be 2”。
    // 同时带上 App 身份头（对应 App 的 buildContentV2Headers，值取自当前 APK 的 app.config）。
    'X-Content-API-Version': '2',
    // V2 引用解析（包括 posts/batch-get）要求与 App 一致的引用保留策略；
    // 否则服务端会把 batch 请求按无效上下文拒绝为 90004。
    'X-Content-Reference-Policy': 'preserve-blocked-reference-v1',
    'X-App-Platform': 'android',
    'X-App-Version': '1.0.11',
    'X-App-Build': '45',
    ...extraHeaders,
  };
  if (token) headers.Authorization = 'Bearer ' + token;
  return headers;
}

async function fetchUpstream(upath, { method = 'GET', body, token, extraHeaders = {}, accept = 'application/json', clientIp: cip } = {}) {
  const url = UPSTREAM + upath;
  const headers = upstreamHeaders(token, extraHeaders, accept);
  const isBodyless = method === 'GET' || method === 'HEAD';
  if (!isBodyless && body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  // 转发真实客户端 IP：让上游行为与真实 App 一致（IP 归属地、地理位置分发等）
  // 只转发公网 IP，内网/回环地址不转发（无意义且泄露网络拓扑）
  // 可通过 FORWARD_CLIENT_IP=false 关闭
  if (FORWARD_CLIENT_IP && cip && !isPrivateIp(cip)) {
    headers['X-Forwarded-For'] = cip;
    headers['X-Real-IP'] = cip;
  }
  const opt = { method, headers };
  if (!isBodyless && body !== undefined && body !== null) opt.body = JSON.stringify(body);
  // 上游不设超时会被挂住（undici 默认 300s）：非流式请求给 30s 上限。
  // SSE（AI 流式输出）能跑几分钟，显式不加超时。
  if (accept !== 'text/event-stream') opt.signal = AbortSignal.timeout(30_000);
  return fetch(url, opt);
}

async function callUpstream(upath, options = {}) {
  const r = await fetchUpstream(upath, options);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, json, text };
}

async function pipeUpstreamStream(upath, options, res) {
  const r = await fetchUpstream(upath, { ...options, accept: 'text/event-stream' });
  res.status(r.status);
  // 强制 SSE 语义：不透传上游 Content-Type——上游异常时若回 text/html，
  // 本域就会变成同源内容注入面。缓存固定 no-store：带凭证的流式响应不该被缓存。
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  if (!r.body) return res.end();
  const reader = r.body.getReader();
  // 客户端中途断开（关掉 AI 面板）就取消上游读取，别让上游继续生成、白耗能量
  res.on('close', () => { reader.cancel().catch(() => {}); });
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      res.write(Buffer.from(next.value));
    }
  } catch (e) {
    if (!res.headersSent) res.status(502);
  } finally {
    res.end();
  }
}

// 鉴权失败的判定：上游 code === 10401 或 HTTP 401
function isAuthFailed(r) {
  return r.status === 401 || (r.json && r.json.code === 10401);
}

// ---- refresh_token 刷新（单飞 + 结论留档 + 判死）----
//
// 判死口径（宁可漏判、不可误判）：只有上游对 /auth/refresh **本身**返回鉴权失败
// （HTTP 401 或 code 10401）才认定凭证被拒，且连续两次同样拒绝才判死；
// 网络异常、5xx、限流、其他业务码一律按临时故障处理——保留会话，前端继续给「重试」。
// 被拒的 refresh_token 不会被消耗（轮换只发生在刷新成功时），拿同一 token 复核是安全的。
//
// 单飞 + 结论留档：并发请求共用一次刷新，且刷新结论要按旧 refresh_token 留档一段时间。
// 上游会轮换 refresh_token（响应里带新的）：结论不留档的话，晚一拍到的请求会拿着已作废的
// 旧 token 再刷一次 → 被拒 → 把健康会话误判成死亡（实测踩过：5 个并发请求 4 个被误杀）。
// 同一浏览器的 cookie 是共享的，轮换后新 cookie 立即全局生效，会拿旧 token 来的只可能是
// 轮换瞬间还在途的并发请求——留档窗口足够覆盖；别的设备拿旧 token 来则是真被轮换作废，
// 判死是准确的。
const refreshFlights = new Map(); // refresh_token -> { promise, at }
const REFRESH_VERDICT_TTL = 5 * 60 * 1000;
const REFRESH_VERDICT_CAP = 500;

function refreshSession(s, cip) {
  const key = s.refresh_token;
  const now = Date.now();
  const hit = refreshFlights.get(key);
  if (hit && now - hit.at < REFRESH_VERDICT_TTL) return hit.promise;
  for (const [k, v] of refreshFlights) if (now - v.at >= REFRESH_VERDICT_TTL) refreshFlights.delete(k);
  if (refreshFlights.size >= REFRESH_VERDICT_CAP) refreshFlights.delete(refreshFlights.keys().next().value);
  const promise = doRefresh(s, cip).then((verdict) => {
    // 临时故障不留档：RT 没被消耗，稍后重刷是安全的，也便于上游恢复后立刻续上
    if (!verdict.session && !verdict.dead) refreshFlights.delete(key);
    return verdict;
  });
  refreshFlights.set(key, { promise, at: now });
  return promise;
}

// 返回 { session }（刷新成功，session 为合并后的新会话）、{ dead: true }（判死）或 {}（临时故障）
async function doRefresh(s, cip) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (s.kind === 'web') {
        // 扫码登录的 web 会话：refresh 凭证是 cookie，新凭证只在上游 Set-Cookie 里返回。
        // 实测（2026-10-04）：POST /api/v1/web/auth/refresh 带 xiaxingqiu_web_refresh →
        // 200 + 轮换出新的 access JWT 与 refresh token（两者都轮换）。
        const wr = await fetchUpstream('/api/v1/web/auth/refresh', {
          method: 'POST',
          extraHeaders: { Cookie: 'xiaxingqiu_web_refresh=' + (s.refresh_token || '') },
          clientIp: cip,
        });
        const wText = await wr.text();
        let wJson = null;
        try { wJson = JSON.parse(wText); } catch { /* 非 JSON */ }
        const setCookie = wr.headers.get('set-cookie') || '';
        const newAccess = pickSetCookieValue(setCookie, 'xiaxingqiu_web_access');
        const newRefresh = pickSetCookieValue(setCookie, 'xiaxingqiu_web_refresh');
        if (wJson && wJson.code === 0 && newAccess) {
          return { session: { ...s, access_token: newAccess, refresh_token: newRefresh || s.refresh_token } };
        }
        if (!isAuthFailed({ status: wr.status, json: wJson })) return {}; // 5xx/限流/业务码：临时
        continue; // 鉴权被拒：重试一次（与 app refresh 的两次口径一致）
      }
      const rr = await callUpstream('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refresh_token: s.refresh_token },
        clientIp: cip,
      });
      if (rr.json && rr.json.code === 0 && rr.json.data) {
        const nd = rr.json.data;
        return {
          session: {
            ...s,
            access_token: nd.access_token || nd.accessToken || s.access_token,
            refresh_token: nd.refresh_token || nd.refreshToken || s.refresh_token,
          },
        };
      }
      if (!isAuthFailed(rr)) return {}; // 非鉴权失败（5xx/限流/业务码）：临时
    } catch {
      return {}; // 网络故障：临时
    }
  }
  return { dead: true };
}

// ---- 鉴权路由 ----
// 上游要求 country_code 带正号（App 端 PHONE_REGION_DEFAULT = '+86'）。
// 前端可能传 "86"、"+86"、"+ 86" 或空串，这里统一归一化，缺省按国内 +86 处理。
function normalizeCountryCode(raw) {
  const digits = String(raw == null ? '' : raw).replace(/[^\d]/g, '');
  return digits ? '+' + digits : '+86';
}

app.post('/auth/sms/send', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit('sms-ip:' + ip, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ code: -1, msg: '发送过于频繁，请稍后再试' });
  }
  // 限流键按纯数字归一化：+86138… / 0086… / 138… 是同一个号，不能各占一个桶绕过频控。
  const phoneDigits = String((req.body && req.body.phone) || '').replace(/[^\d]/g, '');
  if (phoneDigits && !rateLimit('sms-phone:' + phoneDigits, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ code: -1, msg: '该手机号发送过于频繁，请稍后再试' });
  }
  // 只透传短信接口认识的字段（前端 sendSms 就只发这两个），不转发客户端塞的任意字段。
  const body = {
    phone: String((req.body && req.body.phone) || ''),
    country_code: normalizeCountryCode(req.body && req.body.country_code),
  };
  const r = await callUpstream('/api/v1/auth/sms/send', { method: 'POST', body, clientIp: ip });
  res.status(r.status).json(r.json || { ok: false, raw: r.text });
});

app.post('/auth/phone/login', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit('login-ip:' + ip, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ code: -1, msg: '登录尝试过于频繁，请稍后再试' });
  }
  const phone = String(req.body.phone || '');
  const code = String(req.body.sms_code != null ? req.body.sms_code : req.body.code || '');
  if (phone.length < 8 || phone.length > 15) {
    return res.status(400).json({ code: -1, msg: '手机号格式不正确' });
  }
  if (code.length < 4) {
    return res.status(400).json({ code: -1, msg: '验证码格式不正确' });
  }
  // 上游要求完整的隐私协议同意字段，缺一则报 “请先阅读并同意隐私政策” 或 “request body must be valid JSON”
  const body = {
    country_code: normalizeCountryCode(req.body.country_code),
    phone,
    sms_code: code,
    privacy_policy_version: '1.0',
    terms_version: '1.0',
    client_version: '1.0.11',
    consent_scene: 'phone_login',
  };
  const r = await callUpstream('/api/v1/auth/phone/login', { method: 'POST', body, clientIp: ip });
  if (r.json && r.json.code === 0 && r.json.data) {
    const d = r.json.data;
    const access = d.access_token || d.accessToken;
    // 上游响应结构异常（code 0 但没给 token）时不落 cookie：空 token 会话会让后续
    // 所有 /api 调用 401 并不断触发刷新。
    if (!access) {
      return res.status(502).json({ code: -1, msg: '登录响应缺少 access_token，请稍后重试', raw: d });
    }
    setSessionCookie(res, {
      // kind 记录登录方式：手机登录有 refresh_token，/api 代理过期自动续期
      kind: 'phone',
      access_token: access,
      refresh_token: d.refresh_token || d.refreshToken,
      expires_at: d.expires_at || d.expiresAt,
      user: slimUser(d.user || null),
    });
    return res.json({ ok: true, user: slimUser(d.user || null) });
  }
  res.status(r.status).json(r.json || { ok: false, raw: r.text });
});

// ---- 扫码登录（App 1.0.9 扫网页二维码确认登录）----
// 契约来自 1.0.9 包反编译 + 2026-10-04 线上实测：
//   1. 浏览器 POST /api/v1/web/auth/qr-sessions（带隐私协议字段）→ 返回 session_id + qr_payload，
//      并 Set-Cookie xiaxingqiu_web_qr（Path=/api/v1/web/auth, Max-Age=600）——上游靠这个
//      cookie 识别「是哪个浏览器在等登录」；
//   2. 浏览器轮询 GET /api/v1/web/auth/qr-sessions/{session_id}，必须带上述 cookie，
//      返回 {status:'pending'|..., authenticated, consumed, reissued, expires_at}；
//   3. App 扫描二维码（内容为 xiaxingqiu://web-login?t=<43位token>）→ POST scan → 用户确认。
// 上游那个 cookie 是 HttpOnly 且 Path 锁死在上游路径上，浏览器到不了我们页面，所以用
// 自己的 cookie 中转：创建时把上游 Set-Cookie 的值存进我们的 cookie，轮询时再原样发回
// 上游。cookie 名带 session_id 做隔离——单一名字（xxq_web_qr）是按域名单值的，多开登录
// 页签会互相覆盖对方的会话 cookie：上游查不到自己会话的 cookie 就报失效，前端自动换码
// 又反过来覆盖对方，形成「二维码频繁刷新」的互踩风暴。确认成功后按 phone/login 落会话。
const QR_COOKIE_PREFIX = 'xxq_web_qr_';
const QR_COOKIE_MAX_AGE = 600; // 上游会话实测约 2 分钟即失效，cookie 留足余量
// 扫码状态只在发生变化时打日志，避免每 2 秒轮询刷屏
const qrLastStatus = new Map();

function qrCookieName(sid) {
  return QR_COOKIE_PREFIX + sid;
}
function setQrCookie(res, sid, value) {
  res.append('Set-Cookie',
    `${qrCookieName(sid)}=${encodeURIComponent(value)}; Path=/auth; Max-Age=${QR_COOKIE_MAX_AGE}; HttpOnly; SameSite=${COOKIE_SAME_SITE}${COOKIE_SECURE ? '; Secure' : ''}${COOKIE_PARTITIONED}`);
}
function clearQrCookie(res, sid) {
  res.append('Set-Cookie',
    `${qrCookieName(sid)}=; Path=/auth; Max-Age=0; HttpOnly; SameSite=${COOKIE_SAME_SITE}${COOKIE_SECURE ? '; Secure' : ''}${COOKIE_PARTITIONED}`);
}
// Node fetch 的 headers.get('set-cookie') 会把多个 Set-Cookie 用 ',' 拼成一个字符串；
// cookie 属性里可能自带逗号（Expires），按 ',' 拆分会把凭证切坏。优先用 getSetCookie()
// 拿到的独立数组，逐条解析。
function setCookieLines(headers) {
  if (headers && typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list) && list.length) return list;
  }
  const raw = headers && headers.get('set-cookie');
  return raw ? [raw] : [];
}

// 上游 Set-Cookie: <name>=<value>; Path=...; ... —— 取指定 name 的 value
function pickSetCookieValue(header, name) {
  if (!header) return null;
  for (const part of header.split(',')) {
    const seg = part.split(';')[0].trim();
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    if (seg.slice(0, eq).trim() === name) return seg.slice(eq + 1).trim();
  }
  return null;
}

function pickSetCookieHeaderValue(headers, name) {
  for (const line of setCookieLines(headers)) {
    const value = pickSetCookieValue(line, name);
    if (value) return value;
  }
  return null;
}

// Set-Cookie 里出现的 cookie 名单与值长度（只出名字/长度，不出值——值是凭证）
function cookieMetaIn(headers) {
  const out = [];
  for (const line of setCookieLines(headers)) {
    for (const part of line.split(',')) {
      const seg = part.split(';')[0].trim();
      const eq = seg.indexOf('=');
      if (eq <= 0) continue;
      const name = seg.slice(0, eq).trim();
      const value = seg.slice(eq + 1).trim();
      if (name) out.push(name + ':len=' + value.length);
    }
  }
  return out;
}

app.post('/auth/qr/session', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit('qr-create-ip:' + ip, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ code: -1, msg: '二维码创建过于频繁，请稍后再试' });
  }
  let r;
  try {
    r = await fetchUpstream('/api/v1/web/auth/qr-sessions', {
      method: 'POST',
      body: {
        privacy_policy_version: '1.0',
        terms_version: '1.0',
        client_version: '1.0.11',
        consent_scene: 'web_login',
      },
      clientIp: ip,
    });
  } catch (e) {
    return res.status(502).json({ code: -1, msg: '二维码创建请求失败：' + (e && e.message) });
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!(json && json.code === 0 && json.data && json.data.qr_payload)) {
    return res.status(r.status).json(json || { code: -1, msg: text || '二维码创建失败' });
  }
  const upstreamCookie = pickSetCookieHeaderValue(r.headers, 'xiaxingqiu_web_qr');
  // 不带上游 cookie 也能创建成功但轮询永远查不到会话——与其让用户干等，不如直接报出来
  const d = json.data;
  if (!upstreamCookie) {
    return res.status(502).json({ code: -1, msg: '上游未返回扫码会话 cookie，扫码登录暂不可用', raw: d });
  }
  setQrCookie(res, d.session_id, upstreamCookie);
  // 诊断日志：只打印会话 id 前缀，绝不打印 qr_payload / cookie 值
  console.log('[qr] create ok sid=' + String(d.session_id).slice(0, 8) + '…');
  res.json({
    ok: true,
    session_id: d.session_id,
    qr_payload: d.qr_payload,
    expires_at: d.expires_at,
    poll_after_ms: Number(d.poll_after_ms) > 0 ? Number(d.poll_after_ms) : 2000,
  });
});

app.get('/auth/qr/poll', async (req, res) => {
  // 轮询响应含用户资料/凭证中转，禁止任何缓存
  res.setHeader('Cache-Control', 'no-store');
  const ip = clientIp(req);
  if (!rateLimit('qr-poll-ip:' + ip, 120, 60 * 1000)) {
    return res.status(429).json({ code: -1, msg: '轮询过于频繁，请稍后再试' });
  }
  const sid = String(req.query.session_id || '');
  if (!/^[0-9a-fA-F-]{8,64}$/.test(sid)) {
    return res.status(400).json({ code: -1, msg: 'session_id 不合法' });
  }
  const qrCookie = req.cookies[qrCookieName(sid)];
  if (!qrCookie) {
    // cookie 过期/丢失：浏览器侧无从恢复，让前端重建二维码
    return res.status(200).json({ code: 10526, msg: '二维码已失效，请刷新后重试', data: null });
  }
  // cookie 值排除分隔符/引号/空白：cookie-parser 会 URI 解码，拒绝 ; , 等分隔符防止往上游 Cookie 头注入字段
  if (!/^[^;,\s"\\]{8,512}$/.test(qrCookie)) {
    return res.status(200).json({ code: 10526, msg: '二维码已失效，请刷新后重试', data: null });
  }
  const qrCookieHeader = 'xiaxingqiu_web_qr=' + qrCookie;
  let r;
  try {
    r = await fetchUpstream('/api/v1/web/auth/qr-sessions/' + encodeURIComponent(sid), {
      method: 'GET',
      extraHeaders: { Cookie: qrCookieHeader },
      clientIp: clientIp(req),
    });
  } catch (e) {
    return res.status(502).json({ code: -1, msg: '轮询请求失败：' + (e && e.message) });
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  const d = json && json.data;
  // 诊断日志：扫码流程卡住时，从这里的 code/status 判断是扫码没到上游、还是确认后换凭证失败。
  const pollStatus = String((d && d.status) || '');
  const pollCode = json ? json.code : null;
  const pollKey = String(pollCode) + '|' + pollStatus;
  const shouldLogPoll = !json || pollCode !== 0 || (pollStatus && pollStatus !== 'pending');
  if (shouldLogPoll && qrLastStatus.get(sid) !== pollKey) {
    qrLastStatus.set(sid, pollKey);
    console.log('[qr] poll sid=' + sid.slice(0, 8) + '… http=' + r.status
      + ' code=' + pollCode + ' status=' + pollStatus
      + ' msg=' + String((json && json.msg) || ''));
  }

  if (json && json.code === 0 && d && (d.authenticated === true || d.status === 'confirmed')) {
    // 2026-10-04 真机联调定案：确认后的轮询响应体只有状态标志，真正的凭证在**轮询响应的
    // Set-Cookie** 里——上游发下 xiaxingqiu_web_access（JWT，可直接当 Bearer 用在 /api/v1/*）
    // 和 xiaxingqiu_web_refresh（30 天，经 POST /web/auth/refresh 轮换）。Web 会话是纯
    // cookie 模型，GET /api/v1/web/auth/session 用这对 cookie 取用户资料。
    const webAccess = pickSetCookieHeaderValue(r.headers, 'xiaxingqiu_web_access');
    const webRefresh = pickSetCookieHeaderValue(r.headers, 'xiaxingqiu_web_refresh');
    if (!webAccess) {
      const cookieMeta = cookieMetaIn(r.headers);
      console.log('[qr] confirmed but no web_access cookie; upstream cookies=' + cookieMeta.join(','));
      console.log('[qr] confirmed data_keys=' + Object.keys(d || {}).join(',') + ' top_keys=' + Object.keys(json || {}).join(','));
      // 只回传 cookie 名单，绝不回传值——Set-Cookie 里的 access/refresh 是活凭证，进响应体/前端 DOM 就是泄漏面
      return res.json({
        ok: false,
        needs_token_exchange: true,
        status: d.status || 'confirmed',
        raw: d,
        upstream_cookies: cookieMeta.map((item) => item.split(':')[0]),
        note: '确认响应未携带 web 会话 cookie',
      });
    }
    const webCookieHeader = 'xiaxingqiu_web_access=' + webAccess
      + (webRefresh ? '; xiaxingqiu_web_refresh=' + webRefresh : '');
    let sr;
    try {
      sr = await fetchUpstream('/api/v1/web/auth/session', {
        method: 'GET',
        extraHeaders: { Cookie: webCookieHeader },
        clientIp: clientIp(req),
      });
    } catch (e) {
      return res.json({ ok: false, needs_token_exchange: true, status: 'confirmed', raw: d, session_error: String(e && e.message) });
    }
    const sText = await sr.text();
    let sJson = null;
    try { sJson = JSON.parse(sText); } catch { /* 非 JSON */ }
    const su = sJson && sJson.data;
    if (!(sJson && sJson.code === 0 && su && su.user_id)) {
      console.log('[qr] web session failed http=' + sr.status + ' code=' + (sJson && sJson.code));
      // session 没给出用户：把两步原始内容一并回传，如实展示、便于对齐
      return res.json({
        ok: false,
        needs_token_exchange: true,
        status: 'confirmed',
        raw: d,
        session_status: sr.status,
        session_raw: sJson || sText,
        web_refresh_present: !!webRefresh,
      });
    }
    // web JWT 直接作为 /api 代理的 Bearer；refresh_token 字段存 web refresh（doRefresh 按 kind 分支）
    setSessionCookie(res, {
      kind: 'web',
      access_token: webAccess,
      refresh_token: webRefresh || null,
      expires_at: null,
      user: slimUser(su),
    });
    clearQrCookie(res, sid);
    console.log('[qr] login ok sid=' + sid.slice(0, 8) + '… user_id=' + su.user_id);
    return res.json({ ok: true, status: 'confirmed', user: slimUser(su) });
  }
  // 未确认（pending/scanned/expired）或上游报错（如 10526 已失效）：原样透传给前端
  res.status(r.status).json(json || { code: -1, msg: text || '轮询失败' });
});

// 手动粘贴 token（短信登录不可用时的兜底）。
// 注意：ALLOW_MANUAL_TOKEN 默认开启（只有显式设 false 才关）。
// 该入口能把任意 access token 换成会话，公网部署建议设 ALLOW_MANUAL_TOKEN=false。
// 粘贴的只有 access_token，拿不到 refresh_token，所以这种会话**没有自动续期**——
// 过期后 /api 代理的 refresh 分支不会触发，前端据 loginMode='token' 提示重新登录。
app.post('/auth/token', async (req, res) => {
  if (!ALLOW_MANUAL_TOKEN) return res.status(403).json({ ok: false, msg: '该功能已禁用' });
  const ip = clientIp(req);
  if (!rateLimit('token-ip:' + ip, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ code: -1, msg: '尝试过于频繁，请稍后再试' });
  }
  const access_token = req.body && req.body.access_token;
  if (!access_token) return res.status(400).json({ ok: false, msg: '缺少 access_token' });
  let user = null;
  try {
    // 上游没有「当前用户」这类接口（/api/v1/users/me 会被 {id} 捕获返回「用户不存在」），
    // 只能从 token 本身或只读响应里推断，再回查 /api/v1/users/{id} 确认。
    user = await resolveSessionUser(access_token, clientIp(req));
  } catch { /* 推断不出也没关系：/auth/status 会再试一次 */ }
  setSessionCookie(res, { kind: 'token', access_token, refresh_token: null, expires_at: null, user });
  res.json({ ok: true, user });
});

app.post('/auth/logout', async (req, res) => {
  const s = getSession(req);
  if (s && s.access_token) {
    try { await callUpstream('/api/v1/auth/logout', { method: 'POST', body: {}, token: s.access_token, clientIp: clientIp(req) }); } catch { /* 忽略 */ }
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/auth/status', async (req, res) => {
  const s = getSession(req);
  if (!s) return res.json({ loggedIn: false, user: null, loginMode: null });
  // 老会话 / 手动粘贴 token 的会话里可能没有用户快照，而前端「我的」页需要 userId
  // （上游没有 /users/me，只能靠会话）。这里懒补齐一次并写回 cookie。
  if (!s.user || !s.user.id) {
    try {
      const u = await resolveSessionUser(s.access_token, clientIp(req));
      if (u) {
        s.user = u;
        setSessionCookie(res, s);
      }
    } catch { /* 补不上就保持 null，前端会给出重新登录的提示 */ }
  }
  // loginMode 语义 = 会话能否自动续期（phone=能，token=不能）：
  // 粘贴 token 的会话没有 refresh_token；手机登录但上游没回 refresh_token 的同样续不上，
  // 一并按 token 口径让前端提示重新登录。
  const loginMode = s.refresh_token && s.kind !== 'token' ? 'phone' : 'token';
  res.json({ loggedIn: true, user: s.user || null, loginMode });
});

// 取回加密后的 token（供本账号用户复制给 hermes 等工具使用）。
// 仅凭 httpOnly cookie 鉴权：只有已登录的浏览器能调到，等同于该用户在 /api/* 上的权限。
// refresh_token 不返回：它只用于服务端自动刷新，前端/用户不需要也不应该持有。
//
// 加密设计：密钥 = SHA256(userId + ':' + nonce)，nonce 由前端随机生成（crypto.randomUUID）
// 并通过 X-Token-Nonce 请求头传入。密钥材料被拆到「请求」与「响应」两侧——
// 只看到响应的人（例如响应体被日志 / WAF / 崩溃转储记录下来）拿不到 nonce 就解不出 token。
// nonce 必须是 128 位随机数才有意义：时间戳可预测、可爆破，做不了这个秘密。
// 不做时钟校验：能重放请求的攻击者必然已持有会话 cookie，而有 cookie 就能直接自己
// 发一个新请求，时钟校验挡不住任何真实攻击，只会让时钟漂移的设备用不了。
//
// 威胁模型澄清（别误读这层加密的作用范围）：
//  - 不防 cookie 泄露：cookie 就是会话本身，拿到了直接用，不需要解出 token。
//  - 也不防网络抓包：nonce 在请求头、密文在响应体，两者走同一条 TLS 连接，
//    任何能读响应体的网络观察者同样能读请求头。抓包由公网入口的 HTTPS 挡。
//    真正在明网段（cloudflared→容器这段 HTTP）保护会话的是 cookie 自身的
//    AES-256-GCM——用的是服务端独有的密钥，与本端点无关。
//  - 它只防「只看到响应、看不到请求」的观察者，是窄场景的纵深防御。
//
// 天花板（无法在此解决）：浏览器最终必然拿到明文，所以能同时读请求和响应的攻击者
// （XSS、恶意扩展）总能拿到 token——不过那种情况下攻击者拿 httpOnly cookie 直接
// 打 /api/* 权限完全一样，本端点并不构成额外的提权路径。真正的保密靠的是
// cookie 本身的 AES-256-GCM（密钥只有服务端知道）+ HTTPS。
// 用 POST 而非 GET：返回机密的是动作不是资源，POST 能让中间设备更不易缓存
// （已另设 no-store 双保险）；SameSite=Lax 也使跨站 POST 带不上 cookie。
app.post('/auth/tokens', (req, res) => {
  // 关闭时连会话状态都不暴露，直接拒绝
  if (!ALLOW_TOKEN_EXPORT) {
    return res.status(403).json({ ok: false, disabled: true, msg: '管理员未开启 token 导出功能' });
  }
  const s = getSession(req);
  if (!s) return res.status(401).json({ ok: false, msg: '未登录' });
  const userId = s.user && s.user.id;
  if (!userId) return res.json({ ok: false, msg: '会话中无用户信息，请重新登录' });
  const nonce = String(req.headers['x-token-nonce'] || '');
  // 只做格式兜底（防空 / 防超长），不校验随机性——随机性由前端 crypto.randomUUID 保证
  if (nonce.length < 16 || nonce.length > 128) {
    return res.status(400).json({ ok: false, msg: '缺少有效的 nonce' });
  }
  const key = crypto.createHash('sha256').update(userId + ':' + nonce).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(s.access_token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    token: Buffer.concat([iv, enc, tag]).toString('base64url'),
  });
});

// ---- SSRF 防护：仅允许发送到合法公网 HTTPS 目标 ----
// 判定私网/回环/link-local/CGNAT 地址（含 DNS 解析后），防止转发打到内网服务。
function isPrivateIpV4(ip) {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (p[0] === 10) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 169 && p[1] === 254) return true; // link-local / 云元数据
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
  if (p[0] === 0 || p[0] === 127) return true;
  if (p[0] >= 224) return true; // 224/4 组播、240/4 保留、255.255.255.255 广播
  if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return true; // 192.0.0.0/24、192.0.2.0/24 文档段
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true; // 198.18.0.0/15 基准测试段
  if (p[0] === 198 && p[1] === 51 && p[2] === 100) return true; // 198.51.100.0/24 文档段
  if (p[0] === 203 && p[1] === 0 && p[2] === 113) return true; // 203.0.113.0/24 文档段
  return false;
}
// IPv6：只放行全局单播。回环/未指定/链路本地/唯一本地/多播/文档地址一律拒绝。
// 两个必须拆开处理的绕过向量：
//   - IPv4 映射/兼容地址（::ffff:127.0.0.1、::127.0.0.1）内嵌 IPv4，要取出
//     内嵌地址走 v4 规则，否则能借它们打到 127.0.0.1；
//   - NAT64（64:ff9b::/96）同样内嵌 IPv4，公网 DNS 常见，直接整段拒绝最稳。
function isPrivateIpV6(ip) {
  const v = String(ip).toLowerCase().split('%')[0]; // 去掉 zone id（fe80::1%eth0）
  if (v.length < 2) return true;
  if (v === '::1' || v === '::') return true;
  if (v.startsWith('64:ff9b:')) return true;
  const tail = v.split(':').pop();
  if (tail && tail.indexOf('.') !== -1) return isPrivateIpV4(tail);
  if (v.startsWith('::')) return true; // 未指定/回环/IPv4 兼容十六进制写法（::7f00:1 = 127.0.0.1）
  if (v.startsWith('fc') || v.startsWith('fd')) return true; // fc00::/7 唯一本地
  if (/^fe[89ab][0-9a-f]:/.test(v)) return true; // fe80::/10 链路本地（含云元数据）
  if (v.startsWith('2001:db8')) return true; // 文档地址
  if (v.startsWith('ff')) return true; // 多播
  return false;
}
function isPrivateIp(ip) {
  const v = String(ip || '').trim();
  if (!v) return true;
  return v.indexOf(':') !== -1 ? isPrivateIpV6(v) : isPrivateIpV4(v);
}

/**
 * Clash/Surge 这类本地代理的 fake-ip 模式会把所有域名解析到 198.18.0.0/15
 * （RFC 2544 基准测试段，本机没有任何真实服务会绑在这里），实际连接由代理
 * 转发到公网真实地址。整段按内网拒绝的话，只要用户开着代理，/img 和
 * /oss-upload 就会全部 400——灯箱 OCR 报「图片拉取失败（400）」正是这个原因。
 * 因此这一档单独放行，其余私网/回环/链路本地判定保持不变。
 */
function isFakeIp(ip) {
  const p = String(ip || '').split('.').map(Number);
  return p.length === 4 && p[0] === 198 && (p[1] === 18 || p[1] === 19);
}

async function uploadTargetAllowed(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false; // 只允许 HTTPS
  const host = u.hostname;
  if (isIP(host)) return !isPrivateIp(host);
  const addrs = await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) return false; // fail-closed：解析不出来就不发
  const blocked = addrs.filter((a) => !isFakeIp(a.address) && isPrivateIp(a.address));
  if (blocked.length) {
    // 被拒时留一行现场：这类失败在浏览器里只有一个 400，没有日志很难查
    console.warn('[ssrf] 拒绝目标 %s：解析到内网地址 %s', host, blocked.map((a) => a.address).join(','));
    return false;
  }
  return true;
}

// ---- 图片上传：后端转发到 OSS（规避浏览器跨域）----
// 浏览器把文件 POST 到这里，本机再用 fetch 转发到 OSS 的预签名地址。
// 上传信息通过自定义 header 传递（避免 query 过长）。
// 注意：本端点是 web 版自己搭的「浏览器 → OSS」桥（OSS 预签名地址不给浏览器发 CORS 头，
// App 是直传的），不是虾星球的接口——虾星球侧只有 /api/v1/media/upload-ticket 和
// /media/complete（走 /api/* 原样转发）。upload_url/method/headers 都来自客户端请求头，
// 安全校验全在本函数，改动前先通读。
// 安全：必须登录 + 目标必须为公网 HTTPS（SSRF 防护见上）+ 仅 PUT/POST + 不跟随跳转。
// 不跟随跳转与 /img 同理：公网校验只覆盖初始 URL，跟 30x 会被借道打内网/云元数据。
// 跳转关掉后自定义头只会发往通过校验的初始地址，无需再做头白名单。
app.post('/oss-upload', express.raw({ type: '*/*', limit: '25mb' }), async (req, res) => {
  try {
    const s = getSession(req);
    if (!s) return res.status(401).json({ code: 10401, msg: '未登录' });
    const url = req.headers['x-upload-url'];
    if (!url) return res.status(400).json({ ok: false, msg: '缺少 upload url' });
    if (!(await uploadTargetAllowed(url))) {
      return res.status(400).json({ ok: false, msg: '非法的上传地址' });
    }
    const method = String(req.headers['x-upload-method'] || 'PUT').toUpperCase();
    if (method !== 'PUT' && method !== 'POST') {
      return res.status(400).json({ ok: false, msg: '不支持的上传方法' });
    }
    let headers = {};
    try { headers = JSON.parse(req.headers['x-upload-headers'] || '{}'); } catch { headers = {}; }
    if (!headers['Content-Type'] && !headers['content-type'] && req.headers['content-type']) {
      headers['Content-Type'] = req.headers['content-type'];
    }
    const r = await fetch(url, { method, headers, body: req.body, redirect: 'error', signal: AbortSignal.timeout(120_000) });
    res.status(r.status).json({ ok: r.ok, status: r.status });
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

// ---- /api/* 代理（注入 token + 自动 refresh）----
// Express 5 的 path-to-regexp v8 要求通配符必须命名，故写 /api/*path（v4 的 /api/* 不再合法）
app.all('/api/*path', async (req, res) => {
  const s = getSession(req);
  if (!s) return res.status(401).json({ code: 10401, msg: '未登录' });

  const upath = req.path;
  const query = req.url.slice(req.path.length); // 含 ?
  const method = req.method;
  const isBodyless = method === 'GET' || method === 'HEAD';
  // express.json 只解析 application/json：其它 Content-Type 的请求体不会被解析
  // （req.body 为 undefined），以前会静默以空体转发给上游（multipart 等直接丢数据）。
  // 明确拒绝比静默丢好；前端现有写接口全部走 JSON，不受影响。
  const ctype = String(req.headers['content-type'] || '');
  if (!isBodyless && req.body === undefined && ctype && !/^application\/json\b/i.test(ctype)) {
    return res.status(415).json({ code: -1, msg: `代理暂不支持 Content-Type: ${ctype}，请使用 application/json` });
  }
  const body = isBodyless ? null : req.body;
  const isAiStream = req.headers.accept?.includes('text/event-stream')
    || /^\/api\/v1\/ai\/(insight|chat)$/.test(upath);

  // 统一内容 V2 的写接口在头部携带 Idempotency-Key（幂等防重发），透传给上游
  const extraHeaders = {};
  if (req.headers['idempotency-key']) extraHeaders['Idempotency-Key'] = req.headers['idempotency-key'];
  if (req.headers['x-trace-id']) extraHeaders['X-Trace-Id'] = req.headers['x-trace-id'];

  // AI 解读/追问是 SSE。普通代理会 await r.text()，会把整段流缓存到结束后才返回，
  // 前端因此看不到 APK 中的逐步输出；这里让 SSE 直接穿透代理。
  if (isAiStream) {
    return pipeUpstreamStream(upath + query, { method, body, token: s.access_token, extraHeaders, clientIp: clientIp(req) }, res);
  }

  let r = await callUpstream(upath + query, { method, body, token: s.access_token, extraHeaders, clientIp: clientIp(req) });

  // 鉴权过期：用 refresh_token 刷新一次后重试，并把新 token 回写 cookie
  const cip = clientIp(req);
  if (isAuthFailed(r) && s.refresh_token) {
    const verdict = await refreshSession(s, cip);
    if (verdict.dead) {
      // refresh_token 连续两次被上游明确拒绝：会话已死。清 cookie 并打 session_expired
      // 标记，前端据此把「重试」换成「重新登录」（防误判口径见 refreshSession 注释）。
      clearSessionCookie(res);
      return res.status(401).json({ code: 10401, msg: '登录已过期，请重新登录', session_expired: true });
    }
    if (verdict.session) {
      setSessionCookie(res, verdict.session);
      r = await callUpstream(upath + query, { method, body, token: verdict.session.access_token, extraHeaders, clientIp: cip });
      // 拿刷新出来的新 token 重试仍被鉴权拒绝：留档的刷新结论已过时（例如用户在
      // 别处改了密码）。按判死口径清会话，别让前端拿着裸 401 无限重试。
      if (isAuthFailed(r)) {
        clearSessionCookie(res);
        return res.status(401).json({ code: 10401, msg: '登录已过期，请重新登录', session_expired: true });
      }
    }
    // 临时故障：不动会话、不打标记，返回原响应，前端仍可「重试」
  }

  res.status(r.status).json(r.json || { ok: false, raw: r.text });
});

// ---- 图片同源代理（供前端 OCR 等跨域受限场景使用）----
// 帖子图片托管在上游静态主机（如 img.xiaxingqiu.cn），不带 CORS 响应头：
// 浏览器直接 fetch 会被拦，画进 canvas 会被画布污染。这里转发到本域做同源代理。
//
// 安全边界（改动前务必通读，每条都对应一个实际攻击面）：
//  1. 必须登录；
//  2. 只允许白名单域名（默认本域及其子域），不做开放代理——否则会被当成
//     匿名跳板：隐藏真实来源、盗用服务器带宽、绕过对方按 IP 的访问控制；
//  3. 禁止跟随 302/301——只校验初始 URL 的话，攻击者用白名单域名上的一个
//     跳转就能绕到内网或云元数据地址（SSRF 绕过）；
//  4. 响应必须是图片 MIME，非图片一律拒绝并 4xx：否则攻击者可以让
//     /img?url=… 返回 text/html 或 image/svg+xml，从**本域**执行脚本。
//     这是同源 XSS——受害者点一个链接就能顶着登录态调 /api/*（cookie 是
//     httpOnly 也挡不住，因为请求是同源的），危害最大；
//  5. 不落盘、不缓存：图片只在内存中流式转发一次，URL 里的 ../ 只会由
//     上游服务器解释，碰不到本机文件系统，也就没有缓存文件名构造和
//     磁盘写满的问题（重复识别同一张图由浏览器的 24h HTTP 缓存兜住）；
//  6. 单张大小上限 25MB：先看 content-length 头，再边转发边计数兜底，
//     防止上游虚报或不报长度。
const IMG_MAX_BYTES = 25 * 1024 * 1024; // 单张图片上限 25MB
// 只放行真正的图片类型；svg/html/xml 等可执行内容一律拒绝。
const IMG_ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'image/bmp', 'image/avif', 'image/heic', 'image/heif', 'image/tiff',
]);
// 图片域名白名单：默认本域及子域（img.xiaxingqiu.cn 等）。需要额外域名时
// 用 IMG_PROXY_ALLOWED_HOSTS 追加（逗号分隔，写裸域名即含其所有子域）。
const IMG_ALLOWED_HOSTS = (process.env.IMG_PROXY_ALLOWED_HOSTS || 'xiaxingqiu.cn')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

function imgHostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase();
  return IMG_ALLOWED_HOSTS.some((suffix) => h === suffix || h.endsWith('.' + suffix));
}

/** 取 MIME 主类型并小写：'image/jpeg; charset=utf-8' → 'image/jpeg'。 */
function normalizeImageType(raw) {
  return String(raw || '').split(';')[0].trim().toLowerCase();
}

app.get('/img', async (req, res) => {
  try {
    const s = getSession(req);
    if (!s) return res.status(401).json({ code: 10401, msg: '未登录' });
    const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!url) return res.status(400).json({ ok: false, msg: '缺少 url 参数' });
    if (url.length > 4096) return res.status(400).json({ ok: false, msg: 'url 过长' });

    // 先看域名白名单（无需 DNS），再走公网 HTTPS 校验（解析后拒绝私网/回环/CGNAT）
    let target;
    try {
      target = new URL(url);
    } catch {
      return res.status(400).json({ ok: false, msg: '非法的图片地址' });
    }
    if (!imgHostAllowed(target.hostname)) {
      return res.status(400).json({ ok: false, msg: '该域名不在图片代理白名单内' });
    }
    if (!(await uploadTargetAllowed(url))) {
      return res.status(400).json({ ok: false, msg: '非法的图片地址' });
    }

    const upstream = await fetch(url, {
      headers: { Accept: 'image/*' },
      signal: AbortSignal.timeout(15000),
      redirect: 'error', // 不跟随跳转：否则可用 302 绕过域名与私网校验
    });
    if (!upstream.ok) return res.status(upstream.status).json({ ok: false, msg: `上游返回 ${upstream.status}` });

    const type = normalizeImageType(upstream.headers.get('content-type'));
    if (!IMG_ALLOWED_TYPES.has(type)) {
      // 关键防线：非图片内容绝不以本域身份回给浏览器
      return res.status(415).json({ ok: false, msg: `目标不是图片（${type || '未知类型'}）` });
    }
    const declaredSize = Number(upstream.headers.get('content-length') || 0);
    if (declaredSize > IMG_MAX_BYTES) {
      return res.status(413).json({ ok: false, msg: '图片过大' });
    }

    // 流式转发：边收边发，不在服务端落盘、也不把整张图缓冲进内存。
    // 浏览器对同一 URL 自带 24h HTTP 缓存（下面的 immutable 头），重复识别
    // 同一张图时请求根本不会到服务端，服务端不需要再缓存一层。
    res.setHeader('Content-Type', type);
    if (declaredSize > 0) res.setHeader('Content-Length', declaredSize);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');

    // 上游可能虚报或干脆不报 content-length：边转发边计数，超限掐断连接。
    // 此时响应头已发出，只能中断传输，客户端拿到不完整的图。
    const body = Readable.fromWeb(upstream.body);
    let received = 0;
    const guard = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > IMG_MAX_BYTES) {
          cb(new Error('图片过大'));
          return;
        }
        cb(null, chunk);
      },
    });
    const abort = () => {
      body.destroy();
      if (!res.destroyed) res.destroy();
    };
    body.on('error', abort);
    guard.on('error', abort);
    // 客户端中途关掉页面：掐断上游下载，别把用不到的图拉完（res 已关闭，只处理 body 即可）
    res.on('close', () => body.destroy());
    body.pipe(guard).pipe(res);
  } catch (e) {
    if (!res.headersSent) res.status(502).json({ ok: false, msg: `图片代理失败：${e.message}` });
    else if (!res.destroyed) res.destroy();
  }
});

// ---- 静态前端 ----
// Vite 产物带内容哈希，可长期缓存；index.html 必须每次校验，否则发版后浏览器会拿旧壳。
// （图片缓存 Service Worker 已退役：前端 main.tsx 启动时会注销老客户端的注册并清缓存桶，
//  这里不再单独托管 /sw.js，缺失即 404，正好让残留的旧 SW 更新失败并退出。）

app.use(express.static(path.join(__dirname, 'dist'), {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else if (/\.(js|mjs|css|woff2?|wasm|tar|png|jpe?g|svg|webp)$/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
}));

// SPA 路由回退：前端用 BrowserRouter，深链（/p/:id、/u/:id 等）要交给 index.html。
// 放在 /api、/auth、/oss-upload、/img 之后，且显式排除它们，避免把接口 404 变成 HTML。
// /ocr/、/ort/ 也排除：OCR 资产缺失时必须是真 404，worker 靠 HEAD 探测决定走
// 同源还是官方源兜底（fallback 返回 index.html 200 会把探测骗过去）。
app.get(/^\/(?!api\/|auth\/|oss-upload|img|ocr\/|ort\/).*/, (_req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

// 统一 JSON 错误出口：body-parser 的 413/400、路由里未捕获的异常（含上游超时）默认
// 走 Express 的 HTML 错误页（非 production 还带堆栈）。前端一律按 JSON 解析，统一成
// JSON。错误信息保留原文——本地排障要能看到真实原因，不做脱敏。
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err && (err.status || err.statusCode)) || 500;
  res.status(status).json({ code: -1, msg: String((err && err.message) || '服务器内部错误') });
});

const server = app.listen(PORT, HOST, () => {
  console.log(`虾星球网页版已启动: http://${HOST}:${PORT}`);
});

// 优雅退出：docker stop / systemctl stop 时给在途请求 5s 收尾，别直接掐断。
const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
