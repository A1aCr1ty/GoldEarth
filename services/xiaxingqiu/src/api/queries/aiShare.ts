import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, clientRequestId } from '../client';
import { EP } from '../endpoints';
import type { Raw } from '../types';

/** 分享里的一条消息（上游字段是 role/kind + content/text 的宽松组合）。 */
export interface AiShareMessage {
  role: string;
  content: string;
  createdAt: string;
}

/** AI 对话分享（App 的 transformAIConversationShare 同口径，宽松兜底）。 */
export interface AiShareDetail {
  shareId: string;
  title: string;
  summary: string;
  targetType: string;
  targetId: string;
  postId: string;
  ownerUserId: string;
  createdAt: string;
  messages: AiShareMessage[];
  raw: Raw;
}

function pickStr(raw: Raw, keys: string[]): string {
  for (const k of keys) {
    const v = raw[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

function normalizeShareMessage(item: Raw, i: number): AiShareMessage {
  return {
    role: pickStr(item, ['role', 'kind', 'author']) || (i % 2 === 1 ? 'assistant' : 'user'),
    content: pickStr(item, ['content', 'text', 'answer', 'message', 'markdown']),
    createdAt: pickStr(item, ['created_at', 'createdAt']),
  };
}

export function normalizeAiShare(raw: Raw | null | undefined): AiShareDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  // 响应可能在 {share:{...}} / {data:{...}} 展开层里
  let body = raw;
  for (let i = 0; i < 3; i += 1) {
    const nested = body.share || body.data;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) body = nested as Raw;
    else break;
  }
  const shareId = pickStr(body, ['share_id', 'shareId', 'id']);
  if (!shareId) return null;

  // 消息可能平铺在 messages，也可能挂在 units[].messages（App transform 的 units 结构）
  let list: unknown = body.messages;
  if (!Array.isArray(list)) {
    const units = body.units;
    if (Array.isArray(units)) {
      list = units.flatMap((u) => {
        const rec = u && typeof u === 'object' ? (u as Raw) : {};
        return Array.isArray(rec.messages) ? rec.messages : [];
      });
    }
  }
  const messages = (Array.isArray(list) ? list : [])
    .filter((x): x is Raw => !!x && typeof x === 'object')
    .map(normalizeShareMessage)
    .filter((m) => m.content);

  return {
    shareId,
    title: pickStr(body, ['title', 'summary']) || 'AI 对话分享',
    summary: pickStr(body, ['summary', 'title']),
    targetType: pickStr(body, ['target_type', 'targetType']),
    targetId: pickStr(body, ['target_id', 'targetId']),
    postId: pickStr(body, ['post_id', 'postId']),
    ownerUserId: pickStr(body, ['owner_user_id', 'ownerUserId']),
    createdAt: pickStr(body, ['created_at', 'createdAt']),
    messages,
    raw: body,
  };
}

export function useAiShare(shareId: string | undefined) {
  return useQuery({
    queryKey: ['ai', 'share', shareId],
    enabled: !!shareId,
    retry: false,
    queryFn: () => apiGet<Raw>(EP.aiShareDetail(shareId as string)),
    select: normalizeAiShare,
  });
}

/** 分享链接（App 的 buildConversationShareLink 是 deep link，web 走本站分享页）。 */
export function buildAiShareLink(shareId: string): string {
  return `${window.location.origin}/share/${encodeURIComponent(shareId)}`;
}

/** 发帖器引用的 AI 问答附件（App 的 ai_share_attachment / normalizeAIShareAttachment）。 */
export interface AiShareAttachment {
  share_id: string;
  title: string;
  summary: string;
  cover_url: string;
  url: string;
}

export function normalizeAiShareAttachment(raw: Raw | null | undefined): AiShareAttachment | null {
  if (!raw || typeof raw !== 'object') return null;
  const shareId = pickStr(raw, ['share_id', 'shareId']);
  if (!shareId) return null;
  return {
    share_id: shareId,
    title: pickStr(raw, ['title']) || 'AI 对话分享',
    summary: pickStr(raw, ['summary']),
    cover_url: pickStr(raw, ['cover_url', 'coverUrl']),
    url: pickStr(raw, ['url']) || buildAiShareLink(shareId),
  };
}

/** 创建会话分享（App 的 createConversationShare → POST /ai/shares），返回可直接引用的附件。
 *  selectedMessageIds = 已选对话组展开的全部消息 id；generationId/resultMessageId 取选中消息里
 *  第一条带 generation 的（App 的 messageIdMap.find 语义），单条分享时即该条回答。 */
export function useCreateAiShare() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ insightId, sessionId, title, generationId, resultMessageId, selectedMessageIds }: {
      insightId: string;
      sessionId: string;
      title: string;
      generationId?: string;
      resultMessageId?: string;
      selectedMessageIds?: string[];
    }) => {
      const raw = await apiPost<Raw>(EP.aiShares, {
        insight_id: insightId || '',
        session_id: sessionId || '',
        generation_id: generationId || '',
        result_message_id: resultMessageId || '',
        selected_message_ids: selectedMessageIds || [],
        title,
        cover_url: '',
      }, `ai-share-${clientRequestId()}`);
      const body = (raw && typeof raw === 'object' ? (raw.share || raw) : {}) as Raw;
      const shareId = pickStr(body, ['share_id', 'shareId', 'id']);
      if (!shareId) throw new Error('分享响应缺少 share_id');
      const attachment = normalizeAiShareAttachment({ ...body, share_id: shareId, title: pickStr(body, ['title']) || title }) as AiShareAttachment;
      return attachment;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ai', 'share'] });
    },
  });
}
