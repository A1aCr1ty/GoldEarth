import { useInfiniteQuery } from '@tanstack/react-query';
import { apiGet } from '../client';
import { EP } from '../endpoints';
import { getContextMembership } from '../metaStore';
import { pick, unifyPost, unwrapNextCursor } from '../normalize';
import type { Raw } from '../types';

const PAGE_SIZE = 20;

export interface LikerRow {
  userId: string;
  name: string;
  avatar?: string;
  bio?: string;
}

function toLiker(raw: Raw): LikerRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const userId = String(pick<string>(raw, ['user_id', 'userId', 'id']) || '');
  if (!userId) return null;
  const name = String(pick<string>(raw, ['nickname', 'name']) || userId);
  return {
    userId,
    name,
    avatar: pick<string>(raw, ['avatar', 'avatar_url', 'avatarUrl']) || undefined,
    bio: pick<string>(raw, ['bio', 'signature']) || undefined,
  };
}

function pageParams(pid: string, cursor: string | null): Record<string, unknown> {
  const params: Record<string, unknown> = { limit: PAGE_SIZE };
  const mid = getContextMembership(pid);
  if (mid) params.context_membership_id = mid;
  if (cursor) params.cursor = cursor;
  return params;
}

/**
 * 点赞列表（App 的 usePostEngagementQuery + POST_ENGAGEMENT_TAB_LIKES）。
 * 响应 data.list，每项 {user_id, nickname, avatar, bio, ...}。
 */
export function usePostLikers(pid: string | undefined, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['post-likers', pid],
    enabled: !!pid && enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const data = await apiGet<Raw>(EP.postLikers(pid as string), pageParams(pid as string, pageParam));
      // App 对非数组 list 会报「赞列表 list 必须是数组」，这里静默按空列表处理
      const list = Array.isArray(data?.list) ? (data.list as Raw[]) : [];
      return {
        items: list.map(toLiker).filter(Boolean) as LikerRow[],
        nextCursor: unwrapNextCursor(data),
      };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
    select: (data) => {
      const seen = new Set<string>();
      const items: LikerRow[] = [];
      for (const page of data.pages) {
        for (const row of page.items) {
          if (seen.has(row.userId)) continue;
          seen.add(row.userId);
          items.push(row);
        }
      }
      return items;
    },
  });
}

export interface ForwardPage {
  items: Raw[];
  nextCursor: string | null;
}

/**
 * 转发列表（App 的 POST_ENGAGEMENT_TAB_FORWARDS）：响应 data.items，条目是统一内容 V2 的帖子包装。
 */
export function usePostForwards(pid: string | undefined, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['post-forwards', pid],
    enabled: !!pid && enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }): Promise<ForwardPage> => {
      const data = await apiGet<Raw>(EP.postForwards(pid as string), pageParams(pid as string, pageParam));
      const items = (Array.isArray(data?.items) ? data.items : []) as Raw[];
      return { items, nextCursor: unwrapNextCursor(data) };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const page of data.pages) {
        for (const item of page.items) {
          const p = unifyPost(item);
          const pid = String(p?.post_id ?? p?.postId ?? p?.id ?? '');
          if (!pid) {
            if (p) items.push(p);
            continue;
          }
          if (seen.has(pid)) continue;
          seen.add(pid);
          if (p) items.push(p);
        }
      }
      return items;
    },
  });
}
