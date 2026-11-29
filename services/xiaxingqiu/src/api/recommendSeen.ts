import { localGet, localSet } from './userStore';

/**
 * 推荐流「已读排除」——对齐 App 的 interest-seen 模块。
 *
 * App 把曝光过的推荐帖子 id 记在本地（键 recommend:seen:interest:<用户id>，
 * JSON 数组、新条目在尾部、上限 200 条），每次请求把最近的已读 id 用 exclude_ids
 * 交给服务端排除，于是每次刷新都是新内容。web 之前不带这个参数，服务端每次都
 * 返回同一批——表现就是「推荐列表刷新不变」。
 *
 * 本模块经 userStore 分桶（键名会再拼 ::<用户id>），同一浏览器换账号互不串；
 * 未登录时用裸键，对应 App 的 'anonymous' 桶。
 */
const INTEREST_SEEN_KEY = 'recommend:seen:interest';

/** 与 App 的 INTEREST_SEEN_LIMIT 一致。 */
export const INTEREST_SEEN_LIMIT = 200;

/** 与 App 的 normalizeSeenIds 一致：字符串化、trim、去重（保持出现顺序）。 */
function normalizeSeenIds(input: unknown): string[] {
  const list: unknown[] = input instanceof Set ? [...(input as Set<unknown>)] : Array.isArray(input) ? input : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const id = String(raw ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 读本地已读列表；损坏数据当空（对齐 App 的 parseInterestSeenPayload）。 */
export function loadInterestSeenIds(): string[] {
  try {
    return normalizeSeenIds(JSON.parse(localGet(INTEREST_SEEN_KEY) || '[]'));
  } catch {
    return [];
  }
}

/** 合并新已读 id：去重保序，超上限丢最旧的（对齐 App 的 appendInterestSeenIds）。 */
export function appendInterestSeenIds(ids: unknown, newIds: unknown, limit = INTEREST_SEEN_LIMIT): string[] {
  const merged = normalizeSeenIds(ids);
  const known = new Set(merged);
  for (const id of normalizeSeenIds(newIds)) {
    if (known.has(id)) continue;
    known.add(id);
    merged.push(id);
  }
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

/** 刷新前的排除快照：最近 limit 条（对齐 App 的 snapshotInterestExcludeIds）。 */
export function snapshotInterestExcludeIds(ids: unknown, limit = INTEREST_SEEN_LIMIT): string[] {
  return normalizeSeenIds(ids).slice(-limit);
}

export function persistInterestSeenIds(ids: string[]): void {
  localSet(INTEREST_SEEN_KEY, JSON.stringify(ids.slice(-INTEREST_SEEN_LIMIT)));
}

/** 帖子进入可视区时记已读（对齐 App 的 onViewableItemsChanged 曝光记录）。 */
export function recordRecommendSeen(postIds: Array<string | number | null | undefined>): void {
  persistInterestSeenIds(appendInterestSeenIds(loadInterestSeenIds(), postIds));
}
