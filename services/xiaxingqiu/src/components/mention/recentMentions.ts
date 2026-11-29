import { localGet, localSet } from '../../api/userStore';

/**
 * 「最近 @ 的人」本地存储。
 *
 * 与 App 一致：只存用户 id，读的时候再回源 /api/v1/users/{id} 补昵称
 * （App 的 parseRecentMentionUserIds / upsertRecentMentionUserIds /
 * RECENT_MENTION_LIMIT，storage key = '@publisher_recent_mentions'，上限 5；
 * 网页版在此基础上按用户 id 分桶存，见 userStore）。
 *
 * App 里只有发帖输入框有「最近@的人」，评论输入框只有「关注 + 搜索」两段。
 * 这里两边共用同一份记录——多一点便利，不影响提交内容。
 */
const KEY = '@publisher_recent_mentions';
const LIMIT = 5;

export function loadRecentMentionIds(): string[] {
  try {
    const raw = localGet(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((x) => (x === null || x === undefined ? '' : String(x)))
      .filter(Boolean)
      .slice(0, LIMIT);
  } catch {
    // 存储被禁用或内容损坏都不该影响输入
    return [];
  }
}

/** 记住一个刚 @ 过的用户（去重、置顶、截断），失败静默。 */
export function rememberMentionId(id: string): void {
  if (!id) return;
  const next = [id, ...loadRecentMentionIds().filter((x) => x !== id)].slice(0, LIMIT);
  localSet(KEY, JSON.stringify(next));
}
