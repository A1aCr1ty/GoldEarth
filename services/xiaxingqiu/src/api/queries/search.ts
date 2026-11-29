import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiGet } from '../client';
import { EP } from '../endpoints';
import { unifyPost } from '../normalize';
import type { Raw } from '../types';
import { localGet, localRemove, localSet } from '../userStore';

const PAGE_SIZE = 10;

// 搜索用「页号 + size」分页（与 feed 的 cursor 分页不同），所以单独一套 infinite query。
// size=10 与 App 的 searchApi 一致。
function pageOf(d: Raw | null): { list: Raw[]; hasMore: boolean } {
  if (!d) return { list: [], hasMore: false };
  const list = (d.list || d.items || (Array.isArray(d) ? d : [])) as Raw[];
  const pag = d.pagination as Raw | undefined;
  if (pag) return { list, hasMore: !!pag.has_more };
  return { list, hasMore: list.length >= PAGE_SIZE };
}

export type SearchScope = 'users' | 'posts';

export function useSearch(scope: SearchScope, keyword: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['search', scope, keyword],
    enabled: enabled && keyword.trim().length > 0,
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const path = scope === 'users' ? EP.searchUsers : EP.searchPosts;
      // App 的 searchApi：posts 带 sort（默认 relevance），users 不带
      const params: Record<string, unknown> = { keyword: keyword.trim(), page: pageParam, size: PAGE_SIZE };
      if (scope === 'posts') params.sort = 'relevance';
      const d = await apiGet<Raw>(path, params);
      return pageOf(d);
    },
    getNextPageParam: (last, all) => (last.hasMore ? all.length + 1 : undefined),
    // 帖子结果是扁平帖子；用户结果也套一层 {user:{...}}。统一解包后再交给渲染层，
    // 避免「同一个 PostCard 在搜索页拿不到作者/正文」。用户项没有 post/comment 键，解包是恒等变换。
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const [pageIndex, page] of data.pages.entries()) {
        for (const [itemIndex, it] of page.list.entries()) {
          const p = unifyPost(it) ?? it;
          const id = String(p.post_id ?? p.postId ?? p.id ?? `anonymous-${pageIndex}-${itemIndex}`);
          if (seen.has(id)) continue;
          seen.add(id);
          items.push(p);
        }
      }
      return items;
    },
  });
}

/**
 * 话题搜索（搜索页话题 tab）：App 的 searchApi.searchTopics → /api/v1/search/topics，
 * 参数 keyword/page/size，返回 topic_name/heat_score + 分页（发帖器联想用的是另一个端点，
 * 见 topics.ts 的 searchTopics）。
 */
export function useTopicSearch(keyword: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['search', 'topics', keyword],
    enabled: enabled && keyword.trim().length > 0,
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const d = await apiGet<Raw>(EP.searchTopics, { keyword: keyword.trim(), page: pageParam, size: PAGE_SIZE });
      return pageOf(d);
    },
    getNextPageParam: (last, all) => (last.hasMore ? all.length + 1 : undefined),
    select: (data) => data.pages.flatMap((p) => p.list),
  });
}

/** 从各种可能的包装形状里取出数组（发现/推荐接口的字段名不统一）。 */
function anyList(d: Raw | null | undefined): Raw[] {
  if (!d) return [];
  if (Array.isArray(d)) return d as Raw[];
  for (const k of ['list', 'items', 'creators', 'users', 'topics', 'results', 'data']) {
    const v = d[k];
    if (Array.isArray(v)) return v as Raw[];
  }
  return [];
}

/** 发现推荐：空态展示的推荐话题与推荐创作者。 */
export function useDiscovery(enabled: boolean) {
  const topics = useQuery({
    queryKey: ['discovery', 'topics'],
    enabled,
    queryFn: () => apiGet<Raw>(EP.searchDiscoveryTopics),
    retry: false,
  });
  const creators = useQuery({
    queryKey: ['discovery', 'creators'],
    enabled,
    queryFn: () => apiGet<Raw>(EP.searchDiscoveryCreators),
    retry: false,
  });
  return {
    topics: anyList(topics.data),
    creators: anyList(creators.data),
    isLoading: topics.isLoading || creators.isLoading,
  };
}

// ---- 搜索历史（本地存储，与 App 的 @search_history 行为一致；网页版按用户 id 分桶，见 userStore）----
const HISTORY_KEY = 'xq_search_history';
const HISTORY_MAX = 12;

export function loadHistory(): string[] {
  try {
    const raw = localGet(HISTORY_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function pushHistory(keyword: string): string[] {
  const k = keyword.trim();
  if (!k) return loadHistory();
  const next = [k, ...loadHistory().filter((x) => x !== k)].slice(0, HISTORY_MAX);
  localSet(HISTORY_KEY, JSON.stringify(next));
  return next;
}

export function clearHistory(): void {
  localRemove(HISTORY_KEY);
}
