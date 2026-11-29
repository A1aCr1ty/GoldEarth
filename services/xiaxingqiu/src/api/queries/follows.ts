import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPost } from '../client';
import { EP } from '../endpoints';
import { pick, unwrapNextCursor } from '../normalize';
import type { Raw } from '../types';

export type FollowKind = 'followers' | 'followings';

const PAGE_SIZE = 20;

export const FOLLOW_TITLE: Record<FollowKind, string> = {
  followers: '粉丝列表',
  followings: '关注列表',
};

export const FOLLOW_EMPTY: Record<FollowKind, string> = {
  followers: '还没有粉丝',
  followings: '还没有关注任何人',
};

interface FollowPage {
  items: Raw[];
  nextCursor: string | null;
}

/**
 * 粉丝 / 关注列表。
 *
 * App 中的实现方式：userApi.getFollowers(userId, {limit}) → GET /api/v1/users/{id}/followers，
 * getFollowings 同理 /followings；FollowListScreen 用无限列表 + 触底加载，
 * 标题「粉丝列表 / 关注列表」，空态「还没有粉丝 / 还没有关注任何人」。
 *
 * 实测响应（2026-09-15）：
 *   data = { list: [{user_id, nickname, avatar, bio, is_following, is_mutual, is_real_name, created_at}],
 *            cursor: { has_more, next_cursor } }
 * 注意游标是**嵌套在 data.cursor 里**的，不是顶层字段——所以用 unwrapNextCursor 解。
 */
async function fetchFollowPage(userId: string, kind: FollowKind, cursor: string | null): Promise<FollowPage> {
  const path = kind === 'followers' ? EP.userFollowers(userId) : EP.userFollowings(userId);
  const params: Record<string, unknown> = { limit: PAGE_SIZE };
  if (cursor) params.cursor = cursor;
  const d = await apiGet<Raw>(path, params);
  const items = (pick<Raw[]>(d, ['list', 'items', 'followers', 'followings', 'users']) ||
    (Array.isArray(d) ? (d as Raw[]) : [])) as Raw[];
  return { items, nextCursor: unwrapNextCursor(d) };
}

export function useFollowList(userId: string | undefined, kind: FollowKind) {
  return useInfiniteQuery({
    queryKey: ['follows', kind, userId],
    enabled: !!userId,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchFollowPage(userId as string, kind, pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const page of data.pages) {
        for (const it of page.items) {
          const id = String(pick(it, ['user_id', 'userId', 'id', 'creator_id']) ?? '');
          if (id && seen.has(id)) continue;
          if (id) seen.add(id);
          items.push(it);
        }
      }
      return items;
    },
  });
}

/** 列表项里的关注状态：FollowListItem 读 is_following / isFollowing / followed。 */
export function isFollowingItem(item: Raw): boolean {
  const u = (pick<Raw>(item, ['user']) as Raw) || item;
  return !!(pick(item, ['is_following', 'isFollowing', 'followed']) ?? pick(u, ['is_following', 'isFollowing', 'followed']));
}

/** 关注 / 取关（App：followUser → POST，unfollowUser → DELETE，无请求体）。 */
export function useToggleFollowUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, next }: { userId: string; next: boolean }) =>
      next ? apiPost(EP.userFollow(userId), null) : apiDelete(EP.userFollow(userId), null),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['follows'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}

/** 移除粉丝：DELETE /api/v1/users/me/followers/{id}（App 的 removeFollower）。 */
export function useRemoveFollower() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (targetId: string) => apiDelete(EP.meFollowers(targetId), null),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['follows'] });
    },
  });
}

/** 列表里的用户可能只给 user_id，取一个稳定的 key。 */
export function followItemKey(item: Raw): string {
  return String(pick(item, ['user_id', 'userId', 'id', 'creator_id']) ?? '');
}
