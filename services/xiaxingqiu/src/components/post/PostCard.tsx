import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  fmtFullDateTime,
  fmtTime,
  canPinPost,
  getCommentRepostDisplayContent,
  getCreated,
  getIpLocation,
  getImages,
  getMentions,
  getPostEditUnavailableReason,
  getPostId,
  canViewPublicEditHistory,
  hasPaywall,
  getQuotedRef,
  getAiShareAttachment,
  getReplyRef,
  getReplyRefAuthorId,
  getReplyRefAuthorName,
  getReplyRefReplyToAuthorId,
  getReplyRefReplyToAuthorName,
  getTitle,
  getTopics,
  isCommentEditPublishMode,
  isPaywalled,
  isPostPinned,
  paywallLabel,
  unifyPost,
} from '../../api/normalize';
import { useAuthor } from '../../api/queries/authors';
import { recordRecommendSeen } from '../../api/recommendSeen';
import type { Raw } from '../../api/types';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { MentionText } from '../mention/MentionText';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { PostActions } from './PostActions';
import { AiShareRef } from './AiShareRef';
import { PostImages } from './PostImages';
import { QuotedRef } from './QuotedRef';
import { useAiPanel } from '../ai/AiPanelContext';
import { PostModerationSheet } from './PostModerationSheet';
import { ClassificationTags } from './ClassificationTags';
import { useLayoutSettings } from '../../hooks/useLayoutSettings';
import { useReadingPane } from '../shell/ReadingPaneContext';
import { useReadAloud } from '../speech/ReadAloudContext';

const TRUNCATE_AT = 220;

interface Props {
  post: Raw;
  /** 信息流 relation_chain 经 batch-get 补全后的直接父回复。 */
  replyReference?: Raw;
  /** 详情页用完整排版（不截断、大图） */
  variant?: 'card' | 'detail';
  footer?: React.ReactNode;
  onDetailComment?: () => void;
  /** 推荐流专用：进入可视区即记已读，供下次刷新 exclude_ids 排除（对齐 App 的 onViewableItemsChanged）。 */
  trackSeen?: boolean;
  /** 「[置顶] 」徽标开关（App 的 showTopBadge prop，默认 false）：只有个人主页的内容列表传 true，
   *  首页/话题/搜索/详情都不传——置顶是「置顶到作者主页」，徽标只在主页语境下有意义。 */
  showTopBadge?: boolean;
}

export function PostCard({ post, replyReference, variant = 'card', footer, onDetailComment, trackSeen, showTopBadge }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const seenId = getPostId(post);
  useEffect(() => {
    if (!trackSeen || !seenId || !rootRef.current) return;
    const el = rootRef.current;
    // App 的 viewableItems 按 50% 可见判定曝光；每个帖子只记一次。
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        recordRecommendSeen([seenId]);
        io.disconnect();
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [trackSeen, seenId]);
  const navigate = useNavigate();
  const ai = useAiPanel();
  const layout = useLayoutSettings();
  const readingPane = useReadingPane();
  const reader = useReadAloud();
  const toast = useToast();
  const { meId } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // 先剥包装：feed/详情/用户内容给的是 {post:{...}}，搜索结果给的是扁平帖子，
  // 讨论列表给的是 {comment:{...}}。不统一解包就会出现「只有部分列表能显示作者/正文」。
  const p = unifyPost(post) ?? post;
  // 作者必须走 useAuthor：搜索结果 / 用户主页内容等接口只给 author_id，不带内联 author
  const author = useAuthor(p);
  const rawReplyRef = getReplyRef(p);
  // feed 只给 relation_chain（id / author id）；父回复正文由上层一次 batch-get 补齐。
  const replyRef = replyReference ? { ...(rawReplyRef || {}), ...replyReference } : rawReplyRef;
  const replyRefAuthorId = getReplyRefAuthorId(replyRef);
  const replyToAuthorId = getReplyRefReplyToAuthorId(replyRef);
  const inlineReplyRefName = getReplyRefAuthorName(replyRef);
  const inlineReplyToName = getReplyRefReplyToAuthorName(replyRef);
  const replyRefAuthor = useAuthor(
    replyRef ? { author_id: replyRefAuthorId, nickname: getReplyRefAuthorName(replyRef) } : null,
  );
  const replyToAuthor = useAuthor(
    replyRef ? { author_id: replyToAuthorId, nickname: getReplyRefReplyToAuthorName(replyRef) } : null,
  );

  const pid = getPostId(p);
  const authorId = author.id;
  const name = author.name;
  const avatar = author.avatar;
  const title = getTitle(p);
  const content = getCommentRepostDisplayContent(p, {
    // useAuthor 在资料尚未回源时会返回“用户”占位；没有 id/内联昵称时
    // 先不拼这个占位名，资料回来后组件会自动用真实昵称重渲染。
    replyRefAuthorName: inlineReplyRefName || (replyRefAuthorId && replyRefAuthor.name !== '用户' ? replyRefAuthor.name : ''),
    // 很多“回复的回复”正是回复当前帖子作者；直接复用卡片已有作者资料，
    // 不必额外等一次用户资料请求才补齐第二个 @昵称。
    replyToAuthorName: inlineReplyToName ||
      (replyToAuthorId && replyToAuthor.name !== '用户' ? replyToAuthor.name : '') ||
      (replyToAuthorId && replyToAuthorId === authorId ? name : ''),
    replyRef,
  });
  const images = getImages(p);
  const topics = getTopics(p);
  const qr = getQuotedRef(p);
  const aiShare = getAiShareAttachment(p);
  const paywalled = isPaywalled(p);
  // 付费可见徽标（App 的 PaywallBadge compact）：带付费墙且当前可看正文（作者/已解锁）
  // 时显示在正文上方的「付费可见 · ⚡N」胶囊；金额非数字时兜底 20（App 的 PaywallBadge）。
  const paywallBadge = hasPaywall(p) && !paywalled;
  const paywallAmount = Number(paywallLabel(p)) || 20;
  const hasEditHistory = Number(p.edit_version ?? p.editVersion ?? 0) > 1;
  // “已编辑”标记只看版本号；历史入口还要按 App 的 canViewPublicEditHistory 排除评论类内容。
  // 二者不一致是有意的——详见 normalize.ts 的注释，不要为了让它们一致而互相改动。
  const canViewEditHistory = hasEditHistory && canViewPublicEditHistory(p);
  // App 的编辑入口门控：isAuthor && getPostEditUnavailableReason(post) === null。
  // 列表里就能算出窗口是否过期；点击时再复核一次，防的正是「渲染菜单到点击之间窗口刚过期」。
  const isPostAuthor = !!meId && !!authorId && meId === authorId;
  const editReason = isPostAuthor ? getPostEditUnavailableReason(p) : null;
  const canEdit = isPostAuthor && !editReason;
  // 主页置顶：App 的 FeedPostCard 在正文前渲染「[置顶] 」徽标（isTop = showTopBadge && 置顶真值链），
  // 置顶入口在 getPostMoreActionItems 的作者分支按 canPin 显示（与编辑窗口无关）。
  const pinned = isPostPinned(post);
  const topBadge = !!showTopBadge && pinned;
  const canPin = isPostAuthor && canPinPost(post);
  const price = paywallLabel(p);
  const isDetail = variant === 'detail';
  const time = isDetail ? fmtFullDateTime(getCreated(p)) : fmtTime(getCreated(p));
  const meta = [time, getIpLocation(post)].filter(Boolean).join(' · ');
  const long = !isDetail && content.length > TRUNCATE_AT;
  const shown = long && !expanded ? content.slice(0, TRUNCATE_AT) + '…' : content;
  const readAloudActive = isDetail && reader.state.postId === pid && reader.state.status !== 'ended';
  const readAloudLabel = readAloudActive && reader.state.status === 'playing' ? '暂停朗读' : readAloudActive ? '继续朗读' : '朗读全文';

  const openAuthor = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (authorId) navigate(`/u/${authorId}`);
  };

  const clickable = !isDetail && !!pid;
  const openAi = () => {
    if (pid) ai.requestInsight({ targetType: 'post', targetId: pid, title, preview: content.slice(0, 160) });
  };

  const openForward = () => {
    if (pid) navigate(`/compose?forward=${encodeURIComponent(pid)}`);
  };

  const openEdit = () => {
    // App 的 handleMoreActionSelect 的 EDIT 分支：先复核 getPostEditUnavailableReason，
    // 拿到原因就弹提示（App 用 Alert.alert(title, message)），否则进发布器编辑态。
    const reason = getPostEditUnavailableReason(p);
    if (reason) {
      toast(`${reason.title}：${reason.message}`);
      return;
    }
    if (pid) navigate(`/compose?edit=${encodeURIComponent(pid)}`);
  };

  const openPost = () => {
    if (!pid) return;
    if (layout.readingMode === 'split') readingPane.open(pid);
    else navigate(`/p/${pid}`);
  };

  return (
    <div
      ref={rootRef}
      className={isDetail ? 'detail' : 'card'}
      onClick={clickable ? openPost : undefined}
      style={clickable ? { cursor: 'pointer' } : undefined}
    >
      <div className={isDetail ? 'd-author' : 'author'}>
        <Avatar name={name} url={avatar} userId={authorId} size={isDetail ? 44 : 36} onClick={openAuthor} />
        <div style={{ minWidth: 0 }}>
          <div className="name" onClick={openAuthor} style={{ cursor: authorId ? 'pointer' : undefined }}>
            {name}
          </div>
          <div className="meta">
            <span>{meta}{isDetail && hasEditHistory ? ' 已编辑' : ''}</span>
            {isDetail && reader.isSupported && pid && !paywalled && content.trim() ? (
              <button
                type="button"
                className={`read-aloud-trigger${readAloudActive ? ' active' : ''}`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (readAloudActive && reader.state.status === 'playing') reader.pause();
                  else if (readAloudActive) reader.resume();
                  else reader.start(pid || '', title || '', content);
                }}
                aria-label={readAloudLabel}
                title={readAloudLabel}
              >
                <Icon name="headphones" size={15} />
              </button>
            ) : null}
          </div>
        </div>
        <button
          className="post-more-btn"
          title="更多操作"
          aria-label="更多操作"
          onClick={(event) => {
            event.stopPropagation();
            setMoreOpen(true);
          }}
        >
          <Icon name="more" size={19} />
        </button>
      </div>

      {paywallBadge ? (
        <div className="paywall-badge" onClick={(e) => e.stopPropagation()}>
          <Icon name="lock" size={12} className="pb-lock" />
          <span>付费可见 ·</span>
          <Icon name="energy" size={12} className="pb-energy" />
          <span>{paywallAmount}</span>
        </div>
      ) : null}

      {title ? <h3 className={isDetail ? 'd-title' : ''} style={isDetail ? undefined : { fontSize: 16, margin: '4px 0' }}>{title}</h3> : null}

      {paywalled ? (
        <div className="paywall-gate" onClick={(e) => e.stopPropagation()}>
          <span className="paywall-lock">
            <Icon name="lock" size={15} /> {price ? `付费内容，${price} 解锁` : '付费内容，解锁'}
          </span>
        </div>
      ) : null}

      {content || topBadge ? (
        <div className={isDetail ? 'd-content' : 'content'}>
          {topBadge ? <span className="top-badge">[置顶] </span> : null}
          {content ? <MentionText content={shown} mentions={getMentions(p)} /> : null}
        </div>
      ) : null}

      {long ? (
        <button
          className="expand-btn"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((value) => !value);
          }}
          aria-expanded={expanded}
        >
          {expanded ? '收起全文' : '展开全文'}
        </button>
      ) : null}

      {images.length ? <PostImages images={images} variant={isDetail ? 'detail' : 'card'} /> : null}

      {qr ? <QuotedRef qr={qr} /> : null}

      {aiShare ? <AiShareRef attachment={aiShare} /> : null}

      {/* 标签统一放引用卡/分享卡之后、操作栏之前：带引用卡的帖子标签不再挤在正文和引用卡中间 */}
      {topics.length ? (
        <div>
          {topics.map((t) => (
            <span
              className="tag"
              key={t}
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/topics/${encodeURIComponent(t)}`);
              }}
            >
              #{t}
            </span>
          ))}
        </div>
      ) : null}

      {/* 1.0.11 分类标签：主题识别结果（与上面的 #话题 不是同一套数据） */}
      {pid ? <ClassificationTags post={p} /> : null}

      {isDetail ? (
        <PostActions
          post={p}
          onAi={openAi}
          onComment={onDetailComment || (() => document.querySelector('.composer textarea')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))}
        />
      ) : (
        <PostActions
          post={p}
          onForward={openForward}
          compact
          onComment={() => {
            if (pid) {
              // 与点卡片进详情区分开：评论按钮要直接落到评论输入区（?comments=1 /
              // reading_comments=1，详情页消费后摘除），否则这个按钮就白加了。
              if (layout.readingMode === 'split') readingPane.open(pid, undefined, { comments: true });
              else navigate(`/p/${pid}?comments=1`);
            }
          }}
        />
      )}

      {footer}
      <PostModerationSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        postId={pid || ''}
        authorId={authorId}
        authorName={name}
        canViewEditHistory={canViewEditHistory}
        onViewEditHistory={() => {
          if (pid) navigate(`/p/${encodeURIComponent(pid)}/history`);
        }}
        canEdit={canEdit}
        editLabel={isCommentEditPublishMode(p) ? '编辑' : '编辑帖子'}
        onEdit={openEdit}
        isAuthor={isPostAuthor}
        canPin={canPin}
        isPinned={pinned}
      />
    </div>
  );
}
