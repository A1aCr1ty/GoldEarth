import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useDiscussion, type DiscussionSort } from '../api/queries/discussion';
import { usePost, useRecordPostView, useUnlockPost } from '../api/queries/posts';
import { usePostForwards, usePostLikers } from '../api/queries/engagement';
import { useReplyReferences } from '../api/queries/replyReferences';
import { countChars, getAuthorId, getPostId, normalizeImageAssetsForSubmit } from '../api/normalize';
import type { Raw } from '../api/types';
import { getCommentContextMembership, getContextMembership } from '../api/metaStore';
import { CommentItem, commentId, useSubmitComment } from '../components/comment/CommentItem';
import { ImagePicker } from '../components/composer/ImagePicker';
import { imageFilesFromClipboard } from '../components/composer/imageTypes';
import { useComposerImages } from '../components/composer/useComposerImages';
import { EmojiPanel } from '../components/emoji/EmojiPanel';
import { useEmojiComposer } from '../components/emoji/useEmojiComposer';
import { MentionSuggest } from '../components/mention/MentionSuggest';
import { useMentionComposer } from '../components/mention/useMentionComposer';
import { PostCard } from '../components/post/PostCard';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useCommentFocus } from '../hooks/useCommentFocus';
import { useToast } from '../hooks/useToast';
import { scrollCentered } from '../utils/scroll';

const COMMENT_MAX = 140;
/** App 的 COMMENT_MENTION_MAX_COUNT = 20；超限时 App 是拦住不插入并提示，不是静默丢掉。 */
const COMMENT_MENTION_MAX = 20;
const COMMENT_SORT_OPTIONS: Array<{ value: DiscussionSort; label: string }> = [
  { value: 'latest', label: '最新' },
  { value: 'earliest', label: '最早' },
  { value: 'hot', label: '最热' },
];

/** App 的 POST_ENGAGEMENT_TAB_*：评论区 / 赞 / 转发。 */
type EngagementTab = 'comments' | 'likes' | 'forwards';
const ENGAGEMENT_TABS: Array<{ key: EngagementTab; label: string }> = [
  { key: 'comments', label: '评论' },
  { key: 'likes', label: '赞' },
  { key: 'forwards', label: '转发' },
];

interface PostDetailPageProps {
  /** 双栏阅读时嵌入右侧面板，不改变当前 URL。 */
  embedded?: boolean;
  postId?: string;
  /** 消息跳转带来的目标评论 id：加载后滚动定位并高亮。 */
  focusCommentId?: string;
  /** 双栏下列表评论按钮的「打开即滚到评论区」请求（reading_comments=1）。 */
  focusComments?: boolean;
  onClose?: () => void;
}

export function PostDetailPage({ embedded = false, postId: embeddedPostId, focusCommentId: embeddedFocusId, focusComments: embeddedFocusComments, onClose }: PostDetailPageProps = {}) {
  const { id: routePostId } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const pid = embeddedPostId || routePostId;
  const focusCommentId = embeddedFocusId || searchParams.get('focus') || undefined;
  // 单栏下列表评论按钮用 ?comments=1 表达同样的意图
  const focusComments = embeddedFocusComments || (!embedded && searchParams.get('comments') === '1');
  const navigate = useNavigate();
  const toast = useToast();

  const post = usePost(pid);
  // 阅读数上报：进入详情即记一次（同一用户同帖同会话去重在 hook 内部）。
  // 依赖含 recordPostView：鉴权就绪前 meId 为空会跳过，就绪后的重渲染补报。
  const recordPostView = useRecordPostView();
  useEffect(() => {
    recordPostView(pid);
  }, [pid, recordPostView]);
  const [commentSort, setCommentSort] = useState<DiscussionSort>('latest');
  const [engagementTab, setEngagementTab] = useState<EngagementTab>('comments');
  const comments = useDiscussion(pid, post.isSuccess, commentSort);
  // 赞 / 转发只在切到对应页签时请求，避免每次打开详情都多发两个请求
  const likers = usePostLikers(pid, post.isSuccess && engagementTab === 'likes');
  const forwards = usePostForwards(pid, post.isSuccess && engagementTab === 'forwards');
  const unlock = useUnlockPost();
  const submit = useSubmitComment();
  const replyReferences = useReplyReferences(post.data ? [post.data as Raw] : []);

  const [text, setText] = useState('');
  const [alsoForward, setAlsoForward] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; name: string; rootCid: string; content: string } | null>(null);
  const [sending, setSending] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const likesSentinel = useRef<HTMLDivElement>(null);
  const forwardsSentinel = useRef<HTMLDivElement>(null);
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
    onLimit: () => toast(`一条评论最多可提及 ${COMMENT_MENTION_MAX} 位用户`),
  });

  const emoji = useEmojiComposer({ value: text, setValue: setText, inputRef: composerInputRef });

  // 字数按码点算（与 App 一致），否则表情会被当成两个字符提前触发上限
  const usedChars = countChars(text);
  const overLimit = usedChars > COMMENT_MAX;

  useInfiniteScroll(sentinel, () => {
    if (comments.hasNextPage && !comments.isFetchingNextPage) void comments.fetchNextPage();
  });
  useInfiniteScroll(likesSentinel, () => {
    if (likers.hasNextPage && !likers.isFetchingNextPage) void likers.fetchNextPage();
  });
  useInfiniteScroll(forwardsSentinel, () => {
    if (forwards.hasNextPage && !forwards.isFetchingNextPage) void forwards.fetchNextPage();
  });

  const items = comments.data ?? [];
  useCommentFocus(focusCommentId, items);

  // 滚动规则见 scrollCentered：双栏只滚右栏、不联动 window；单栏保持原生行为。
  const focusComposer = useCallback(() => {
    if (composerRef.current) scrollCentered(composerRef.current);
  }, []);

  // 列表卡片评论按钮：打开详情后直接滚到评论输入区。等详情数据就绪（composer 渲染
  // 出来）才滚；滚完摘掉 URL 参数，避免后退/刷新重复触发。
  useEffect(() => {
    if (!focusComments || !post.data) return;
    focusComposer();
    const params = new URLSearchParams(searchParams);
    params.delete(embedded ? 'reading_comments' : 'comments');
    setSearchParams(params, { replace: true });
  }, [focusComments, post.data, focusComposer, embedded, searchParams, setSearchParams]);

  const onReply = useCallback((targetId: string, name: string, rootCid: string, content: string) => {
    setReplyTo({ id: targetId, name, rootCid, content });
    focusComposer();
  }, [focusComposer]);

  const openConversation = useCallback((commentId: string, rootCid: string) => {
    // 分支根评论就是会话入口（?root= 兼容历史链接）
    const branchRoot = rootCid || commentId;
    navigate(`/p/${encodeURIComponent(pid || '')}/replies/${encodeURIComponent(branchRoot)}`);
  }, [navigate, pid]);

  const send = async () => {
    const body = text.trim();
    if (!body || !pid || sending || overLimit || !imageUploads.allReady) return;
    setSending(true);
    try {
      await submit({
        body,
        targetPostId: replyTo ? replyTo.id : String(pid),
        contextMembershipId: replyTo ? getCommentContextMembership(replyTo.id) : getContextMembership(String(pid)),
        alsoForward: replyTo ? false : alsoForward,
        imageAssets: normalizeImageAssetsForSubmit(imageUploads.assets),
        rootCid: replyTo?.rootCid || undefined,
        // 只有仍留在正文里的提及才发（用户可能插入后又把 @昵称 删掉了）
        mentions: mention.mentionIds(body),
      });
      setText('');
      imageUploads.reset();
      setAlsoForward(false);
      setReplyTo(null);
      mention.reset();
      toast('已发送');
      // 评论列表与回复子树（['discussion'] / ['conversation']）由 useSubmitComment 统一失效
    } catch (e) {
      toast('发送失败：' + (e as Error).message);
    } finally {
      setSending(false);
    }
  };

  if (post.isLoading) {
    return (
      <div className="content-col">
        <header className="topbar">
          <button className="back" onClick={() => (embedded ? onClose?.() : navigate(-1))} aria-label={embedded ? '关闭帖子详情' : '返回'}>
            <Icon name={embedded ? 'close' : 'back'} size={20} />
          </button>
          <span className="title">帖子详情</span>
        </header>
        <Spinner />
      </div>
    );
  }
  if (post.isError || !post.data) {
    return (
      <div className="content-col">
        <header className="topbar">
          <button className="back" onClick={() => (embedded ? onClose?.() : navigate(-1))} aria-label={embedded ? '关闭帖子详情' : '返回'}>
            <Icon name={embedded ? 'close' : 'back'} size={20} />
          </button>
          <span className="title">帖子详情</span>
        </header>
        <ErrorBox message={(post.error as Error)?.message || '帖子不存在'} error={post.error} onRetry={() => void post.refetch()} />
      </div>
    );
  }

  const p = post.data as Raw;
  const postAuthorId = getAuthorId(p) || '';
  const paywalled = !!(p.is_paywalled && !p.can_view_content);

  return (
    <div className={`content-col post-detail-page${embedded ? ' embedded-detail' : ''}`}>
      <header className="topbar">
        <button className="back" onClick={() => (embedded ? onClose?.() : navigate(-1))} aria-label={embedded ? '关闭帖子详情' : '返回'}>
          <Icon name={embedded ? 'close' : 'back'} size={20} />
        </button>
        <span className="title">帖子详情</span>
      </header>

      <PostCard
        post={p}
        replyReference={replyReferences[getPostId(p) || '']}
        variant="detail"
        onDetailComment={focusComposer}
      />

      {paywalled ? (
        <div className="paywall-notice">
          <span>
            <Icon name="lock" size={15} /> 付费内容，以上为预览。完整内容需解锁
          </span>
          <button
            className="send-btn"
            disabled={unlock.isPending}
            onClick={() => {
              unlock.mutate(String(pid), {
                onError: (e) => toast('解锁失败：' + (e as Error).message),
              });
            }}
          >
            {unlock.isPending ? '解锁中…' : '解锁'}
          </button>
        </div>
      ) : null}

      {/* 评论输入：只在「评论」页签出现；切到赞/转发时输入内容保留在 state 里 */}
      {engagementTab === 'comments' ? (
      <div className="composer" ref={composerRef}>
        {replyTo ? (
          <div className="reply-hint">
            <span className="reply-hint-text">
              回复 <strong className="reply-hint-name">@{replyTo.name}</strong>
              {replyTo.content.trim() ? <span className="reply-hint-content">：{replyTo.content.trim()}</span> : null}
            </span>
            <button className="link" onClick={() => setReplyTo(null)}>
              取消
            </button>
          </div>
        ) : null}
        <textarea
          className="c-input"
          rows={2}
          ref={composerInputRef}
          placeholder={replyTo ? `回复 @${replyTo.name}…` : '写下你的评论…（输入 @ 可以提及他人）'}
          value={text}
          onChange={mention.handleChange}
          onPaste={(event) => {
            const files = imageFilesFromClipboard(event);
            if (!files.length) return;
            event.preventDefault();
            if (images.length >= 3) return toast('评论最多 3 张图片');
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
            if (images.length >= 3) return toast('评论最多 3 张图片');
            imageUploads.addFiles(files);
          }}
          onRemove={imageUploads.remove}
          onMove={imageUploads.move}
          onRetry={imageUploads.retry}
        />
        <div className="c-row">
          {!replyTo ? (
            <label className="also-forward">
              <input type="checkbox" checked={alsoForward} onChange={(e) => setAlsoForward(e.target.checked)} /> 同时转发
            </label>
          ) : null}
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
        {/* 提及候选与表情面板不叠加：正在打 @ 时提及优先 */}
        <EmojiPanel
          visible={emoji.open && !mention.trigger}
          onPick={(e) => {
            mention.close();
            emoji.pick(e);
          }}
          onBackspace={emoji.backspace}
        />
      </div>
      ) : null}

      <section className="comments-section" aria-label="帖子互动">
        <div className="comments-title">
          <div className="engagement-tabs" role="tablist" aria-label="帖子互动">
            {ENGAGEMENT_TABS.map((t) => (
              <button
                type="button"
                role="tab"
                key={t.key}
                aria-selected={engagementTab === t.key}
                className={`engagement-tab${engagementTab === t.key ? ' active' : ''}`}
                onClick={() => setEngagementTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {engagementTab === 'comments' ? (
            <div className="comments-title-actions">
              <div className="comment-sort" role="group" aria-label="评论排序">
                {COMMENT_SORT_OPTIONS.map((option) => (
                  <button
                    type="button"
                    key={option.value}
                    className={commentSort === option.value ? 'active' : ''}
                    aria-pressed={commentSort === option.value}
                    onClick={() => setCommentSort(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <Button
                variant="icon"
                size="sm"
                className={`comment-refresh-btn icon-btn${comments.isFetching ? ' spinning' : ''}`}
                aria-label="刷新评论"
                title="刷新评论"
                onClick={() => void comments.refetch()}
                disabled={comments.isFetching}
              >
                <Icon name="refresh" size={17} />
              </Button>
            </div>
          ) : null}
        </div>

        {engagementTab === 'comments' ? (
          <>
            {comments.isLoading ? <Spinner text="评论加载中…" /> : null}
            {comments.isError ? <ErrorBox message="评论加载失败" error={comments.error} onRetry={() => void comments.refetch()} /> : null}
            {!comments.isLoading && !comments.isError && !items.length ? <Empty text="暂无评论，抢沙发" /> : null}
            {items.map((c, i) => (
              <CommentItem
                key={commentId(c) || i}
                raw={c}
                onReply={onReply}
                onOpenConversation={openConversation}
                postAuthorId={postAuthorId}
                postId={pid || ''}
              />
            ))}
            <div ref={sentinel} className="sentinel" />
            {comments.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
          </>
        ) : null}

        {engagementTab === 'likes' ? (
          <>
            {likers.isLoading ? <Spinner text="加载中…" /> : null}
            {likers.isError ? <ErrorBox message="赞列表加载失败" error={likers.error} onRetry={() => void likers.refetch()} /> : null}
            {!likers.isLoading && !likers.isError && !(likers.data ?? []).length ? <Empty text="还没有人点赞" /> : null}
            {(likers.data ?? []).map((u) => (
              <div className="list-item liker-row" key={u.userId} onClick={() => navigate(`/u/${encodeURIComponent(u.userId)}`)}>
                <Avatar name={u.name} url={u.avatar} userId={u.userId} size={36} />
                <div className="li-main">
                  <div className="li-title">{u.name}</div>
                  {u.bio ? <div className="li-sub">{u.bio}</div> : null}
                </div>
              </div>
            ))}
            <div ref={likesSentinel} className="sentinel" />
            {likers.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
          </>
        ) : null}

        {engagementTab === 'forwards' ? (
          <>
            {forwards.isLoading ? <Spinner text="加载中…" /> : null}
            {forwards.isError ? <ErrorBox message="转发列表加载失败" error={forwards.error} onRetry={() => void forwards.refetch()} /> : null}
            {!forwards.isLoading && !forwards.isError && !(forwards.data ?? []).length ? <Empty text="还没有人转发" /> : null}
            {(forwards.data ?? []).map((item, i) => (
              <PostCard key={getPostId(item) || i} post={item} />
            ))}
            <div ref={forwardsSentinel} className="sentinel" />
            {forwards.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
          </>
        ) : null}
      </section>
    </div>
  );
}
