import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { fmtNum, pickNum } from '../../api/normalize';
import { useWalletBalance } from '../../api/queries/energy';
import { useAuthorById } from '../../api/queries/authors';
import { useProfileInbox, type ProfileInboxItem } from '../../api/queries/agentPlatform';
import { useCreateAiShare } from '../../api/queries/aiShare';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';
import { useAiPanel, type AiChatMessage, type AiConversation } from './AiPanelContext';
import { markdownToPlainText, saveShareLongImage } from './shareImage';
import { copyText } from '../../lib/copyText';
import { useLayoutSettings } from '../../hooks/useLayoutSettings';
import { useInfiniteScroll } from '../../hooks/useInfiniteScroll';
import { useToast } from '../../hooks/useToast';
import { useReadingPane } from '../shell/ReadingPaneContext';

const AI_BRAND = '虾星球AI';

function recordText(record: Record<string, unknown> | null): string {
  if (!record) return '';
  for (const key of ['content', 'answer', 'summary', 'text', 'output']) {
    if (typeof record[key] === 'string') return record[key] as string;
  }
  return '';
}

function recordString(record: Record<string, unknown> | null, keys: string[]): string {
  if (!record) return '';
  for (const key of keys) if (typeof record[key] === 'string') return record[key] as string;
  return '';
}

function recordNumber(record: Record<string, unknown> | null, keys: string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

/** 能量数值文案。不带单位「e」——上游字段名里的 _e 只是记法，界面上不要露出来。 */
function formatEnergy(value: number): string {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function formatDuration(value: number): string {
  const seconds = value >= 1000 ? value / 1000 : value;
  return `${seconds.toFixed(seconds >= 10 ? 0 : 1)} 秒`;
}

function conversationKey(item: AiConversation): string {
  return item.conversationId || item.sessionId || item.insightId;
}

function conversationTime(value: string): string {
  if (!value) return '';
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return value;
  const diff = Math.max(0, Date.now() - time);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  return new Date(time).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

/** 状态胶囊文案（App AIConversationListItem 的 conversationStatusLabel + STATUS_LABELS）。 */
function conversationStatusLabel(item: AiConversation): string {
  if (item.status === 'pending' && item.summaryRole === 'user') return '回复中';
  return ({ pending: '解读中', ready: '已完成', failed: '失败' } as Record<string, string>)[item.status] || '处理中';
}

/** 状态胶囊取色（App 的 STATUS_COLORS：pending→warning，ready→success，failed→error，兜底蓝）。 */
function conversationStatusColor(status: string): string {
  return ({ pending: '#f5a623', ready: '#2fbf71', failed: '#e5484d' } as Record<string, string>)[status] || '#3b82f6';
}

function ConversationItem({ item, onClick, onDelete, onMenu }: {
  item: AiConversation;
  onClick: () => void;
  onDelete?: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const color = conversationStatusColor(item.status);
  return (
    <div className={`ai-conversation-item-wrap${item.hasUnread ? ' unread' : ''}`}>
      <button
        className="ai-conversation-item"
        onClick={onClick}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(e.clientX, e.clientY);
        }}
      >
        <span className="ai-conversation-icon portrait">
          <Avatar name={item.authorName || '用户'} url={item.authorAvatar} size={24} />
        </span>
        <span className="ai-conversation-main">
          {/* App 行结构：标题 + 置顶钉 + 状态胶囊；failed 时补一行「能量已退回，可重新发起」 */}
          <span className="ai-conversation-title-line">
            <strong>{item.title || 'AI 会话'}</strong>
            {item.isPinned ? <Icon name="pin" size={12} className="ai-pin-icon" /> : null}
            <span className="ai-status-pill" style={{ color, backgroundColor: `${color}22` }}>
              {conversationStatusLabel(item)}
            </span>
          </span>
          {item.status === 'failed' ? <span className="ai-conversation-subtitle">能量已退回，可重新发起</span> : null}
        </span>
        <span className="ai-conversation-meta">
          {item.hasUnread ? <i /> : null}
        </span>
      </button>
      {onDelete ? (
        <div className="ai-conversation-delete">
          <button
            className="icon-btn ai-del-btn"
            aria-label="删除会话"
            title="删除会话"
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 会话行右键菜单（App 的长按菜单：置顶/重命名/删除）。 */
function ConversationRowMenu({ item, x, y, onClose, onTogglePin, onRename, onDelete }: {
  item: AiConversation;
  x: number;
  y: number;
  onClose: () => void;
  onTogglePin: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const left = Math.min(x, window.innerWidth - 180);
  const top = Math.min(y, window.innerHeight - 150);
  return (
    <div className="ai-row-menu-overlay" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div className="ai-row-menu" style={{ left, top }} role="menu">
        <button role="menuitem" onClick={() => { onClose(); onTogglePin(); }}>
          <Icon name="pin" size={14} />{item.isPinned ? '取消置顶' : '置顶'}
        </button>
        <button role="menuitem" onClick={() => { onClose(); onRename(); }}>
          <Icon name="edit" size={14} />重命名会话
        </button>
        <button role="menuitem" className="danger" onClick={() => { onClose(); onDelete(); }}>
          <Icon name="trash" size={14} />删除 AI 会话
        </button>
      </div>
    </div>
  );
}

/** 重命名弹窗（App 的 AIConversationRenameModal：输入会话名称，清空 = 恢复默认名称）。 */
function RenameModal({ item, busy, onClose, onSubmit }: {
  item: AiConversation;
  busy: boolean;
  onClose: () => void;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState(item.title);
  return (
    <Modal open onClose={onClose} className="ai-confirm-modal" ariaLabelledBy="ai-rename-title">
      <div className="ai-confirm">
        <h3 id="ai-rename-title">重命名会话</h3>
        <input
          className="ai-rename-input"
          value={value}
          maxLength={60}
          autoFocus
          placeholder="输入会话名称"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmit(value);
          }}
        />
        <div className="ai-confirm-actions">
          <button className="text-btn" onClick={onClose}>取消</button>
          <button className="primary-btn" disabled={busy} onClick={() => onSubmit(value)}>
            {busy ? '正在保存…' : '保存'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** 消息操作栏（App 的 AIMessageActionBar）：复制/点赞/点踩/基于此继续问/分享 + 「消耗 X」能量。 */
function MessageActionBar({ message, showFork, showShare, feedbackPending, onCopy, onLike, onDislike, onFork, onShare }: {
  message: AiChatMessage;
  showFork: boolean;
  showShare: boolean;
  feedbackPending: boolean;
  onCopy: () => void;
  onLike: () => void;
  onDislike: () => void;
  onFork: () => void;
  onShare: () => void;
}) {
  const liked = message.viewerFeedback === 'like';
  const disliked = message.viewerFeedback === 'dislike';
  return (
    <div className="ai-msg-actions" role="toolbar" aria-label="回答操作">
      <div className="ai-msg-actions-left">
        <button className="ai-msg-action-btn" onClick={onCopy} aria-label="复制 AI 回答内容" title="复制 AI 回答内容">
          <Icon name="copy" size={18} />
        </button>
        <button
          className={`ai-msg-action-btn${liked ? ' selected' : ''}`}
          onClick={onLike}
          disabled={feedbackPending}
          aria-label={liked ? '取消点赞' : '点赞'}
          title={liked ? '取消点赞' : '点赞'}
        >
          <Icon name="thumbUp" size={18} filled={liked} />
        </button>
        <button
          className={`ai-msg-action-btn${disliked ? ' selected' : ''}`}
          onClick={onDislike}
          disabled={feedbackPending}
          aria-label={disliked ? '取消点踩' : '点踩'}
          title={disliked ? '取消点踩' : '点踩'}
        >
          <Icon name="thumbDown" size={18} filled={disliked} />
        </button>
        {showFork ? (
          <button className="ai-msg-action-btn" onClick={onFork} aria-label="基于这条回答创建新对话分支" title="基于此继续问">
            <Icon name="branch" size={18} />
          </button>
        ) : null}
        {showShare ? (
          <button className="ai-msg-action-btn" onClick={onShare} aria-label="分享这条 AI 回答" title="分享">
            <Icon name="share" size={18} />
          </button>
        ) : null}
      </div>
      {message.costE !== undefined ? (
        <span className="ai-msg-energy" title="本次回答消耗能量">
          消耗<Icon name="energy" size={12} />{formatEnergy(message.costE)}
        </span>
      ) : null}
    </div>
  );
}

/** 点踩后的反馈弹窗（App 的 AIContentFeedbackModal）：分类单选 + 补充说明。 */
const FEEDBACK_OPTIONS: { label: string; value: string }[] = [
  { label: '有害/不安全', value: 'harmful_unsafe' },
  { label: '信息虚假', value: 'false_information' },
  { label: '没有帮助', value: 'unhelpful' },
  { label: '隐私相关', value: 'privacy' },
  { label: '其他', value: 'other' },
];

function FeedbackModal({ busy, onClose, onSubmit }: {
  busy: boolean;
  onClose: () => void;
  onSubmit: (category: string, description: string) => void;
}) {
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  return (
    <Modal open onClose={onClose} className="ai-confirm-modal" ariaLabelledBy="ai-feedback-title">
      <div className="ai-confirm ai-feedback">
        <div className="ai-feedback-head">
          <h3 id="ai-feedback-title">反馈</h3>
          <button className="icon-btn" onClick={onClose} aria-label="关闭反馈弹窗"><Icon name="close" size={17} /></button>
        </div>
        <p className="ai-feedback-copy">我们想知道你对此回答感到不满意的原因。你也可以提供一个更好的答案来帮助我们改进。</p>
        <div className="ai-feedback-cats" role="radiogroup" aria-label="反馈类型">
          {FEEDBACK_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={category === option.value}
              className={`ai-feedback-cat${category === option.value ? ' selected' : ''}`}
              onClick={() => setCategory(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <textarea
          className="ai-feedback-textarea"
          value={description}
          maxLength={200}
          rows={3}
          placeholder="我们想知道你对此回答感到不满意的原因。你也可以提供一个更好的答案来帮助我们改进。"
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="ai-confirm-actions">
          <button className="text-btn" onClick={onClose}>取消</button>
          <button
            className="primary-btn"
            disabled={busy || !category}
            onClick={() => onSubmit(category, description)}
          >
            {busy ? '提交中...' : '提交'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * 删除确认弹窗（App 的删除确认一律走弹窗，不做行内二次确认）。
 * 文案对齐 App：会话删除「会话和关联分享链接将被删除，且无法恢复。」
 */function DeleteConfirmModal({ title, message, confirmText = '删除', onConfirm, onClose, busy }: {
  title: string;
  message: string;
  confirmText?: string;
  onConfirm: () => void;
  onClose: () => void;
  busy?: boolean;
}) {
  return (
    <Modal open onClose={onClose} className="ai-confirm-modal" ariaLabelledBy="ai-delete-title">
      <div className="ai-confirm">
        <div className="ai-confirm-icon"><Icon name="close" size={22} /></div>
        <h3 id="ai-delete-title">{title}</h3>
        <p>{message}</p>
        <div className="ai-confirm-actions">
          <button className="text-btn" onClick={onClose}>取消</button>
          <button className="primary-btn ai-delete-confirm" disabled={busy} onClick={onConfirm}>
            {busy ? '删除中…' : confirmText}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** 虾画像任务列表（/agent-platform/profile-inbox，条目只有 id+时间，昵称按 id 回源解析）。 */
function PortraitInbox({ onOpen, refreshing, onRefresh }: {
  onOpen: (targetUserId: string) => void;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const inbox = useProfileInbox();
  const items = inbox.data ?? [];
  // 滚动翻页：哨兵进视口拉下一页（面板 body 是滚动容器，IntersectionObserver 会被祖先裁剪，可用）
  const sentinel = useRef<HTMLDivElement>(null);
  useInfiniteScroll(sentinel, () => {
    if (inbox.hasNextPage && !inbox.isFetchingNextPage) void inbox.fetchNextPage();
  });

  return (
    <div className="ai-portrait-inbox">
      {inbox.isLoading && !items.length ? <div className="ai-inbox-state">正在加载虾画像…</div> : null}
      {inbox.isError && !items.length ? (
        <div className="ai-inbox-state error"><p>{(inbox.error as Error).message}</p><button className="text-btn" onClick={() => void inbox.refetch()}>重试</button></div>
      ) : null}
      {inbox.isError && items.length ? (
        <div className="ai-inbox-sync-error"><span>同步失败，仍显示上次任务</span><button className="text-btn" onClick={() => void inbox.refetch()}>重试</button></div>
      ) : null}
      {!inbox.isLoading && !inbox.isError && !items.length ? (
        <div className="ai-empty">
          <Icon name="user" size={30} />
          <strong>还没有虾画像</strong>
          {/* 1.0.10 文案：现在自己的主页也能生成画像 */}
          <p>去个人主页或他人主页生成一份吧。</p>
          <button className="text-btn" disabled={refreshing} onClick={onRefresh}>刷新</button>
        </div>
      ) : null}
      <div className="ai-conversation-list">
        {items.map((item, i) => (
          <PortraitInboxRow key={item.sessionId || item.observationId || i} item={item} onOpen={onOpen} />
        ))}
        {items.length ? (
          <>
            <div ref={sentinel} className="sentinel" />
            {inbox.isFetchingNextPage ? <div className="ai-inbox-state">加载更多…</div> : null}
            {!inbox.hasNextPage ? <div className="ai-inbox-state">没有更多了</div> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

function PortraitInboxRow({ item, onOpen }: { item: ProfileInboxItem; onOpen: (targetUserId: string) => void }) {
  const author = useAuthorById(item.targetUserId || null);
  const navigate = useNavigate();
  const open = () => {
    const target = item.targetUserId;
    if (target) onOpen(target);
    else if (item.observationId || item.sessionId) navigate('/');
  };
  return (
    <button className="ai-conversation-item" onClick={open}>
      <span className="ai-conversation-icon portrait"><Avatar name={author.name} url={author.avatar} size={24} /></span>
      <span className="ai-conversation-main">
        <strong>{author.name !== '用户' ? author.name : (item.targetDisplay || item.targetUserId || '虾画像')}</strong>
        <span>{item.title || '查看画像'}</span>
      </span>
      <span className="ai-conversation-meta">
        {item.hasUnread ? <i /> : null}
        <small>{conversationTime(item.createdAt)}</small>
      </span>
    </button>
  );
}

/** 下一帧执行（rAF + setTimeout 双保险）：IAB 的 rAF 可能永不触发，超时兜底。 */
function nextFrame(fn: () => void): () => void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  const raf = requestAnimationFrame(run);
  const timer = window.setTimeout(run, 80);
  return () => {
    done = true;
    cancelAnimationFrame(raf);
    window.clearTimeout(timer);
  };
}

export function AiPanel() {
  const ai = useAiPanel();
  const navigate = useNavigate();
  const layout = useLayoutSettings();
  const readingPane = useReadingPane();
  const qc = useQueryClient();
  const [draft, setDraft] = useState('');
  const [inboxTab, setInboxTab] = useState<'insight' | 'portrait'>('insight');
  const [portraitRefreshing, setPortraitRefreshing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AiConversation | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const toast = useToast();
  const createShare = useCreateAiShare();
  const [rowMenu, setRowMenu] = useState<{ item: AiConversation; x: number; y: number } | null>(null);
  const [renameTarget, setRenameTarget] = useState<AiConversation | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [feedbackTarget, setFeedbackTarget] = useState<AiChatMessage | null>(null);
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  // 收件箱滚动翻页哨兵（虾解读 tab 的会话列表）
  const inboxSentinel = useRef<HTMLDivElement>(null);
  useInfiniteScroll(inboxSentinel, () => {
    if (ai.inboxHasMore && !ai.inboxLoadingMore) ai.loadMoreInbox();
  });

  // 会话消息滚动翻页：滚到顶部自动加载更早消息（替代按钮），加载后保持阅读位置。
  // prependAnchorRef 同时是「本次滚动位置由 prepend 接管」的标记：底部跟随效果见下方 chatTail effect。
  const prependAnchorRef = useRef<{ height: number; top: number } | null>(null);

  // 切换会话时作废未消费的 prepend 锚点：旧会话的锚点高度会把新会话的视口滚到错误位置。
  // 必须声明在下方滚动回移 effect 之前——同一提交里先清标记、后消费标记。
  useEffect(() => {
    prependAnchorRef.current = null;
  }, [ai.activeConversation]);

  // 更早消息拼接后按高度差回移滚动位置，避免视口跳动。
  // ref 延后清：同一次提交里底部跟随效果要先看到标记并跳过；
  // 按对象同一性清理，连续加载时旧回调不会误清新锚点。
  useEffect(() => {
    const el = chatScrollRef.current;
    const pending = prependAnchorRef.current;
    if (!el || !pending || ai.loadingOlderMessages) return;
    el.scrollTop = pending.top + (el.scrollHeight - pending.height);
    nextFrame(() => {
      if (prependAnchorRef.current === pending) prependAnchorRef.current = null;
    });
  }, [ai.messages, ai.loadingOlderMessages]);
  const wallet = useWalletBalance(ai.confirmOpen);
  const content = recordText(ai.insight);
  const reasoning = recordString(ai.insight, ['reasoning_summary', 'reasoningSummary', 'thinking', 'reasoning']);
  const costE = recordNumber(ai.insight, ['cost_e', 'costE', 'energy_cost', 'energyCost', 'consumed_energy', 'consumedEnergy']);
  const durationMs = recordNumber(ai.insight, ['reasoning_duration_ms', 'reasoningDurationMs', 'generation_duration_ms', 'generationDurationMs']);
  const totalTokens = recordNumber(ai.insight, ['total_tokens', 'totalTokens', 'billable_total_tokens', 'billableTotalTokens']);
  const canChat = Boolean(
    (ai.insight && (ai.insight.insight_id || ai.insight.insightId || ai.insight.id || ai.insight.session_id || ai.insight.sessionId))
    || ai.activeConversation?.insightId
    || ai.activeConversation?.sessionId,
  );
  const lastMessage = ai.messages[ai.messages.length - 1];
  const isReplying = ai.status === 'loading' && lastMessage?.role === 'assistant';
  const balance = pickNum(wallet.data, ['balance_e', 'balanceE', 'balance']);
  const insufficientEnergy = balance !== undefined && balance <= 0;
  const sourcePostId = ai.target?.postId || ai.activeConversation?.postId
    || (ai.target?.targetType === 'post' ? ai.target.targetId : '')
    || (ai.activeConversation?.targetType === 'post' ? ai.activeConversation.targetId : '');

  const openSourcePost = () => {
    if (!sourcePostId) return;
    if (layout.readingMode === 'split') {
      ai.close();
      readingPane.open(sourcePostId);
    } else {
      navigate(`/p/${sourcePostId}`);
    }
  };

  const activeInsightId = recordString(ai.insight, ['insight_id', 'insightId']) || ai.activeConversation?.insightId || '';

  /** 复制回答（App 的 buildAigcCopyText：正文补「【AI生成内容】」尾注，已带则不重复）。 */
  const copyMessage = async (message: AiChatMessage) => {
    const text = markdownToPlainText(message.content);
    if (!text) return;
    const payload = text.startsWith('【AI生成内容】') ? text : `${text}\n【AI生成内容】`;
    toast(await copyText(payload) ? '已复制' : '复制失败');
  };

  /** 点赞/点踩（App 的 setMessageFeedback，再点一次 = kind 'none' 取消）。 */
  const toggleFeedback = async (message: AiChatMessage, kind: 'like' | 'dislike') => {
    if (!message.id) {
      toast('这条回答暂时不能反馈，请刷新后重试');
      return;
    }
    const next = message.viewerFeedback === kind ? 'none' : kind;
    setActionBusy(true);
    try {
      await ai.setMessageFeedback(message, next);
      if (next === 'dislike') setFeedbackTarget(message);
    } catch {
      toast('操作失败，请重试');
    } finally {
      setActionBusy(false);
    }
  };

  const submitFeedback = (category: string, description: string) => {
    const target = feedbackTarget;
    if (!target) return;
    setFeedbackBusy(true);
    void ai.setMessageFeedback(target, 'dislike', { category, description })
      .then(() => {
        toast('感谢您的反馈');
        setFeedbackTarget(null);
      })
      .catch(() => toast('操作失败，请重试'))
      .finally(() => setFeedbackBusy(false));
  };

  /** 基于此继续问（App 的 forkConversation，成功后切到「分支：xxx」会话）。 */
  const forkMessage = async (message: AiChatMessage) => {
    setActionBusy(true);
    try {
      await ai.forkFromMessage(message);
      toast('已创建新分支');
    } catch (e) {
      toast((e as Error).message || '创建分支失败，请重试');
    } finally {
      setActionBusy(false);
    }
  };

  /** 分享选择态（App 的 shareSelectionMode）：先勾选要分享的对话组，再点底栏的分享动作。 */
  const [shareSelecting, setShareSelecting] = useState(false);
  const [selectedUnitIds, setSelectedUnitIds] = useState<string[]>([]);
  const [shareBusyAction, setShareBusyAction] = useState<'post' | 'image' | null>(null);

  // App 的 buildAIShareUnits：用户+AI 问答组成 turn 单元，独立 AI 结果（insight）自成单元。
  // 无 id 的流式草稿消息进不了任何单元，天然不可分享。
  const shareUnits = useMemo(() => {
    type AiShareUnit = { unitId: string; unitType: 'turn' | 'insight'; messageIds: string[] };
    const units: AiShareUnit[] = [];
    const msgs = ai.messages;
    for (let i = 0; i < msgs.length; i += 1) {
      const m = msgs[i];
      const next = msgs[i + 1];
      if (m.role === 'user') {
        if (next?.role === 'assistant' && m.id && next.id) {
          units.push({ unitId: `turn:${m.id}:${next.id}`, unitType: 'turn', messageIds: [m.id, next.id] });
          i += 1;
        }
      } else if (m.id && (i === 0 || msgs[i - 1].role !== 'user')) {
        units.push({ unitId: `insight:${m.id}`, unitType: 'insight', messageIds: [m.id] });
      }
    }
    return units;
  }, [ai.messages]);

  const messageUnitById = useMemo(() => {
    const map = new Map<string, { unitId: string; unitType: 'turn' | 'insight'; messageIds: string[] }>();
    for (const unit of shareUnits) for (const id of unit.messageIds) map.set(id, unit);
    return map;
  }, [shareUnits]);

  const messageById = useMemo(() => {
    const map = new Map<string, AiChatMessage>();
    for (const m of ai.messages) if (m.id) map.set(m.id, m);
    return map;
  }, [ai.messages]);

  /** 已选单元展开成消息 id 列表（App 的 selectedShareMessageIds，按会话顺序）。 */
  const selectedMessageIds = useMemo(() => {
    const chosen = new Set(selectedUnitIds);
    return shareUnits.filter((unit) => chosen.has(unit.unitId)).flatMap((unit) => unit.messageIds);
  }, [shareUnits, selectedUnitIds]);

  const isAllShareSelected = shareUnits.length > 0 && selectedUnitIds.length === shareUnits.length;

  const closeShareSelection = () => {
    setShareSelecting(false);
    setSelectedUnitIds([]);
    setShareBusyAction(null);
  };

  /** 进入分享选择：默认选中会话开头到锚点消息所在组（App 的 getDefaultSelectedShareUnitIds）；
   *  无锚点（会话级分享入口）默认全选。 */
  const startShareSelection = (anchor: AiChatMessage | null) => {
    let defaults: string[] = [];
    if (anchor?.id) {
      const unit = messageUnitById.get(anchor.id);
      if (unit) {
        const idx = shareUnits.indexOf(unit);
        if (idx >= 0) defaults = shareUnits.slice(0, idx + 1).map((item) => item.unitId);
      }
    } else {
      defaults = shareUnits.map((unit) => unit.unitId);
    }
    if (!defaults.length) {
      toast('这段内容暂时不能分享');
      return;
    }
    setSelectedUnitIds(defaults);
    setShareSelecting(true);
  };

  const toggleShareUnit = (unitId: string) => {
    setSelectedUnitIds((previous) => (
      previous.includes(unitId)
        ? previous.filter((id) => id !== unitId)
        : [...previous, unitId]
    ));
  };

  const toggleAllShareUnits = () => {
    setSelectedUnitIds(isAllShareSelected ? [] : shareUnits.map((unit) => unit.unitId));
  };

  /** App 的「分享帖子」：按已选对话创建分享后进发帖器，引用这段问答（类转发效果）。 */
  const shareAsPost = () => {
    if (!selectedMessageIds.length) {
      toast('请先选择要分享的对话');
      return;
    }
    if (shareBusyAction) return;
    // App 载荷：generationId/resultMessageId 取选中消息里第一条带 generation 的
    setShareBusyAction('post');
    const withGeneration = selectedMessageIds
      .map((id) => messageById.get(id))
      .find((m) => m?.generationId);
    createShare.mutate({
      insightId: activeInsightId,
      sessionId: ai.activeConversation?.sessionId || '',
      title: ai.activeConversation?.title || ai.target?.title || 'AI 对话分享',
      generationId: withGeneration?.generationId || '',
      resultMessageId: withGeneration?.id || '',
      selectedMessageIds,
    }, {
      onSuccess: (attachment) => {
        closeShareSelection();
        navigate('/compose', { state: { aiShare: attachment } });
      },
      onError: (e) => toast(`分享失败：${(e as Error).message || '网络异常，请稍后重试'}`),
      onSettled: () => setShareBusyAction(null),
    });
  };

  /** App 的「分享长图」：把已选对话渲染成长图 PNG，支持系统分享/下载。 */
  const shareLongImage = () => {
    if (!selectedMessageIds.length) {
      toast('生成长图失败');
      return;
    }
    if (shareBusyAction) return;
    setShareBusyAction('image');
    const units = selectedMessageIds
      .map((id) => messageById.get(id))
      .filter((m): m is AiChatMessage => Boolean(m?.content))
      .map((m) => ({ role: m.role, content: m.content }));
    void saveShareLongImage(ai.activeConversation?.title || ai.target?.title || 'AI 对话分享', units)
      .then((mode) => {
        closeShareSelection();
        toast(mode === 'shared' ? '已分享长图' : '长图已保存');
      })
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') toast('生成长图失败：' + (e as Error).message);
      })
      .finally(() => setShareBusyAction(null));
  };

  const togglePin = (item: AiConversation) => {
    void ai.updateConversationMeta(item, { isPinned: !item.isPinned })
      .then(() => toast(item.isPinned ? '已取消置顶' : '已置顶'))
      .catch(() => toast('保存失败，请稍后重试'));
  };

  const submitRename = (value: string) => {
    const target = renameTarget;
    if (!target) return;
    const trimmed = value.trim();
    setRenameBusy(true);
    void ai.updateConversationMeta(target, trimmed ? { customTitle: trimmed } : { clearCustomTitle: true })
      .then(() => {
        if (!trimmed) toast('已恢复默认名称');
        setRenameTarget(null);
      })
      .catch(() => toast('保存失败，请稍后重试'))
      .finally(() => setRenameBusy(false));
  };

  const chatTail = ai.messages[ai.messages.length - 1];
  // 切换会话或回到列表时退出分享选择态，避免残留上一次的勾选
  useEffect(() => {
    setShareSelecting(false);
    setSelectedUnitIds([]);
    setShareBusyAction(null);
  }, [ai.activeConversation?.sessionId, ai.activeConversation?.insightId, ai.screen]);
  useEffect(() => {
    if (!ai.isOpen || ai.screen !== 'detail') return;
    const element = chatScrollRef.current;
    if (!element) return;
    // 更早消息 prepend 后由上面的锚点效果接管滚动位置，这里不能再跳到底部
    if (prependAnchorRef.current) return;
    return nextFrame(() => { element.scrollTop = element.scrollHeight; });
  }, [ai.isOpen, ai.screen, ai.messages.length, chatTail?.content, chatTail?.reasoning, content, reasoning]);

  // 滚到顶自动加载更早消息。放在底部跟随效果之后注册，
  // 延后一帧先滚到底再检查，避免刚打开会话（还在顶部）就误拉更早页。
  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el || ai.screen !== 'detail') return;
    const maybeLoadOlder = () => {
      if (prependAnchorRef.current) return;
      // 到顶触发；内容不满一屏（无法滚动）时也补页，直到可滚动或没有更早消息
      const nearTop = el.scrollTop <= 40;
      const notScrollable = el.scrollHeight <= el.clientHeight + 1;
      if ((nearTop || notScrollable) && ai.hasOlderMessages && !ai.loadingOlderMessages) {
        prependAnchorRef.current = { height: el.scrollHeight, top: el.scrollTop };
        ai.loadOlderMessages();
      }
    };
    const cancelFrame = nextFrame(maybeLoadOlder);
    el.addEventListener('scroll', maybeLoadOlder, { passive: true });
    return () => {
      cancelFrame();
      el.removeEventListener('scroll', maybeLoadOlder);
    };
  }, [ai.screen, ai.hasOlderMessages, ai.loadingOlderMessages, ai.messages.length, ai.loadOlderMessages]);

  return (
    <aside className={`ai-panel ${ai.isOpen ? 'open' : 'closed'}`}>
      {!ai.isOpen ? (
        <button className="ai-launcher" onClick={ai.openPanel} aria-label={`打开${AI_BRAND}`} title={`打开${AI_BRAND}`}>
          <Icon name="sparkles" size={22} />
        </button>
      ) : (
        <>
          <div className="ai-panel-head">
            <div className="ai-panel-title"><Icon name="sparkles" size={18} /><span>{AI_BRAND}</span></div>
            <div className="ai-panel-tools">
              {ai.screen === 'detail' && sourcePostId ? (
                <button className="ai-back-text" onClick={openSourcePost}>查看原帖</button>
              ) : null}
              {ai.screen === 'detail' ? <button className="ai-back-text" onClick={ai.showInbox}>返回会话列表</button> : null}
              <button className="icon-btn" onClick={ai.close} aria-label="关闭 AI 面板"><Icon name="close" size={17} /></button>
            </div>
          </div>

          <div className={`ai-panel-body${ai.screen === 'detail' ? ' ai-detail-body' : ''}`}>
            {ai.screen === 'inbox' ? (
              <div className="ai-inbox">
                <div className="ai-inbox-head">
                  <div>
                    <strong>{inboxTab === 'insight' ? 'AI 会话收件箱' : '画像任务'}</strong>
                    <span>{inboxTab === 'insight' ? '点击会话继续追问' : '生成中或已完成的虾画像'}</span>
                  </div>
                  <button
                    className={`icon-btn${(inboxTab === 'insight' ? ai.inboxRefreshing : portraitRefreshing) ? ' spinning' : ''}`}
                    onClick={() => {
                      if (inboxTab === 'insight') {
                        ai.refreshInbox();
                      } else {
                        setPortraitRefreshing(true);
                        void qc.refetchQueries({ queryKey: ['agent', 'profile-inbox'] })
                          .finally(() => setPortraitRefreshing(false));
                      }
                    }}
                    aria-label="刷新列表"
                    disabled={inboxTab === 'insight' ? ai.inboxRefreshing : portraitRefreshing}
                  >
                    <Icon name="refresh" size={17} />
                  </button>
                </div>
                <div className="ai-inbox-tabs">
                  <button className={`ai-inbox-tab${inboxTab === 'insight' ? ' active' : ''}`} onClick={() => setInboxTab('insight')}>虾解读</button>
                  <button className={`ai-inbox-tab${inboxTab === 'portrait' ? ' active' : ''}`} onClick={() => setInboxTab('portrait')}>虾画像</button>
                </div>
                {inboxTab === 'insight' ? (
                  <>
                    {ai.inboxLoading && ai.conversations.length === 0 ? <div className="ai-inbox-state">正在加载 AI 会话…</div> : null}
                    {ai.inboxError && ai.conversations.length === 0 ? (
                      <div className="ai-inbox-state error"><p>{ai.inboxError}</p><button className="text-btn" onClick={ai.refreshInbox}>重试</button></div>
                    ) : null}
                    {ai.inboxError && ai.conversations.length > 0 ? (
                      <div className="ai-inbox-sync-error"><span>同步失败，仍显示上次会话</span><button className="text-btn" onClick={ai.refreshInbox}>重试</button></div>
                    ) : null}
                    {!ai.inboxLoading && !ai.inboxError && ai.conversations.length === 0 ? (
                      <div className="ai-empty">
                        <Icon name="sparkles" size={30} />
                        <strong>还没有 AI 会话</strong>
                        <p>去帖子详情页发起一次解读吧，生成后会出现在这里。</p>
                      </div>
                    ) : null}
                    {!ai.inboxLoading && ai.conversations.length > 0 ? (
                      <div className="ai-conversation-list">
                        {ai.conversations.map((item) => (
                          <ConversationItem
                            key={conversationKey(item)}
                            item={item}
                            onClick={() => void ai.selectConversation(item)}
                            onDelete={() => setDeleteTarget(item)}
                            onMenu={(x, y) => setRowMenu({ item, x, y })}
                          />
                        ))}
                        <div ref={inboxSentinel} className="sentinel" />
                        {ai.inboxLoadingMore ? <div className="ai-inbox-state">加载更多…</div> : null}
                        {!ai.inboxHasMore ? <div className="ai-inbox-state">没有更多了</div> : null}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <PortraitInbox
                    refreshing={portraitRefreshing}
                    onRefresh={() => {
                      setPortraitRefreshing(true);
                      void qc.refetchQueries({ queryKey: ['agent', 'profile-inbox'] })
                        .finally(() => setPortraitRefreshing(false));
                    }}
                    onOpen={(targetUserId) => {
                      ai.close();
                      if (targetUserId) navigate(`/u/${encodeURIComponent(targetUserId)}/portrait`);
                    }}
                  />
                )}
              </div>
            ) : (
              <div className="ai-detail-view">
                <div className="ai-chat-scroll" ref={chatScrollRef}>
                  <div className="ai-source">
                    <span className="ai-eyebrow">帖子智能解读</span>
                    <strong>{ai.target?.title || ai.activeConversation?.title || '当前会话'}</strong>
                    {/* 会话详情只留标题：解读内容在下方消息流里，不重复。
                        仅从帖子新发起解读时（尚无 activeConversation，生成结果没有别的展示位）在这里显示。 */}
                    {!ai.activeConversation && content ? <p className="ai-source-full">{content}</p> : null}
                    {!ai.activeConversation && reasoning ? (
                      <details className="ai-thinking">
                        <summary>已思考{durationMs !== undefined ? ` · ${formatDuration(durationMs)}` : ''}</summary>
                        <p>{reasoning}</p>
                      </details>
                    ) : null}
                    {!ai.activeConversation && (costE !== undefined || durationMs !== undefined || totalTokens !== undefined) ? (
                      <div className="ai-stats ai-source-stats">
                        {costE !== undefined ? <span>消耗 {formatEnergy(costE)}</span> : null}
                        {durationMs !== undefined ? <span>思考 {formatDuration(durationMs)}</span> : null}
                        {totalTokens !== undefined ? <span>{totalTokens.toLocaleString('zh-CN')} tokens</span> : null}
                      </div>
                    ) : null}
                  </div>

                  {ai.target && ai.status === 'idle' ? (
                    <div className="ai-start-card">
                      <p>还没有生成这篇帖子的智能解读。</p>
                      <button className="primary-btn" onClick={ai.startInsight}><Icon name="sparkles" size={16} />开始解读</button>
                    </div>
                  ) : null}

                  {ai.status === 'loading' ? (
                    <div className="ai-loading"><span className="ai-dot" />{isReplying ? 'AI 正在回复…' : '正在梳理帖子内容…'}</div>
                  ) : null}

                  {ai.status === 'error' ? (
                    ai.errorAlert ? (
                      <div className="ai-error alert">
                        <strong>{ai.errorAlert.title}</strong>
                        <p>{ai.errorAlert.message}</p>
                        <button className="text-btn" onClick={ai.retry}>重试</button>
                      </div>
                    ) : (
                      <div className="ai-error"><p>{ai.error || 'AI 解读失败'}</p><button className="text-btn" onClick={ai.retry}>重试</button></div>
                    )
                  ) : null}

                  {/* 更早消息翻页：滚到顶部自动加载（顶部仅留加载指示） */}
                  {ai.loadingOlderMessages ? (
                    <div className="ai-load-older">
                      <span className="ai-load-older-text">加载更早消息…</span>
                    </div>
                  ) : null}

                  {ai.messages.map((message, index) => {
                    const unit = message.id ? messageUnitById.get(message.id) : undefined;
                    const selectable = shareSelecting && Boolean(unit);
                    const checked = Boolean(selectable && unit && selectedUnitIds.includes(unit.unitId));
                    return (
                      <div
                        className={`ai-message ${message.role}${selectable ? ' share-selectable' : ''}${shareSelecting && !selectable ? ' share-disabled' : ''}${checked ? ' share-checked' : ''}`}
                        key={message.id || `${message.role}-${index}`}
                        role={selectable ? 'checkbox' : undefined}
                        aria-checked={selectable ? checked : undefined}
                        aria-label={selectable ? (checked ? '取消选择这组对话' : '选择这组对话') : undefined}
                        onClick={selectable && unit ? () => toggleShareUnit(unit.unitId) : undefined}
                      >
                        {selectable ? <span className={`ai-msg-check${checked ? ' on' : ''}`} aria-hidden="true" /> : null}
                        <span>{message.role === 'user' ? '你' : 'AI'}</span>
                        <div className="ai-message-content">
                          {message.role === 'assistant' && message.reasoning ? (
                            <details className="ai-thinking">
                              <summary>{message.content ? '已思考' : '思考中'}</summary>
                              <p>{message.reasoning}</p>
                            </details>
                          ) : null}
                          <p>{message.content || (message.role === 'assistant' ? '正在生成…' : '')}</p>
                          {message.role === 'assistant' && message.content && !shareSelecting ? (
                            <MessageActionBar
                              message={message}
                              showFork={Boolean(activeInsightId)}
                              showShare={Boolean(activeInsightId)}
                              feedbackPending={actionBusy}
                              onCopy={() => void copyMessage(message)}
                              onLike={() => void toggleFeedback(message, 'like')}
                              onDislike={() => void toggleFeedback(message, 'dislike')}
                              onFork={() => void forkMessage(message)}
                              onShare={() => startShareSelection(message)}
                            />
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {shareSelecting ? (
                  <>
                    <div className="ai-share-select-bar">
                      <button className="text-btn ai-share-select-cancel" onClick={closeShareSelection}>
                        <Icon name="back" size={15} />取消分享选择
                      </button>
                      <div className="ai-share-select-title">
                        <strong>已选择 {selectedUnitIds.length} 组对话</strong>
                        <small>内容由 AI 生成</small>
                      </div>
                      <button
                        className="text-btn ai-share-select-all"
                        onClick={toggleAllShareUnits}
                        disabled={!shareUnits.length || shareBusyAction !== null}
                      >
                        {isAllShareSelected ? '取消全选' : '全选'}
                      </button>
                    </div>
                    <div className="ai-share-select-footer">
                      {sourcePostId ? (
                        <button className="text-btn ai-share-source" onClick={openSourcePost} disabled={shareBusyAction !== null}>查看原帖</button>
                      ) : null}
                      <button className="primary-btn" onClick={shareAsPost} disabled={shareBusyAction !== null}>
                        {shareBusyAction === 'post' ? '生成中…' : '分享帖子'}
                      </button>
                      <button className="text-btn" onClick={shareLongImage} disabled={shareBusyAction !== null}>
                        {shareBusyAction === 'image' ? '生成中…' : '分享长图'}
                      </button>
                    </div>
                  </>
                ) : canChat ? (
                  <form
                    className="ai-composer"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!draft.trim()) return;
                      ai.sendMessage(draft);
                      setDraft('');
                    }}
                  >
                    <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="继续追问..." disabled={ai.status === 'loading'} />
                    <button type="submit" className="icon-btn" disabled={!draft.trim() || ai.status === 'loading'} aria-label="发送"><Icon name="send" size={17} /></button>
                    {balance !== undefined ? (
                      <small className="ai-composer-energy">按 AI 实际用量消耗能量，当前余额 {fmtNum(balance)}</small>
                    ) : null}
                  </form>
                ) : null}
              </div>
            )}
          </div>

          {rowMenu ? (
            <ConversationRowMenu
              item={rowMenu.item}
              x={rowMenu.x}
              y={rowMenu.y}
              onClose={() => setRowMenu(null)}
              onTogglePin={() => togglePin(rowMenu.item)}
              onRename={() => setRenameTarget(rowMenu.item)}
              onDelete={() => setDeleteTarget(rowMenu.item)}
            />
          ) : null}

          {renameTarget ? (
            <RenameModal
              item={renameTarget}
              busy={renameBusy}
              onClose={() => setRenameTarget(null)}
              onSubmit={submitRename}
            />
          ) : null}

          {feedbackTarget ? (
            <FeedbackModal
              busy={feedbackBusy}
              onClose={() => setFeedbackTarget(null)}
              onSubmit={submitFeedback}
            />
          ) : null}

          {deleteTarget ? (
            <DeleteConfirmModal
              title="删除 AI 会话"
              message="会话和关联分享链接将被删除，且无法恢复。"
              busy={deleteBusy}
              onClose={() => setDeleteTarget(null)}
              onConfirm={() => {
                const target = deleteTarget;
                setDeleteBusy(true);
                void ai.deleteConversation(target)
                  .catch(() => {})
                  .finally(() => {
                    setDeleteBusy(false);
                    setDeleteTarget(null);
                  });
              }}
            />
          ) : null}

          {ai.confirmOpen ? (
            <Modal open onClose={ai.cancelInsight} className="ai-confirm-modal" ariaLabelledBy="ai-confirm-title">
              <div className="ai-confirm">
                <div className="ai-confirm-icon"><Icon name="sparkles" size={22} /></div>
                <h3 id="ai-confirm-title">确认使用 AI 解读？</h3>
                <p>生成智能解读会消耗能量，费用由服务端按当前规则结算。确认后才会发起请求。</p>
                <div className="ai-confirm-balance">
                  <span>当前能量</span>
                  <strong>{wallet.isLoading ? '查询中…' : fmtNum(balance) || 0}</strong>
                </div>
                {insufficientEnergy ? <p className="ai-confirm-insufficient">当前能量不足，请先充值后再试。</p> : null}
                <div className="ai-confirm-actions">
                  <button className="text-btn" onClick={ai.cancelInsight}>取消</button>
                  <button className="primary-btn" onClick={ai.confirmInsight} disabled={insufficientEnergy}>确认并继续</button>
                </div>
              </div>
            </Modal>
          ) : null}
        </>
      )}
    </aside>
  );
}
