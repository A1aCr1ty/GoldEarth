import type { ApiEnvelope, Raw } from './types';

/** 上游返回 code!==0 时抛出；UI 层用 message 直接展示。 */
export class ApiError extends Error {
  code: number;
  /** HTTP 状态码（用于区分 401 这类没有业务码的鉴权失败） */
  httpStatus?: number;
  /** 服务端确认 refresh_token 已失效并清了会话（连续两次被拒才会有）；普通过期没有这个标记 */
  sessionExpired?: boolean;
  constructor(message: string, code: number, httpStatus?: number, sessionExpired?: boolean) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.sessionExpired = sessionExpired;
  }
}

/** 鉴权失败（token 失效/未登录）：HTTP 401 或业务码 10401，与服务端代理 isAuthFailed 同口径。 */
export function isAuthError(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 10401 || e.httpStatus === 401);
}

/** 会话已被服务端确认作废（refresh_token 被上游明确拒绝），只能重新登录。 */
export function isSessionExpiredError(e: unknown): boolean {
  return e instanceof ApiError && !!e.sessionExpired;
}

/**
 * 瞬时故障：上游冷启动 503（如主题服务 LABEL_COLLECTION_UNAVAILABLE）、网关 5xx、
 * fetch 网络抖动——重试即恢复。业务错误（游标过期、身份变化、鉴权等）重试无意义，
 * 查询层用它做「只对瞬时错误重试」的判定。
 */
export function isTransientError(e: unknown): boolean {
  if (e instanceof ApiError) return e.httpStatus === 502 || e.httpStatus === 503 || e.httpStatus === 504;
  return e instanceof TypeError; // fetch 网络失败
}

/** 查询层通用重试策略：瞬时错误最多重试 3 次（TanStack 默认退避 1s/2s/4s），业务错误不重试。 */
export function retryTransient(failureCount: number, error: unknown): boolean {
  return failureCount < 3 && isTransientError(error);
}

function buildQuery(params?: Record<string, unknown>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const k of Object.keys(params)) {
    const v = params[k];
    if (v !== undefined && v !== null && v !== '') sp.append(k, String(v));
  }
  const qs = sp.toString();
  return qs ? '?' + qs : '';
}

/**
 * GET 上游接口。服务端代理负责注入 Bearer token 与过期刷新，前端只管业务码。
 * 返回 envelope.data。
 */
export async function apiGet<T = Raw>(path: string, params?: Record<string, unknown>): Promise<T> {
  const r = await fetch(path + buildQuery(params), { headers: { Accept: 'application/json' } });
  const j = (await r.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (!r.ok) throw new ApiError((j && j.msg) || `HTTP ${r.status}`, (j && j.code) || -1, r.status, !!(j && j.session_expired));
  if (j && j.code !== 0) throw new ApiError(j.msg || `code ${j.code}`, j.code, r.status, !!j.session_expired);
  return (j ? j.data : undefined) as T;
}

/** 写接口。idemKey 存在时带 Idempotency-Key（统一内容 V2 的幂等防重发）。
 *  body 传 null 表示不带请求体（App 对 follow/block/read-all 等接口就是无 body）；缺省仍发 `{}`。 */
export async function apiWrite<T = Raw>(
  method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  path: string,
  body?: unknown,
  idemKey?: string,
): Promise<T> {
  const noBody = body === null;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (!noBody) headers['Content-Type'] = 'application/json';
  if (idemKey) headers['Idempotency-Key'] = idemKey;
  const r = await fetch(path, { method, headers, body: noBody ? undefined : JSON.stringify(body ?? {}) });
  const j = (await r.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (!r.ok || !j || j.code !== 0) {
    throw new ApiError((j && j.msg) || `HTTP ${r.status}`, (j && j.code) ?? -1, r.status, !!(j && j.session_expired));
  }
  return j.data as T;
}

export const apiPost = <T = Raw>(p: string, b?: unknown, idem?: string) => apiWrite<T>('POST', p, b, idem);
export const apiPut = <T = Raw>(p: string, b?: unknown, idem?: string) => apiWrite<T>('PUT', p, b, idem);
export const apiDelete = <T = Raw>(p: string, b?: unknown, idem?: string) => apiWrite<T>('DELETE', p, b, idem);
export const apiPatch = <T = Raw>(p: string, b?: unknown) => apiWrite<T>('PATCH', p, b);

export interface ApiStreamEvent {
  event?: string;
  data: unknown;
}

/**
 * 读取上游 AI SSE。服务端代理会原样转发 text/event-stream，客户端只负责拆分事件。
 * 这里不绑定具体事件名，兼容 APK 中不同阶段的 delta / completed / error 事件。
 */
export async function apiStream(
  path: string,
  body: unknown,
  onEvent: (event: ApiStreamEvent) => void,
  options: { signal?: AbortSignal; idemKey?: string; traceId?: string } = {},
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (options.idemKey) headers['Idempotency-Key'] = options.idemKey;
  if (options.traceId) headers['X-Trace-Id'] = options.traceId;
  const r = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body ?? {}),
    signal: options.signal,
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    throw new ApiError((j && j.msg) || `HTTP ${r.status}`, (j && j.code) ?? -1);
  }
  if (!r.body) throw new ApiError('AI 会话没有返回流', -1);

  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = '';
  const flush = (block: string) => {
    let dataText = '';
    for (const rawLine of block.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = rawLine.trimStart();
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataText += `${line.slice(5).trimStart()}\n`;
    }
    dataText = dataText.replace(/\n$/, '');
    if (!dataText || dataText === '[DONE]') return;
    let data: unknown = dataText;
    try { data = JSON.parse(dataText); } catch { /* 纯文本 delta */ }
    onEvent({ event: eventName || undefined, data });
    eventName = '';
  };

  while (true) {
    const next = await reader.read();
    if (next.done) break;
    buffer += decoder.decode(next.value, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || '';
    for (const block of blocks) flush(block);
  }
  buffer += decoder.decode();
  if (buffer.trim()) flush(buffer);
}

/** UUID v4：统一内容 V2 的 client_request_id / 幂等键（API 要求必须是 UUID）。 */
export function clientRequestId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// ---- 服务端自有接口（非 /api 代理）----
export interface ServerAuthUser {
  id?: string;
  nickname?: string;
  avatar?: string;
}

export type LoginMode = 'phone' | 'token';

export async function fetchAuthStatus(): Promise<{
  loggedIn: boolean;
  user: ServerAuthUser | null;
  /** phone=手机登录（有 refresh_token，服务端自动续期）；token=手动粘贴 token（无续期，过期须重新登录） */
  loginMode?: LoginMode | null;
}> {
  const r = await fetch('/auth/status');
  return r.json();
}

export async function sendSms(countryCode: string, phone: string): Promise<void> {
  const r = await fetch('/auth/sms/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ country_code: countryCode, phone }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.code !== 0) throw new ApiError((j && j.msg) || `HTTP ${r.status}`, (j && j.code) ?? -1);
}

export async function loginByPhone(countryCode: string, phone: string, code: string): Promise<void> {
  const r = await fetch('/auth/phone/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ country_code: countryCode, phone, code }),
  });
  const j = await r.json().catch(() => null);
  // 服务端登录成功返回 { ok: true, user }（无 code 字段）；失败时透传上游 { code, msg }。
  // 两种成功表示都要认，否则登录已成功却会抛错、不跳转。
  if (!r.ok || !j || (j.code !== 0 && !j.ok)) throw new ApiError((j && j.msg) || `HTTP ${r.status}`, (j && j.code) ?? -1);
}

export async function loginByToken(accessToken: string): Promise<void> {
  const r = await fetch('/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: accessToken }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new ApiError((j && j.msg) || `HTTP ${r.status}`, (j && j.code) ?? -1);
}

export async function logout(): Promise<void> {
  await fetch('/auth/logout', { method: 'POST' });
}

// ---- 扫码登录（App 1.0.9 扫网页二维码确认登录）----
// 服务端 /auth/qr/* 负责与上游交换 xiaxingqiu_web_qr cookie；前端只看这里的返回。

export interface QrSession {
  session_id: string;
  /** 二维码内容原串（xiaxingqiu://web-login?t=...），直接渲染成二维码 */
  qr_payload: string;
  expires_at: string;
  poll_after_ms: number;
}

export async function createQrSession(): Promise<QrSession> {
  const r = await fetch('/auth/qr/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || (!j.ok && j.code !== 0)) {
    throw new ApiError((j && (j.msg || j.message)) || `HTTP ${r.status}`, (j && j.code) ?? -1, r.status);
  }
  return j as QrSession;
}

export type QrPollResult =
  | { kind: 'pending'; status: string }
  | { kind: 'logged-in'; user: unknown }
  | { kind: 'no-token'; status: string }
  | { kind: 'expired' }
  | { kind: 'error'; message: string; code: number };

export async function pollQrSession(sessionId: string): Promise<QrPollResult> {
  const r = await fetch(`/auth/qr/poll?session_id=${encodeURIComponent(sessionId)}`);
  const j = await r.json().catch(() => null) as Raw | null;
  if (j && j.ok === true) return { kind: 'logged-in', user: j.user };
  if (j && j.needs_token_exchange) return { kind: 'no-token', status: String(j.status || '') };
  if (j && j.code === 10526) return { kind: 'expired' };
  if (j && j.code === 0) {
    // 上游用 status 表达 pending/scanned/confirmed/expired 等态。注意过期态实测是
    // code:0 + status:'expired'（不是 10526）——不判给 expired 的话前端会停在失效码上
    // 按「已扫码」展示并永远轮询下去（实测踩过：界面试着扫码确认、其实码早死了）。
    const status = String((j.data as Raw | undefined)?.status || '');
    if (status === 'expired') return { kind: 'expired' };
    return { kind: 'pending', status };
  }
  return { kind: 'error', message: (j && (j.msg || j.message)) || `HTTP ${r.status}`, code: (j && j.code) ?? -1 };
}

// ---- AI / Agent 错误分类（与 App 1.0.9 的 getAIErrorAlert + AUTH_ERROR_CODES 同口径）----
// 10502 需要实名 / 20001、50003 能量不足 / 10401、10501 未登录 /
// 50001 服务暂不可用 / 50002 暂时无法追问 / 50004 生成失败 / 50005 会话不存在。

export interface AiErrorAlert {
  title: string;
  message: string;
  kind: 'realname' | 'energy' | 'login' | 'transient';
}

export function aiErrorAlert(e: unknown): AiErrorAlert | null {
  const code = e instanceof ApiError ? e.code : undefined;
  const fallback = (title: string, message: string, kind: AiErrorAlert['kind']): AiErrorAlert => ({
    title,
    message,
    kind,
  });
  if (code === 10502) {
    // web 没有人脸核验能力，只能引导去 App 完成
    return fallback('需要实名认证', '请先完成实名认证后再继续。实名认证需在虾星球手机 App 内完成。', 'realname');
  }
  if (code === 20001 || code === 50003) {
    return fallback('能量不足', '当前能量不足，请先充值后再试。', 'energy');
  }
  if (code === 10401 || code === 10501) {
    return fallback('请先登录', '登录后才能使用 AI 能力。', 'login');
  }
  if (code === 50001) {
    return fallback('AI 服务暂不可用', 'AI 服务暂时不可用，请稍后再试。', 'transient');
  }
  if (code === 50002) {
    return fallback('暂时无法追问', '当前状态暂不能追问，请稍后重试。', 'transient');
  }
  if (code === 50004) {
    return fallback('生成失败', '生成失败，请稍后重试。', 'transient');
  }
  if (code === 50005) {
    return fallback('会话不存在', '当前会话不存在，请刷新后重试。', 'transient');
  }
  return null;
}

export interface TokenPair {
  ok: boolean;
  /** 加密后的 token（AES-256-GCM，密钥由 userId + nonce 派生） */
  token?: string;
  /** 本次请求生成的随机 nonce，解密时需原样传回；不包含在服务端响应里 */
  nonce?: string;
  /** 后端未开启 token 导出（ALLOW_TOKEN_EXPORT 未设为 true）时为 true */
  disabled?: boolean;
  msg?: string;
}

/**
 * 取回加密后的 token。每次调用生成一个随机 nonce 放进请求头，
 * 与服务端约定密钥 = SHA256(userId + ':' + nonce)。
 * nonce 只留在本次调用的返回值里，调用方必须持有它，解密时要原样传回。
 */
export async function fetchTokens(): Promise<TokenPair> {
  const nonce = crypto.randomUUID();
  const r = await fetch('/auth/tokens', {
    method: 'POST',
    headers: { 'X-Token-Nonce': nonce },
  });
  const j = (await r.json().catch(() => null)) as (TokenPair & { token?: string }) | null;
  // 把 nonce 挂在返回对象上，调用方解密时需要它
  return j ? { ...j, nonce } : { ok: false };
}

/**
 * 解密 fetchTokens 返回的加密 token。
 * 密钥由 SHA256(userId + ':' + nonce) 派生，与服务端一致；nonce 由前端生成、
 * 不出现在响应里，所以只看到响应的人解不出明文。
 */
export async function decryptToken(encrypted: string, userId: string, nonce: string): Promise<string> {
  const raw = Uint8Array.from(atob(encrypted.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  if (raw.length < 12 + 16) throw new Error('token 数据格式错误');
  const iv = raw.slice(0, 12);
  // Web Crypto API 要求 tag 拼在密文后面
  const ciphertextWithTag = raw.slice(12);
  const keyMaterial = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId + ':' + nonce));
  const key = await crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['decrypt']);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, ciphertextWithTag);
  return new TextDecoder().decode(decrypted);
}

/**
 * 图片直传：后端转发到 OSS（带 SSRF 防护）。
 *
 * 用 XHR 而非 fetch：只有 XHR 的 upload.onprogress 能拿到实际上传进度，
 * 用来在编辑器里画进度条。失败时仍抛 ApiError，保持和原 fetch 版本一致。
 */
export function putToOss(
  uploadUrl: string,
  method: string,
  headers: Record<string, string>,
  file: Blob,
  onProgress?: (ratio: number) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/oss-upload');
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('x-upload-url', uploadUrl);
    xhr.setRequestHeader('x-upload-method', method || 'PUT');
    xhr.setRequestHeader('x-upload-headers', JSON.stringify(headers || {}));
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(0.999, event.loaded / event.total));
        }
      };
    }
    xhr.onerror = () => reject(new ApiError('网络异常，上传中断', -1));
    xhr.ontimeout = () => reject(new ApiError('上传超时', -1));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      const j = safeJson(xhr.responseText);
      reject(new ApiError((j && j.msg) || `上传失败 HTTP ${xhr.status}`, (j && j.code) ?? -1));
    };
    xhr.send(file);
  });
}

function safeJson(text: string): { msg?: string; code?: number } | null {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? (v as { msg?: string; code?: number }) : null;
  } catch {
    return null;
  }
}
