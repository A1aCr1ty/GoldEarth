import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { apiGet, apiPost, apiPut, ApiError } from '../client';
import { EP } from '../endpoints';
import { authorFields, pick, pickNum, unifyPost } from '../normalize';
import type { Raw } from '../types';
import { useAuth } from '../../hooks/useAuth';
import {
  getContextMembership,
  setCommentAuthorName,
  setCommentBranchMembershipIfAbsent,
  setCommentContextMembership,
  setCommentMembership,
  setContextMembership,
} from '../metaStore';
import { patchCounter, patchPostEdit } from './interactions';

/** 帖子详情。同时缓存 wrapper 层的 membership / context_membership_id（发评论、回复、转发必需）。 */
export function usePost(pid: string | undefined) {
  return useQuery({
    queryKey: ['post', pid],
    enabled: !!pid,
    queryFn: async () => {
      // App 的 _getCanonicalPost 带可选 query context_membership_id（有值才带，feed 登记来源）
      const knownMid = getContextMembership(String(pid));
      const view = await apiGet<Raw>(EP.post(pid as string), knownMid ? { context_membership_id: knownMid } : undefined);
      const p = unifyPost(view) ?? view;
      // context_membership_id 可能在 wrapper 顶层，也可能嵌套在 membership 对象里
      const ctxMid =
        view?.contextMembershipId ?? view?.context_membership_id ??
        (view?.membership && typeof view.membership === 'object'
          ? (view.membership as Raw).membership_id ?? (view.membership as Raw).membershipId
          : undefined);
      if (ctxMid) setContextMembership(String(pid), String(ctxMid));
      // 回复对话页可能被直接打开：把评论详情里的 membership 也缓存下来，
      // 这样无需先经过帖子详情页即可构造 App 同款分支查询参数。
      if (view?.membership) setCommentMembership(String(pid), view.membership);
      if (ctxMid) setCommentContextMembership(String(pid), String(ctxMid));
      // 评论详情会带 navigation_context_membership_id：它就是这条评论在自己分支里的投影
      // membership，正是 /discussion/conversation 需要的 focus_membership_id（深链打开时唯一的来源）。
      const navMid = view?.navigation_context_membership_id ?? view?.navigationContextMembershipId;
      if (navMid) setCommentBranchMembershipIfAbsent(String(pid), String(navMid));
      // 直接打开评论/回复详情时，登记作者昵称，供「回复 @xxx」反查。
      const ownName = authorFields(view).name;
      if (ownName) setCommentAuthorName(String(pid), ownName);
      return p;
    },
  });
}

/** 帖子编辑历史：App 使用 /versions 的单次查询，返回的版本在客户端按倒序展示。 */
function postVersionOrder(value: Raw): number {
  const version = Number(pick(value, ['version', 'edit_version', 'editVersion']));
  if (Number.isFinite(version)) return version * 1_000_000_000_000;
  const time = Date.parse(String(pick(value, ['created_at', 'createdAt', 'updated_at', 'updatedAt']) || ''));
  return Number.isFinite(time) ? time : 0;
}

export function usePostVersions(pid: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['post-versions', pid],
    enabled: !!pid && enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const data = await apiGet<Raw>(EP.postVersions(pid as string));
      const candidates = data?.versions ?? data?.list ?? data?.items ?? data;
      const versions = Array.isArray(candidates) ? candidates.filter((item): item is Raw => !!item && typeof item === 'object') : [];
      return [...versions].sort((a, b) => postVersionOrder(b) - postVersionOrder(a));
    },
  });
}

/** 解锁付费帖：成功后重新拉详情拿完整正文。
 *  App 的 postApi.unlock 必带 Idempotency-Key（`${Date.now()}-${随机串}`），防重试重复扣能量。 */
export function useUnlockPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pid: string) =>
      apiPost(EP.postUnlock(pid), {}, `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`),
    onSuccess: (_d, pid) => {
      void qc.invalidateQueries({ queryKey: ['post', pid] });
    },
  });
}

/**
 * 阅读数上报（App 的 useRecordPostViewMutation / postApi.markViewed）：
 * POST /api/v1/posts/{id}/view，body {source}。App 的 resolvePostViewRecord 把
 * 'detail' 归一成 'feed' 上送（信息流 tracker 缺省也是 'feed'），所以详情上报的
 * 请求体就是 {source:'feed'}；成功响应带最新 views 时按服务端值回写计数。
 *
 * web 只在打开帖子详情时上报，不做信息流停留计数（请求量不划算）；同一用户
 * 同一帖子同一浏览器会话只报一次（App 的 tracker 也是每会话每帖去重）。
 */
export function useRecordPostView() {
  const qc = useQueryClient();
  const { meId } = useAuth();
  const { mutate } = useMutation({
    mutationFn: (pid: string) => apiPost<Raw>(EP.postView(pid), { source: 'feed' }),
    onSuccess: (data, pid) => {
      const views = pickNum(data, ['views']) ?? pickNum(pick<Raw>(data, ['data']), ['views']);
      if (views != null) patchCounter(qc, pid, 'views', undefined, { counters: { views } });
    },
  });
  return useCallback(
    (pid: string | undefined) => {
      if (!pid || !meId) return;
      const key = `xxq:post-view:${meId}:${pid}`;
      try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');
      } catch {
        // sessionStorage 不可用（隐私模式等）：退化为不拦截，宁可多报也不漏报
      }
      mutate(pid);
    },
    [meId, mutate],
  );
}

/**
 * 主页置顶 / 取消置顶：App 的 setCanonicalPostPinned →
 * PUT /api/v2/posts/{id}/pin，body 只有 {pinned: Boolean}（不带 Idempotency-Key，
 * App 的 pin 不走 withContentWriteIdentity）。
 * 成功后 App 整体失效 content-v2 前缀的查询（置顶会改变主页列表顺序），
 * web 对应失效所有含帖子列表的查询键前缀。
 */
export function useSetPostPinnedMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, pinned }: { postId: string; pinned: boolean }) =>
      apiPut<Raw>(EP.postPin(postId), { pinned }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['feed'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
      void qc.invalidateQueries({ queryKey: ['post'] });
      void qc.invalidateQueries({ queryKey: ['search'] });
      void qc.invalidateQueries({ queryKey: ['discussion'] });
    },
  });
}

/**
 * 编辑帖子 / 评论：PUT /api/v2/posts/{id}。统一内容 V2 里评论也是帖子，编辑走同一个接口。
 *
 * 请求体由调用方用 buildEditPayload 构造，只有 {expected_edit_version, title, body,
 * image_assets, mentions}——话题、付费墙、发布类型都不可改（App 的 buildCanonicalEditPayload）。
 * expected_edit_version 取当前帖子的 edit_version，服务端用它检测并发冲突。
 *
 * 不带 Idempotency-Key：App 的 editCanonicalPost 原样透传 requestConfig（只有实名相关头），
 * withContentWriteIdentity 只包在发帖 / 评论 / 转发 / 超赞这些创建类请求上。
 */
export function useEditPostMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ postId, payload }: { postId: string; payload: Raw }) => {
      return apiPut<Raw>(EP.post(postId), payload);
    },
    onSuccess: (data, vars) => {
      // 编辑结果只含 postId / edit_version / ignored_mention_ids 等关键字段（normalizeEditCanonicalPostResult），
      // 不做 unifyPost 归一化——归一化反而会丢掉这些字段。patchPostEdit 只读版本号和忽略提及列表。
      patchPostEdit(qc, vars.postId, vars.payload, data);
      // 编辑历史列表要重新拉，才能显示新版本。
      void qc.invalidateQueries({ queryKey: ['post-versions', vars.postId] });
    },
    onError: (error, vars) => {
      // App 的 useEditPostMutation.onError：版本冲突（业务码 30024 / HTTP 409）时
      // 丢掉本地缓存的旧版本号，重新拉详情，用户重试时才能拿到当前的 expected_edit_version。
      const conflict = error instanceof ApiError && (error.code === 30024 || error.httpStatus === 409);
      if (conflict) void qc.invalidateQueries({ queryKey: ['post', vars.postId] });
    },
  });
}
