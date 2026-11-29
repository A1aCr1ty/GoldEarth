import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPost, apiPut } from '../client';
import { EP } from '../endpoints';
import { extractUser, fmtNum, getPostId, pick, unifyPost, unwrapNextCursor, userFields, type UserFields } from '../normalize';
import { browseModeParams, useBrowseMode } from '../browseMode';
import { checkedFilterMeta, filterNextCursor, labelTopicParams } from '../labelFilter';
import type { Raw } from '../types';

export type ProfileTab = 'posts' | 'replies' | 'favorites' | 'likes';

export interface ProfileSummary {
  postCount: number;
  followerCount: number;
  followingCount: number;
  favPublic: boolean;
  isFollowing: boolean;
}

function asBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  return false;
}

/** App 的查询接口返回订阅列表；找不到目标作者时按未订阅处理。 */
function hasEnabledCreatorSubscription(data: Raw | Raw[] | null | undefined, authorId: string): boolean {
  if (!data) return false;
  const source = Array.isArray(data) ? data : data.data && typeof data.data === 'object' ? data.data as Raw : data;
  const items = Array.isArray(source)
    ? source
    : Array.isArray(source.items)
      ? source.items
      : Array.isArray(source.list)
        ? source.list
        : Array.isArray(source.subscriptions)
          ? source.subscriptions
          : (pick(source, ['author_id', 'authorId']) !== undefined ? [source] : []);
  const item = items.find((candidate) => String(pick(candidate as Raw, ['author_id', 'authorId']) ?? '') === authorId) as Raw | undefined;
  return asBoolean(pick(item, ['enabled']));
}

/**
 * 用户资料打包查询。自己的主页和别人的主页走**同一个**接口 /api/v1/users/{id}，
 * 区别只是「是否自己」（决定要不要查关注状态、要不要显示关注按钮）。
 *
 * 这里以前用过 /api/v1/users/me，那是错的：上游没有这个路由，它会被 /api/v1/users/{id}
 * 以 id="me" 捕获，登录态下返回「用户不存在」。App 自己也是这么做的——
 * MyProfileScreen 取的是 useAuthSession().userId（会话里的 id），不打任何「me」接口。
 */
export function useProfileBundle(userId: string | undefined, isSelf: boolean) {
  const resolvedId = String(userId || '');
  const ready = !!resolvedId;

  const detail = useQuery({
    queryKey: ['profile', 'detail', resolvedId],
    enabled: ready,
    queryFn: () => apiGet<Raw>(EP.user(resolvedId)),
  });

  const summary = useQuery({
    queryKey: ['profile', 'summary', resolvedId],
    enabled: ready,
    queryFn: () => apiGet<Raw>(EP.userProfileSummary(resolvedId)),
    // 对方未公开收藏等情况下该接口可能失败，失败就退化为空统计
    retry: false,
  });

  const following = useQuery({
    queryKey: ['profile', 'following', resolvedId],
    enabled: ready && !isSelf,
    queryFn: () => apiGet<Raw>(EP.userFollowingStatus(resolvedId)),
    retry: false,
  });

  const energy = useQuery({
    queryKey: ['profile', 'energy', resolvedId],
    enabled: ready,
    queryFn: () => apiGet<Raw>(EP.userEnergyKline(resolvedId), { bucket: 'day', range: '30d' }),
    retry: false,
  });

  const isFollowing = !!(following.data && pick(following.data, ['is_following', 'isFollowing']));
  const subscription = useQuery({
    queryKey: ['profile', 'subscription', resolvedId],
    enabled: ready && !isSelf && isFollowing,
    queryFn: async () => hasEnabledCreatorSubscription(
      await apiGet<Raw | Raw[]>(EP.creatorSubscriptions, { author_ids: resolvedId }),
      resolvedId,
    ),
    retry: false,
  });

  const u: UserFields = userFields(detail.data, resolvedId);
  const s = summary.data || {};
  const info: ProfileSummary = {
    postCount: Number(pick(s, ['post_count', 'postCount']) ?? 0),
    followerCount: Number(pick(s, ['follower_count', 'followerCount']) ?? 0),
    followingCount: Number(pick(s, ['following_count', 'followingCount']) ?? 0),
    favPublic: !!(pick(s, ['is_fav_public', 'isFavPublic']) || pick(detail.data, ['is_fav_public', 'isFavPublic'])),
    isFollowing,
  };

  const currentE = energy.data?.summary ? pick<number>(energy.data.summary as Raw, ['currentE', 'current_e']) : undefined;

  return {
    userId: resolvedId,
    detail, summary, following, energy, subscription,
    user: u,
    info,
    isSubscribed: subscription.data === true,
    energyText: currentE === undefined || currentE === null ? null : fmtNum(currentE),
    isLoading: !ready || detail.isLoading,
    isError: detail.isError,
    error: detail.error as Error | null,
    refetch: detail.refetch,
  };
}

/** 关注 / 取关：App 里 followUser 走 POST、unfollowUser 走 DELETE，无请求体（body 传 null）。 */
export function useToggleFollow(userId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (next: boolean) =>
      next ? apiPost(EP.userFollow(userId as string), null) : apiDelete(EP.userFollow(userId as string), null),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['profile', 'following', userId] });
      void qc.invalidateQueries({ queryKey: ['profile', 'summary', userId] });
      void qc.invalidateQueries({ queryKey: ['profile', 'subscription', userId] });
    },
  });
}

/** 开关 App 同一套创作者新帖推送订阅。只有已关注的用户主页才会调用它。 */
export function useToggleCreatorPushSubscription(userId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) => {
      if (!userId) throw new Error('缺少用户 ID');
      return apiPut<Raw>(EP.creatorSubscription(userId), { enabled });
    },
    onSuccess: (_data, enabled) => {
      if (!userId) return;
      // 先更新界面，再用服务端结果校正，点击后无需等待下一次查询才变更状态。
      qc.setQueryData(['profile', 'subscription', userId], enabled);
      void qc.invalidateQueries({ queryKey: ['profile', 'subscription', userId] });
    },
  });
}

/** 更新当前用户资料：上游只接受头像、昵称、简介三个字段。 */
export function useUpdateProfile(userId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { avatar?: string | null; nickname: string; bio: string }) => apiPut<Raw>(EP.meProfile, body),
    onSuccess: (data) => {
      if (userId) {
        if (data && typeof data === 'object') void qc.setQueryData(['profile', 'detail', userId], data);
        void qc.invalidateQueries({ queryKey: ['profile', 'detail', userId] });
        void qc.invalidateQueries({ queryKey: ['author', userId] });
        void qc.invalidateQueries({ queryKey: ['profile', 'summary', userId] });
      }
    },
  });
}

export interface BlacklistPage {
  items: UserFields[];
  page: number;
  hasMore: boolean;
}

function blacklistItems(data: Raw | null | undefined): Raw[] {
  if (!data) return [];
  const list = data.list || data.items || data.users || data.blocks || [];
  if (!Array.isArray(list)) return [];
  return list as Raw[];
}

function blacklistHasMore(data: Raw | null | undefined, page: number): boolean {
  const pagination = data?.pagination as Raw | undefined;
  if (typeof pagination?.has_more === 'boolean') return pagination.has_more;
  if (typeof pagination?.hasMore === 'boolean') return pagination.hasMore;
  if (typeof data?.has_more === 'boolean') return data.has_more;
  if (typeof data?.hasMore === 'boolean') return data.hasMore;
  const total = Number(pagination?.total ?? data?.total);
  if (Number.isFinite(total) && total > 0) return page * 20 < total;
  return blacklistItems(data).length >= 20;
}

/** 黑名单管理列表。接口按页返回，组件层只消费归一后的用户列表。 */
export function useBlacklist() {
  return useInfiniteQuery({
    queryKey: ['blacklist'],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const data = await apiGet<Raw>(EP.meBlocks, { page: pageParam, size: 20 });
      return {
        items: blacklistItems(data).map((item) => extractUser((item?.user as Raw) || item)),
        page: pageParam,
        hasMore: blacklistHasMore(data, pageParam),
      } satisfies BlacklistPage;
    },
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
    select: (data) => {
      const seen = new Set<string>();
      const items: UserFields[] = [];
      for (const page of data.pages) {
        for (const item of page.items) {
          if (!item.id || seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
      }
      return items;
    },
  });
}

/**
 * 拉黑确认文案（App buildUserBlockConfirmationCopy 的默认分支；blockedMe 分支需要
 * block-relation 接口，web 未实现）。所有拉黑确认入口共用，保持口径一致。
 */
export const USER_BLOCK_CONFIRM = {
  title: '确认拉黑？',
  message:
    '拉黑后，双方将无法关注、点赞、评论、回复、转发或 @ 对方，现有关注关系会解除；'
    + '对方直接发布的内容将从你的列表中隐藏，但你仍可能在他人的评论或转发中看到对方的引用内容。',
  confirmText: '拉黑',
} as const;

/** 拉黑作者。成功后刷新黑名单与信息流，避免被拉黑内容继续停留在列表里。 */
export function useBlockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => apiPost(EP.userBlock(userId), null),
    onSuccess: (_data, userId) => {
      void qc.invalidateQueries({ queryKey: ['blacklist'] });
      void qc.invalidateQueries({ queryKey: ['feed'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
      void qc.invalidateQueries({ queryKey: ['author', userId] });
    },
  });
}

/** 从黑名单移除作者。 */
export function useUnblockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => apiDelete(EP.userBlock(userId), null),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['blacklist'] });
      void qc.invalidateQueries({ queryKey: ['feed'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}

/**
 * 主页内容：帖子/回复走 content?kind=，收藏/赞过走 interactions?action=。
 * 1.0.11：content 面受浏览模式筛选参数影响（App 的 ostrich 作用面含 users/{id}/content），
 * 并支持「帖子分类」主题筛选（label_topic + filter_cursor，App 的 labelTopicParams）；
 * interactions 面两者都不带（isOstrichSurface 与 labelTopicParams 调用面均不含）。
 */
export function useProfileContent(
  userId: string | undefined,
  tab: ProfileTab,
  enabled = true,
  labelTopic = '',
) {
  const browseMode = useBrowseMode();
  return useInfiniteQuery({
    queryKey: ['profile', 'content', userId, tab, labelTopic || null, browseMode],
    enabled: !!userId && enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      // App 的 listCanonicalAuthorContent：{kind, sort, cursor, limit, label_topic…}——
      // limit 必发（服务端缺省页大小同为 20）。实测（2026-11-02）：带任何筛选参数
      // （label_topic / exclude_label_topic 等）而不带正整数 limit 会 503
      // `LABEL_FILTER_UNAVAILABLE`「主题筛选暂不可用或已更新，请刷新」；
      // listCanonicalAuthorInteractions：{action, cursor}（无 sort/limit，也无筛选）。
      if (tab === 'favorites' || tab === 'likes') {
        const data = await apiGet<Raw>(EP.userInteractions(userId as string), {
          action: tab === 'likes' ? 'like' : 'favorite',
          ...(pageParam ? { cursor: pageParam } : {}),
        });
        return {
          items: (data?.list || data?.items || data?.posts || []) as Raw[],
          nextCursor: unwrapNextCursor(data),
        };
      }
      const params: Record<string, unknown> = {
        kind: tab,
        sort: 'latest',
        limit: 20,
        ...browseModeParams(browseMode),
      };
      // 筛选激活时游标走 filter_cursor，不发 cursor（实测两套游标不能混用）
      if (labelTopic) {
        Object.assign(params, labelTopicParams(labelTopic, pageParam));
      } else if (pageParam) {
        params.cursor = pageParam;
      }
      const data = await apiGet<Raw>(EP.userContent(userId as string), params);
      checkedFilterMeta(data, labelTopic);
      return {
        items: (data?.list || data?.items || data?.posts || []) as Raw[],
        nextCursor: labelTopic ? filterNextCursor(data, labelTopic) : unwrapNextCursor(data),
      };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // 解包后再交给渲染层：v2 内容接口给的是 {post:{...}}，直接渲染会丢作者和正文。
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const page of data.pages) {
        for (const it of page.items) {
          const p = unifyPost(it) ?? it;
          const id = String(p.post_id ?? p.postId ?? p.id ?? '');
          if (!id) {
            items.push(p);
            continue;
          }
          if (seen.has(id)) continue;
          seen.add(id);
          items.push(p);
        }
      }
      return items;
    },
  });
}

/** 主页内容搜索：帖子与回复由统一内容 V2 接口混合返回，使用游标分页。 */
export function useProfileContentSearch(userId: string | undefined, keyword: string, enabled = true) {
  const term = keyword.trim();
  return useInfiniteQuery({
    queryKey: ['profile', 'content-search', userId, term],
    enabled: !!userId && !!term && enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      // App 的 content/search：{keyword, cursor?, limit?}，调用方通常不传 limit
      const params: Record<string, unknown> = { keyword: term };
      if (pageParam) params.cursor = pageParam;
      const data = await apiGet<Raw>(EP.userContentSearch(userId as string), params);
      const raw = (data?.list || data?.items || data?.posts || []) as Raw[];
      return { items: raw, nextCursor: unwrapNextCursor(data) };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // 搜索结果和主页内容一样可能是 {post:{...}} / {comment:{...}}，先统一解包，
    // 让 PostCard 能同时显示帖子和回复；按 post id 去重，避免跨页重复。
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const page of data.pages) {
        for (const it of page.items) {
          const p = unifyPost(it) ?? it;
          const id = getPostId(p);
          if (!id) {
            items.push(p);
            continue;
          }
          if (seen.has(id)) continue;
          seen.add(id);
          items.push(p);
        }
      }
      return items;
    },
  });
}
