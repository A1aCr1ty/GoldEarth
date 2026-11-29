import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiGet } from '../client';
import { EP } from '../endpoints';
import {
  authorFields,
  getPostId,
  getReplyCount,
  unifyPost,
  unwrapNextCursor,
} from '../normalize';
import type { Raw } from '../types';
import {
  getCommentBranchMembership,
  getContextMembership,
  setCommentAuthorName,
  setCommentBranchMembership,
  setCommentContextMembership,
  setCommentMembership,
} from '../metaStore';

export interface DiscussionPage {
  items: Raw[];
  nextCursor: string | null;
}

const COMMENT_PAGE_SIZE = 20;

/** 递归兜底时每个节点一次取多少条直接回复（上游 limit 上限就是 50，51 起报 90004）。 */
const CHILD_PAGE_SIZE = 50;

/** 递归兜底的最大深度 / 节点数，防止超长分支把请求打爆。 */
const COMMENT_THREAD_MAX_DEPTH = 6;
const COMMENT_THREAD_MAX_NODES = 300;
const COMMENT_THREAD_MAX_PAGES = 10;

function captureCommentMetadata(item: Raw): void {
  const post = unifyPost(item) ?? item;
  const cid = getPostId(post) || item?.comment_id || item?.commentId;
  if (!cid) return;
  const id = String(cid);
  if (item?.membership) setCommentMembership(id, item.membership);
  const name = authorFields(item).name;
  if (name) setCommentAuthorName(id, name);
  const mid = item?.contextMembershipId ?? item?.context_membership_id ??
    post?.contextMembershipId ?? post?.context_membership_id ??
    (item?.membership && typeof item.membership === 'object'
      ? (item.membership as Raw).membership_id ?? (item.membership as Raw).membershipId
      : undefined);
  if (mid) setCommentContextMembership(id, String(mid));
  // 讨论列表里每条的 membership.membership_id 是它「在当前这份讨论中的投影 membership」，
  // 正是 /discussion/conversation 的 focus_membership_id。
  const branchMid = item?.membership && typeof item.membership === 'object'
    ? (item.membership as Raw).membership_id ?? (item.membership as Raw).membershipId
    : undefined;
  if (branchMid) setCommentBranchMembership(id, String(branchMid));
}

function pageItems(data: Raw | null): Raw[] {
  return (Array.isArray(data?.list) ? data.list : Array.isArray(data?.items) ? data.items : []) as Raw[];
}

/**
 * 某个帖子/评论的**直接回复**分页。
 *
 * 只发 `{sort, limit, cursor}` 这三个参数：上游对讨论接口的参数组合校验很严，
 * 例如 `context_membership_id` 与 `parent_membership_id` 同时出现、`ancestor_post_id`
 * 单独出现、`limit > 50` 一律返回 90004「请求参数不合法」。不带上下文的调用在所有
 * 节点上都稳定返回它的直接回复，层级由调用方自己递归。
 */
export async function fetchCommentRepliesPage(
  commentId: string,
  pageParam: string | null,
  limit = COMMENT_PAGE_SIZE,
): Promise<DiscussionPage> {
  const params: Record<string, unknown> = { sort: 'latest', limit: Math.min(limit, CHILD_PAGE_SIZE) };
  if (pageParam) params.cursor = pageParam;

  let data: Raw;
  try {
    data = await apiGet<Raw>(EP.discussion(commentId), params);
  } catch {
    // 老接口必须额外传 focus_comment_id，作为兼容兜底保留。
    data = await apiGet<Raw>(EP.commentConversation(commentId), {
      ...params,
      focus_comment_id: commentId,
    });
  }
  const items = pageItems(data);
  items.forEach(captureCommentMetadata);
  return { items, nextCursor: unwrapNextCursor(data) };
}

// ---- 整条回复子树 ----
// 讨论接口一次只返回**直接回复**，所以「回复的回复」再往下就取不到了。
// App 的做法是走 /api/v2/posts/{分支根}/discussion/conversation?focus_post_id=&focus_membership_id=，
// 一次拿回整条分支：chain（分支根到焦点的祖先路径）+ descendants（焦点的全部后代，已递归展平）。
// 少数老分支会返回 40013/30021，这时退回递归拉取直接回复（只对 direct_replies>0 的节点继续下钻）。

export interface CommentThread {
  /** 分支根（焦点）以下的全部回复，已展平；不含分支根自己 */
  items: Raw[];
  /** 服务端表示子树被截断（过长）*/
  truncated: boolean;
  source: 'conversation' | 'recursive';
}

/** 递归兜底：BFS 拉取直接回复（含分页），只对还有下级的节点继续下钻。 */
async function fetchCommentThreadRecursive(rootId: string): Promise<Raw[]> {
  const out: Raw[] = [];
  const seen = new Set<string>([rootId]);
  let frontier: string[] = [rootId];
  for (let depth = 0; frontier.length && depth < COMMENT_THREAD_MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      if (out.length >= COMMENT_THREAD_MAX_NODES) return out;
      let cursor: string | null = null;
      for (let page = 0; page < COMMENT_THREAD_MAX_PAGES; page++) {
        let result: DiscussionPage;
        try {
          result = await fetchCommentRepliesPage(id, cursor, CHILD_PAGE_SIZE);
        } catch {
          break;
        }
        for (const item of result.items) {
          const pid = String(getPostId(unifyPost(item)) || '');
          if (!pid || seen.has(pid)) continue;
          seen.add(pid);
          out.push(item);
          if (getReplyCount(item) > 0) next.push(pid);
        }
        cursor = result.nextCursor;
        if (!cursor || out.length >= COMMENT_THREAD_MAX_NODES) break;
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * 取一条评论下的完整回复子树。
 *
 * `focusMembershipId` 必须是该评论「在父级讨论列表里的投影 membership」
 * （讨论列表 item.membership.membership_id，或评论详情的 navigation_context_membership_id），
 * 传它自己的 membership_id 会拿 30021/40013。
 */
export async function fetchCommentThread(
  commentId: string,
  focusMembershipId?: string,
): Promise<CommentThread> {
  const mid = focusMembershipId || getCommentBranchMembership(commentId);
  if (mid) {
    try {
      const data = await apiGet<Raw>(EP.discussionConversation(commentId), {
        focus_post_id: commentId,
        focus_membership_id: mid,
      });
      if (data && typeof data === 'object') {
        const chain = Array.isArray(data.chain) ? (data.chain as Raw[]) : [];
        const descendants = Array.isArray(data.descendants) ? (data.descendants as Raw[]) : [];
        const items = [...chain, ...descendants];
        items.forEach(captureCommentMetadata);
        return { items, truncated: !!data.truncated, source: 'conversation' };
      }
    } catch {
      /* 落到递归兜底 */
    }
  }
  return { items: await fetchCommentThreadRecursive(commentId), truncated: false, source: 'recursive' };
}

/** 评论卡片 / 回复对话页共用的子树查询。 */
export function useCommentThread(
  commentId: string | undefined,
  membershipId?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: ['conversation', commentId, membershipId ?? ''],
    enabled: !!commentId && enabled,
    staleTime: 30_000,
    queryFn: () => fetchCommentThread(commentId as string, membershipId),
  });
}

/** 服务端支持的顶层评论排序。 */
export type DiscussionSort = 'latest' | 'earliest' | 'hot';

/** 评论列表：统一内容 V2 的讨论接口，评论本身也是“帖子”。 */
export function useDiscussion(pid: string | undefined, enabled = true, sort: DiscussionSort = 'latest') {
  return useInfiniteQuery({
    // 排序是分页游标的一部分；分开缓存，避免切换排序时串用上一种排序的下一页。
    queryKey: ['discussion', pid, sort],
    enabled: !!pid && enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params: Record<string, unknown> = { sort, limit: COMMENT_PAGE_SIZE };
      if (pageParam) params.cursor = pageParam;
      // App 的顶层评论列表带 context_membership_id（有值才带）；回复分页的多参数组合
      // 上游校验严格（见 fetchCommentRepliesPage 注释），这里只动顶层。
      const ctxMid = getContextMembership(pid);
      if (ctxMid) params.context_membership_id = ctxMid;
      const data = await apiGet<Raw>(EP.discussion(pid as string), params);
      const raw = (data?.list || data?.items || []) as Raw[];
      // 每条评论的 membership / context_membership_id / 投影 membership：回复与转发时要回传
      raw.forEach(captureCommentMetadata);
      return { items: raw, nextCursor: unwrapNextCursor(data) } satisfies DiscussionPage;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data) => {
      const seen = new Set<string>();
      const items: Raw[] = [];
      for (const page of data.pages) {
        for (const item of page.items) {
          const id = getPostId(unifyPost(item));
          if (!id) {
            items.push(item);
            continue;
          }
          if (seen.has(id)) continue;
          seen.add(id);
          items.push(item);
        }
      }
      return items;
    },
  });
}
