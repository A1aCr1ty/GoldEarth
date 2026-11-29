import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  NOTIFICATION_CATEGORIES,
  normCategory,
  normTargetType,
  notifNavigation,
  notifSenderAvatar,
  notifSenderId,
  notifSenderName,
  notifSummary,
  notifTime,
  notifTypeLabel,
  notifUnread,
  notifId,
  parseSystemSummary,
  useMarkAllRead,
  useMarkRead,
  useNotifications,
  type NotificationCategory,
} from '../api/queries/notifications';
import { fmtFullDateTime, fmtTime } from '../api/normalize';
import type { Raw } from '../api/types';
import { Avatar } from '../components/ui/Avatar';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Modal } from '../components/ui/Modal';
import { useToast } from '../hooks/useToast';
import { useUnread } from '../hooks/useUnread';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useLayoutSettings } from '../hooks/useLayoutSettings';
import { useReadingPane } from '../components/shell/ReadingPaneContext';

const CAT_LABEL: Record<NotificationCategory, string> = {
  interaction: '互动',
  system: '系统',
  ops: '运营',
  follow: '关注',
  energy: '能量',
};

export function MessagesPage() {
  const [cat, setCat] = useState<NotificationCategory>('interaction');
  const [systemNotif, setSystemNotif] = useState<Raw | null>(null);
  const navigate = useNavigate();
  const layout = useLayoutSettings();
  const readingPane = useReadingPane();
  const toast = useToast();
  const list = useNotifications(cat);
  const markAll = useMarkAllRead();
  const markRead = useMarkRead();
  const unread = useUnread();

  const items = list.data ?? [];
  const sentinel = useRef<HTMLDivElement>(null);
  useInfiniteScroll(sentinel, () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  });

  const openPost = (postId: string, focusCommentId?: string) => {
    if (layout.readingMode === 'split') readingPane.open(postId, focusCommentId);
    else
      navigate(
        `/p/${encodeURIComponent(postId)}${focusCommentId ? `?focus=${encodeURIComponent(focusCommentId)}` : ''}`,
      );
  };

  /**
   * 消息点击跳转，分支与 App 的 handleNotificationPress / navigateByNotification 一一对应：
   * system → 系统消息详情；follow/user → 用户主页；circle → 小组未开放；
   * discussion_focus(top_level_comment) → 帖子详情并定位评论；
   * discussion_focus(nested_reply) → 回复对话并定位回复；post → 帖子详情；
   * 残缺的 comment → 内容已变化；其余 → 缺少可跳转目标。
   */
  const openNotif = (n: Raw) => {
    // 已读过的消息不重复提交 read 请求
    if (notifUnread(n)) {
      markRead.mutate(cat);
    }
    const category = normCategory(n.category);
    const tType = normTargetType(n.target_type || n.targetType);
    const tId = String(n.target_id || n.targetId || '').trim();
    const senderId = notifSenderId(n);

    // App：system 与 ops 都进 SystemNotificationDetailScreen
    if (category === 'system' || category === 'ops') return setSystemNotif(n);

    if (category === 'follow' || tType === 'user') {
      const uid = tId || senderId;
      if (uid) return navigate(`/u/${encodeURIComponent(uid)}`);
      return toast('这条通知暂时缺少用户信息。');
    }
    if (tType === 'circle' && tId) {
      // App 的 FEATURE_FLAGS.circleEnabled=false 时就是这个提示；web 端没有小组功能
      return toast('小组功能暂未开放');
    }
    const nav = notifNavigation(n);
    if (nav) {
      if (nav.relationKind === 'nested_reply') {
        return navigate(
          `/p/${encodeURIComponent(nav.discussionRootPostId)}/replies/${encodeURIComponent(nav.branchRootPostId)}` +
            `?focus=${encodeURIComponent(nav.focusPostId)}&showOriginalPostLink=1`,
        );
      }
      return openPost(nav.discussionRootPostId, nav.focusPostId);
    }
    if (tType === 'post' && tId) return openPost(tId);
    if (tType === 'comment') return toast('内容状态已变化，请刷新后重试');
    return toast('这条通知暂时缺少可跳转目标。');
  };

  return (
    <div className="content-col">
      <header className="topbar">
        <span className="title" style={{ flex: 1 }}>
          消息
        </span>
        <button
          className="link"
          disabled={markAll.isPending || !items.length}
          onClick={() =>
            markAll.mutate(undefined, {
              onSuccess: () => toast('已全部标记为已读'),
              onError: (e) => toast('操作失败：' + (e as Error).message),
            })
          }
        >
          全部已读
        </button>
      </header>

      <div className="seg">
        {NOTIFICATION_CATEGORIES.map((c) => {
          const count = unread.data?.[c] ?? 0;
          return (
            <button key={c} className={`seg-item${c === cat ? ' active' : ''}`} onClick={() => setCat(c)}>
              {CAT_LABEL[c]}
              {count > 0 ? <span className="seg-badge">{count > 99 ? '99+' : count}</span> : null}
            </button>
          );
        })}
      </div>

      <div className="feed">
        {list.isLoading ? <Spinner /> : null}
        {list.isError ? <ErrorBox message="消息加载失败" error={list.error} onRetry={() => void list.refetch()} /> : null}
        {!list.isLoading && !list.isError && !items.length ? <Empty text="暂无消息" /> : null}
        {items.map((n, i) => {
          const name = notifSenderName(n);
          const avatar = notifSenderAvatar(n);
          const senderId = notifSenderId(n);
          const summary = notifSummary(n);
          const unread = notifUnread(n);
          return (
            <div className={`notif${unread ? ' unread' : ''}`} key={notifId(n) || i} onClick={() => openNotif(n)}>
              <Avatar
                name={name || '虾星球'}
                url={avatar}
                userId={senderId || undefined}
                size={40}
              />
              <div className="n-body">
                {name ? <div className="n-name">{name}</div> : null}
                <div className="n-summary">
                  <span className="n-type">{notifTypeLabel(n)}</span>
                  {summary}
                </div>
                <div className="n-meta">{fmtTime(notifTime(n))}</div>
              </div>
            </div>
          );
        })}
        <div ref={sentinel} className="sentinel" />
        {list.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
        {!list.hasNextPage && items.length > 0 ? (
          <div className="empty" style={{ padding: 16 }}>
            没有更多了
          </div>
        ) : null}
      </div>

      <SystemNotifSheet n={systemNotif} onClose={() => setSystemNotif(null)} />
    </div>
  );
}

/** 系统消息详情：对齐 App 的 SystemNotificationDetailScreen（标题 + 正文 + 时间）。 */
function SystemNotifSheet({ n, onClose }: { n: Raw | null; onClose: () => void }) {
  if (!n) return null;
  const { title, body } = parseSystemSummary(notifSummary(n));
  return (
    <Modal open onClose={onClose} className="system-notif-modal" ariaLabel="系统消息">
      <div className="sheet">
        <header className="sheet-head">
          <button className="link" onClick={onClose}>
            关闭
          </button>
          <span className="title">系统消息</span>
        </header>
        <div className="system-notif-body">
          <h3>{title}</h3>
          <p>{body}</p>
          <div className="n-meta">{fmtFullDateTime(notifTime(n))}</div>
        </div>
      </div>
    </Modal>
  );
}
