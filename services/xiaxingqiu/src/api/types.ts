// 上游接口的字段名在多个版本间漂移过（v1 feed vs 统一内容 V2），且 v2 把帖子包在 {post:{...}} 里。
// 因此这里刻意不写严格的实体类型：原始对象一律按 Raw 处理，由 normalize.ts 的访问器做多别名兜底。
// 类型的作用是约束“访问器的签名”（宽进严出），而不是约束上游返回什么。
export type Raw = Record<string, any>;

export interface ApiEnvelope<T = unknown> {
  code: number;
  msg?: string;
  data?: T;
  trace_id?: string;
  server_time?: string;
  /** 服务端确认 refresh_token 已失效并清除了会话（连续两次被拒才会打），前端应引导重新登录 */
  session_expired?: boolean;
}

export interface Page<T = Raw> {
  list: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AuthStatus {
  loggedIn: boolean;
  user: { id?: string; nickname?: string; avatar?: string } | null;
}

export interface Tokens {
  ok: boolean;
  access_token?: string;
  refresh_token?: string;
  msg?: string;
}
