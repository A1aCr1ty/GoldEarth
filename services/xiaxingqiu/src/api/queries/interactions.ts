import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiPost, apiPut, clientRequestId } from '../client';
import { EP } from '../endpoints';
import { getPostEditVersion, getPostId, getStats, unifyPost, type ViewerState } from '../normalize';
import type { Raw } from '../types';

// 统一内容 V2：PUT /api/v2/posts/{id}/{like|favorite|dislike}，body {active, client_request_id}。
// App 的 _setCanonicalInteraction 不带 Idempotency-Key 头（只有 super-like 带）。
async function setInteraction(pid: string, action: 'like' | 'favorite', active: boolean): Promise<Raw> {
  const idem = clientRequestId();
  return apiPut<Raw>(EP.postInteraction(pid, action), { active, client_request_id: idem });
}

/** 点赞：乐观更新 + 失败回滚；成功时用服务端返回的 active 校准。 */
export function useToggleLike() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ pid, active }: { pid: string; active: boolean }) => setInteraction(pid, 'like', active),
    onSuccess: (data, vars) => {
      const pid = vars.pid;
      patchViewerState(qc, pid, interactionViewerState(data, 'like', vars.active));
      patchCounter(qc, pid, 'likes', undefined, data);
    },
  });
}

export function useToggleFavorite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ pid, active }: { pid: string; active: boolean }) => setInteraction(pid, 'favorite', active),
    onSuccess: (data, vars) => {
      const pid = vars.pid;
      patchViewerState(qc, pid, interactionViewerState(data, 'favorite', vars.active));
      patchCounter(qc, pid, 'favorites', undefined, data);
    },
  });
}

/** 超级赞：App 对应 POST /api/v2/posts/{id}/super-like，单篇内容只能成功一次。
 *  App 的 _superLikeCanonicalPost 无请求体，只带 Idempotency-Key 头。 */
export function useSuperLike() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (pid: string) => {
      const idem = clientRequestId();
      return apiPost<Raw>(EP.postInteraction(pid, 'super-like'), null, idem);
    },
    onSuccess: (data, pid) => {
      patchViewerState(qc, pid, interactionViewerState(data, 'super-like', true));
      // 有些版本只返回成功状态，不回传计数；这种情况下本地把超级赞数加一。
      const returnedCount = getStats(unifyPost(data) ?? data).superLikes;
      if (returnedCount === undefined) patchCounter(qc, pid, 'superLikes', 1);
      else patchCounter(qc, pid, 'superLikes', undefined, data);
      // 扣除能量后刷新弹窗和钱包页面看到的余额。
      void qc.invalidateQueries({ queryKey: ['wallet', 'balance'] });
    },
  });
}

/**
 * 互动接口成功响应使用 active 表示最终状态，不一定返回完整 viewer_state。
 * 只同步本次动作对应的字段，避免用缺省 false 覆盖其它互动状态。
 */
function interactionViewerState(
  data: Raw | undefined,
  action: 'like' | 'favorite' | 'super-like',
  fallbackActive: boolean,
): Partial<ViewerState> {
  const key = action === 'like' ? 'liked' : action === 'favorite' ? 'favorited' : 'superLiked';
  const aliases = action === 'like'
    ? ['liked', 'is_liked', 'isLiked', 'has_liked']
    : action === 'favorite'
      ? ['favorited', 'is_favorited', 'isFavorited', 'has_favorited']
      : ['super_liked', 'is_super_liked', 'superLiked', 'has_super_liked'];
  const sources: Array<Raw | null | undefined> = [];
  if (data && typeof data === 'object') {
    const post = data.post && typeof data.post === 'object' ? (data.post as Raw) : null;
    const target = data.interaction_target && typeof data.interaction_target === 'object' ? (data.interaction_target as Raw) : null;
    const targetCamel = data.interactionTarget && typeof data.interactionTarget === 'object' ? (data.interactionTarget as Raw) : null;
    sources.push(data, post, data.viewer_state as Raw, data.viewerState as Raw, target, targetCamel);
  }
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const value = pickBoolean(source, aliases) ?? pickBoolean(source, ['active']);
    if (value !== undefined) return { [key]: value } as Partial<ViewerState>;
  }
  return { [key]: fallbackActive } as Partial<ViewerState>;
}

function pickBoolean(source: Raw | null | undefined, keys: string[]): boolean | undefined {
  if (!source || typeof source !== 'object') return undefined;
  for (const key of keys) {
    if (typeof source[key] === 'boolean') return source[key];
  }
  return undefined;
}

// 含帖子的列表类 query key 前缀：feed 各 tab、用户主页内容、评论列表、回复子树、
// 搜索结果、话题流（['topic-feed', topicId]，TopicsPage）。
// ['conversation'] 是 useCommentThread 的回复子树（详情页内联预览 + 回复对话页），
// 不覆盖它的话回复的点赞状态写不回缓存，按钮不会变成已点赞。
// 注意前缀匹配是逐元素的：['feed'] 不会命中 ['topic-feed'] / ['search']，缺一个
// 前缀对应页面的点赞/编辑就永远停在旧状态（refetchOnWindowFocus 关着，没人会刷新）。
const LIST_KEY_PREFIXES: string[][] = [
  ['feed'],
  ['profile'],
  ['discussion'],
  ['conversation'],
  ['search'],
  ['topic-feed'],
];

/** 把 viewer_state 写回所有含该帖的缓存（feed 各 tab、详情、主页列表、评论）。 */
export function patchViewerState(qc: ReturnType<typeof useQueryClient>, pid: string, vs: Partial<ViewerState>) {
  for (const prefix of LIST_KEY_PREFIXES) {
    qc.setQueriesData({ queryKey: prefix }, (old) => mapPosts(old, pid, (p) => mergeViewerState(p, vs)));
  }
  qc.setQueryData(['post', pid], (old) => (old ? mergeViewerState(old as Raw, vs) : old));
}

/** 把计数写回缓存（本地乐观 +/- 或采用服务端返回的 counters）。 */
// 计数必须回写到「数据里实际存在的字段名」：v2 的计数字段是 discussions / super_likes /
// direct_reposts，而 getStats 的键叫 comments / superLikes / forwards。若按 getStats 键名
// 回写（counters.comments），getStats 读取时仍优先命中旧的 discussions，乐观更新永远
// 显示不出来。规则：取该计数在对象里已有的第一个别名（即 getStats 实际读到的那个）；
// 一个都没有时写首选别名。不要把所有别名都覆盖——direct_replies 等是另外的语义。
const COUNTER_WIRE_KEYS: Record<string, string[]> = {
  likes: ['likes', 'like_count', 'likes_count', 'likeCount'],
  comments: ['discussions', 'direct_replies', 'comments', 'comment_count'],
  forwards: ['direct_reposts', 'forwards', 'forward_count', 'shares', 'share_count'],
  views: ['views', 'views_count', 'view_count'],
  favorites: ['favorites', 'favorite_count', 'favorites_count', 'favoriteCount'],
  superLikes: ['super_likes', 'super_likes_count', 'superLikeCount', 'superLikes'],
};

function wireCounterKey(p: Raw, key: string): string {
  const counters = (p.counters || p.stats || p.counter_values || p.counterValues || {}) as Raw;
  const aliases = COUNTER_WIRE_KEYS[key] || [key];
  return aliases.find((a) => counters[a] !== undefined) || aliases[0];
}

export function patchCounter(
  qc: ReturnType<typeof useQueryClient>,
  pid: string,
  key: keyof ReturnType<typeof getStats>,
  delta?: number,
  serverPost?: Raw,
) {
  const apply = (p: Raw): Raw => {
    const cur = getStats(p);
    let next: number | undefined;
    if (serverPost) {
      const s = getStats(unifyPost(serverPost) ?? serverPost);
      next = s[key];
    } else if (delta !== undefined) {
      next = Math.max(0, Number(cur[key] || 0) + delta);
    }
    if (next === undefined) return p;
    return { ...p, counters: { ...(p.counters || {}), [wireCounterKey(p, key)]: next } };
  };
  for (const prefix of LIST_KEY_PREFIXES) {
    qc.setQueriesData({ queryKey: prefix }, (old) => mapPosts(old, pid, apply));
  }
  qc.setQueryData(['post', pid], (old) => (old ? apply(old as Raw) : old));
}

function mergeViewerState(p: Raw, vs: Partial<ViewerState>): Raw {
  return { ...p, viewer_state: { ...(p.viewer_state || {}), ...vs } };
}

/**
 * 编辑成功后把新正文/图片/提及写回这条帖子在缓存里的所有副本。
 *
 * 镜像 App 的 patchMatchedContent：PUT /api/v2/posts/{id} 只回版本号等关键字段，
 * 不回整帖，所以是在本地对象上**按它本来就有的字段名**回写
 * （content/body/body_raw、images/image_assets、mentions…），没有的字段不新增。
 * 服务端确认的 edit_version 比缓存里现有的还小时整条跳过，避免把更新的缓存改回去。
 */
function patchMatchedContent(p: Raw, payload: Raw, confirmed: Raw | undefined): Raw {
  const confirmedVersion = getPostEditVersion(confirmed);
  if (confirmedVersion > 0 && getPostEditVersion(p) > confirmedVersion) return p;

  const next: Raw = { ...p };
  const body = String(payload.body ?? '');

  for (const key of ['content', 'body', 'body_raw', 'bodyRaw']) {
    if (p[key] !== undefined && p[key] !== null) next[key] = body;
  }
  // 评论没有标题；本地对象没存过 title 就不新增。
  if (p.title !== undefined && p.title !== null && payload.title !== undefined) next.title = payload.title;

  const images = Array.isArray(payload.image_assets) ? payload.image_assets : [];
  for (const key of ['images', 'image_assets', 'imageAssets']) {
    if (p[key] !== undefined && p[key] !== null) next[key] = images;
  }

  if (p.mentions !== undefined && p.mentions !== null) {
    // 服务端会丢弃无可提及权限的用户（ignored_mention_ids / ignoredMentionIds），回写时一并剔除。
    // 两种拼写都认：响应归一化层（normalizeEditCanonicalPostResult）出 camelCase，legacy 形状补 snake_case。
    const ignored = confirmed?.ignored_mention_ids ?? confirmed?.ignoredMentionIds;
    const mentions = Array.isArray(payload.mentions) ? payload.mentions : [];
    if (Array.isArray(ignored) && ignored.length) {
      const dropped = new Set(ignored.map(String));
      next.mentions = mentions.filter((m) => !dropped.has(String(m)));
    } else {
      next.mentions = mentions;
    }
  }

  if (confirmedVersion > 0) {
    for (const key of ['editVersion', 'edit_version']) {
      if (p[key] !== undefined && p[key] !== null) next[key] = confirmedVersion;
    }
    for (const key of ['isEdited', 'is_edited']) {
      if (p[key] !== undefined && p[key] !== null) next[key] = confirmedVersion > 1;
    }
  }

  // 搜索结果等场景在 _raw 里也留了一份原始响应，递归修补。
  if (p._raw && typeof p._raw === 'object') {
    next._raw = patchMatchedContent(p._raw as Raw, payload, confirmed);
  }
  return next;
}

/**
 * 编辑接口成功后同步缓存：详情 + 所有列表（feed / 主页 / 评论 / 回复子树）。
 * payload 是提交的编辑请求体，confirmed 是 PUT 的响应（含 edit_version 等）。
 */
export function patchPostEdit(
  qc: ReturnType<typeof useQueryClient>,
  pid: string,
  payload: Raw,
  confirmed: Raw | undefined,
) {
  const apply = (p: Raw): Raw => patchMatchedContent(p, payload, confirmed);
  for (const prefix of LIST_KEY_PREFIXES) {
    qc.setQueriesData({ queryKey: prefix }, (old) => mapPosts(old, pid, apply));
  }
  qc.setQueryData(['post', pid], (old) => (old ? apply(old as Raw) : old));
}

/** 在帖子列表缓存里找到 pid 并替换（同时覆盖 infinite query 和回复数组）。 */
function mapPosts(old: unknown, pid: string, fn: (p: Raw) => Raw): unknown {
  if (!old || typeof old !== 'object') return old;

  const mapItem = (it: Raw): Raw => {
    const p = unifyPost(it);
    if (!p || getPostId(p) !== pid) return it;
    const nextPost = fn(p);
    // v2 列表项是 {post: {...}} / {comment: {...}}，保留外层 membership、quote_ref 等字段。
    if (it.post && typeof it.post === 'object') return { ...it, post: nextPost };
    if (it.comment && typeof it.comment === 'object') return { ...it, comment: nextPost };
    return nextPost;
  };

  if (Array.isArray(old)) return old.map((it) => mapItem(it as Raw));

  const o = old as { pages?: unknown };
  if (Array.isArray(o.pages)) {
    return {
      ...o,
      pages: o.pages.map((page) => {
        const flat = mapPageItems(page as Raw, mapItem);
        return Object.keys(flat).length ? { ...page, ...flat } : page;
      }),
    };
  }
  // useCommentThread（['conversation']）是普通 useQuery，数据直接是 {items}，不走 pages。
  const flat = mapPageItems(o as Raw, mapItem);
  return Object.keys(flat).length ? { ...o, ...flat } : old;
}

/** 把 {items} 或 {list} 里的帖子替换掉；不是这两种形状时返回空对象，由调用方判断是否合并。 */
function mapPageItems(page: Raw, mapItem: (it: Raw) => Raw): Partial<Raw> {
  const arr = page?.items ?? page?.list;
  if (!Array.isArray(arr)) return {};
  return { [Array.isArray(page.items) ? 'items' : 'list']: arr.map(mapItem) };
}
