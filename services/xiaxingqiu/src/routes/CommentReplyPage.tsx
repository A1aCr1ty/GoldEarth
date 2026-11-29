import { useCallback, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  getCommentContextMembership,
  getCommentBranchMembership,
  getContextMembership,
} from '../api/metaStore';
import { authorFields, countChars, getAuthorId, normalizeImageAssetsForSubmit } from '../api/normalize';
import { useCommentThread } from '../api/queries/discussion';
import { usePost } from '../api/queries/posts';
import { CommentItem, ReplyRow, commentId, resolveReplyTargetName, useSubmitComment as useSubmitCommentAction } from '../components/comment/CommentItem';
import { EmojiPanel } from '../components/emoji/EmojiPanel';
import { useEmojiComposer } from '../components/emoji/useEmojiComposer';
import { MentionSuggest } from '../components/mention/MentionSuggest';
import { useMentionComposer } from '../components/mention/useMentionComposer';
import { Button } from '../components/ui/Button';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { useCommentFocus } from '../hooks/useCommentFocus';
import { useToast } from '../hooks/useToast';
import type { Raw } from '../api/types';
import { ImagePicker } from '../components/composer/ImagePicker';
import { imageFilesFromClipboard } from '../components/composer/imageTypes';
import { useComposerImages } from '../components/composer/useComposerImages';

export const COMMENT_MAX = 140;
/** App 的 COMMENT_MENTION_MAX_COUNT = 20（评论与回复共用同一条限制）。 */
export const COMMENT_MENTION_MAX = 20;
/** App 的 COMMENT_IMAGE_MAX_COUNT = 3（评论与回复共用）。 */
export const COMMENT_IMAGE_MAX = 3;

/** 把整条回复子树里的 post_id → 昵称 建表，用于渲染「回复 @目标」。 */
function buildNameMap(items: Raw[], root: Raw | null | undefined, rootId: string): Map<string, string> {
  const map = new Map<string, string>();
  const rootName = authorFields(root).name;
  if (rootId && rootName) map.set(rootId, rootName);
  for (const it of items) {
    const id = commentId(it);
    const name = authorFields(it).name;
    if (id && name) map.set(id, name);
  }
  return map;
}

/**
 * 独立的回复对话页：把任意深度的回复收束到同一条会话中展示。
 *
 * 数据来自 /api/v2/posts/{分支根}/discussion/conversation（chain + descendants，一次取全），
 * 讨论接口只给直接回复，无法覆盖「回复的回复」以下的层级。
 */
export function CommentReplyPage() {
  const { id: postId, commentId: rootParam } = useParams<{ id: string; commentId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const submit = useSubmitCommentAction();
  const composerRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<{ id: string; name: string; rootCid: string; content: string } | null>(null);
  const [sending, setSending] = useState(false);
  const imageUploads = useComposerImages({
    max: 3,
    bizType: 'comment_image',
    onError: (message) => toast('图片上传失败：' + message),
  });
  const { images } = imageUploads;

  const mention = useMentionComposer({
    value: text,
    setValue: setText,
    inputRef: composerInputRef,
    limit: COMMENT_MENTION_MAX,
    onLimit: () => toast(`一条回复最多可提及 ${COMMENT_MENTION_MAX} 位用户`),
  });

  const emoji = useEmojiComposer({ value: text, setValue: setText, inputRef: composerInputRef });

  const usedChars = countChars(text);
  const overLimit = usedChars > COMMENT_MAX;

  // 分支根 = 顶层评论；老旧链接可能带 ?root=，语义相同。
  const rootCid = searchParams.get('root') || rootParam || '';
  const branchRoot = rootCid;
  // 消息跳转（nested_reply）带来的定位目标与「查看原文」入口（对齐 App COMMENT_REPLY_DETAIL 入参）
  const focusId = searchParams.get('focus') || undefined;
  const showOriginalPostLink = searchParams.has('showOriginalPostLink');

  // 分支根的详情：拿作者昵称，并把 navigation_context_membership_id 登记成投影 membership。
  const rootMeta = usePost(branchRoot || undefined);
  const parentPost = usePost(postId || undefined);
  const postAuthorId = getAuthorId(parentPost.data as Raw | undefined) || '';
  // 必须先拿到投影 membership 再发请求，否则会退化成递归兜底（慢且请求多）。
  const branchMembershipId = getCommentBranchMembership(branchRoot);
  const thread = useCommentThread(branchRoot || undefined, branchMembershipId, rootMeta.isFetched);

  const items = useMemo(() => thread.data?.items ?? [], [thread.data]);
  useCommentFocus(focusId, items);
  const names = useMemo(
    () => buildNameMap(items, rootMeta.data, branchRoot),
    [items, rootMeta.data, branchRoot],
  );

  const onReply = useCallback((targetId: string, name: string, branch: string, content: string) => {
    setReplyTo({ id: targetId, name, rootCid: branch, content });
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const send = async () => {
    const body = text.trim();
    if (!body || !branchRoot || sending || overLimit || !imageUploads.allReady) return;
    const targetId = replyTo?.id || branchRoot;
    setSending(true);
    try {
      await submit({
        body,
        targetPostId: targetId,
        // 写接口的上下文口径保持与改动前一致（未实测过写接口，不做推测性调整）
        contextMembershipId:
          getCommentContextMembership(targetId) ||
          getCommentContextMembership(branchRoot) ||
          getContextMembership(postId),
        alsoForward: false,
        rootCid: branchRoot,
        imageAssets: normalizeImageAssetsForSubmit(imageUploads.assets),
        mentions: mention.mentionIds(body),
      });
      setText('');
      imageUploads.reset();
      setReplyTo(null);
      mention.reset();
      toast('已发送');
    } catch (e) {
      toast('发送失败：' + (e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const loading = rootMeta.isLoading || (thread.isLoading && !items.length);
  const total = Math.max(Number(thread.data?.items.length || 0), 0);

  return (
    <div className="content-col comment-reply-page">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回">
          <Icon name="back" size={20} />
        </button>
        <span className="title">回复对话</span>
      </header>

      <div className="reply-conversation-intro">
        <strong>回复对话</strong>
        <span>
          {total ? `共 ${total} 条回复` : '按回复关系展示，不受层级深度限制'}
        </span>
        {showOriginalPostLink ? (
          <button className="link" onClick={() => navigate(`/p/${encodeURIComponent(postId || '')}`)}>
            查看原文
          </button>
        ) : null}
      </div>

      {/* 分支根评论：作为整条会话的上下文置顶 */}
      {rootMeta.data ? (
        <div className="reply-conversation-root">
          <CommentItem raw={rootMeta.data as Raw} onReply={onReply} hideReplies postAuthorId={postAuthorId} postId={postId} />
        </div>
      ) : null}

      {loading ? <Spinner text="回复加载中…" /> : null}
      {thread.isError ? (
        <ErrorBox
          message={`回复加载失败：${(thread.error as Error)?.message || '接口返回错误'}`}
          error={thread.error}
          onRetry={() => void thread.refetch()}
        />
      ) : null}
      {!loading && !thread.isError && !items.length ? <Empty text="暂无回复" /> : null}
      {items.length ? (
        <div className="reply-conversation-list">
          <div className="reply-conversation-hint">
            {thread.data?.truncated
              ? '上文较长，仅显示最近的部分'
              : '以下按回复关系排列，同一分支的回复依次展开'}
          </div>
          {items.map((item, index) => (
            <ReplyRow
              key={commentId(item) || index}
              raw={item}
              rootCid={branchRoot}
              onReply={onReply}
              targetName={resolveReplyTargetName(item, names)}
              postAuthorId={postAuthorId}
              postId={postId}
            />
          ))}
        </div>
      ) : null}

      <div className="comment-reply-composer" ref={composerRef}>
        {replyTo ? (
          <div className="reply-hint">
            <span className="reply-hint-text">
              回复 <strong className="reply-hint-name">@{replyTo.name}</strong>
              {replyTo.content.trim() ? <span className="reply-hint-content">：{replyTo.content.trim()}</span> : null}
            </span>
            <button className="link" onClick={() => setReplyTo(null)}>取消</button>
          </div>
        ) : null}
        <textarea
          className="c-input"
          rows={2}
          ref={composerInputRef}
          placeholder={replyTo ? `回复 @${replyTo.name}…` : '参与这条回复对话…（输入 @ 可以提及他人）'}
          value={text}
          onChange={mention.handleChange}
          onPaste={(event) => {
            const files = imageFilesFromClipboard(event);
            if (!files.length) return;
            event.preventDefault();
            if (images.length >= 3) return toast('回复最多 3 张图片');
            imageUploads.addFiles(files);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && mention.trigger) {
              e.preventDefault();
              mention.close();
              return;
            }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <MentionSuggest
          visible={!!mention.trigger}
          keyword={mention.trigger?.keyword || ''}
          onPick={mention.pick}
        />
        <ImagePicker
          images={images}
          max={3}
          onPick={(files) => {
            if (images.length >= 3) return toast('回复最多 3 张图片');
            imageUploads.addFiles(files);
          }}
          onRemove={imageUploads.remove}
          onMove={imageUploads.move}
          onRetry={imageUploads.retry}
        />
        <div className="c-row">
          <button
            type="button"
            className={emoji.open ? 'emoji-toggle active' : 'emoji-toggle'}
            onClick={emoji.toggle}
            aria-label="表情"
            aria-expanded={emoji.open}
          >
            🙂
          </button>
          <span className={overLimit ? 'char-count over' : 'char-count'}>
            {usedChars}/{COMMENT_MAX}
          </span>
        <Button className="send-btn" variant="primary" onClick={send} disabled={sending || !text.trim() || overLimit || !imageUploads.allReady}>
            {sending ? '发送中…' : '发送'}
          </Button>
        </div>
        <EmojiPanel
          visible={emoji.open && !mention.trigger}
          onPick={(e) => {
            mention.close();
            emoji.pick(e);
          }}
          onBackspace={emoji.backspace}
        />
      </div>
    </div>
  );
}
