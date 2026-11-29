import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiGet, apiPost, ApiError, retryTransient } from '../client';
import { EP } from '../endpoints';
import { getPostId, pick, unifyPost, unwrapNextCursor } from '../normalize';
import { setContextMembership } from '../metaStore';
import { browseModeParams, useBrowseMode } from '../browseMode';
import type { Raw } from '../types';

/** App 的 HOME_LABEL_TOPICS：首页固定分类（全部 / 投资 / 学习 / 生活 / 娱乐）。 */
export const HOME_LABEL_TOPICS: { id: string; name: string }[] = [
  { id: '', name: '全部' },
  { id: 'investment', name: '投资' },
  { id: 'learning', name: '学习' },
  { id: 'life', name: '生活' },
  { id: 'entertainment', name: '娱乐' },
];

/** 分类识别状态文案（App 的 classificationChips 状态映射）。 */
const LABEL_STATE_TEXT: Record<string, string> = {
  pending_initial: '主题待识别',
  pending_revision: '主题更新中',
  failed_revision: '主题更新暂未完成',
  tombstoned: '内容已不可用',
};

export function labelStateText(state: string | undefined): string {
  if (!state) return '';
  return LABEL_STATE_TEXT[state] || '';
}

/** 一条主题/对象标签的归一化结构（hub、目录、搜索、帖子标签通用）。 */
export interface LabelTopicRef {
  /** 'topic' | 'object' */
  kind: string;
  id: string;
  name: string;
  /** 层级路径，例如 ['投资', 'A股']；对象标签可能为空 */
  path: string[];
}

function toLabelRef(raw: Raw | null | undefined): LabelTopicRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(pick<string>(raw, ['kind', 'target_kind', 'targetKind']) || 'topic');
  const id = String(pick<string>(raw, ['id', 'collection_id', 'collectionId', 'topic_id', 'topicId', 'query_id']) || '');
  const rawPath = pick<unknown>(raw, ['path']);
  const path = Array.isArray(rawPath)
    ? rawPath.map((v) => String(v)).filter(Boolean)
    : typeof rawPath === 'string' && rawPath
      ? rawPath.split('/').map((v) => v.trim()).filter(Boolean)
      : [];
  // 接口多数行只给 {id,path}，没有 name；hot/related 行把展示名放在 browse.name。
  // 只用 id 会因为 id 是路径串而把整条路径显示成标签名。
  const browse = pick<Raw>(raw, ['browse']);
  const browseName = browse ? String(pick<string>(browse, ['name']) || '') : '';
  const name = String(
    pick<string>(raw, ['name', 'title', 'label', 'display_name', 'displayName'])
    || browseName
    || path[path.length - 1]
    || id,
  );
  if (!id) return null;
  return { kind, id, name, path };
}

function toLabelRefs(raw: unknown): LabelTopicRef[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => toLabelRef(item as Raw)).filter(Boolean) as LabelTopicRef[];
}

// ---- 话题中心 ----

/**
 * 主题服务空闲后冷启动会瞬时 503（LABEL_COLLECTION_UNAVAILABLE「主题分类暂不可用或已更新，请刷新」），
 * 服务被唤醒后重试即 200（实测 2026-11-02）。所以主题类查询不能一刀切 retry:false，
 * 用 retryTransient：瞬时错误（503/网关 5xx/网络抖动）自动重试，业务错误不重试。
 */

export type LabelHubTab = 'hot' | 'recent' | 'directory';
export type LabelRecentMode = 'clicked' | 'related';

export const LABEL_HUB_TABS: { key: LabelHubTab; label: string }[] = [
  { key: 'hot', label: '最热' },
  { key: 'recent', label: '最近' },
  { key: 'directory', label: '全部主题' },
];

/** 「最近」下的两个子模式（App 的 recentModes）：点击过的 / 相关主题。 */
export const LABEL_RECENT_MODES: { key: LabelRecentMode; label: string }[] = [
  { key: 'clicked', label: '点击过的' },
  { key: 'related', label: '相关主题' },
];

export const LABEL_HUB_HINTS: Record<LabelHubTab, string> = {
  hot: '近24小时新帖热度',
  recent: '最近打开及自己发帖涉及的主题',
  directory: '浏览全部主题',
};

/** 「最近」两个子模式的说明（App 原文）。 */
export const LABEL_RECENT_MODE_HINTS: Record<LabelRecentMode, string> = {
  clicked: '只记录你点击过的主题和对象标签',
  related: '最近打开及自己发帖涉及的主题',
};

/** 各 tab/子模式的空态文案（App 原文）。 */
export const LABEL_HUB_EMPTY: Record<string, string> = {
  hot: '近期还没有热门讨论',
  clicked: '还没有点击过的标签',
  related: '还没有相关主题',
  directory: '暂无话题',
};

/** 热门 / 最近：响应 data.list。行字段随 tab 变化：
 *  - hot：{browse,id,path,heat,latest_at}，没有 kind/name；
 *  - recent+clicked：{browse,kind,id,name,path,last_clicked_at}；
 *  - recent+related：{browse,id,path,heat,latest_at,last_visit_at}。
 *  name 统一从 browse.name / path 末级兜底。 */
export async function fetchLabelHub(
  tab: LabelHubTab,
  recentMode: LabelRecentMode = 'clicked',
): Promise<LabelTopicRef[]> {
  const params: Record<string, unknown> = { tab, ...browseModeParams() };
  // App 的 getLabelHub：只有 tab==='recent' 时才带 recent_mode
  if (tab === 'recent') params.recent_mode = recentMode;
  const data = await apiGet<Raw>(EP.labelCollectionHub, params);
  const list = pick<Raw[]>(data, ['list', 'items']);
  return toLabelRefs(list);
}

export function useLabelHub(tab: LabelHubTab, recentMode: LabelRecentMode = 'clicked', enabled = true) {
  const browseMode = useBrowseMode();
  return useQuery({
    queryKey: ['label-hub', tab, tab === 'recent' ? recentMode : '', browseMode],
    enabled: enabled && tab !== 'directory',
    staleTime: 15_000,
    retry: retryTransient,
    queryFn: () => fetchLabelHub(tab, recentMode),
  });
}

export interface LabelTopicDirectory {
  topics: LabelTopicRef[];
  truncated: boolean;
  /** 按 path 首层聚合出来的分组，供「主题目录」展示。 */
  groups: { title: string; parent: string; topics: LabelTopicRef[] }[];
}

function groupByPath(topics: LabelTopicRef[]): LabelTopicDirectory['groups'] {
  // App 的主题目录按**二级**分组（行情 / 基本面 / …），一级（投资 / 学习 / …）做组标题旁的灰色父标签；
  // 分组顺序保持接口返回顺序（先投资、再学习、生活、娱乐）。
  // key 用 parent/title 组合：不同一级下可能有同名二级（如「文化」），不能按 title 合并。
  const buckets = new Map<string, { title: string; parent: string; topics: LabelTopicRef[] }>();
  for (const topic of topics) {
    const parent = topic.path.length > 2 ? topic.path[0] : '';
    const title = topic.path.length > 2 ? topic.path[1] : topic.path[0] || '其他主题';
    const key = `${parent}/${title}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.topics.push(topic);
    else buckets.set(key, { title, parent, topics: [topic] });
  }
  return Array.from(buckets, ([, { title, parent, topics: list }]) => ({ title, parent, topics: list }));
}

/** 主题目录：响应 {topics, truncated}，客户端按 path 聚合成分组。 */
export async function fetchLabelTopics(): Promise<LabelTopicDirectory> {
  const data = await apiGet<Raw>(EP.labelCollectionTopics, browseModeParams());
  const topics = toLabelRefs(pick(data, ['topics', 'items']));
  return { topics, truncated: !!pick<boolean>(data, ['truncated']), groups: groupByPath(topics) };
}

export function useLabelTopics(enabled = true) {
  const browseMode = useBrowseMode();
  return useQuery({
    queryKey: ['label-topics', browseMode],
    enabled,
    staleTime: 5 * 60_000,
    retry: retryTransient,
    queryFn: fetchLabelTopics,
  });
}

// ---- 集合详情（某个主题 / 对象下的帖子流）----

export interface LabelCollectionPage {
  name: string;
  canonicalCollectionId: string;
  posts: Raw[];
  nextCursor: string | null;
  sourceAt: string | null;
  /** 当前浏览模式隐藏了相关内容 */
  modeHidden: boolean;
}

/** App 的 getLabelCollectionPage：params {kind,id,tab,cursor,limit:15}，响应 data.items。 */
export async function fetchLabelCollectionPage(
  kind: string,
  id: string,
  tab: string,
  cursor: string | null,
): Promise<LabelCollectionPage> {
  const params: Record<string, unknown> = { kind, id, limit: 15, ...browseModeParams() };
  if (tab) params.tab = tab;
  if (cursor) params.cursor = cursor;
  const data = await apiGet<Raw>(EP.labelCollectionFeed, params);
  // App 的 _getLabelCollectionPage 身份回显校验：kind/collection_id/tab 与请求不符
  // 说明集合身份已变化（索引更新/重定向），提示刷新而不是静默展示错位数据。
  const echoedKind = pick<string>(data, ['kind']);
  const echoedId = pick<string>(data, ['collection_id', 'collectionId']);
  const echoedTab = pick<string>(data, ['tab']);
  if (
    (echoedKind && echoedKind !== kind) ||
    (echoedId && echoedId !== id) ||
    (tab && echoedTab && echoedTab !== tab)
  ) {
    throw new Error('主题集合身份发生变化，请刷新');
  }
  const raw = pick<Raw[]>(data, ['items', 'list', 'posts']) || [];
  // feed wrapper 的 context_membership_id 仍要登记，否则进入详情后发评论会缺上下文
  for (const item of raw) {
    const pid = getPostId(unifyPost(item));
    const mid =
      item?.contextMembershipId ??
      item?.context_membership_id ??
      (item?.membership && typeof item.membership === 'object'
        ? ((item.membership as Raw).membership_id ?? (item.membership as Raw).membershipId)
        : undefined);
    if (pid && mid) setContextMembership(pid, String(mid));
  }
  return {
    name: String(pick(data, ['name', 'topic_name', 'topicName', 'title']) || ''),
    canonicalCollectionId: String(pick(data, ['canonical_collection_id', 'canonicalCollectionId']) || ''),
    posts: raw.map(unifyPost).filter(Boolean) as Raw[],
    nextCursor: unwrapNextCursor(data),
    sourceAt: (pick<string>(data, ['source_at', 'sourceAt']) as string | undefined) ?? null,
    modeHidden: !!pick<boolean>(data, ['mode_hidden', 'modeHidden']),
  };
}

export function useLabelCollectionPage(kind: string, id: string, tab: string) {
  const browseMode = useBrowseMode();
  return useInfiniteQuery({
    queryKey: ['label-collection', kind, id, tab, browseMode],
    enabled: !!kind && !!id,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchLabelCollectionPage(kind, id, tab, pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: retryTransient,
    select: (data) => {
      const seen = new Set<string>();
      const posts: Raw[] = [];
      let meta: Omit<LabelCollectionPage, 'posts' | 'nextCursor'> = {
        name: '',
        canonicalCollectionId: '',
        sourceAt: null,
        modeHidden: false,
      };
      for (const page of data.pages) {
        meta = {
          name: meta.name || page.name,
          canonicalCollectionId: meta.canonicalCollectionId || page.canonicalCollectionId,
          sourceAt: meta.sourceAt || page.sourceAt,
          modeHidden: meta.modeHidden || page.modeHidden,
        };
        for (const post of page.posts) {
          const pid = getPostId(post);
          if (!pid) {
            posts.push(post);
            continue;
          }
          if (seen.has(pid)) continue;
          seen.add(pid);
          posts.push(post);
        }
      }
      return { ...meta, posts, pageParams: data.pageParams };
    },
  });
}

// ---- 搜索 ----

export interface LabelSearchPage {
  items: LabelTopicRef[];
  nextCursor: string | null;
  generation: string | null;
}

/** App 的 readLabelSearchPage：params {q,cursor,limit}，响应 {items,next_cursor,generation}。 */
export async function fetchLabelSearchPage(
  q: string,
  cursor: string | null,
  limit = 20,
): Promise<LabelSearchPage> {
  const params: Record<string, unknown> = { q, limit, ...browseModeParams() };
  if (cursor) params.cursor = cursor;
  const data = await apiGet<Raw>(EP.labelCollectionSearch, params);
  return {
    items: toLabelRefs(pick(data, ['items', 'list'])),
    nextCursor: unwrapNextCursor(data),
    generation: (pick<string>(data, ['generation']) as string | undefined) ?? null,
  };
}

export function useLabelSearch(q: string) {
  const browseMode = useBrowseMode();
  return useInfiniteQuery({
    queryKey: ['label-search', q, browseMode],
    enabled: !!q.trim(),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchLabelSearchPage(q.trim(), pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: retryTransient,
    select: (data) => data.pages.flatMap((page) => page.items),
  });
}

// ---- 帖子分类标签 ----

export interface PostLabelState {
  /** pending_initial / pending_revision / failed_revision / tombstoned / '' */
  state: string;
  topics: LabelTopicRef[];
  /** 只展示、不可点击（App 的 display_only） */
  displayOnly: boolean;
  rawObjects: Raw[];
}

/** App 的 getPostLabels：GET /api/v1/label-collections/posts/{postId}/labels。
 *
 * 404 不是故障：标签是后端 AI 异步打标的，新帖发出后往往要过几分钟这条接口才
 * 从 404 变成有数据（实测 2026-11-27：帖子本身 200，labels 返回 404 + 空 body）。
 * 所以 404 按「还没打标」处理成空结果——不进 error 态、不触发全局报错，
 * 也不影响之后的重取（页面刷新会重新请求；同一会话里 staleTime 到期或重新
 * 挂载时也会重取）。其他错误照常抛出，别把真故障一起静默掉。
 */
export async function fetchPostLabels(
  postId: string,
  contextMembershipId?: string,
): Promise<PostLabelState> {
  let data: Raw;
  try {
    data = await apiGet<Raw>(EP.postLabels(postId), {
      ...browseModeParams(),
      ...(contextMembershipId ? { context_membership_id: contextMembershipId } : {}),
    });
  } catch (e) {
    if (e instanceof ApiError && e.httpStatus === 404) {
      return { state: 'pending_initial', topics: [], displayOnly: false, rawObjects: [] };
    }
    throw e;
  }
  return {
    state: String(pick(data, ['state']) || ''),
    topics: toLabelRefs(pick(data, ['topics', 'items', 'labels'])),
    displayOnly: !!pick<boolean>(data, ['display_only', 'displayOnly']),
    rawObjects: (pick<Raw[]>(data, ['raw_objects', 'rawObjects']) || []).filter(
      (v): v is Raw => !!v && typeof v === 'object',
    ),
  };
}

export function usePostLabels(postId: string | undefined, contextMembershipId?: string) {
  const browseMode = useBrowseMode();
  return useQuery({
    queryKey: ['post-labels', postId, contextMembershipId ?? '', browseMode],
    enabled: !!postId,
    // 不做 pending 轮询（用户定案）：跟随列表刷新取新标签即可，60s 后自然重取
    staleTime: 60_000,
    retry: retryTransient,
    queryFn: () => fetchPostLabels(postId as string, contextMembershipId),
  });
}

// ---- 点击 / 访问上报 ----

/** App 的 recordLabelTagClick：body {kind,id,source_post_id?}。失败时 App 提示可再次点击重试。 */
export async function recordLabelTagClick(input: {
  kind: string;
  id: string;
  sourcePostId?: string;
}): Promise<void> {
  const body: Record<string, unknown> = { kind: input.kind, id: input.id };
  if (input.sourcePostId) body.source_post_id = input.sourcePostId;
  await apiPost(EP.labelCollectionClicks, body);
}

/** App 的 recordLabelTopicVisit：body {id}。 */
export async function recordLabelTopicVisit(id: string): Promise<void> {
  await apiPost(EP.labelCollectionVisits, { id });
}

// ---- 作者主题分类 ----

export async function fetchAuthorLabelTopics(userId: string): Promise<{ topics: LabelTopicRef[]; truncated: boolean }> {
  const data = await apiGet<Raw>(EP.userLabelTopics(userId), browseModeParams());
  return {
    topics: toLabelRefs(pick(data, ['topics', 'items'])),
    truncated: !!pick<boolean>(data, ['truncated']),
  };
}

export function useAuthorLabelTopics(userId: string | undefined, enabled = true) {
  const browseMode = useBrowseMode();
  return useQuery({
    queryKey: ['author-label-topics', userId, browseMode],
    enabled: !!userId && enabled,
    staleTime: 5 * 60_000,
    retry: retryTransient,
    queryFn: () => fetchAuthorLabelTopics(userId as string),
  });
}
