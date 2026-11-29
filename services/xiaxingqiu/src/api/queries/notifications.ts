import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../client';
import { EP, NOTIFICATION_CATEGORIES, type NotificationCategory } from '../endpoints';
import { authorFields, pick } from '../normalize';
import type { Raw } from '../types';

/** 通知列表：分类与 App 消息页一致。page/size 分页（size=20 与 App 相同），无限滚动翻页。 */
export function useNotifications(cat: NotificationCategory) {
  return useInfiniteQuery({
    queryKey: ['notifications', 'list', cat],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      // 分页参数与 App 的 notificationApi.getNotifications 一致（page/size，不是 limit）
      const d = await apiGet<Raw>(EP.notifications, { category: cat, page: pageParam, size: 20 });
      const raw = (d?.list || d?.items || (Array.isArray(d) ? d : [])) as Raw[];
      const pag = d?.pagination as Raw | undefined;
      return { items: raw, hasMore: !!pag?.has_more };
    },
    getNextPageParam: (last, all) => (last.hasMore ? all.length + 1 : undefined),
    select: (data) => data.pages.flatMap((p) => p.items),
  });
}

export function useMarkAllRead() {
  const qc = useQueryClient();
  // App 的 notificationApi.markAllRead：POST /api/v1/notifications/read-all（无 body），
  // 四个分类全部已读。此前误用了 markCategoryRead 的 /read+category（只清当前分类）。
  return useMutation({
    mutationFn: () => apiPost(EP.notificationsReadAll, null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cat: NotificationCategory) => apiPost(EP.notificationsRead, { category: cat }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export { NOTIFICATION_CATEGORIES };
export type { NotificationCategory };

// 通知字段（对齐 App 的 transformNotificationItem）：
//   sender_nickname / sender_avatar / summary / notify_type / is_read
//   notification_id / target_type / target_id / navigation
//   navigation 里 discussion_root_post_id 是讨论根帖子，branch_root_post_id 是分支根评论，
//   focus_post_id / focus_comment_id 是要定位的那条评论（不是帖子 id）。
export const NOTIF_TYPE_LABEL: Record<string, string> = {
  liked: '赞了你',
  commented: '评论了你',
  replied: '回复了你',
  followed: '关注了你',
  favorited: '收藏了你',
  forwarded: '转发了你',
  super_liked: '超赞了你',
  new_user_reward: '新用户奖励',
  system: '系统通知',
  energy: '能量',
};

// 通知里的「发送者」字段：扁平 sender_nickname / sender_avatar / sender_avatar_url / sender_id
// （App 的通知渲染逻辑），也可能内联成 sender:{...}，统一交给 authorFields 兜。
export function notifSenderName(n: Raw): string {
  return authorFields(n).name || String(pick(n, ['sender_name', 'senderName']) || '');
}

export function notifSenderAvatar(n: Raw): string | null {
  return authorFields(n).avatar;
}

export function notifSenderId(n: Raw): string {
  return authorFields(n).id;
}

/** 动作文案：notify_type → 中文。 */
export function notifTypeLabel(n: Raw): string {
  const t = String(pick(n, ['notify_type', 'notifyType', 'type']) || '');
  return NOTIF_TYPE_LABEL[t] || t || '通知';
}

/** 具体内容摘要（之前缺失的就是这个字段）。 */
export function notifSummary(n: Raw): string {
  return String(pick(n, ['summary', 'content', 'body', 'preview']) || '');
}

export function notifTime(n: Raw): string {
  return String(pick(n, ['created_at', 'createdAt', 'time']) || '');
}

export function notifId(n: Raw): string {
  return String(pick(n, ['notification_id', 'notificationId', 'id']) || '');
}

export function notifUnread(n: Raw): boolean {
  return !pick(n, ['is_read', 'isRead', 'read']);
}

// ---- 枚举归一化（对齐 App 的 normalizeEnumValue）----
// 数字 / 数字串查枚举表；字符串去掉 NOTIFICATION_CATEGORY_ / TARGET_TYPE_ 前缀后转小写。
function normalizeEnumValue(value: unknown, map: Record<string, string>): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number' && map[value]) return map[value];
  const str = String(value).trim();
  if (!str) return '';
  const n = Number(str);
  if (Number.isFinite(n) && map[String(n)]) return map[String(n)];
  return str.replace(/^NOTIFICATION_CATEGORY_/, '').replace(/^TARGET_TYPE_/, '').toLowerCase();
}

const CATEGORY_ENUM: Record<string, string> = { 1: 'interaction', 2: 'energy', 3: 'follow', 4: 'system', 5: 'ops' };
const TARGET_ENUM: Record<string, string> = { 1: 'post', 2: 'comment', 3: 'circle', 4: 'user' };

/** category 可能是数字枚举（1=interaction/2=energy/3=follow/4=system）或字符串。 */
export function normCategory(c: unknown): string {
  return normalizeEnumValue(c, CATEGORY_ENUM);
}

/** target_type 可能是数字枚举（1=post/2=comment/3=circle/4=user）或字符串。 */
export function normTargetType(tt: unknown): string {
  return normalizeEnumValue(tt, TARGET_ENUM);
}

// ---- 通知跳转（对齐 App 的 navigateByNotification / transformNotificationNavigation）----

export interface NotifNavigation {
  relationKind: 'top_level_comment' | 'nested_reply';
  /** 讨论根帖子 id（跳帖子详情用它）。 */
  discussionRootPostId: string;
  /** 分支根评论 id（跳回复对话用它）。 */
  branchRootPostId: string;
  /** 要定位的那条评论 id（raw 的 focus_post_id 存的其实是评论）。 */
  focusPostId: string;
  focusMembershipId: string;
}

/**
 * 通知里的 navigation：只有字段齐全的 discussion_focus 才可跳转，其余一律 null。
 * 字段取值顺序与 transformNotificationNavigation 相同（truthy 链 + trim）。
 */
export function notifNavigation(n: Raw): NotifNavigation | null {
  const nav = pick<Raw>(n, ['navigation']) || {};
  const chain = (...keys: string[]): string => {
    for (const k of keys) {
      const v = (nav as Raw)[k];
      if (v) return String(v).trim();
    }
    return '';
  };
  const kind = chain('kind');
  const relationKind = chain('relation_kind', 'relationKind');
  const discussionRootPostId = chain('discussion_root_post_id', 'discussionRootPostId', 'post_id', 'postId');
  const branchRootPostId = chain('branch_root_post_id', 'branchRootPostId');
  const focusPostId = chain('focus_post_id', 'focusPostId', 'focus_comment_id', 'focusCommentId');
  const focusMembershipId = chain(
    'focus_membership_id',
    'focusMembershipId',
    'focus_context_membership_id',
    'focusContextMembershipId',
  );
  if (kind !== 'discussion_focus') return null;
  if (relationKind !== 'top_level_comment' && relationKind !== 'nested_reply') return null;
  if (!discussionRootPostId || !branchRootPostId || !focusPostId || !focusMembershipId) return null;
  return { relationKind, discussionRootPostId, branchRootPostId, focusPostId, focusMembershipId };
}

/** 系统通知 summary = "标题\n\n正文"（对齐 App 的 parseSystemSummary）。 */
export function parseSystemSummary(summary: unknown): { title: string; body: string } {
  const text = typeof summary === 'string' ? summary : '';
  const parts = text.split('\n\n');
  if (parts.length > 1) {
    return { title: parts[0].trim() || '系统通知', body: parts.slice(1).join('\n\n').trim() };
  }
  return { title: '系统通知', body: text.trim() };
}
