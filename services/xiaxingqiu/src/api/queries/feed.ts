import { useInfiniteQuery } from '@tanstack/react-query';
import { apiGet } from '../client';
import { EP } from '../endpoints';
import { getPostId, unifyPost, unwrapNextCursor } from '../normalize';
import { loadInterestSeenIds, snapshotInterestExcludeIds } from '../recommendSeen';
import type { Raw } from '../types';
import { setContextMembership } from '../metaStore';
import { browseModeParams, useBrowseMode, type BrowseMode } from '../browseMode';
import { checkedFilterMeta, filterNextCursor, labelTopicParams } from '../labelFilter';

export type FeedTab = 'following' | 'recommend' | 'square';

/** 广场子 tab（App 的 SquareFeedFilterBar）：实时 / 24h最热 / 3天最热，默认实时。 */
export type SquareTab = 'latest' | 'hot_24h' | 'hot_3d';

export const SQUARE_TABS: { key: SquareTab; label: string }[] = [
  { key: 'latest', label: '实时' },
  { key: 'hot_24h', label: '24h最热' },
  { key: 'hot_3d', label: '3天最热' },
];

export interface FeedPage {
  /** 解包后的帖子（v2 的 {post:{...}} 已剥掉包装） */
  items: Raw[];
  /** 游标分页：v2 feed */
  nextCursor: string | null;
  /** 页号分页：v1 recommend */
  nextPage: number | null;
}

const PAGE_SIZE = 15;

// 当前刷新周期的已读排除快照。App 的 runRefresh 在 refetch 前用
// snapshotInterestExcludeIds 冻结一份，本周期所有请求（含分页）共用——
// 周期中途新曝光的帖子不进本周期的 exclude_ids，翻页窗口才不会漂移。
let recommendExclude: string[] = [];

async function fetchFeedPage(
  tab: FeedTab,
  cursor: string | null,
  page: number | null,
  squareTab: SquareTab = 'latest',
  labelTopic = '',
  browseMode: BrowseMode = 'all',
): Promise<FeedPage> {
  // 浏览模式（App 的 routeOstrichRequest）：把模式翻译成 exclude/include_label_topic 等参数
  const modeParams = browseModeParams(browseMode);
  if (tab === 'recommend') {
    // v1 页码分页。参数与 App 的 useRecommendFeedQuery 一致：
    // {page, tab:'interest', exclude_ids?}——App 不发 limit（条数走服务端默认）。
    // exclude_ids = 已读帖子 id 逗号拼接，服务端据此换新内容，这是 App
    // 每次刷新都变的机制（web 之前不带，所以每次都是同一批）。
    if (!page || page <= 1) recommendExclude = snapshotInterestExcludeIds(loadInterestSeenIds());
    const params: Record<string, unknown> = { page: page ?? 1, tab: 'interest', ...modeParams };
    if (recommendExclude.length) params.exclude_ids = recommendExclude.join(',');
    // App 的 labelTopicParams：筛选激活时游标走 filter_cursor。实测推荐流带 label_topic
    // 用 page 翻页会 90004「invalid label topic/filter cursor」，续页必须回传 filter_cursor。
    Object.assign(params, labelTopicParams(labelTopic, cursor));
    const data = await apiGet<Raw>(EP.recommendFeed, params);
    checkedFilterMeta(data, labelTopic);
    const raw = Array.isArray(data) ? (data as Raw[]) : ((data?.list || data?.items || []) as Raw[]);
    const pagination = data?.pagination as Raw | undefined;
    return {
      items: raw.map(unifyPost).filter(Boolean) as Raw[],
      // 筛选激活时续页游标 = pagination.filter_cursor（兜底 next_cursor），否则按页码翻页
      nextCursor: labelTopic ? filterNextCursor(data, labelTopic) : null,
      nextPage: labelTopic
        ? null
        : pagination && pagination.has_more
          ? Number(pagination.current_page || 1) + 1
          : null,
    };
  }
  const params: Record<string, unknown> = { limit: PAGE_SIZE, ...modeParams };
  // 主题筛选走 labelTopicParams：{label_topic, filter_cursor}，游标字段名与普通 feed 不同
  if (labelTopic) {
    Object.assign(params, labelTopicParams(labelTopic, cursor));
  } else if (cursor) {
    params.cursor = cursor;
  }
  // App 的 listCanonicalFeed：square/topic 带 tab（缺省 latest），following/recommend 不带
  if (tab === 'square') params.tab = squareTab;
  const data = await apiGet<Raw>(EP.feed(tab), params);
  checkedFilterMeta(data, labelTopic);
  const raw = ((data?.list || data?.items || data?.posts || []) as Raw[]);
  // 从 feed wrapper 提取 context_membership_id（wrapper 层级字段，发评论/转发必需）
  for (const item of raw) {
    const pid = getPostId(unifyPost(item));
    const mid = item?.contextMembershipId ?? item?.context_membership_id ??
      (item?.membership && typeof item.membership === 'object'
        ? (item.membership as Raw).membership_id ?? (item.membership as Raw).membershipId
        : undefined);
    if (pid && mid) setContextMembership(pid, String(mid));
  }
  return {
    items: raw.map(unifyPost).filter(Boolean) as Raw[],
    nextCursor: labelTopic ? filterNextCursor(data, labelTopic) : unwrapNextCursor(data),
    nextPage: null,
  };
}

export function useFeed(tab: FeedTab, squareTab: SquareTab = 'latest', labelTopic = '') {
  // 订阅浏览模式：设置里切换后 queryKey 变化，信息流自动重取
  const browseMode = useBrowseMode();
  return useInfiniteQuery({
    queryKey: ['feed', tab, tab === 'square' ? squareTab : null, labelTopic || null, browseMode],
    initialPageParam: { cursor: null as string | null, page: null as number | null },
    queryFn: ({ pageParam }) =>
      fetchFeedPage(tab, pageParam.cursor, pageParam.page, squareTab, labelTopic, browseMode),
    getNextPageParam: (last): { cursor: string | null; page: number | null } | undefined => {
      if (last.nextCursor) return { cursor: last.nextCursor, page: null };
      if (last.nextPage) return { cursor: null, page: last.nextPage };
      return undefined;
    },
    // 游标分页下不同页可能返回重复项，按 post_id 去重
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const page of data.pages) {
        for (const p of page.items) {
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
      return { items, pageParams: data.pageParams };
    },
  });
}
