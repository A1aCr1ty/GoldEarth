import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiPost, clientRequestId } from '../../api/client';
import { EP } from '../../api/endpoints';
import { getCommentAuthorName, getCommentBranchMembership, getCommentContextMembership, getContextMembership } from '../../api/metaStore';
import {
  authorFields,
  fmtNum,
  fmtTime,
  getAuthorId,
  getContent,
  getCreated,
  getDiscussionCount,
  getImages,
  getIpLocation,
  getMentions,
  getPostEditUnavailableReason,
  getPostId,
  getReplyCount,
  getReplyToPostId,
  getViewerState,
  pick,
  unifyPost,
} from '../../api/normalize';
import {
  patchCounter,
  patchViewerState,
  useToggleLike,
} from '../../api/queries/interactions';
import { useCommentThread } from '../../api/queries/discussion';
import { useAuthor } from '../../api/queries/authors';
import type { Raw } from '../../api/types';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { useAiPanel } from '../ai/AiPanelContext';
import { MentionText } from '../mention/MentionText';
import { PostImages } from '../post/PostImages';
import { CommentMoreMenu } from './CommentMoreMenu';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Feedback';

/** App 的 REPLY_PREVIEW_LIMIT = 3 */
export const REPLY_PREVIEW_LIMIT = 3;

interface ItemProps {
  raw: Raw;
  onReply: (targetId: string, name: string, rootCid: string, content: string) => void;
  onOpenConversation?: (commentId: string, rootCid: string) => void;
  /** 详情页主帖作者 id，用于给主帖作者的评论/回复标记身份。 */
  postAuthorId?: string;
  /** 回复对话页把分支根当上下文单独渲染，这里不再重复展开它的子树 */
  hideReplies?: boolean;
  /** 评论所属的帖子 id（AI 解读的「查看原帖」和 insight 上下文用）；缺省从评论数据里兜 */
  postId?: string;
}

function commentId(raw: Raw): string {
  const p = unifyPost(raw);
  return String(getPostId(p) || (p && p.comment_id) || '');
}

/** 评论的宿主帖子 id：AI 解读接口的上下文（App 的 buildCommentInsightSource）。 */
function hostPostIdOf(raw: Raw, propPostId?: string): string {
  if (propPostId) return propPostId;
  const p = unifyPost(raw);
  return String(pick(p, ['target_post_id', 'targetPostId', 'post_id', 'postId']) || '');
}

/**
 * 回复目标昵称。
 *
 * 上游只给 `reply_to_post_id`，没有父评论昵称字段（App 里的 replyRefNickname 是
 * 客户端用 reply_ref.author_id 去用户缓存里查出来的，而讨论接口根本不返回 reply_ref），
 * 所以只能按 id 反查：先查本次取回的这条子树，再查全局登记表。
 */
export function resolveReplyTargetName(raw: Raw, localNames?: Map<string, string>): string {
  const targetId = getReplyToPostId(raw);
  if (!targetId) return '';
  if (localNames?.has(targetId)) return localNames.get(targetId) || '';
  return getCommentAuthorName(targetId) || '';
}

/** 这批节点里 post_id → 昵称，用于渲染时给同一条子树内的回复互相点名。 */
function buildNameMap(items: Raw[], root?: { id: string; name: string }): Map<string, string> {
  const map = new Map<string, string>();
  if (root?.id && root.name) map.set(root.id, root.name);
  for (const it of items) {
    const id = commentId(it);
    const name = authorFields(it).name;
    if (id && name) map.set(id, name);
  }
  return map;
}

/** 编辑自己的评论/回复：评论类内容只有 5 分钟窗口（App 的 postEditPolicy）。 */
function useOpenCommentEdit(raw: Raw) {
  const navigate = useNavigate();
  const toast = useToast();
  const { meId } = useAuth();
  const c = unifyPost(raw);
  const canEdit = !!meId && !!getAuthorId(c) && meId === getAuthorId(c) && !getPostEditUnavailableReason(c);
  return {
    canEdit,
    open: () => {
      // 点击时复核一次窗口，防止「渲染到点击之间刚过期」。
      const reason = getPostEditUnavailableReason(c);
      const cid = commentId(raw);
      if (reason) {
        toast(`${reason.title}：${reason.message}`);
        return;
      }
      if (cid) navigate(`/compose?edit=${encodeURIComponent(cid)}`);
    },
  };
}

/** 顶层评论卡片：展示前几条回复（含嵌套），完整层级进入独立回复对话页。 */
export function CommentItem({ raw, onReply, onOpenConversation, postAuthorId, hideReplies, postId }: ItemProps) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const ai = useAiPanel();
  const like = useToggleLike();
  const c = unifyPost(raw) as Raw;
  const cid = commentId(raw);
  const author = useAuthor(c);
  const authorId = author.id;
  const name = author.name;
  const isAuthor = !!postAuthorId && getAuthorId(c) === postAuthorId;
  const stats = (c.counters || {}) as Raw;
  const replyCount = getDiscussionCount(raw) || getReplyCount(raw);
  const st = getViewerState(c);
  const meta = [fmtTime(getCreated(c)), getIpLocation(raw)].filter(Boolean).join(' · ');
  const hostPostId = hostPostIdOf(raw, postId);
  const content = getContent(c);

  const onLike = () => {
    // isPending 守卫：连点只发一次请求（disabled 来不及生效的同一帧内再点也算连点）。
    if (!cid || like.isPending) return;
    const next = !st.liked;
    patchViewerState(qc, cid, { liked: next });
    patchCounter(qc, cid, 'likes', next ? 1 : -1);
    like.mutate(
      { pid: cid, active: next },
      {
        onError: (e) => {
          patchViewerState(qc, cid, { liked: !next });
          patchCounter(qc, cid, 'likes', next ? -1 : 1);
          toast('操作失败：' + (e as Error).message);
        },
      },
    );
  };

  const edit = useOpenCommentEdit(raw);

  return (
    <div className="comment" data-cid={cid}>
      <div className="c-author">
        <Avatar
          name={name}
          url={author.avatar}
          userId={authorId}
          size={28}
          onClick={(e) => {
            e.stopPropagation();
            if (authorId) navigate(`/u/${authorId}`);
          }}
        />
        <span className="name">{name}</span>
        {isAuthor ? <span className="comment-author-badge">作者</span> : null}
        <span className="meta">{meta}</span>
        {cid && !isAuthor ? <CommentMoreMenu commentId={cid} authorId={authorId} authorName={name} /> : null}
      </div>

      <div className="c-content">
        <MentionText content={content} mentions={getMentions(c)} />
      </div>

      {getImages(c).length ? <PostImages images={getImages(c)} variant="comment" /> : null}

      <div className="c-actions">
        <button className={st.liked ? 'active' : ''} title={st.liked ? '取消点赞' : '点赞'} onClick={onLike}>
          ♥ {fmtNum(stats.likes) || ''}
        </button>
        <button onClick={() => onReply(cid, name, cid, content)}>回复</button>
        {edit.canEdit ? <button onClick={edit.open}>编辑</button> : null}
        {cid ? (
          <button
            className="ai-insight-btn"
            title="AI 解读这条评论"
            aria-label="AI 解读这条评论"
            onClick={() => ai.requestInsight({
              targetType: 'comment',
              targetId: cid,
              postId: hostPostId,
              title: `${name} 的评论`,
              preview: content.slice(0, 160),
            })}
          >
            <Icon name="sparkles" size={15} />
          </button>
        ) : null}
      </div>

      {!hideReplies && replyCount > 0 ? (
        <ReplyList
          cid={cid}
          rootCid={cid}
          rootName={name}
          onReply={onReply}
          total={replyCount}
          onOpenConversation={onOpenConversation}
          postAuthorId={postAuthorId}
          postId={hostPostId}
        />
      ) : null}
    </div>
  );
}

/** 回复的单行渲染（带「回复 @目标昵称：」前缀）。 */
export function ReplyRow({
  raw,
  onReply,
  rootCid,
  targetName,
  postAuthorId,
  postId,
}: {
  raw: Raw;
  onReply: ItemProps['onReply'];
  rootCid: string;
  /** 被回复者的昵称；拿不到时省略前缀（与 App 一致） */
  targetName?: string;
  postAuthorId?: string;
  postId?: string;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const like = useToggleLike();
  const ai = useAiPanel();

  const c = unifyPost(raw) as Raw;
  const cid = commentId(raw);
  const author = useAuthor(c);
  const authorId = author.id;
  const name = author.name;
  const isAuthor = !!postAuthorId && getAuthorId(c) === postAuthorId;
  const stats = (c.counters || {}) as Raw;
  const st = getViewerState(c);
  const replyTo = targetName || resolveReplyTargetName(raw);
  const meta = [fmtTime(getCreated(c)), getIpLocation(raw)].filter(Boolean).join(' · ');
  const edit = useOpenCommentEdit(raw);
  const hostPostId = hostPostIdOf(raw, postId);
  const content = getContent(c);

  const onLike = () => {
    // isPending 守卫：连点只发一次请求（disabled 来不及生效的同一帧内再点也算连点）。
    if (!cid || like.isPending) return;
    const next = !st.liked;
    patchViewerState(qc, cid, { liked: next });
    patchCounter(qc, cid, 'likes', next ? 1 : -1);
    like.mutate(
      { pid: cid, active: next },
      {
        onError: (e) => {
          patchViewerState(qc, cid, { liked: !next });
          patchCounter(qc, cid, 'likes', next ? -1 : 1);
          toast('操作失败：' + (e as Error).message);
        },
      },
    );
  };

  return (
    <div className="reply-row" data-cid={cid}>
      <div className="c-author">
        <Avatar
          name={name}
          url={author.avatar}
          userId={authorId}
          size={24}
          onClick={(e) => {
            e.stopPropagation();
            if (authorId) navigate(`/u/${authorId}`);
          }}
        />
        <span className="name">{name}</span>
        {isAuthor ? <span className="comment-author-badge">作者</span> : null}
        <span className="meta">{meta}</span>
        {cid && !isAuthor ? <CommentMoreMenu commentId={cid} authorId={authorId} authorName={name} /> : null}
      </div>
      <div className="c-content">
        {replyTo ? <span className="reply-at">回复 @{replyTo}：</span> : null}
        <MentionText content={content} mentions={getMentions(c)} />
      </div>
      {getImages(c).length ? <PostImages images={getImages(c)} variant="comment" /> : null}
      <div className="c-actions">
        <button className={st.liked ? 'active' : ''} title={st.liked ? '取消点赞' : '点赞'} onClick={onLike}>
          ♥ {fmtNum(stats.likes) || ''}
        </button>
        <button onClick={() => onReply(cid, name, rootCid, content)}>回复</button>
        {edit.canEdit ? <button onClick={edit.open}>编辑</button> : null}
        {cid ? (
          <button
            className="ai-insight-btn"
            title="AI 解读这条回复"
            aria-label="AI 解读这条回复"
            onClick={() => ai.requestInsight({
              targetType: 'comment',
              targetId: cid,
              postId: hostPostId,
              title: `${name} 的回复`,
              preview: content.slice(0, 160),
            })}
          >
            <Icon name="sparkles" size={15} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 一条评论下的整条回复子树：预览 3 条（含嵌套），完整内容进入独立回复对话页。 */
function ReplyList({
  cid,
  rootCid,
  rootName,
  onReply,
  total,
  onOpenConversation,
  postAuthorId,
  postId,
}: {
  cid: string;
  rootCid: string;
  rootName: string;
  onReply: ItemProps['onReply'];
  total: number;
  onOpenConversation?: ItemProps['onOpenConversation'];
  postAuthorId?: string;
  postId?: string;
}) {
  // 投影 membership 由 useDiscussion 在取评论列表时登记；没有它就只能退回递归拉取。
  const { data, isLoading } = useCommentThread(cid, getCommentBranchMembership(cid));
  const items = data?.items ?? [];
  const visible = items.slice(0, REPLY_PREVIEW_LIMIT);
  const names = useMemo(() => buildNameMap(items, { id: cid, name: rootName }), [items, cid, rootName]);
  const knownTotal = Math.max(total, items.length);
  const canOpen = !!onOpenConversation && (knownTotal > visible.length || !!data?.truncated);
  const openLabel = knownTotal > visible.length ? `查看全部 ${knownTotal} 条回复` : '查看回复对话';

  if (isLoading && !items.length) return <Spinner text="加载回复…" />;
  if (!items.length) {
    return canOpen ? (
      <div className="replies">
        <button className="reply-toggle" onClick={() => onOpenConversation?.(cid, rootCid)}>
          {openLabel}
        </button>
      </div>
    ) : null;
  }

  return (
    <div className="replies">
      {visible.map((r, i) => (
        <ReplyRow
          key={commentId(r) || i}
          raw={r}
          onReply={onReply}
          rootCid={rootCid}
          targetName={resolveReplyTargetName(r, names)}
          postAuthorId={postAuthorId}
          postId={postId}
        />
      ))}
      {canOpen ? (
        <button className="reply-toggle" onClick={() => onOpenConversation?.(cid, rootCid)}>
          {openLabel}
        </button>
      ) : null}
    </div>
  );
}

export { commentId };

/** 发评论 / 发回复：统一内容 V2，评论也是帖子（POST /api/v2/posts）。 */
export function useSubmitComment() {
  const qc = useQueryClient();
  return async (opts: {
    body: string;
    targetPostId: string;
    /** 回复时传被回复的帖子/评论 id */
    contextMembershipId?: string;
    alsoForward?: boolean;
    imageAssets?: Raw[];
    rootCid?: string;
    /** @提及 的用户 id（正文里已有对应的 @昵称，这里只补 id 数组） */
    mentions?: string[];
  }) => {
    const idem = clientRequestId();
    const mentions = opts.mentions || [];
    const payload: Raw = {
      publish_mode: opts.alsoForward ? 'comment_repost' : 'comment_only',
      content_format: 'discuss',
      target_post_id: String(opts.targetPostId),
      // App 的 context_membership_id 必填非空：回复时是被回复评论的 membership，
      // 顶层评论时是宿主帖的 membership（getContextMembership）
      context_membership_id:
        opts.contextMembershipId ||
        getCommentContextMembership(opts.targetPostId) ||
        getContextMembership(opts.targetPostId) ||
        '',
      client_request_id: idem,
      body: opts.body.trim(),
      image_assets: opts.imageAssets || [],
      mentions,
      // 不传时服务端默认按 mentions 通知（App 的 buildCanonicalCommentCreatePayload）
      notification_mentions: mentions,
      scope: 'public',
    };
    const res = await apiPost(EP.posts, payload, idem);
    // 顶层评论让宿主帖评论数 +1（回复计入父评论子树，宿主帖 discussions 不动）。
    // patchCounter 自己会找数据里实际存在的字段名（discussions / comments）。
    if (!opts.rootCid) patchCounter(qc, opts.targetPostId, 'comments', 1);
    // 评论计数与列表都要刷新（评论 = 帖子，计数在讨论列表上）
    void qc.invalidateQueries({ queryKey: ['discussion'] });
    // 子树缓存（内联预览 + 回复对话页）都要失效，否则新回复不出现。
    void qc.invalidateQueries({ queryKey: ['conversation'] });
    return res;
  };
}
