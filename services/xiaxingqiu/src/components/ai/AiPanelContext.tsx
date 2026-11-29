import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiErrorAlert, apiDelete, apiGet, apiPatch, apiPost, apiStream, clientRequestId, type AiErrorAlert } from '../../api/client';
import { EP } from '../../api/endpoints';
import type { Raw } from '../../api/types';

export interface AiPostTarget {
  targetType: 'post' | 'comment';
  targetId: string;
  postId?: string;
  title?: string;
  preview?: string;
}

export interface AiConversation {
  conversationId: string;
  insightId: string;
  sessionId: string;
  targetType: 'post' | 'comment';
  targetId: string;
  postId: string;
  title: string;
  summary: string;
  updatedAt: string;
  hasUnread: boolean;
  /** 会话置顶（App 的 is_pinned） */
  isPinned: boolean;
  /** 会话状态（pending/ready/failed…，列表状态胶囊按此取色） */
  status: string;
  /** 最后一条摘要的角色（pending + user → 胶囊显示「回复中」） */
  summaryRole: string;
  /** 目标作者（列表行头像与昵称） */
  authorName: string;
  authorAvatar: string;
  raw: Raw;
}

export interface AiChatMessage {
  /** 消息 id（服务端 id 字段），翻页去重用 */
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  reasoningDurationMs?: number;
  costE?: number;
  totalTokens?: number;
  /** 本次生成批次 id（generation_id）：分享载荷里定位结果消息用 */
  generationId?: string;
  /** 我对这条回答的反馈（App 的 viewerFeedback：like/dislike，无 = ''） */
  viewerFeedback?: string;
}

type AiStatus = 'idle' | 'loading' | 'ready' | 'error';
type AiScreen = 'inbox' | 'detail';

interface AiPanelValue {
  isOpen: boolean;
  screen: AiScreen;
  confirmOpen: boolean;
  activeConversation: AiConversation | null;
  target: AiPostTarget | null;
  status: AiStatus;
  error: string;
  /** 服务端错误分类（实名/能量/登录等，App 同款口径）；无分类时为 null */
  errorAlert: AiErrorAlert | null;
  insight: Raw | null;
  messages: AiChatMessage[];
  /** 还有更早的消息可翻（App 的 has_older_messages） */
  hasOlderMessages: boolean;
  loadingOlderMessages: boolean;
  /** 向前翻一页更早消息（App 的 onLoadOlderMessages → before_message_id 窗口） */
  loadOlderMessages: () => void;
  conversations: AiConversation[];
  inboxLoading: boolean;
  inboxRefreshing: boolean;
  inboxError: string;
  /** 收件箱还有下一页（cursor 翻页） */
  inboxHasMore: boolean;
  inboxLoadingMore: boolean;
  /** 收件箱滚动翻页：拉下一页追加 */
  loadMoreInbox: () => void;
  openPanel: () => void;
  openPost: (target: AiPostTarget) => void;
  requestInsight: (target: AiPostTarget) => void;
  showInbox: () => void;
  selectConversation: (conversation: AiConversation) => void;
  /** 删除单个解读会话（App 的 deleteConversation → DELETE /ai/conversations/{id}） */
  deleteConversation: (conversation: AiConversation) => Promise<void>;
  /** 消息反馈（App 的 setMessageFeedback：like/dislike，取消传 none） */
  setMessageFeedback: (
    message: AiChatMessage,
    kind: 'like' | 'dislike' | 'none',
    detail?: { category?: string; description?: string },
  ) => Promise<void>;
  /** 基于某条回答创建新对话分支（App 的 forkConversation → POST /ai/fork），成功后切到分支会话 */
  forkFromMessage: (message: AiChatMessage) => Promise<AiConversation | null>;
  /** 会话置顶/重命名（App 的 updateConversationMeta → PATCH /ai/conversations/{id}） */
  updateConversationMeta: (
    conversation: AiConversation,
    patch: { isPinned?: boolean; customTitle?: string; clearCustomTitle?: boolean },
  ) => Promise<void>;
  refreshInbox: () => void;
  close: () => void;
  startInsight: () => void;
  confirmInsight: () => void;
  cancelInsight: () => void;
  retry: () => void;
  sendMessage: (message: string) => void;
}

const AiPanelContext = createContext<AiPanelValue | null>(null);

function asRecord(value: unknown): Raw | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : null;
}

function unwrap(value: unknown): Raw | null {
  let current = asRecord(value);
  for (let depth = 0; current && depth < 4; depth += 1) {
    const nested = asRecord(current.data) || asRecord(current.payload);
    if (!nested) break;
    current = nested;
  }
  return current;
}

function valueText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function field(record: Raw | null, ...keys: string[]): unknown {
  if (!record) return undefined;
  for (const key of keys) if (record[key] != null) return record[key];
  return undefined;
}

/** 取第一个非空文本。不能用 field()：它命中空串（如 custom_title: ""）就短路，真实 title 会被吞掉。 */
function firstText(record: Raw | null, ...keys: string[]): string {
  if (!record) return '';
  for (const key of keys) {
    const text = valueText(record[key]);
    if (text) return text;
  }
  return '';
}

function extractText(record: Raw | null): string {
  if (!record) return '';
  const nestedMessage = asRecord(record.message);
  const nestedResult = asRecord(record.result);
  return valueText(field(record, 'content', 'answer', 'summary', 'text', 'output', 'streamedText'))
    || valueText(field(nestedMessage, 'content', 'text'))
    || valueText(field(nestedResult, 'content', 'answer', 'text', 'streamedText'))
    || valueText(field(record, 'message', 'question', 'prompt', 'body'));
}

function extractReasoning(record: Raw | null): string {
  if (!record) return '';
  const metadata = asRecord(record.metadata);
  return valueText(field(record, 'reasoning_summary', 'reasoningSummary', 'thinking', 'reasoning'))
    || valueText(field(metadata, 'reasoning_summary', 'reasoningSummary', 'thinking', 'reasoning'));
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function numberField(record: Raw | null, ...keys: string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = numberValue(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function extractStreamPart(value: unknown, eventName = ''): { text: string; reasoning: string; record: Raw | null; failed: string; isDelta: boolean } {
  const record = unwrap(value);
  if (!record) return { text: valueText(value), reasoning: '', record: null, failed: '', isDelta: true };
  const error = valueText(field(record, 'error', 'error_message', 'message_error'));
  const nestedError = asRecord(record.error);
  const streamType = valueText(field(record, 'type', 'event', 'kind')).toLowerCase() || eventName.toLowerCase();
  const deltaValue = field(record, 'delta', 'content_delta', 'contentDelta', 'text_delta', 'textDelta', 'answer_delta', 'answerDelta', 'answer_chunk', 'answerChunk', 'chunk');
  const deltaText = valueText(deltaValue) || extractText(asRecord(deltaValue));
  const reasoningDelta = valueText(field(record, 'reasoning_delta', 'reasoningDelta', 'thinking_delta', 'thinkingDelta'));
  const isReasoningEvent = streamType.includes('reason') || streamType.includes('think');
  const reasoning = reasoningDelta || (isReasoningEvent ? deltaText || extractReasoning(record) || extractText(record) : extractReasoning(record));
  const failed = error || valueText(field(nestedError, 'message'))
    || (streamType.includes('error') ? valueText(field(record, 'message', 'detail')) : '');
  return {
    text: isReasoningEvent ? '' : deltaText || extractText(record),
    reasoning,
    record,
    failed,
    isDelta: Boolean(deltaText) || streamType.includes('delta') || streamType === 'chunk',
  };
}

function mergeInsight(previous: Raw | null, next: Raw | null, appended = '', reasoningAppended = ''): Raw {
  const merged: Raw = { ...(previous || {}), ...(next || {}) };
  if (appended) merged.content = valueText(previous && previous.content) + appended;
  if (reasoningAppended) merged.reasoning_summary = extractReasoning(previous) + reasoningAppended;
  return merged;
}

function dataId(record: Raw | null, ...keys: string[]): string {
  return valueText(field(record, ...keys));
}

function conversationIdentity(item: Pick<AiConversation, 'conversationId' | 'sessionId' | 'insightId'>): string {
  return item.conversationId || item.sessionId || item.insightId;
}

function arrayField(value: unknown, ...keys: string[]): Raw[] {
  if (Array.isArray(value)) return value.filter((item): item is Raw => Boolean(asRecord(item)));
  const record = asRecord(value);
  if (!record) return [];
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key].filter((item: unknown): item is Raw => Boolean(asRecord(item)));
  }
  const nested = asRecord(record.data);
  if (nested) return arrayField(nested, ...keys);
  return [];
}

function normalizeConversation(value: unknown): AiConversation | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const conversationId = valueText(field(raw, 'conversation_id', 'conversationId', 'id'));
  const insightId = valueText(field(raw, 'insight_id', 'insightId'));
  const sessionId = valueText(field(raw, 'session_id', 'sessionId'));
  if (!conversationId && !insightId && !sessionId) return null;
  const targetType = valueText(field(raw, 'target_type', 'targetType')) === 'comment' ? 'comment' : 'post';
  const targetId = valueText(field(raw, 'target_id', 'targetId'));
  const author = asRecord(field(raw, 'author')) || asRecord(field(raw, 'user'));
  return {
    conversationId,
    insightId,
    sessionId,
    targetType,
    targetId,
    postId: valueText(field(raw, 'source_post_id', 'sourcePostId', 'post_id', 'postId', 'target_post_id', 'targetPostId'))
      || (targetType === 'post' ? targetId : ''),
    title: firstText(raw, 'custom_title', 'customTitle', 'displayTitle', 'title') || 'AI 会话',
    summary: valueText(field(raw, 'summary', 'content', 'last_message', 'lastMessage')),
    updatedAt: valueText(field(raw, 'activity_at', 'activityAt', 'updated_at', 'updatedAt', 'created_at', 'createdAt')),
    hasUnread: Boolean(field(raw, 'has_unread', 'hasUnread')),
    isPinned: Boolean(field(raw, 'is_pinned', 'isPinned')),
    status: valueText(field(raw, 'status')) || 'pending',
    summaryRole: valueText(field(raw, 'summary_role', 'summaryRole')),
    authorName: valueText(field(author, 'nickname', 'name')),
    authorAvatar: valueText(field(author, 'avatar', 'avatar_url', 'avatarUrl')),
    raw,
  };
}

function normalizeInbox(value: unknown): AiConversation[] {
  const records = arrayField(value, 'items', 'list', 'conversations', 'results');
  const seen = new Set<string>();
  const result: AiConversation[] = [];
  for (const record of records) {
    const item = normalizeConversation(record);
    if (!item) continue;
    const key = item.conversationId || item.sessionId || item.insightId;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  // App 的 sortAIInboxItems：置顶在前，其次按活跃时间倒序
  return result.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
  });
}

function normalizeMessage(value: unknown): AiChatMessage | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const roleValue = valueText(field(raw, 'role', 'message_role', 'messageRole', 'sender_role', 'senderRole', 'kind')).toLowerCase();
  const role = roleValue === 'user' || roleValue === 'human' || roleValue === 'question' ? 'user' : 'assistant';
  const content = extractText(raw) || valueText(field(raw, 'message', 'question', 'prompt', 'body'));
  const reasoning = extractReasoning(raw);
  const reasoningDurationMs = numberField(raw, 'reasoning_duration_ms', 'reasoningDurationMs', 'generation_duration_ms', 'generationDurationMs');
  const costE = numberField(raw, 'cost_e', 'costE', 'energy_cost', 'energyCost', 'consumed_energy', 'consumedEnergy');
  const totalTokens = numberField(raw, 'total_tokens', 'totalTokens', 'billable_total_tokens', 'billableTotalTokens');
  const id = valueText(field(raw, 'id', 'message_id', 'messageId')) || undefined;
  const generationId = valueText(field(raw, 'generation_id', 'generationId')) || undefined;
  const feedbackRaw = valueText(field(raw, 'viewer_feedback', 'viewerFeedback', 'feedback')).toLowerCase();
  const viewerFeedback = feedbackRaw === 'like' || feedbackRaw === 'dislike' ? feedbackRaw : '';
  return content || reasoning ? { id, role, content, reasoning: reasoning || undefined, reasoningDurationMs, costE, totalTokens, generationId, viewerFeedback } : null;
}

function sessionMessages(value: unknown): AiChatMessage[] {
  const root = unwrap(value);
  const session = asRecord(root && root.session) || root;
  const sessionRecords = arrayField(session, 'messages', 'items', 'list');
  const records = sessionRecords.length > 0 ? sessionRecords : arrayField(root, 'messages', 'items', 'list');
  return records.map(normalizeMessage).filter((item): item is AiChatMessage => Boolean(item));
}

/** 会话窗口的翻页游标（App 的 has_older_messages / next_before_message_id）。 */
function sessionPageInfo(value: unknown): { hasOlder: boolean; nextBefore: string | null } {
  const root = unwrap(value);
  const session = asRecord(root && root.session) || root;
  const read = (record: Raw | null) => ({
    hasOlder: Boolean(field(record, 'has_older_messages', 'hasOlderMessages', 'has_more_messages', 'hasMoreMessages')),
    nextBefore: valueText(field(record, 'next_before_message_id', 'nextBeforeMessageId')) || null,
  });
  const fromSession = read(session);
  if (fromSession.hasOlder || fromSession.nextBefore) return fromSession;
  return read(root);
}

export function AiPanelProvider({ children }: { children: React.ReactNode }) {
  const INBOX_CACHE_TTL_MS = 10 * 60 * 1000;
  const qc = useQueryClient();
  const [isOpen, setIsOpen] = useState(false);
  const [screen, setScreen] = useState<AiScreen>('inbox');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [activeConversation, setActiveConversation] = useState<AiConversation | null>(null);
  const [target, setTarget] = useState<AiPostTarget | null>(null);
  const [status, setStatus] = useState<AiStatus>('idle');
  const [error, setError] = useState('');
  const [errorAlert, setErrorAlert] = useState<AiErrorAlert | null>(null);
  const [insight, setInsight] = useState<Raw | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  // 更早消息翻页（App 的会话窗口：has_older_messages + next_before_message_id）
  const [hasOlder, setHasOlder] = useState(false);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxRefreshing, setInboxRefreshing] = useState(false);
  const [inboxError, setInboxError] = useState('');
  // 收件箱滚动翻页（GET /ai/inbox 的 {cursor, limit}，响应 cursor.{has_more,next_cursor}）
  const [inboxCursor, setInboxCursor] = useState<string | null>(null);
  const [inboxHasMore, setInboxHasMore] = useState(false);
  const [inboxLoadingMore, setInboxLoadingMore] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const sessionRequestRef = useRef(0);
  const viewedConversationKeysRef = useRef(new Set<string>());
  const inboxLoadedRef = useRef(false);
  const inboxSyncedAtRef = useRef(0);
  const inboxRequestRef = useRef<Promise<void> | null>(null);

  const stopCurrent = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const refreshInbox = useCallback(async ({ force = false, background = false }: { force?: boolean; background?: boolean } = {}) => {
    const now = Date.now();
    const isFresh = inboxSyncedAtRef.current > 0 && now - inboxSyncedAtRef.current < INBOX_CACHE_TTL_MS;
    if (!force && isFresh) return;
    if (inboxRequestRef.current) return inboxRequestRef.current;

    const firstLoad = !inboxLoadedRef.current;
    if (firstLoad && !background) setInboxLoading(true);
    else setInboxRefreshing(true);
    setInboxError('');

    const request = (async () => {
      try {
        const data = await apiGet<Raw>(EP.aiInbox, { limit: 20 });
        const viewedKeys = viewedConversationKeysRef.current;
        setConversations(normalizeInbox(data).map((item) => (
          viewedKeys.has(conversationIdentity(item)) ? { ...item, hasUnread: false } : item
        )));
        const cursor = asRecord(data?.cursor);
        setInboxCursor(valueText(field(cursor, 'next_cursor', 'nextCursor')) || null);
        setInboxHasMore(Boolean(field(cursor, 'has_more', 'hasMore')));
        inboxLoadedRef.current = true;
        inboxSyncedAtRef.current = Date.now();
      } catch (e) {
        setInboxError((e as Error).message || 'AI 会话列表加载失败');
      } finally {
        setInboxLoading(false);
        setInboxRefreshing(false);
        inboxRequestRef.current = null;
      }
    })();
    inboxRequestRef.current = request;
    return request;
  }, []);

  /** 收件箱滚动翻页：拉下一页并按会话 id 去重追加。 */
  const loadMoreInbox = useCallback(async () => {
    if (!inboxHasMore || !inboxCursor || inboxLoadingMore) return;
    setInboxLoadingMore(true);
    try {
      const data = await apiGet<Raw>(EP.aiInbox, { limit: 20, cursor: inboxCursor });
      const viewedKeys = viewedConversationKeysRef.current;
      const more = normalizeInbox(data).map((item) => (
        viewedKeys.has(conversationIdentity(item)) ? { ...item, hasUnread: false } : item
      ));
      setConversations((previous) => {
        const seen = new Set(previous.map(conversationIdentity));
        return [...previous, ...more.filter((item) => !seen.has(conversationIdentity(item)))];
      });
      const cursor = asRecord(data?.cursor);
      setInboxCursor(valueText(field(cursor, 'next_cursor', 'nextCursor')) || null);
      setInboxHasMore(Boolean(field(cursor, 'has_more', 'hasMore')));
    } catch (e) {
      setInboxError((e as Error).message || '更多会话加载失败');
    } finally {
      setInboxLoadingMore(false);
    }
  }, [inboxCursor, inboxHasMore, inboxLoadingMore]);

  const openPanel = useCallback(() => {
    void apiPost(EP.aiOpened)
      .catch(() => { /* 已读同步失败不阻塞打开面板 */ })
      .finally(() => { void qc.invalidateQueries({ queryKey: ['ai', 'unread'] }); });
    setIsOpen(true);
  }, [qc]);

  const openPost = useCallback((nextTarget: AiPostTarget) => {
    stopCurrent();
    sessionRequestRef.current += 1;
    setScreen('detail');
    setActiveConversation(null);
    setTarget((previous) => {
      const same = previous?.targetId === nextTarget.targetId && previous?.targetType === nextTarget.targetType;
      if (!same) {
        setInsight(null);
        setMessages([]);
        setHasOlder(false);
        setOlderCursor(null);
        setError('');
        setErrorAlert(null);
        setStatus('idle');
      }
      return nextTarget;
    });
    setIsOpen(true);
    setConfirmOpen(false);
  }, [stopCurrent]);

  const requestInsight = useCallback((nextTarget: AiPostTarget) => {
    openPost(nextTarget);
    setConfirmOpen(true);
  }, [openPost]);

  const showInbox = useCallback(() => {
    stopCurrent();
    sessionRequestRef.current += 1;
    setConfirmOpen(false);
    setScreen('inbox');
    setActiveConversation(null);
    setTarget(null);
    setInsight(null);
    setMessages([]);
    setHasOlder(false);
    setOlderCursor(null);
    setError('');
    setErrorAlert(null);
    setStatus('idle');
    setIsOpen(true);
  }, [stopCurrent]);

  /**
   * 标记会话已读。
   *
   * 上游只认 `source` 为 'post_detail' 或 'conversation_detail'，其它值一律 90004
   * 「source must be post_detail or conversation_detail」。以前这里传 'web'，请求被拒后又被
   * 静默吞掉，于是只有本地状态变成已读，刷新就恢复成未读——必须传合法值并让失败可见。
   */
  const markViewed = useCallback(async (
    conversation: AiConversation,
    source: 'post_detail' | 'conversation_detail',
  ) => {
    const key = conversationIdentity(conversation);
    viewedConversationKeysRef.current.add(key);
    try {
      await apiPost(EP.aiViewed, {
        insight_id: conversation.insightId,
        // 服务端要求三个字段都在，session_id 未知时传空串（与 App 一致）
        session_id: conversation.sessionId || '',
        source,
      });
      void qc.invalidateQueries({ queryKey: ['ai', 'unread'] });
    } catch (e) {
      // 服务端没记住，就别在本地假装已读，否则点进去看着已读、刷新又冒出来。
      viewedConversationKeysRef.current.delete(key);
      setConversations((previous) => previous.map((item) => (
        conversationIdentity(item) === key ? { ...item, hasUnread: true } : item
      )));
      console.warn('[ai] 标记会话已读失败', e);
    }
  }, [qc]);

  /**
   * 删除单个解读会话。App 的 deleteConversation：DELETE /api/v1/ai/conversations/{id}，
   * insight_id / session_id 走 query 参数（path 用 conversationId，缺省回退 insight/session id）。
   * App 恒带这两个 key（缺省空串），服务端可能必填，不能省略。
   * 服务端没删成就不改本地列表（与 markViewed 同一口径：不假装成功）。
   */
  const deleteConversation = useCallback(async (conversation: AiConversation) => {
    const key = conversationIdentity(conversation);
    const qs = new URLSearchParams();
    qs.set('insight_id', conversation.insightId || '');
    qs.set('session_id', conversation.sessionId || '');
    await apiDelete(EP.aiConversation(key) + `?${qs.toString()}`);
    viewedConversationKeysRef.current.delete(key);
    setConversations((previous) => previous.filter((item) => conversationIdentity(item) !== key));
    if (activeConversation && conversationIdentity(activeConversation) === key) {
      setActiveConversation(null);
      setScreen('inbox');
    }
    void qc.invalidateQueries({ queryKey: ['ai', 'unread'] });
  }, [activeConversation, qc]);

  /**
   * 消息反馈（App 的 setMessageFeedback → POST /ai/messages/feedback）。
   * kind：'like' | 'dislike' | 'none'（取消）；body 蛇形，schema 版本与 App 常量一致。
   * 乐观更新本地 viewerFeedback，失败回滚并抛给调用方提示。
   */
  const setMessageFeedback = useCallback(async (
    message: AiChatMessage,
    kind: 'like' | 'dislike' | 'none',
    detail?: { category?: string; description?: string },
  ) => {
    const insightId = dataId(insight, 'insight_id', 'insightId', 'id') || activeConversation?.insightId || '';
    const sessionId = dataId(insight, 'session_id', 'sessionId') || activeConversation?.sessionId || '';
    const previous = message.viewerFeedback || '';
    const next = kind === 'none' ? '' : kind;
    const patch = (feedback: string) => {
      if (!message.id) return;
      setMessages((list) => list.map((item) => (item.id === message.id ? { ...item, viewerFeedback: feedback } : item)));
    };
    patch(next);
    try {
      await apiPost(EP.aiMessageFeedback, {
        insight_id: insightId || '',
        generation_id: '',
        session_id: sessionId || '',
        message_id: message.id || '',
        kind,
        feedback_schema_version: 'ai_content_feedback_v1',
        category: detail?.category || '',
        description: detail?.description || '',
        operation_id: `ai-feedback-${clientRequestId()}`,
      });
    } catch (e) {
      patch(previous);
      throw e;
    }
  }, [activeConversation, insight]);

  /** 会话置顶/重命名（PATCH /ai/conversations/{id}，body：insight_id/session_id/is_pinned/custom_title）。 */
  const updateConversationMeta = useCallback(async (
    conversation: AiConversation,
    patch: { isPinned?: boolean; customTitle?: string; clearCustomTitle?: boolean },
  ) => {
    const key = conversationIdentity(conversation);
    const body: Raw = {
      insight_id: conversation.insightId || '',
      session_id: conversation.sessionId || '',
    };
    if (patch.clearCustomTitle) body.clear_custom_title = true;
    if (patch.customTitle != null) body.custom_title = patch.customTitle;
    if (patch.isPinned != null) body.is_pinned = patch.isPinned;
    await apiPatch(EP.aiConversationMeta(key), body);
    const apply = (item: AiConversation): AiConversation => {
      if (conversationIdentity(item) !== key) return item;
      const defaultTitle = valueText(field(item.raw, 'title')) || 'AI 会话';
      return {
        ...item,
        isPinned: patch.isPinned != null ? patch.isPinned : item.isPinned,
        title: patch.customTitle != null ? patch.customTitle : (patch.clearCustomTitle ? defaultTitle : item.title),
      };
    };
    setConversations((previous) => previous.map(apply).sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    }));
    setActiveConversation((previous) => (previous ? apply(previous) : previous));
  }, []);

  const selectConversation = useCallback(async (conversation: AiConversation) => {
    const requestId = ++sessionRequestRef.current;
    stopCurrent();
    setConfirmOpen(false);
    setScreen('detail');
    const readConversation = { ...conversation, hasUnread: false };
    viewedConversationKeysRef.current.add(conversationIdentity(conversation));
    setActiveConversation(readConversation);
    setConversations((previous) => previous.map((item) => conversationIdentity(item) === conversationIdentity(conversation) ? readConversation : item));
    void markViewed(conversation, 'conversation_detail');
    setTarget(conversation.postId || (conversation.targetType === 'post' ? conversation.targetId : '') ? {
      targetType: conversation.targetType,
      targetId: conversation.targetId,
      postId: conversation.postId,
      title: conversation.title,
      preview: conversation.summary,
    } : null);
    setInsight({
      ...conversation.raw,
      insight_id: conversation.insightId,
      session_id: conversation.sessionId,
      content: conversation.summary,
    });
    setMessages([]);
    setHasOlder(false);
    setOlderCursor(null);
    setError('');
    setErrorAlert(null);
    setStatus('loading');
    setIsOpen(true);
    try {
      const data = await apiGet<Raw>(EP.aiSession, {
        // App 的 getSession 二选一：session_id 优先，否则 insight_id。
        // message_limit=10 与 App 的 AI_SESSION_WINDOW_TURNS 一致，更早消息走 before_message_id 翻页。
        ...(conversation.sessionId
          ? { session_id: conversation.sessionId }
          : { insight_id: conversation.insightId || '' }),
        message_limit: 10,
      });
      if (requestId !== sessionRequestRef.current) return;
      const record = unwrap(data);
      const loadedMessages = sessionMessages(data);
      const page = sessionPageInfo(data);
      setHasOlder(page.hasOlder);
      setOlderCursor(page.nextBefore);
      if (record) {
        setInsight((previous) => {
          const merged = mergeInsight({
          ...previous,
          insight_id: conversation.insightId,
          session_id: conversation.sessionId,
          }, record);
          if (!dataId(merged, 'insight_id', 'insightId', 'id') && conversation.insightId) merged.insight_id = conversation.insightId;
          if (!dataId(merged, 'session_id', 'sessionId') && conversation.sessionId) merged.session_id = conversation.sessionId;
          return merged;
        });
      }
      setMessages(loadedMessages);
      setStatus('ready');
    } catch (e) {
      if (requestId !== sessionRequestRef.current) return;
      setError((e as Error).message || 'AI 会话加载失败，请稍后重试');
      setErrorAlert(aiErrorAlert(e));
      setStatus('error');
    }
  }, [qc, stopCurrent]);

  /**
   * 基于此继续问（App 的 forkConversation → POST /ai/fork）。
   * 载荷与 App 调用点逐字段对齐：insight_id + source_session_id=当前会话 id（App 传真实 sessionId，
   * 空串会被拒）+ at_message_id=被分叉的消息 id；insightId/messageId 缺一报「无法创建分支」。
   * 响应带 new_session_id 与 branch_title；分支沿用原 insight_id，标题「分支：xxx」。
   * 成功后直接切到分支会话（App onSuccess 导航 AI_CONVERSATION 同款）。
   */
  const forkFromMessage = useCallback(async (message: AiChatMessage) => {
    const insightId = dataId(insight, 'insight_id', 'insightId', 'id') || activeConversation?.insightId || '';
    const sessionId = dataId(insight, 'session_id', 'sessionId') || activeConversation?.sessionId || '';
    if (!insightId || !message.id) throw new Error('无法创建分支');
    const raw = await apiPost<Raw>(EP.aiFork, {
      insight_id: insightId,
      source_session_id: sessionId || '',
      at_message_id: message.id,
    });
    const body = unwrap(raw) || asRecord(raw) || {};
    const newSessionId = valueText(field(body, 'new_session_id', 'newSessionId'));
    if (!newSessionId) throw new Error('创建分支失败，请重试');
    const branchRaw = valueText(field(body, 'branch_title', 'branchTitle')) || valueText(field(body, 'title'));
    const branchClean = branchRaw.replace(/^分支：/, '');
    const base = activeConversation;
    const forked: AiConversation = {
      conversationId: '',
      insightId,
      sessionId: newSessionId,
      targetType: base?.targetType || (valueText(field(body, 'target_type')) === 'comment' ? 'comment' : 'post'),
      targetId: base?.targetId || valueText(field(body, 'target_id', 'targetId')),
      postId: base?.postId || '',
      title: branchClean ? `分支：${branchClean}` : '分支会话',
      summary: '',
      updatedAt: new Date().toISOString(),
      hasUnread: false,
      isPinned: false,
      status: 'pending',
      summaryRole: '',
      authorName: base?.authorName || '',
      authorAvatar: base?.authorAvatar || '',
      raw: body,
    };
    await selectConversation(forked);
    void refreshInbox({ force: true, background: true });
    return forked;
  }, [activeConversation, insight, refreshInbox, selectConversation]);

  /**
   * 向前翻一页更早消息（App 的 onLoadOlderMessages）。
   * 用 next_before_message_id 做窗口游标，取回来的窗口拼在现有消息前面，按 id 去重。
   */
  const loadOlderMessages = useCallback(async () => {
    if (loadingOlder || !hasOlder || !olderCursor || !activeConversation) return;
    // 会话令牌：请求在途时用户可能切到别的会话（selectConversation 会 bump 令牌并清空消息），
    // 迟到的响应必须整份作废，否则旧会话的更早消息会被拼进新会话的列表。
    const sessionKey = sessionRequestRef.current;
    setLoadingOlder(true);
    try {
      const data = await apiGet<Raw>(EP.aiSession, {
        ...(activeConversation.sessionId
          ? { session_id: activeConversation.sessionId }
          : { insight_id: activeConversation.insightId || '' }),
        message_limit: 10,
        before_message_id: olderCursor,
      });
      if (sessionKey !== sessionRequestRef.current) return;
      const older = sessionMessages(data);
      const page = sessionPageInfo(data);
      setMessages((previous) => {
        const seen = new Set(previous.map((m) => m.id).filter(Boolean));
        return [...older.filter((m) => !m.id || !seen.has(m.id)), ...previous];
      });
      setHasOlder(page.hasOlder);
      setOlderCursor(page.nextBefore);
    } catch (e) {
      if (sessionKey !== sessionRequestRef.current) return;
      setError((e as Error).message || '更早消息加载失败，请稍后重试');
    } finally {
      setLoadingOlder(false);
    }
  }, [activeConversation, hasOlder, loadingOlder, olderCursor]);

  const startInsightFor = useCallback(async (currentTarget: AiPostTarget) => {
    stopCurrent();
    // 换目标解读等同于开一个新会话上下文：bump 令牌让所有在途的会话级请求作废。
    const sessionKey = ++sessionRequestRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setStatus('loading');
    setError('');
    setErrorAlert(null);
    setInsight(null);
    setMessages([]);
    setHasOlder(false);
    setOlderCursor(null);
    let accumulated = '';
    try {
      await apiStream(
        EP.aiInsight,
        { target_type: currentTarget.targetType, target_id: currentTarget.targetId },
        (event) => {
          const part = extractStreamPart(event.data, event.event);
          if (part.failed) throw new Error(part.failed);
          accumulated += part.text;
          setInsight((previous) => mergeInsight(previous, part.record, part.text, part.reasoning));
        },
        { signal: controller.signal, idemKey: `ai-insight-${clientRequestId()}` },
      );
      const latest = await apiGet<Raw>(EP.aiInsight, {
        target_type: currentTarget.targetType,
        target_id: currentTarget.targetId,
      }).catch(() => null);
      // 全局副作用（能量扣费、收件箱）与会话无关，先做；
      // 下面的 insight / 会话列表 / 状态都属于旧目标，切了会话就必须整份丢弃。
      void qc.invalidateQueries({ queryKey: ['wallet', 'balance'] });
      void refreshInbox({ force: true, background: true });
      if (sessionKey !== sessionRequestRef.current) return;
      if (latest) {
        const latestRecord = unwrap(latest);
        setInsight((previous) => mergeInsight(previous, latestRecord, accumulated ? '' : extractText(latestRecord)));
        const conversation = normalizeConversation(latestRecord);
        if (conversation) setConversations((previous) => [conversation, ...previous.filter((item) => item.conversationId !== conversation.conversationId)]);
      }
      setStatus('ready');
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      if (sessionKey !== sessionRequestRef.current) return;
      setError((e as Error).message || 'AI 解读失败，请稍后重试');
      setErrorAlert(aiErrorAlert(e));
      setStatus('error');
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [qc, refreshInbox, stopCurrent]);

  const startInsight = useCallback(() => {
    if (target) setConfirmOpen(true);
  }, [target]);

  const confirmInsight = useCallback(() => {
    setConfirmOpen(false);
    if (target) void startInsightFor(target);
  }, [startInsightFor, target]);

  const cancelInsight = useCallback(() => setConfirmOpen(false), []);

  const retry = useCallback(() => {
    if (target) setConfirmOpen(true);
  }, [target]);

  const sendMessage = useCallback(async (text: string) => {
    const message = text.trim();
    const insightId = dataId(insight, 'insight_id', 'insightId', 'id') || activeConversation?.insightId || '';
    const sessionId = dataId(insight, 'session_id', 'sessionId') || activeConversation?.sessionId || '';
    if (!message || status === 'loading') return;
    if (!insightId && !sessionId) {
      setError('当前会话缺少会话标识，请返回列表后重新进入');
      setErrorAlert(null);
      setStatus('error');
      return;
    }
    stopCurrent();
    const controller = new AbortController();
    controllerRef.current = controller;
    setMessages((previous) => [...previous, { role: 'user', content: message }, { role: 'assistant', content: '' }]);
    setStatus('loading');
    setError('');
    setErrorAlert(null);
    let accumulated = '';
    const requestId = clientRequestId();
    // 会话令牌：流后的回读在途时若用户切了会话，回读结果要整份作废（见下）。
    const sessionKey = sessionRequestRef.current;
    try {
      await apiStream(
        EP.aiChat,
        {
          // App 的 chatStream：insight_id 恒写入（空则 ''），session_id 仅非空时写入
          insight_id: insightId || '',
          ...(sessionId ? { session_id: sessionId } : {}),
          message,
        },
        (event) => {
          const part = extractStreamPart(event.data, event.event);
          if (part.failed) throw new Error(part.failed);
          if (part.reasoning) {
            setMessages((previous) => {
              const next = [...previous];
              const last = next[next.length - 1];
              if (last?.role === 'assistant') next[next.length - 1] = { ...last, reasoning: `${last.reasoning || ''}${part.reasoning}` };
              return next;
            });
          }
          if (part.text && (part.isDelta || !accumulated)) {
            accumulated += part.text;
            setMessages((previous) => {
              const next = [...previous];
              const last = next[next.length - 1];
              if (last?.role === 'assistant') next[next.length - 1] = { ...last, content: accumulated };
              return next;
            });
          }
        },
        { signal: controller.signal, idemKey: requestId, traceId: requestId },
      );

      // 流结束后回读一次会话，补齐服务端落库的消息、session_id 和最终内容。
      const latest = await apiGet<Raw>(EP.aiSession, {
        insight_id: insightId || undefined,
        session_id: sessionId || undefined,
        message_limit: 10,
      }).catch(() => null);
      // 回读在途时可能已切会话：迟到的整份消息会覆盖新会话的列表，作废。
      if (sessionKey !== sessionRequestRef.current) return;
      let loadedAssistantMessage = false;
      if (latest) {
        const record = unwrap(latest);
        const loadedMessages = sessionMessages(latest);
        loadedAssistantMessage = loadedMessages.some((item) => item.role === 'assistant' && Boolean(item.content));
        if (loadedMessages.length > 0) setMessages(loadedMessages);
        const page = sessionPageInfo(latest);
        setHasOlder(page.hasOlder);
        setOlderCursor(page.nextBefore);
        if (record) {
          setInsight((previous) => {
            const merged = mergeInsight(previous, record);
            if (!dataId(merged, 'insight_id', 'insightId', 'id') && insightId) merged.insight_id = insightId;
            if (!dataId(merged, 'session_id', 'sessionId') && sessionId) merged.session_id = sessionId;
            return merged;
          });
        }
      }
      if (!accumulated && !loadedAssistantMessage) throw new Error('AI 没有返回内容，请稍后重试');
      void refreshInbox({ force: true, background: true });
      setStatus('ready');
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      if (sessionKey !== sessionRequestRef.current) return;
      setError((e as Error).message || '发送失败，请稍后重试');
      setErrorAlert(aiErrorAlert(e));
      setStatus('error');
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [activeConversation, insight, refreshInbox, status, stopCurrent]);

  useEffect(() => {
    if (!isOpen) return;
    const hasCache = inboxLoadedRef.current;
    const isStale = inboxSyncedAtRef.current === 0
      || Date.now() - inboxSyncedAtRef.current >= INBOX_CACHE_TTL_MS;
    if (!isStale) return;
    void refreshInbox({ force: true, background: hasCache });
  }, [isOpen, refreshInbox]);

  // 同一帖子再次打开时，优先读取已生成的解读；不会因为浏览列表而自动触发生成。
  useEffect(() => {
    if (!target || status !== 'idle') return;
    let cancelled = false;
    void apiGet<Raw>(EP.aiInsight, { target_type: target.targetType, target_id: target.targetId })
      .then((data) => {
        if (cancelled) return;
        const record = unwrap(data);
        if (record && (extractText(record) || dataId(record, 'insight_id', 'insightId', 'id'))) {
          setInsight(record);
          setStatus('ready');
        }
      })
      .catch(() => { /* 没有历史解读时保持 idle，由用户主动点击生成 */ });
    return () => { cancelled = true; };
  }, [status, target]);

  const value = useMemo<AiPanelValue>(() => ({
    isOpen,
    screen,
    confirmOpen,
    activeConversation,
    target,
    status,
    error,
    errorAlert,
    insight,
    messages,
    hasOlderMessages: hasOlder,
    loadingOlderMessages: loadingOlder,
    loadOlderMessages,
    conversations,
    inboxLoading,
    inboxRefreshing,
    inboxError,
    inboxHasMore,
    inboxLoadingMore,
    loadMoreInbox,
    openPanel,
    openPost,
    requestInsight,
    showInbox,
    selectConversation,
    deleteConversation,
    setMessageFeedback,
    forkFromMessage,
    updateConversationMeta,
    refreshInbox: () => { void refreshInbox({ force: true, background: inboxLoadedRef.current }); },
    close: () => {
      setConfirmOpen(false);
      setIsOpen(false);
    },
    startInsight,
    confirmInsight,
    cancelInsight,
    retry,
    sendMessage,
  }), [activeConversation, cancelInsight, confirmInsight, confirmOpen, conversations, deleteConversation, error, forkFromMessage, hasOlder, inboxError, inboxHasMore, inboxLoading, inboxLoadingMore, inboxRefreshing, insight, isOpen, loadMoreInbox, loadOlderMessages, loadingOlder, messages, openPanel, openPost, refreshInbox, requestInsight, retry, screen, selectConversation, sendMessage, setMessageFeedback, showInbox, startInsight, status, stopCurrent, target, updateConversationMeta]);

  return <AiPanelContext.Provider value={value}>{children}</AiPanelContext.Provider>;
}

export function useAiPanel(): AiPanelValue {
  const value = useContext(AiPanelContext);
  if (!value) throw new Error('useAiPanel must be used inside AiPanelProvider');
  return value;
}
